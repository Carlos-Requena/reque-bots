import { EffortSchema } from "./subscription.js";
import { z } from "zod";
import {
  BotFallbackTargetSchema,
  BotProfileSchema,
  CONTEXT_COMPACTION_MAX_TOKENS,
  CONTEXT_COMPACTION_MIN_TOKENS,
  MAX_PROVIDER_FALLBACK_CHAIN,
  SubscriptionProviderSchema,
  type BotProfile
} from "./bot.js";
import {
  AttachmentInputSchema,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MessageAttachmentSchema
} from "./attachments.js";
import { ApprovalUserActionSchema, McpToolClassSchema } from "./governance.js";
import {
  asConversationId,
  asDecisionId,
  asToolCallId,
  asTurnId,
  type ConversationId,
  type DecisionId,
  type ToolCallId,
  type TurnId
} from "./ids.js";
import { RalseiAppearanceSchema } from "./ralsei.js";
import { IsoTimestampSchema } from "./time.js";
import { VoiceReplyRequestSchema } from "./voice.js";

export { IsoTimestampSchema } from "./time.js";

export const MIN_GROUP_CHAT_BOTS = 2;
export const MAX_GROUP_CHAT_BOTS = 6;
export const MAX_HANDOFF_DEPTH = 4;
export const BACKGROUND_APPROVAL_TTL_MS = 30 * 60 * 1000;
/** How long what a routine proposed waits for the owner in Today. */
export const ROUTINE_APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_SHELL_EXCERPT_BYTES = 8 * 1024;
export const MAX_MESSAGE_CHARS = 1_000_000;
export const DEFAULT_OWNER_USER = "owner";

export const IdSchema = z.string().trim().min(1).max(256);
export const UserSchema = z.string().trim().min(1).max(128);
export const MAX_MEMORY_CONTENT_CHARS = 4000;
export const MemoryContentSchema = z.string().trim().min(1).max(MAX_MEMORY_CONTENT_CHARS);
const ModelHintSchema = z
  .string()
  .trim()
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]*$/, "Model hints must be plain model identifiers.");
const BotIdsSchema = z
  .array(IdSchema)
  .min(1, "A session needs at least one bot.")
  .max(MAX_GROUP_CHAT_BOTS, `A group chat holds at most ${MAX_GROUP_CHAT_BOTS} bots.`)
  .refine((ids) => new Set(ids).size === ids.length, {
    message: "A session cannot contain the same bot twice."
  });

export const AccountMemoryKeySchema = z.string().trim().min(1).max(128);

/** What a session holds: a conversation with the owner, or the transcript of an automation. */
export const SessionKindSchema = z.enum(["chat", "routine", "proactivity", "page"]);
export type SessionKind = z.infer<typeof SessionKindSchema>;

/** The control plane always sends `sessionKind`. A record built elsewhere may leave it out. */
export const SessionRecordSchema = z
  .object({
    id: IdSchema,
    sessionKind: SessionKindSchema.optional(),
    botIds: BotIdsSchema,
    isGroupChat: z.boolean(),
    title: z.string().trim().min(1).max(200),
    activeTokens: z.number().int().nonnegative(),
    compactionCount: z.number().int().nonnegative(),
    compactedSummary: z.string().nullable(),
    createdAtIso: IsoTimestampSchema,
    updatedAtIso: IsoTimestampSchema
  })
  .strict();
export type SessionRecord = z.infer<typeof SessionRecordSchema>;

/** A `tool` message holds the scrubbed result of an action that a bot asked for in its reply. */
export const ToolActionKindSchema = z.enum([
  "mcp",
  "sandbox_exec",
  "page_update",
  "mermaid",
  "plan",
  "choice",
  "file_create",
  "ask_bot",
  "delegate_to_bot",
  "page_create",
  "web_watch",
  "routine_create",
  "routine_list",
  "routine_change",
  "memory_save",
  "watch_create",
  "web_fetch",
  "expense_add",
  "expense_query",
  "expense_change",
  "expense_goals",
  "expense_board",
  "expense_import"
]);
export type ToolActionKind = z.infer<typeof ToolActionKindSchema>;

