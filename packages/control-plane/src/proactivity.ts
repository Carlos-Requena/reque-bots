import {
  ProactivityTickRequestSchema,
  RejectProactivityRequestSchema,
  SetProactivityRequestSchema,
  type InvokeMcpToolRequest,
  type McpInvocationOutcome,
  type ProactiveCall,
  type ProactivityState,
  type ProactivityTickRequest,
  type ProactivityTickResult,
  type RejectProactivityRequest,
  type SetProactivityRequest
} from "@requena-bots/shared";
import { controlPlaneCorrelation, newId, type GovernanceContext } from "./context.js";
import { ControlPlaneError, parseInput } from "./errors.js";
import type { NewNotification } from "./notifications.js";
import { describeMcpResult } from "./text.js";

type ParsedAction = ReturnType<
  typeof ProactivityTickRequestSchema.parse
>["candidateActions"][number];

export interface ProactivityRunnerDeps {
  readonly context: GovernanceContext;
  readonly listBotIds: () => readonly string[];
  readonly openSession: (botId: string) => string;
  readonly invoke: (
    serverId: string,
    request: InvokeMcpToolRequest
  ) => Promise<McpInvocationOutcome>;
  readonly notifyOnce: (notification: NewNotification) => void;
}

function describeFinding({ status, serverId, toolName, result = {} }: ProactiveCall): readonly string[] {
  const { content, structuredContent, isError } = result;
  const isEmpty =
    structuredContent === undefined && (!Array.isArray(content) || content.length === 0);
  const text = status !== "completed" || isEmpty || isError === true ? "" : describeMcpResult(result).trim();
  return text.length === 0 ? [] : [`${serverId}.${toolName}: ${text}`];
}

/**
 * Self-initiated checks, off until the owner opts a bot in. Whether a bot opted in is read from
 * SQLite before every call, never remembered. A bot that is off costs nothing: no tool call, no
 * provider call, and no session.
 *
 * Every candidate of an opted-in bot goes through the MCP gateway as `isProactiveBackground`, which
 * refuses anything but a `readOnlyHint` tool, even under a standing allow rule, and records every
 * outcome in both logs.
 *
 * What the calls of one bot found becomes one notification, unless the same one is still unread.
 *
 * A rejection is stored with its time, survives restarts, and is cleared only by `set` with
 * `enabled: true`.
 */
export class ProactivityRunner {
  constructor(private readonly deps: ProactivityRunnerDeps) {}

  get(botId: string): ProactivityState {
    const state = this.deps.context.store.getProactivity(botId);
    if (state === undefined) {
      throw new ControlPlaneError("not_found", `Unknown bot: ${botId}`);
    }
    return state;
  }

  set(botId: string, input: SetProactivityRequest): ProactivityState {
    const { enabled, reason } = parseInput(SetProactivityRequestSchema, input);
    const { store } = this.deps.context;
    return store.transaction(() => {
      const { rejectedAtIso } = this.get(botId);
      const next: ProactivityState = {
        botId,
        enabled,
        ...(enabled || rejectedAtIso === undefined ? {} : { rejectedAtIso })
      };
      store.setProactivity(next);
      this.audit(`The owner turned proactivity ${enabled ? "on" : "off"} for bot '${botId}'.`, reason);
      return next;
    });
  }

  reject(botId: string, input: RejectProactivityRequest): ProactivityState {
    const { reason } = parseInput(RejectProactivityRequestSchema, input);
    const { context } = this.deps;
    return context.store.transaction(() => {
      this.get(botId);
      const next = { botId, enabled: false, rejectedAtIso: context.now().toISOString() };
      context.store.setProactivity(next);
      this.audit(`The owner rejected proactivity for bot '${botId}'.`, reason);
      return next;
    });
  }

  async tick(input: ProactivityTickRequest): Promise<ProactivityTickResult> {
    const request = parseInput(ProactivityTickRequestSchema, input);
    const botIds =
      request.botId === undefined ? this.deps.listBotIds() : [this.get(request.botId).botId];
    const bots: ProactivityTickResult["bots"] = [];
    for (const botId of botIds) {
      if (!this.get(botId).enabled) {
        bots.push({ botId, status: "skipped", calls: [] });
        continue;
      }
      const calls: ProactiveCall[] = [];
      const turnId = newId("proactive");
      for (const action of request.candidateActions) {
        if (!this.get(botId).enabled) {
          break;
        }
        calls.push(await this.runAction(botId, turnId, action));
      }
      bots.push({ botId, status: "evaluated", calls });
      const findings = calls.flatMap(describeFinding);
      if (findings.length > 0) {
        this.deps.notifyOnce({
          kind: "proactive",
          title: "Proactive check",
          body: findings.join("\n"),
          botId,
          sessionId: this.deps.openSession(botId)
        });
      }
    }
    return { tickedAtIso: request.now ?? this.deps.context.now().toISOString(), bots };
  }

  private async runAction(
    botId: string,
    turnId: string,
    { serverId, ...action }: ParsedAction
  ): Promise<ProactiveCall> {
    const toolCallId = newId("call");
    const identity = { toolCallId, serverId, toolName: action.toolName };
    try {
      const outcome = await this.deps.invoke(serverId, {
        ...action,
        sessionId: this.deps.openSession(botId),
        turnId,
        toolCallId,
        botId,
        isProactiveBackground: true
      });
      return outcome.status === "completed"
        ? {
            ...identity,
            status: "completed",
            toolClass: outcome.toolClass,
            result: outcome.result
          }
        : {
            ...identity,
            status: "approval_required",
            toolClass: outcome.toolClass,
            approvalId: outcome.approval.id
          };
    } catch (error) {
      if (!(error instanceof ControlPlaneError)) {
        throw error;
      }
      return error.code === "upstream_failed"
        ? { ...identity, status: "failed", reason: "The MCP server could not complete this call." }
        : { ...identity, status: "blocked", reason: error.message };
    }
  }

  private audit(summary: string, reason: string | undefined): void {
    this.deps.context.audit(
      "proactivity_policy",
      controlPlaneCorrelation(),
      reason === undefined ? summary : `${summary} Reason: ${reason}`
    );
  }
}
