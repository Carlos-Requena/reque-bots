import { randomUUID } from "node:crypto";
import { AsyncEventQueue, type ProviderRegistry } from "@requena-bots/providers";
import {
  AccountMemoryKeySchema,
  ActionRecordingEventSchema,
  ApprovalRuleSchema,
  asConversationId,
  asTurnId,
  AuditLogRecordSchema,
  BACKGROUND_APPROVAL_TTL_MS,
  BotPatchSchema,
  BotProfileSchema,
  CreateApprovalRequestSchema,
  CreateApprovalRuleRequestSchema,
  CreateBotMemoryRequestSchema,
  CreateKnowledgeProposalRequestSchema,
  CreateSessionRequestSchema,
  DEFAULT_OWNER_USER,
  DEFAULT_SPECIALIST_FLEET,
  evaluateApprovalRules,
  isApprovalActionAllowed,
  PutAccountMemoryRequestSchema,
  ReviewKnowledgeRequestSchema,
  SendMessageRequestSchema,
  type AccountMemoryFact,
  type ActionRecordingEvent,
  type ApprovalRule,
  type ApprovalUserAction,
  type AuditLogRecord,
  type BotMemoryEntry,
  type BotPatch,
  type BotProfile,
  type CheckpointRecord,
  type CreateApprovalRequest,
  type CreateApprovalRuleRequest,
  type CreateBotMemoryRequest,
  type CreateKnowledgeProposalRequest,
  type CreateSessionRequest,
  type DaemonSseEvent,
  type MessageRecord,
  type PendingApprovalRecord,
  type PendingApprovalStatus,
  type PolicyEvaluationResult,
  type PutAccountMemoryRequest,
  type ReviewKnowledgeRequest,
  type SendMessageRequest,
  type SessionDetail,
  type SessionRecord,
  type SubscriptionProvider,
  type TeamKnowledgeProposal,
  type ToolActionDescriptor
} from "@requena-bots/shared";
import { canonicalJson } from "./canonical.js";
import {
  recentWindowTokens,
  splitActiveWindow,
  summarizeConversation,
  summaryBudget,
  type ConversationCompactor
} from "./compaction.js";
import { ControlPlaneError, describeError, parseInput } from "./errors.js";
import {
  formatAuditCsv,
  redactSecrets,
  sanitizeMetadata,
  sanitizeShellExcerpt
} from "./observability.js";
import { buildTurnPrompt, type TurnPrompt } from "./prompt.js";
import { selectRuleEviction } from "./rules.js";
import { RuntimeLease } from "./runtime-lease.js";
import { SqliteStore } from "./sqlite-store.js";
import { estimateTokens } from "./text.js";
import {
  WorkflowEngine,
  type ApprovalRequestOutcome,
  type DurableWorkflow,
  type DurableWorkflowOutcome
} from "./workflow.js";

/**
 * `captureShellExcerpts` is off by default: telemetry then stores only metadata about shell
 * commands, never their text.
 */
export interface DurableControlPlaneOptions {
  readonly databasePath: string;
  readonly providers: ProviderRegistry;
  readonly now?: () => Date;
  readonly compactor?: ConversationCompactor;
  readonly captureShellExcerpts?: boolean;
  readonly resolveWorkingDirectory?: (bot: BotProfile) => string;
}

export interface CorrelationInput {
  readonly conversationId: string;
  readonly turnId: string;
  readonly toolCallId?: string | undefined;
  readonly decisionId?: string | undefined;
}

export interface RecordActionInput {
  readonly eventKind: ActionRecordingEvent["eventKind"];
  readonly correlation: CorrelationInput;
  readonly metadata: ActionRecordingEvent["metadata"];
  readonly shellText?: string;
}

export interface CompactionResult {
  readonly session: SessionRecord;
  readonly compacted: boolean;
  readonly tokensBefore: number;
  readonly tokensAfter: number;
}

export interface MemorySnapshot {
  readonly account: readonly AccountMemoryFact[];
  readonly bots: readonly BotMemoryEntry[];
  readonly knowledge: readonly TeamKnowledgeProposal[];
}

interface CompactionPlan {
  readonly sessionId: string;
  readonly bot: BotProfile;
  readonly turnId: string;
  readonly trigger: "auto" | "manual";
  readonly keepTokens: number;
  readonly protectedMessageId?: string | undefined;
}

interface ActiveTurn {
  readonly id: string;
  readonly session: SessionRecord;
  readonly bot: BotProfile;
  readonly user: string;
  readonly events: AsyncEventQueue<DaemonSseEvent>;
  readonly controller: AbortController;
}

type ProviderOutcome =
  | {
      readonly ok: true;
      readonly text: string;
      readonly inputTokens: number;
      readonly outputTokens: number;
    }
  | { readonly ok: false; readonly message: string };

const CONTROL_PLANE_SCOPE = "control-plane";
const CHAT_TURN_STEP_INDEX = 0;
const MAX_COMPACTION_ATTEMPTS = 3;

const GEN_AI_PROVIDER_NAME: Readonly<Record<SubscriptionProvider, string>> = {
  codex: "openai",
  claude: "anthropic",
  antigravity: "gcp.gemini"
};