export const MessageRecordSchema = z
  .object({
    id: IdSchema,
    sessionId: IdSchema,
    turnId: IdSchema,
    role: z.enum(["user", "assistant", "system", "handoff", "tool"]),
    authorBotId: IdSchema.optional(),
    content: z.string().min(1),
    estimatedTokens: z.number().int().nonnegative(),
    createdAtIso: IsoTimestampSchema,
    actionKind: ToolActionKindSchema.optional(),
    attachments: z.array(MessageAttachmentSchema).min(1).max(MAX_ATTACHMENTS_PER_MESSAGE).optional()
  })
  .strict();
export type MessageRecord = z.infer<typeof MessageRecordSchema>;

/** `messages` is the full transcript; `activeMessageIds` lists those still inside the context window. */
export const SessionDetailSchema = z
  .object({
    session: SessionRecordSchema,
    messages: z.array(MessageRecordSchema),
    activeMessageIds: z.array(IdSchema)
  })
  .strict();
export type SessionDetail = z.infer<typeof SessionDetailSchema>;

export const AccountMemoryFactSchema = z
  .object({
    key: AccountMemoryKeySchema,
    value: MemoryContentSchema,
    updatedAtIso: IsoTimestampSchema
  })
  .strict();
export type AccountMemoryFact = z.infer<typeof AccountMemoryFactSchema>;

export const BotMemoryCategorySchema = z.enum(["preference", "rule", "work_log"]);
export type BotMemoryCategory = z.infer<typeof BotMemoryCategorySchema>;

/** `daily` notes are distilled into `long_term` ones by the evening check-in. */
export const MemoryLayerSchema = z.enum(["daily", "long_term"]);
export type MemoryLayer = z.infer<typeof MemoryLayerSchema>;

/** The control plane always sends `layer`. A record built elsewhere may leave it out: `long_term`. */
export const BotMemoryEntrySchema = z
  .object({
    id: IdSchema,
    botId: IdSchema,
    category: BotMemoryCategorySchema,
    layer: MemoryLayerSchema.optional(),
    content: MemoryContentSchema,
    validFromIso: IsoTimestampSchema,
    validUntilIso: IsoTimestampSchema.optional(),
    createdAtIso: IsoTimestampSchema
  })
  .strict();
export type BotMemoryEntry = z.infer<typeof BotMemoryEntrySchema>;

export const TeamKnowledgeStatusSchema = z.enum(["pending_review", "approved", "rejected"]);
export type TeamKnowledgeStatus = z.infer<typeof TeamKnowledgeStatusSchema>;

export const TeamKnowledgeProposalSchema = z
  .object({
    id: IdSchema,
    botId: IdSchema,
    proposedBy: UserSchema,
    content: MemoryContentSchema,
    status: TeamKnowledgeStatusSchema,
    createdAtIso: IsoTimestampSchema,
    reviewedAtIso: IsoTimestampSchema.optional()
  })
  .strict();
export type TeamKnowledgeProposal = z.infer<typeof TeamKnowledgeProposalSchema>;

export const ApprovalActionKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(1000)
  .refine((value) => !value.includes("*"), {
    message: "A requested actionKey must name one concrete action, not a wildcard pattern."
  });

export const PendingApprovalStatusSchema = z.enum([
  "pending",
  "allow_once",
  "always_allow",
  "deny",
  "expired"
]);
export type PendingApprovalStatus = z.infer<typeof PendingApprovalStatusSchema>;

export const PendingApprovalRecordSchema = z
  .object({
    id: IdSchema,
    decisionId: IdSchema,
    sessionId: IdSchema,
    turnId: IdSchema,
    toolCallId: IdSchema,
    botId: IdSchema,
    actionKey: ApprovalActionKeySchema,
    parameters: z.record(z.unknown()),
    readOnlyHint: z.boolean(),
    isGroupChat: z.boolean(),
    originatingUser: UserSchema,
    isBackgroundRoutine: z.boolean(),
    isProactiveBackground: z.boolean().default(false),
    expiresAtIso: IsoTimestampSchema.optional(),
    status: PendingApprovalStatusSchema,
    reason: z.string().min(1),
    createdAtIso: IsoTimestampSchema,
    resolvedAtIso: IsoTimestampSchema.optional()
  })
  .strict();
export type PendingApprovalRecord = z.infer<typeof PendingApprovalRecordSchema>;

export const CheckpointStatusSchema = z.enum([
  "running",
  "waiting_approval",
  "needs_reconciliation",
  "completed",
  "failed"
]);
export type CheckpointStatus = z.infer<typeof CheckpointStatusSchema>;

/**
 * `actionDescriptor` is the canonical action the step is bound to, if it needs approval.
 * `claimOwner` is the runtime executing a `running` step.
 */
export const CheckpointRecordSchema = z
  .object({
    turnId: IdSchema,
    sessionId: IdSchema,
    botId: IdSchema,
    stepIndex: z.number().int().nonnegative(),
    status: CheckpointStatusSchema,
    idempotencyKey: IdSchema,
    stateJson: z.string(),
    updatedAtIso: IsoTimestampSchema,
    actionDescriptor: z.string().optional(),
    claimOwner: IdSchema.optional()
  })
  .strict();
export type CheckpointRecord = z.infer<typeof CheckpointRecordSchema>;

export interface AuditCorrelationRecord {
  conversationId: ConversationId;
  turnId: TurnId;
  toolCallId?: ToolCallId | undefined;
  decisionId?: DecisionId | undefined;
}

export const AuditCorrelationSchema: z.ZodType<
  AuditCorrelationRecord,
  z.ZodTypeDef,
  unknown
> = z
  .object({
    conversationId: IdSchema.transform(asConversationId),
    turnId: IdSchema.transform(asTurnId),
    toolCallId: IdSchema.transform(asToolCallId).optional(),
    decisionId: IdSchema.transform(asDecisionId).optional()
  })
  .strict();

export const AuditLogRecordSchema = z
  .object({
    id: IdSchema,
    timestampIso: IsoTimestampSchema,
    eventType: z.enum([
      "bot_lifecycle",
      "tool_call",
      "approval_decision",
      "proactive_check",
      "context_compaction",
      "session_lifecycle",
      "turn_lifecycle",
      "memory_change",
      "expense_change",
      "rule_change",
      "sandbox_lifecycle",
      "mcp_server_change",
      "vault_change",
      "vault_access",
      "inference_hook_change",
      "inference_hook_decision",
      "inference_hook_kill_switch_active",
      "inference_hooks_circuit_breaker_tripped",
      "bot_handoff",
      "skill_change",
      "routine_change",
      "routine_run",
      "automation_rate_limited",
      "proactivity_policy",
      "page_change",
      "web_watch",
      "provider_endpoint_change",
      "provider_fallback",
      "mcp_tools_discovered",
      "integration_installed",
      "device_pairing"
    ]),
    correlation: AuditCorrelationSchema,
    summary: z.string().min(1)
  })
  .strict();
export type AuditLogRecord = z.infer<typeof AuditLogRecordSchema>;

export const ActionRecordingKindSchema = z.enum([
  "shell_command",
  "browser_navigation",
  "guardrail",
  "delegation",
  "voice_call",
  "skill_activated",
  "mcp_tool_call",
  "vault_egress",
  "inference_hook",
  "code_routine_executed"
]);
export type ActionRecordingKind = z.infer<typeof ActionRecordingKindSchema>;