function newId(prefix: string): string {
  return `${prefix}_${randomUUID()}`;
}

function replayedEvaluation(approval: PendingApprovalRecord): PolicyEvaluationResult {
  switch (approval.status) {
    case "pending":
      return { verdict: "ask", reason: approval.reason };
    case "allow_once":
    case "always_allow":
      return { verdict: "allow", reason: `This tool call was already approved (${approval.status}).` };
    default:
      return { verdict: "deny", reason: `This tool call was already resolved: ${approval.status}.` };
  }
}

function sumTokens(messages: readonly MessageRecord[]): number {
  return messages.reduce((total, message) => total + message.estimatedTokens, 0);
}

function summaryTokens(summary: string | null): number {
  return summary === null ? 0 : estimateTokens(summary);
}

/**
 * Durable control plane: bots, sessions, stratified memory, approvals, checkpoints, and dual
 * observability over one SQLite file. `activeTokens` measures the compacted summary plus the
 * messages in the active window; memory is re-injected every turn and is not counted. Several
 * instances may share one file: step claims, token counts, and approvals are serialized by SQLite.
 *
 * - `sendMessage` throws on invalid requests before its first event. After `turn_started`, every
 *   failure is a final `error` event. Stopping iteration early cancels the provider. The prompt
 *   never exceeds the bot's `autoCompactAtTokens`: older messages are compacted first, then the
 *   middle of an oversized message is left out, which a `status` event reports.
 * - `executeDurableWorkflow` resumes when called again with the same `turnId` and steps, even from
 *   a new process over the same file, and skips every completed step. It rejects with a conflict
 *   if another live instance is running the step.
 * - `requestApproval` is idempotent per session, turn, bot, and tool call: a retry returns the
 *   existing record, and a retry with another payload is a conflict.
 * - `decideApproval` resolves once. `always_allow` stores an exact-match rule, and ask_first rules
 *   keep precedence over it.
 * - `resetSession` empties the context window and keeps the transcript and all memory levels.
 * - `patchBot` clears `modelHint` when the provider changes, unless the patch sets a new one.
 */
export class DurableControlPlane {
  private readonly store: SqliteStore;
  private readonly lease: RuntimeLease;
  private readonly providers: ProviderRegistry;
  private readonly now: () => Date;
  private readonly compactor: ConversationCompactor | undefined;
  private readonly captureShellExcerpts: boolean;
  private readonly resolveWorkingDirectory: ((bot: BotProfile) => string) | undefined;
  private readonly workflows: WorkflowEngine;
  private readonly busySessions = new Set<string>();
  private readonly activeTurns = new Map<string, ActiveTurn>();
  private readonly pendingWork = new Set<Promise<void>>();

  constructor(options: DurableControlPlaneOptions) {
    this.store = new SqliteStore(options.databasePath);
    this.lease = this.store.transaction(() => new RuntimeLease(options.databasePath));
    this.providers = options.providers;
    this.now = options.now ?? (() => new Date());
    this.compactor = options.compactor;
    this.captureShellExcerpts = options.captureShellExcerpts ?? false;
    this.resolveWorkingDirectory = options.resolveWorkingDirectory;
    this.workflows = new WorkflowEngine({
      store: this.store,
      lease: this.lease,
      nowIso: () => this.nowIso(),
      requestApproval: (request) => this.requestApproval(request),
      getApproval: (id) => this.getApproval(id),
      onFinished: (workflow, outcome) => this.auditWorkflow(workflow, outcome)
    });
    this.seedDefaultFleet();
    this.failInterruptedTurns();
  }