export const ActionRecordingEventSchema = z
  .object({
    id: IdSchema,
    timestampIso: IsoTimestampSchema,
    surface: z.literal("requena_bots"),
    eventKind: ActionRecordingKindSchema,
    correlation: AuditCorrelationSchema,
    metadata: z.record(z.union([z.string(), z.number(), z.boolean()])),
    sanitizedShellExcerpt: z.string().optional()
  })
  .strict();
export type ActionRecordingEvent = z.infer<typeof ActionRecordingEventSchema>;

const TURN_EVENT_SCHEMAS = [
  z
    .object({
      type: z.literal("turn_started"),
      sessionId: IdSchema,
      turnId: IdSchema,
      botId: IdSchema,
      userMessage: MessageRecordSchema,
      activeTokens: z.number().int().nonnegative()
    })
    .strict(),
  z.object({ type: z.literal("status"), turnId: IdSchema, message: z.string() }).strict(),
  z.object({ type: z.literal("text_delta"), turnId: IdSchema, text: z.string() }).strict(),
  z
    .object({
      type: z.literal("compaction_triggered"),
      sessionId: IdSchema,
      turnId: IdSchema,
      tokensBefore: z.number().int().nonnegative(),
      tokensAfter: z.number().int().nonnegative(),
      compactionCount: z.number().int().positive()
    })
    .strict(),
  z
    .object({
      type: z.literal("approval_required"),
      turnId: IdSchema,
      approval: PendingApprovalRecordSchema
    })
    .strict(),
  z
    .object({
      type: z.literal("turn_completed"),
      sessionId: IdSchema,
      turnId: IdSchema,
      message: MessageRecordSchema,
      activeTokens: z.number().int().nonnegative(),
      providerInputTokens: z.number().int().nonnegative(),
      providerOutputTokens: z.number().int().nonnegative()
    })
    .strict(),
  z
    .object({
      type: z.literal("error"),
      turnId: IdSchema,
      code: z.enum(["provider_error", "aborted", "internal_error", "policy_blocked"]),
      message: z.string()
    })
    .strict()
] as const;

/**
 * A bot of a group chat passed the conversation to another one. It follows the `turn_completed` of
 * `turnId`, and the turn of `toBotId` starts next in the same stream. `depth` counts the handoffs
 * since the last user message, from 1 to `MAX_HANDOFF_DEPTH`.
 */
export const BotHandoffEventSchema = z
  .object({
    type: z.literal("bot_handoff"),
    sessionId: IdSchema,
    turnId: IdSchema,
    fromBotId: IdSchema,
    toBotId: IdSchema,
    depth: z.number().int().min(1).max(MAX_HANDOFF_DEPTH)
  })
  .strict();
export type BotHandoffEvent = z.infer<typeof BotHandoffEventSchema>;

const ToolActionFields = {
  sessionId: IdSchema,
  turnId: IdSchema,
  toolCallId: IdSchema,
  kind: ToolActionKindSchema,
  serverId: z.string().min(1).max(128),
  toolName: z.string().min(1).max(128)
} as const;

/**
 * An action that a bot asked for in its reply has ended. `blocked` covers refusals and failures, and
 * `message` is the stored `tool` message, whose text is scrubbed and bounded. If the turn goes on,
 * the bot answers again with that message in view. Actions outside MCP use the server ids `sandbox`,
 * `pages`, `watches`, `routines`, `ui`, `files`, and `bots`, and `kind` tells them apart from a real
 * server of that name. A completed `ui`, `files`, `bots`, `page_create`, `routine_*`, `memory_save`,
 * `watch_create`, or `web_fetch` result holds the artifact of its kind as JSON after the first blank line of its message.
 */
export const ToolResultEventSchema = z
  .object({
    ...ToolActionFields,
    type: z.literal("tool_result"),
    status: z.enum(["completed", "blocked"]),
    toolClass: McpToolClassSchema.optional(),
    message: MessageRecordSchema
  })
  .strict();
export type ToolResultEvent = z.infer<typeof ToolResultEventSchema>;

/**
 * An action waits for the owner, and the turn ends without running it. Once the owner allows it, the
 * bot runs it by sending the same action again in a later turn of the same session.
 */
export const ToolApprovalRequiredEventSchema = z
  .object({
    ...ToolActionFields,
    type: z.literal("tool_approval_required"),
    toolClass: McpToolClassSchema,
    approval: PendingApprovalRecordSchema
  })
  .strict();
export type ToolApprovalRequiredEvent = z.infer<typeof ToolApprovalRequiredEventSchema>;
export type ToolBridgeEvent = ToolResultEvent | ToolApprovalRequiredEvent;

/** Every event of a message stream. */
export const ChatStreamEventSchema = z.discriminatedUnion("type", [
  ...TURN_EVENT_SCHEMAS,
  BotHandoffEventSchema,
  ToolResultEventSchema,
  ToolApprovalRequiredEventSchema
]);
export type ChatStreamEvent = z.infer<typeof ChatStreamEventSchema>;

/** The stream events that predate tool actions. */
export type DaemonStreamEvent = Exclude<ChatStreamEvent, ToolBridgeEvent>;

/**
 * `ChatStreamEventSchema`, typed for clients that do not know tool actions yet. A stream holds
 * `tool_result` and `tool_approval_required` only if its message set `acceptToolEvents`, and a client
 * that sets it must use `ChatStreamEventSchema`.
 */
export const DaemonStreamEventSchema = ChatStreamEventSchema as z.ZodType<
  ChatStreamEvent,
  z.ZodTypeDef,
  unknown
> as z.ZodType<DaemonStreamEvent, z.ZodTypeDef, unknown>;

/** The events of a single bot turn, which is all that a 1:1 chat streams. */
export type DaemonSseEvent = Exclude<DaemonStreamEvent, BotHandoffEvent>;

/**
 * `DaemonStreamEventSchema`, typed for clients that read 1:1 chats. It accepts `bot_handoff` too,
 * so a client that opens group chats must use `DaemonStreamEventSchema` and handle that event.
 */
export const DaemonSseEventSchema = DaemonStreamEventSchema as z.ZodType<
  DaemonStreamEvent,
  z.ZodTypeDef,
  unknown
> as z.ZodType<DaemonSseEvent, z.ZodTypeDef, unknown>;

/** `modelHint: null` clears the hint so the provider CLI falls back to its own default model. */
export const BotPatchSchema = z
  .object({
    appearance: RalseiAppearanceSchema.partial().optional(),
    provider: SubscriptionProviderSchema.optional(),
    providerEndpointId: IdSchema.nullable().optional(),
    modelHint: ModelHintSchema.nullable().optional(),
    fallbackChain: z.array(BotFallbackTargetSchema).max(MAX_PROVIDER_FALLBACK_CHAIN).optional(),
    roleTitle: z.string().trim().min(1).max(120).optional(),
    proactivity: z.object({ enabled: z.boolean() }).strict().optional(),
    compaction: z
      .object({
        autoCompactAtTokens: z
          .number()
          .int()
          .min(CONTEXT_COMPACTION_MIN_TOKENS)
          .max(CONTEXT_COMPACTION_MAX_TOKENS)
      })
      .strict()
      .optional()
  })
  .strict()
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
    message: "A bot patch must change at least one field."
  });
export type BotPatch = z.infer<typeof BotPatchSchema>;

export const CreateSessionRequestSchema = z
  .object({
    botIds: BotIdsSchema,
    isGroupChat: z.boolean().optional(),
    title: z.string().trim().min(1).max(200).optional()
  })
  .strict()
  .refine(
    (request) =>
      request.isGroupChat === undefined ||
      request.isGroupChat === request.botIds.length >= MIN_GROUP_CHAT_BOTS,
    { message: "Group chats need 2-6 bots and 1:1 chats need exactly one." }
  );