  async close(): Promise<void> {
    for (const turn of this.activeTurns.values()) {
      turn.controller.abort();
    }
    await Promise.all([...this.pendingWork, this.workflows.close()]);
    this.lease.release();
    this.store.close();
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private seedDefaultFleet(): void {
    this.store.transaction(() => {
      if (this.store.listBots().length > 0) {
        return;
      }
      for (const bot of DEFAULT_SPECIALIST_FLEET) {
        this.store.insertBot(bot);
      }
      this.auditControlPlane("bot_lifecycle", "Seeded the default specialist fleet.");
    });
  }

  private failInterruptedTurns(): void {
    this.store.transaction(() => {
      for (const checkpoint of this.store.listRunningCheckpointsAtStep(CHAT_TURN_STEP_INDEX)) {
        if (checkpoint.claimOwner !== undefined && this.lease.isAlive(checkpoint.claimOwner)) {
          continue;
        }
        this.store.saveCheckpoint({
          ...checkpoint,
          status: "failed",
          stateJson: JSON.stringify({ error: "interrupted by a restart" }),
          updatedAtIso: this.nowIso(),
          claimOwner: undefined
        });
        this.audit(
          "turn_lifecycle",
          { conversationId: checkpoint.sessionId, turnId: checkpoint.turnId },
          `Turn by bot '${checkpoint.botId}' was interrupted by a restart.`
        );
      }
    });
  }

  listBots(): readonly BotProfile[] {
    return this.store.listBots();
  }

  getBot(id: string): BotProfile {
    const bot = this.store.getBot(id);
    if (bot === undefined) {
      throw new ControlPlaneError("not_found", `Unknown bot: ${id}`);
    }
    return bot;
  }

  registerBot(input: unknown): BotProfile {
    const bot = parseInput(BotProfileSchema, input);
    return this.store.transaction(() => {
      if (this.store.getBot(bot.id) !== undefined) {
        throw new ControlPlaneError("conflict", `Bot already registered: ${bot.id}`);
      }
      this.store.insertBot(bot);
      this.auditControlPlane("bot_lifecycle", `Registered bot '${bot.id}' on ${bot.provider}.`);
      return bot;
    });
  }

  patchBot(id: string, input: BotPatch): BotProfile {
    const patch = parseInput(BotPatchSchema, input);
    return this.store.transaction(() => {
      const current = this.getBot(id);
      const provider = patch.provider ?? current.provider;
      const inheritedHint = provider === current.provider ? current.modelHint : undefined;
      const next = parseInput(BotProfileSchema, {
        ...current,
        provider,
        roleTitle: patch.roleTitle ?? current.roleTitle,
        modelHint: patch.modelHint === undefined ? inheritedHint : (patch.modelHint ?? undefined),
        appearance: { ...current.appearance, ...patch.appearance },
        compaction: { ...current.compaction, ...patch.compaction },
        proactivity: { ...current.proactivity, ...patch.proactivity }
      });
      this.store.updateBot(next);
      this.auditControlPlane(
        "bot_lifecycle",
        `Updated bot '${id}': ${Object.keys(patch).join(", ")}.`
      );
      return next;
    });
  }

  createSession(input: CreateSessionRequest): SessionRecord {
    const request = parseInput(CreateSessionRequestSchema, input);
    return this.store.transaction(() => {
      const bots = request.botIds.map((id) => this.getBot(id));
      const createdAtIso = this.nowIso();
      const session: SessionRecord = {
        id: newId("session"),
        botIds: request.botIds,
        isGroupChat: bots.length > 1,
        title:
          request.title ??
          bots
            .map((bot) => bot.name)
            .join(", ")
            .slice(0, 200),
        activeTokens: 0,
        compactionCount: 0,
        compactedSummary: null,
        createdAtIso,
        updatedAtIso: createdAtIso
      };
      this.store.insertSession(session);
      this.audit(
        "session_lifecycle",
        { conversationId: session.id, turnId: newId("op") },
        `Created ${session.isGroupChat ? "group" : "1:1"} session with ${session.botIds.join(", ")}.`
      );
      return session;
    });
  }

  listSessions(): readonly SessionRecord[] {
    return this.store.listSessions();
  }

  getSession(id: string): SessionDetail {
    return {
      session: this.requireSession(id),
      messages: [...this.store.listMessages(id)],
      activeMessageIds: this.store.listActiveMessages(id).map((message) => message.id)
    };
  }

  private requireSession(id: string): SessionRecord {
    const session = this.store.getSession(id);
    if (session === undefined) {
      throw new ControlPlaneError("not_found", `Unknown session: ${id}`);
    }
    return session;
  }

  private lockSession(id: string): void {
    if (this.busySessions.has(id)) {
      throw new ControlPlaneError("conflict", `Session ${id} is busy with another operation.`);
    }
    this.busySessions.add(id);
  }

  async compactSession(id: string): Promise<CompactionResult> {
    const session = this.requireSession(id);
    this.lockSession(id);
    try {
      const result = await this.compactWindow({
        sessionId: id,
        bot: this.respondingBot(session),
        turnId: newId("op"),
        trigger: "manual",
        keepTokens: 0
      });
      if (result === undefined) {
        throw new ControlPlaneError("conflict", `Session ${id} changed during compaction.`);
      }
      return result;
    } finally {
      this.busySessions.delete(id);
    }
  }

  resetSession(id: string): SessionRecord {
    return this.store.transaction(() => {
      const session = this.requireSession(id);
      if (this.busySessions.has(id)) {
        throw new ControlPlaneError("conflict", `Session ${id} is busy with another operation.`);
      }
      const next = this.store.resetContext(id, this.nowIso());
      this.audit(
        "session_lifecycle",
        { conversationId: id, turnId: newId("op") },
        `Reset the context window from ${session.activeTokens} tokens. Memories were kept.`
      );
      return next;
    });
  }

  private async compactWindow(plan: CompactionPlan): Promise<CompactionResult | undefined> {
    const session = this.requireSession(plan.sessionId);
    const tokensBefore = session.activeTokens;
    const { trimmed } = splitActiveWindow(
      this.store.listActiveMessages(session.id),
      plan.keepTokens,
      plan.protectedMessageId
    );
    if (trimmed.length === 0) {
      return { session, compacted: false, tokensBefore, tokensAfter: tokensBefore };
    }

    const { summary, source } = await summarizeConversation(
      {
        session,
        bot: plan.bot,
        messages: trimmed,
        previousSummary: session.compactedSummary,
        maxSummaryTokens: summaryBudget(
          sumTokens(trimmed) + summaryTokens(session.compactedSummary)
        )
      },
      this.compactor
    );
    return this.store.transaction(() => {
      const next = this.store.applyCompaction({
        base: session,
        trimmedIds: trimmed.map((message) => message.id),
        summary,
        summaryTokens: summaryTokens(summary),
        atIso: this.nowIso()
      });
      if (next === undefined) {
        return undefined;
      }
      this.audit(
        "context_compaction",
        { conversationId: session.id, turnId: plan.turnId },
        `Compacted ${trimmed.length} messages (${plan.trigger}, ${source} summary): ${tokensBefore} to ${next.activeTokens} tokens.`
      );
      return { session: next, compacted: true, tokensBefore, tokensAfter: next.activeTokens };
    });
  }

  getMemory(botId?: string): MemorySnapshot {
    const botIds =
      botId === undefined ? this.listBots().map((bot) => bot.id) : [this.getBot(botId).id];
    return {
      account: this.store.listAccountFacts(),
      bots: botIds.flatMap((id) => this.listBotMemory(id)),
      knowledge: this.store.listKnowledge()
    };
  }

  putAccountFact(key: string, input: PutAccountMemoryRequest): AccountMemoryFact {
    const { value } = parseInput(PutAccountMemoryRequestSchema, input);
    const fact: AccountMemoryFact = {
      key: parseInput(AccountMemoryKeySchema, key),
      value,
      updatedAtIso: this.nowIso()
    };
    return this.store.transaction(() => {
      this.store.upsertAccountFact(fact);
      this.auditControlPlane("memory_change", `Saved account fact '${fact.key}'.`);
      return fact;
    });
  }

  addBotMemory(botId: string, input: CreateBotMemoryRequest): BotMemoryEntry {
    const request = parseInput(CreateBotMemoryRequestSchema, input);
    const createdAtIso = this.nowIso();
    const entry: BotMemoryEntry = {
      id: newId("memory"),
      botId: this.getBot(botId).id,
      category: request.category,
      content: request.content,
      validFromIso: request.validFromIso ?? createdAtIso,
      validUntilIso: request.validUntilIso,
      createdAtIso
    };
    if (entry.validUntilIso !== undefined && entry.validUntilIso <= entry.validFromIso) {
      throw new ControlPlaneError("invalid", "validUntilIso must be later than validFromIso.");
    }
    return this.store.transaction(() => {
      this.store.insertBotMemory(entry);
      this.auditControlPlane("memory_change", `Added ${entry.category} memory to bot '${botId}'.`);
      return entry;
    });
  }

  listBotMemory(botId: string, at: Date = this.now()): readonly BotMemoryEntry[] {
    return this.store.listBotMemoryValidAt(this.getBot(botId).id, at.toISOString());
  }

  listKnowledge(): readonly TeamKnowledgeProposal[] {
    return this.store.listKnowledge();
  }

  proposeKnowledge(input: CreateKnowledgeProposalRequest): TeamKnowledgeProposal {
    const request = parseInput(CreateKnowledgeProposalRequestSchema, input);
    const proposal: TeamKnowledgeProposal = {
      ...request,
      id: newId("knowledge"),
      botId: this.getBot(request.botId).id,
      status: "pending_review",
      createdAtIso: this.nowIso()
    };
    return this.store.transaction(() => {
      this.store.insertKnowledge(proposal);
      this.auditControlPlane("memory_change", `Knowledge '${proposal.id}' awaits review.`);
      return proposal;
    });
  }

  reviewKnowledge(id: string, input: ReviewKnowledgeRequest): TeamKnowledgeProposal {
    const { status } = parseInput(ReviewKnowledgeRequestSchema, input);
    return this.store.transaction(() => {
      const proposal = this.store.getKnowledge(id);
      if (proposal === undefined) {
        throw new ControlPlaneError("not_found", `Unknown knowledge proposal: ${id}`);
      }
      const reviewedAtIso = this.nowIso();
      if (!this.store.reviewKnowledge(id, status, reviewedAtIso)) {
        throw new ControlPlaneError("conflict", `Knowledge '${id}' is already ${proposal.status}.`);
      }
      this.auditControlPlane("memory_change", `Knowledge '${id}' was ${status}.`);
      return { ...proposal, status, reviewedAtIso };
    });
  }

  listApprovalRules(): readonly ApprovalRule[] {
    return this.store.listRules();
  }

  addApprovalRule(input: CreateApprovalRuleRequest): ApprovalRule {
    const request = parseInput(CreateApprovalRuleRequestSchema, input);
    const rule = parseInput(ApprovalRuleSchema, { ...request, id: request.id ?? newId("rule") });
    return this.store.transaction(() => {
      this.insertRule(rule);
      return rule;
    });
  }

  private insertRule(rule: ApprovalRule): void {
    const evicted = selectRuleEviction(this.store.listRules(), rule);
    if (evicted !== undefined) {
      this.store.deleteRule(evicted.id);
    }
    this.store.insertRule(rule);
    const eviction = evicted === undefined ? "" : ` Evicted '${evicted.id}' at the rule cap.`;
    this.auditControlPlane(
      "rule_change",
      `Added ${rule.kind} rule '${rule.id}' for '${rule.actionPattern}'.${eviction}`
    );
  }

  evaluateToolCall(
    botId: string,
    action: Omit<ToolActionDescriptor, "proactivityEnabled">
  ): PolicyEvaluationResult {
    return evaluateApprovalRules(this.store.listRules(), {
      ...action,
      proactivityEnabled: this.getBot(botId).proactivity.enabled
    });
  }

  requestApproval(input: CreateApprovalRequest): ApprovalRequestOutcome {
    const request = parseInput(CreateApprovalRequestSchema, input);
    const session = this.requireSession(request.sessionId);
    if (!session.botIds.includes(request.botId)) {
      throw new ControlPlaneError("invalid", `Bot '${request.botId}' is not in this session.`);
    }
    const originatingUser = this.resolveOriginatingUser(request);
    const hasBackgroundExpiry = request.isBackgroundRoutine || request.isProactiveBackground;
    const parameters = canonicalJson(request.parameters);
    this.expireStaleApprovals();

    const outcome = this.store.transaction((): ApprovalRequestOutcome => {
      const existing = this.store.findApprovalByToolCall(request);
      if (existing !== undefined) {
        const isSameRequest =
          existing.actionKey === request.actionKey &&
          canonicalJson(existing.parameters) === parameters &&
          existing.readOnlyHint === request.readOnlyHint &&
          existing.isBackgroundRoutine === request.isBackgroundRoutine &&
          existing.isProactiveBackground === request.isProactiveBackground &&
          (request.originatingUser ?? existing.originatingUser) === existing.originatingUser;
        if (!isSameRequest) {
          throw new ControlPlaneError(
            "conflict",
            `Tool call '${request.toolCallId}' already requested approval for another payload.`
          );
        }
      }
      const evaluation = this.evaluateToolCall(request.botId, request);
      if (existing !== undefined && evaluation.verdict !== "deny") {
        return { ...replayedEvaluation(existing), approval: existing, isReplay: true };
      }
      const now = this.now();
      const approval: PendingApprovalRecord | undefined =
        evaluation.verdict === "ask"
          ? {
              id: newId("approval"),
              decisionId: newId("decision"),
              sessionId: session.id,
              turnId: request.turnId,
              toolCallId: request.toolCallId,
              botId: request.botId,
              actionKey: request.actionKey,
              parameters: request.parameters,
              readOnlyHint: request.readOnlyHint,
              isGroupChat: session.isGroupChat,
              originatingUser,
              isBackgroundRoutine: request.isBackgroundRoutine,
              isProactiveBackground: request.isProactiveBackground,
              ...(hasBackgroundExpiry
                ? {
                    expiresAtIso: new Date(
                      now.getTime() + BACKGROUND_APPROVAL_TTL_MS
                    ).toISOString()
                  }
                : {}),
              status: "pending",
              reason: evaluation.reason,
              createdAtIso: now.toISOString()
            }
          : undefined;
      if (approval !== undefined) {
        this.store.insertApproval(approval);
      }
      const correlation: CorrelationInput = {
        conversationId: session.id,
        turnId: request.turnId,
        toolCallId: request.toolCallId,
        decisionId: approval?.decisionId ?? newId("decision")
      };
      this.audit(
        request.isProactiveBackground ? "proactive_check" : "tool_call",
        correlation,
        `Bot '${request.botId}' requested '${request.actionKey}' (${evaluation.verdict}). ${evaluation.reason}`
      );
      this.recordGuardrail(correlation, request.botId, request.actionKey, evaluation.verdict);
      return approval === undefined ? evaluation : { ...evaluation, approval };
    });

    if (outcome.approval !== undefined && outcome.isReplay !== true) {
      this.activeTurns.get(request.turnId)?.events.push({
        type: "approval_required",
        turnId: request.turnId,
        approval: outcome.approval
      });
    }
    return outcome;
  }

  private resolveOriginatingUser(
    request: Pick<CreateApprovalRequest, "turnId" | "sessionId" | "originatingUser">
  ): string {
    const turn = this.activeTurns.get(request.turnId);
    if (turn === undefined) {
      return request.originatingUser ?? DEFAULT_OWNER_USER;
    }
    const isMismatch =
      turn.session.id !== request.sessionId ||
      (request.originatingUser !== undefined && request.originatingUser !== turn.user);
    if (isMismatch) {
      throw new ControlPlaneError(
        "invalid",
        `Turn ${request.turnId} belongs to another session or user.`
      );
    }
    return turn.user;
  }

  private expireStaleApprovals(): void {
    this.store.transaction(() => {
      for (const approval of this.store.expireApprovals(this.nowIso())) {
        this.audit(
          "approval_decision",
          this.approvalCorrelation(approval),
          `Background approval for '${approval.actionKey}' expired after 30 minutes.`
        );
      }
    });
  }

  private approvalCorrelation(approval: PendingApprovalRecord): CorrelationInput {
    return {
      conversationId: approval.sessionId,
      turnId: approval.turnId,
      toolCallId: approval.toolCallId,
      decisionId: approval.decisionId
    };
  }

  listApprovals(status?: PendingApprovalStatus): readonly PendingApprovalRecord[] {
    this.expireStaleApprovals();
    return this.store.listApprovals(status);
  }

  getApproval(id: string): PendingApprovalRecord {
    this.expireStaleApprovals();
    const approval = this.store.getApproval(id);
    if (approval === undefined) {
      throw new ControlPlaneError("not_found", `Unknown approval: ${id}`);
    }
    return approval;
  }

  decideApproval(
    id: string,
    action: ApprovalUserAction,
    actingUser: string
  ): PendingApprovalRecord {
    this.expireStaleApprovals();
    return this.store.transaction(() => {
      const approval = this.getApproval(id);
      const isAllowed = isApprovalActionAllowed(action, {
        isGroupChat: approval.isGroupChat,
        isOriginatingUser: approval.originatingUser === actingUser
      });
      if (!isAllowed) {
        throw new ControlPlaneError(
          "forbidden",
          action === "always_allow"
            ? "Group chats cannot grant permanent access."
            : "Only the user who started this turn can decide its approvals in a group chat."
        );
      }
      const resolvedAtIso = this.nowIso();
      if (!this.store.resolvePendingApproval(id, action, resolvedAtIso)) {
        throw new ControlPlaneError("conflict", `Approval is already resolved: ${approval.status}.`);
      }
      if (action === "always_allow") {
        this.rememberAllowedAction(approval.actionKey);
      }
      const correlation = this.approvalCorrelation(approval);
      this.audit(
        "approval_decision",
        correlation,
        `User '${actingUser}' chose ${action} for '${approval.actionKey}'.`
      );
      this.recordGuardrail(correlation, approval.botId, approval.actionKey, action);
      return { ...approval, status: action, resolvedAtIso };
    });
  }

  private rememberAllowedAction(actionKey: string): void {
    const isKnown = this.store
      .listRules()
      .some(
        (rule) =>
          rule.kind === "allow_automatically" &&
          rule.boundSkillHash === undefined &&
          rule.actionPattern.toLowerCase() === actionKey.toLowerCase()
      );
    if (!isKnown) {
      this.insertRule({
        id: newId("rule"),
        kind: "allow_automatically",
        actionPattern: actionKey,
        lockedByOwner: false
      });
    }
  }

  executeDurableWorkflow(workflow: DurableWorkflow): Promise<DurableWorkflowOutcome> {
    if (!this.requireSession(workflow.sessionId).botIds.includes(workflow.botId)) {
      throw new ControlPlaneError("invalid", `Bot '${workflow.botId}' is not in this session.`);
    }
    return this.workflows.execute(workflow);
  }

  listCheckpoints(turnId: string): readonly CheckpointRecord[] {
    return this.store.listCheckpoints(turnId);
  }

  private auditWorkflow(workflow: DurableWorkflow, outcome: DurableWorkflowOutcome): void {
    this.audit(
      "turn_lifecycle",
      { conversationId: workflow.sessionId, turnId: workflow.turnId },
      `Workflow of ${workflow.steps.length} steps by bot '${workflow.botId}' is ${outcome.status}.`
    );
  }

  private audit(
    eventType: AuditLogRecord["eventType"],
    correlation: CorrelationInput,
    summary: string
  ): void {
    this.store.appendAudit(
      AuditLogRecordSchema.parse({
        id: newId("audit"),
        timestampIso: this.nowIso(),
        eventType,
        correlation,
        summary: redactSecrets(summary)
      })
    );
  }

  private auditControlPlane(eventType: AuditLogRecord["eventType"], summary: string): void {
    this.audit(eventType, { conversationId: CONTROL_PLANE_SCOPE, turnId: newId("op") }, summary);
  }

  listAudit(): readonly AuditLogRecord[] {
    return this.store.listAudit();
  }

  exportAuditCsv(): string {
    return formatAuditCsv(this.listAudit());
  }

  recordAction(input: RecordActionInput): ActionRecordingEvent {
    const event = parseInput(ActionRecordingEventSchema, {
      id: newId("action"),
      timestampIso: this.nowIso(),
      surface: "requena_bots",
      eventKind: input.eventKind,
      correlation: input.correlation,
      metadata: sanitizeMetadata({
        ...input.metadata,
        ...(input.shellText === undefined
          ? {}
          : { "requena.shell.bytes": Buffer.byteLength(input.shellText, "utf8") })
      }),
      ...(input.shellText !== undefined && this.captureShellExcerpts
        ? { sanitizedShellExcerpt: sanitizeShellExcerpt(input.shellText) }
        : {})
    });
    this.store.appendActionRecording(event);
    return event;
  }

  listActionRecordings(): readonly ActionRecordingEvent[] {
    return this.store.listActionRecordings();
  }

  private recordGuardrail(
    correlation: CorrelationInput,
    botId: string,
    actionKey: string,
    outcome: string
  ): void {
    this.recordAction({
      eventKind: "guardrail",
      correlation,
      metadata: {
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.agent.id": botId,
        "gen_ai.tool.name": actionKey,
        "requena.guardrail.outcome": outcome
      }
    });
  }

  private respondingBot(session: SessionRecord, requestedId?: string): BotProfile {
    const botId = requestedId ?? session.botIds[0];
    if (botId === undefined || !session.botIds.includes(botId)) {
      throw new ControlPlaneError("invalid", `Bot '${botId ?? ""}' is not in this session.`);
    }
    return this.getBot(botId);
  }

  async *sendMessage(
    sessionId: string,
    input: SendMessageRequest
  ): AsyncGenerator<DaemonSseEvent, void, undefined> {
    const request = parseInput(SendMessageRequestSchema, input);
    const session = this.requireSession(sessionId);
    const turn: ActiveTurn = {
      id: newId("turn"),
      session,
      bot: this.respondingBot(session, request.botId),
      user: request.user ?? DEFAULT_OWNER_USER,
      events: new AsyncEventQueue(),
      controller: new AbortController()
    };
    this.lockSession(sessionId);
    this.activeTurns.set(turn.id, turn);

    const work = this.runTurn(turn, request.content).finally(() => {
      this.activeTurns.delete(turn.id);
      this.busySessions.delete(sessionId);
      this.pendingWork.delete(work);
      turn.events.end();
    });
    this.pendingWork.add(work);
    try {
      yield* turn.events;
    } finally {
      turn.controller.abort();
      await work;
    }
  }

  private async runTurn(turn: ActiveTurn, content: string): Promise<void> {
    const startedAt = this.now().getTime();
    try {
      const userMessage = this.createMessage(turn, "user", content);
      const { activeTokens } = this.appendMessage(userMessage, () => {
        this.saveTurnCheckpoint(turn, "running", { user: turn.user });
        this.auditTurn(turn, `User '${turn.user}' messaged bot '${turn.bot.id}'.`);
      });
      turn.events.push({
        type: "turn_started",
        sessionId: turn.session.id,
        turnId: turn.id,
        botId: turn.bot.id,
        userMessage,
        activeTokens
      });

      const prompt = await this.preparePrompt(turn, userMessage.id);
      const outcome = await this.streamProvider(turn, prompt);
      this.recordDelegation(turn, outcome, this.now().getTime() - startedAt);
      if (!outcome.ok) {
        await this.compactIfNeeded(turn);
        const isAborted = turn.controller.signal.aborted;
        this.failTurn(turn, isAborted ? "aborted" : "provider_error", outcome.message);
        return;
      }

      const reply = this.createMessage(turn, "assistant", outcome.text);
      this.appendMessage(reply, () => {
        this.saveTurnCheckpoint(turn, "completed", { messageId: reply.id });
        this.auditTurn(turn, `Bot '${turn.bot.id}' replied through ${turn.bot.provider}.`);
      });
      const session = await this.compactIfNeeded(turn);
      turn.events.push({
        type: "turn_completed",
        sessionId: session.id,
        turnId: turn.id,
        message: reply,
        activeTokens: session.activeTokens,
        providerInputTokens: outcome.inputTokens,
        providerOutputTokens: outcome.outputTokens
      });
    } catch (error) {
      this.failTurn(turn, "internal_error", describeError(error));
    }
  }

  private failTurn(
    turn: ActiveTurn,
    code: Extract<DaemonSseEvent, { type: "error" }>["code"],
    rawMessage: string
  ): void {
    const message = redactSecrets(rawMessage);
    turn.events.push({ type: "error", turnId: turn.id, code, message });
    this.store.transaction(() => {
      this.saveTurnCheckpoint(turn, "failed", { error: message });
      this.auditTurn(turn, `Turn by bot '${turn.bot.id}' failed (${code}).`);
    });
  }

  private createMessage(
    turn: ActiveTurn,
    role: "user" | "assistant",
    content: string
  ): MessageRecord {
    return {
      id: newId("message"),
      sessionId: turn.session.id,
      turnId: turn.id,
      role,
      ...(role === "assistant" ? { authorBotId: turn.bot.id } : {}),
      content,
      estimatedTokens: estimateTokens(content),
      createdAtIso: this.nowIso()
    };
  }

  private appendMessage(message: MessageRecord, alsoPersist: () => void): SessionRecord {
    return this.store.transaction(() => {
      const session = this.store.appendMessage(message);
      alsoPersist();
      return session;
    });
  }

  private async compactForTurn(
    turn: ActiveTurn,
    keepTokens: number,
    protectedMessageId?: string
  ): Promise<CompactionResult | undefined> {
    const result = await this.compactWindow({
      sessionId: turn.session.id,
      bot: turn.bot,
      turnId: turn.id,
      trigger: "auto",
      keepTokens,
      protectedMessageId
    });
    if (result?.compacted === true) {
      turn.events.push({
        type: "compaction_triggered",
        sessionId: turn.session.id,
        turnId: turn.id,
        tokensBefore: result.tokensBefore,
        tokensAfter: result.tokensAfter,
        compactionCount: result.session.compactionCount
      });
    }
    return result;
  }

  private async compactIfNeeded(
    turn: ActiveTurn,
    protectedMessageId?: string
  ): Promise<SessionRecord> {
    const limit = turn.bot.compaction.autoCompactAtTokens;
    for (let attempt = 0; attempt < MAX_COMPACTION_ATTEMPTS; attempt += 1) {
      if (this.requireSession(turn.session.id).activeTokens < limit) {
        break;
      }
      const result = await this.compactForTurn(
        turn,
        recentWindowTokens(turn.bot),
        protectedMessageId
      );
      if (result !== undefined) {
        break;
      }
    }
    return this.requireSession(turn.session.id);
  }

  private buildPrompt(turn: ActiveTurn, currentMessageId: string): TurnPrompt {
    const session = this.requireSession(turn.session.id);
    return buildTurnPrompt({
      bot: turn.bot,
      participants: session.botIds.map((id) => this.getBot(id)),
      accountFacts: this.store.listAccountFacts(),
      botMemory: this.listBotMemory(turn.bot.id),
      approvedKnowledge: this.store
        .listKnowledge()
        .filter((proposal) => proposal.status === "approved"),
      compactedSummary: session.compactedSummary,
      messages: this.store.listActiveMessages(session.id),
      currentMessageId,
      maxTokens: turn.bot.compaction.autoCompactAtTokens
    });
  }

  private async preparePrompt(turn: ActiveTurn, currentMessageId: string): Promise<string> {
    await this.compactIfNeeded(turn, currentMessageId);
    let prompt = this.buildPrompt(turn, currentMessageId);
    for (let attempt = 0; attempt < MAX_COMPACTION_ATTEMPTS; attempt += 1) {
      if (prompt.fits && prompt.omittedBytes === 0) {
        break;
      }
      const result = await this.compactForTurn(turn, 0, currentMessageId);
      prompt = this.buildPrompt(turn, currentMessageId);
      if (result !== undefined) {
        break;
      }
    }
    if (!prompt.fits) {
      throw new ControlPlaneError("conflict", "The conversation does not fit the context budget.");
    }
    if (prompt.omittedBytes > 0) {
      turn.events.push({
        type: "status",
        turnId: turn.id,
        message: `This message is too long for one turn: ${prompt.omittedBytes} bytes from its middle were not sent. The transcript keeps the full text.`
      });
    }
    return prompt.text;
  }

  private async streamProvider(turn: ActiveTurn, prompt: string): Promise<ProviderOutcome> {
    const workingDirectory = this.resolveWorkingDirectory?.(turn.bot);
    let text = "";
    try {
      const chunks = this.providers.get(turn.bot.provider).runTurn({
        bot: turn.bot,
        conversationId: asConversationId(turn.session.id),
        turnId: asTurnId(turn.id),
        prompt,
        signal: turn.controller.signal,
        ...(workingDirectory === undefined ? {} : { workingDirectory })
      });
      for await (const chunk of chunks) {
        switch (chunk.type) {
          case "text_delta":
            text += chunk.text;
            turn.events.push({ type: "text_delta", turnId: turn.id, text: chunk.text });
            break;
          case "status":
            turn.events.push({
              type: "status",
              turnId: turn.id,
              message: redactSecrets(chunk.message)
            });
            break;
          case "error":
            return { ok: false, message: chunk.message };
          case "completed":
            return text.trim().length === 0
              ? { ok: false, message: "The provider finished without any reply text." }
              : {
                  ok: true,
                  text,
                  inputTokens: chunk.estimatedInputTokens,
                  outputTokens: chunk.estimatedOutputTokens
                };
        }
      }
      return { ok: false, message: "The provider stream ended without completing." };
    } catch (error) {
      return { ok: false, message: describeError(error) };
    }
  }

  private recordDelegation(turn: ActiveTurn, outcome: ProviderOutcome, durationMs: number): void {
    this.recordAction({
      eventKind: "delegation",
      correlation: { conversationId: turn.session.id, turnId: turn.id },
      metadata: {
        "gen_ai.operation.name": "invoke_agent",
        "gen_ai.provider.name": GEN_AI_PROVIDER_NAME[turn.bot.provider],
        "gen_ai.agent.id": turn.bot.id,
        "gen_ai.conversation.id": turn.session.id,
        ...(turn.bot.modelHint === undefined
          ? {}
          : { "gen_ai.request.model": turn.bot.modelHint }),
        ...(outcome.ok
          ? {
              "gen_ai.usage.input_tokens": outcome.inputTokens,
              "gen_ai.usage.output_tokens": outcome.outputTokens
            }
          : {}),
        "requena.turn.outcome": outcome.ok ? "completed" : "failed",
        "requena.turn.duration_ms": durationMs
      }
    });
  }

  private saveTurnCheckpoint(
    turn: ActiveTurn,
    status: CheckpointRecord["status"],
    state: Readonly<Record<string, string>>
  ): void {
    this.store.saveCheckpoint({
      turnId: turn.id,
      sessionId: turn.session.id,
      botId: turn.bot.id,
      stepIndex: CHAT_TURN_STEP_INDEX,
      status,
      idempotencyKey: turn.id,
      stateJson: JSON.stringify(state),
      updatedAtIso: this.nowIso(),
      claimOwner: status === "running" ? this.lease.id : undefined
    });
  }

  private auditTurn(turn: ActiveTurn, summary: string): void {
    this.audit("turn_lifecycle", { conversationId: turn.session.id, turnId: turn.id }, summary);
  }
}