export type CreateSessionRequest = z.infer<typeof CreateSessionRequestSchema>;

/**
 * `acceptToolEvents: true` tells that the client handles `tool_result` and `tool_approval_required`.
 * Only then may the bots of this message act, and only then does its stream hold those events.
 * `voice` asks for a spoken `[EMOTION]` / `[JP]` / `[ES]` reply in that character's voice.
 * `content` may be blank only when the message carries `attachments`.
 */
export const SendMessageRequestSchema = z
  .object({
    content: z.string().max(MAX_MESSAGE_CHARS),
    botId: IdSchema.optional(),
    user: UserSchema.optional(),
    effort: EffortSchema.optional(),
    acceptToolEvents: z.boolean().optional(),
    voice: VoiceReplyRequestSchema.optional(),
    attachments: z.array(AttachmentInputSchema).max(MAX_ATTACHMENTS_PER_MESSAGE).optional()
  })
  .strict()
  .superRefine((request, context) => {
    if (request.content.trim().length === 0 && (request.attachments?.length ?? 0) === 0) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["content"],
        message: "Message content cannot be blank."
      });
    }
  });
export type SendMessageRequest = z.infer<typeof SendMessageRequestSchema>;

/**
 * Runs the action of a chat turn that stopped for an approval, then lets the bot finish the turn.
 * `action` decides a pending approval first; without it the approval must already allow the action.
 */
export const ResumeApprovalRequestSchema = z
  .object({
    action: ApprovalUserActionSchema.optional(),
    user: UserSchema.default(DEFAULT_OWNER_USER),
    effort: EffortSchema.optional()
  })
  .strict();
export type ResumeApprovalRequest = z.input<typeof ResumeApprovalRequestSchema>;

export const PutAccountMemoryRequestSchema = z.object({ value: MemoryContentSchema }).strict();
export type PutAccountMemoryRequest = z.infer<typeof PutAccountMemoryRequestSchema>;

export const CreateBotMemoryRequestSchema = z
  .object({
    category: BotMemoryCategorySchema,
    layer: MemoryLayerSchema.optional(),
    content: MemoryContentSchema,
    validFromIso: IsoTimestampSchema.optional(),
    validUntilIso: IsoTimestampSchema.optional()
  })
  .strict();
export type CreateBotMemoryRequest = z.infer<typeof CreateBotMemoryRequestSchema>;

/** `validUntilIso: null` makes the entry valid without an end. */
export const PatchBotMemoryRequestSchema = z
  .object({
    content: MemoryContentSchema,
    category: BotMemoryCategorySchema,
    layer: MemoryLayerSchema,
    validUntilIso: IsoTimestampSchema.nullable()
  })
  .partial()
  .strict()
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
    message: "A memory patch must change at least one field."
  });
export type PatchBotMemoryRequest = z.infer<typeof PatchBotMemoryRequestSchema>;

export const CreateKnowledgeProposalRequestSchema = z
  .object({ botId: IdSchema, proposedBy: UserSchema, content: MemoryContentSchema })
  .strict();
export type CreateKnowledgeProposalRequest = z.infer<typeof CreateKnowledgeProposalRequestSchema>;

export const ReviewKnowledgeRequestSchema = z
  .object({ status: z.enum(["approved", "rejected"]) })
  .strict();
export type ReviewKnowledgeRequest = z.infer<typeof ReviewKnowledgeRequestSchema>;

/**
 * `isBackgroundRoutine` covers owner-created routines and handoffs, which may ask for writes but expire.
 * `isProactiveBackground` marks self-initiated checks, which stay opt-in and read-only.
 */
export const CreateApprovalRequestSchema = z
  .object({
    sessionId: IdSchema,
    turnId: IdSchema,
    toolCallId: IdSchema,
    botId: IdSchema,
    actionKey: ApprovalActionKeySchema,
    parameters: z.record(z.unknown()).default({}),
    readOnlyHint: z.boolean().default(false),
    originatingUser: UserSchema.optional(),
    isBackgroundRoutine: z.boolean().default(false),
    isProactiveBackground: z.boolean().default(false)
  })
  .strict();
export type CreateApprovalRequest = z.input<typeof CreateApprovalRequestSchema>;

/** State of the loop that starts due routines. `lastTickAtIso` is null until the first tick. */
export const SchedulerStatusSchema = z
  .object({
    enabled: z.boolean(),
    intervalMs: z.number().int().nonnegative(),
    lastTickAtIso: IsoTimestampSchema.nullable(),
    totalTicks: z.number().int().nonnegative()
  })
  .strict();
export type SchedulerStatus = z.infer<typeof SchedulerStatusSchema>;

export const DecideApprovalRequestSchema = z
  .object({ action: ApprovalUserActionSchema, user: UserSchema.default(DEFAULT_OWNER_USER) })
  .strict();
export type DecideApprovalRequest = z.infer<typeof DecideApprovalRequestSchema>;

/**
 * The data that the owner wrote for a pending action: the arguments of an MCP call, or the whole new
 * routine. What it reaches never changes.
 */
export const EditApprovalRequestSchema = z.object({ data: z.record(z.unknown()) }).strict();
export type EditApprovalRequest = z.infer<typeof EditApprovalRequestSchema>;

export const EditApprovalBodySchema = EditApprovalRequestSchema.extend({
  user: UserSchema.default(DEFAULT_OWNER_USER)
}).strict();
export type EditApprovalBody = z.input<typeof EditApprovalBodySchema>;

export const CreateApprovalRuleRequestSchema = z
  .object({
    id: z.string().trim().min(1).max(128).optional(),
    kind: z.enum(["ask_first", "allow_automatically"]),
    actionPattern: z.string(),
    boundSkillHash: z.string().optional(),
    boundDestination: z.string().optional(),
    lockedByOwner: z.boolean().optional()
  })
  .strict();
export type CreateApprovalRuleRequest = z.infer<typeof CreateApprovalRuleRequestSchema>;

function defineSpecialist(profile: z.input<typeof BotProfileSchema>): BotProfile {
  return Object.freeze(BotProfileSchema.parse(profile));
}

export const DEFAULT_SPECIALIST_FLEET: readonly BotProfile[] = Object.freeze([
  defineSpecialist({
    id: "azusa",
    name: "Azusa",
    roleTitle: "Main assistant · coordination, daily triage & voice",
    provider: "claude",
    securityZoneId: "zone-azusa",
    appearance: {
      furVariant: "light",
      wearingHat: true,
      hatColor: "#b82534",
      scarfColor: "#a6323e",
      glassesColor: "#945036",
      robeColor: "#2c384b",
      heartColor: "#282932",
      accentGlowColor: "#fc859d"
    }
  }),
  defineSpecialist({
    id: "mihari",
    name: "Mihari",
    roleTitle: "Tech, data, expenses & automations",
    provider: "codex",
    securityZoneId: "zone-mihari",
    appearance: {
      furVariant: "light",
      wearingHat: true,
      hatColor: "#f2b8c6",
      scarfColor: "#eb7d8e",
      glassesColor: "#d9823b",
      robeColor: "#f6f7fb",
      heartColor: "#6b5450",
      accentGlowColor: "#c5a8e0"
    }
  }),
  defineSpecialist({
    id: "mio",
    name: "Mio",
    roleTitle: "Documents, research, study & writing",
    provider: "claude",
    securityZoneId: "zone-mio",
    appearance: {
      furVariant: "light",
      wearingHat: true,
      hatColor: "#5a2a14",
      scarfColor: "#7aa9d6",
      glassesColor: "#53566b",
      robeColor: "#2c384b",
      heartColor: "#21232b",
      accentGlowColor: "#88bdff"
    }
  })
]);
