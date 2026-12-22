import { z } from "zod";
import type { ConversationId, DecisionId, ToolCallId, TurnId } from "./ids.js";

export const McpToolClassSchema = z.enum(["read", "write", "destructive"]);
export type McpToolClass = z.infer<typeof McpToolClassSchema>;

export const MAX_RULES_PER_KIND = 20;
export const MAX_RULE_PATTERN_CHARS = 1000;

export const ActionPatternSchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_RULE_PATTERN_CHARS)
  .refine(
    (value) => {
      const firstStar = value.indexOf("*");
      return firstStar === -1 || firstStar === value.length - 1;
    },
    {
      message:
        "Action patterns support exact matches or a single trailing '*' wildcard only (e.g. 'mail.*' or '*')."
    }
  );

export const AskFirstRuleSchema = z
  .object({
    id: z.string().trim().min(1).max(128),
    kind: z.literal("ask_first"),
    actionPattern: ActionPatternSchema,
    lockedByOwner: z.boolean().default(false)
  })
  .strict();

/**
 * Canonical target of an MCP tool call: `https://<host><path>#<method>` (with optional
 * `#secret=<vaultSecretId>` when credentialed), or `stdio:` followed by the SHA-256 of the JSON
 * array that holds the command and its arguments.
 */
export const McpDestinationSchema = z
  .string()
  .max(4096)
  .regex(
    /^(?:https?:\/\/[^\s#]+#[A-Z]+(?:#secret=[A-Za-z0-9._~%-]+)?|stdio:[0-9a-f]{64})$/,
    "A destination looks like https://host/path#POST, https://host/path#POST#secret=<id>, or stdio:<sha256>."
  );

/**
 * `boundDestination` limits the rule to MCP calls that reach this exact target. A rule without it
 * never covers an MCP call, and a rule with it covers nothing else.
 */
export const AllowAutomaticallyRuleSchema = z
  .object({
    id: z.string().trim().min(1).max(128),
    kind: z.literal("allow_automatically"),
    actionPattern: ActionPatternSchema,
    boundSkillHash: z.string().trim().min(1).max(256).optional(),
    boundDestination: McpDestinationSchema.optional(),
    lockedByOwner: z.boolean().default(false)
  })
  .strict();

export const ApprovalRuleSchema = z.discriminatedUnion("kind", [
  AskFirstRuleSchema,
  AllowAutomaticallyRuleSchema
]);

export type ApprovalRuleKind = ApprovalRule["kind"];
export type AskFirstRule = z.infer<typeof AskFirstRuleSchema>;
export type AllowAutomaticallyRule = z.infer<typeof AllowAutomaticallyRuleSchema>;
export type ApprovalRule = z.infer<typeof ApprovalRuleSchema>;

export const ApprovalUserActionSchema = z.enum(["allow_once", "always_allow", "deny"]);
export type ApprovalUserAction = z.infer<typeof ApprovalUserActionSchema>;

/**
 * `destination` is the canonical target the MCP gateway resolved from its own registry, and
 * `skillHash` is the digest it derived from the skill content. Never pass either from a client.
 */
export interface ToolActionDescriptor {
  readonly actionKey: string;
  readonly readOnlyHint: boolean;
  readonly isProactiveBackground: boolean;
  readonly proactivityEnabled?: boolean;
  readonly skillHash?: string;
  readonly destination?: string;
}

export type PolicyEvaluationResult =
  | { readonly verdict: "allow"; readonly reason: string }
  | { readonly verdict: "ask"; readonly reason: string }
  | { readonly verdict: "deny"; readonly reason: string };

const PER_ACTION_APPROVALS: readonly {
  readonly covers: RegExp;
  readonly isTargetedBy: RegExp;
  readonly reason: string;
}[] = [
  {
    covers: /^sandbox\./,
    isTargetedBy: /^sandbox[.*]/,
    reason: "Sandbox commands require explicit per-action approval (allow_once only)."
  },
  {
    covers: /^page\.update_action$/,
    isTargetedBy: /^page\.update_action\*?$/,
    reason: "Page buttons require explicit per-action approval (allow_once only)."
  },
  {
    covers: /^(?:web|watch)\./,
    isTargetedBy: /^(?:web|watch)[.*]/,
    reason: "Links that the owner did not write require explicit per-action approval (allow_once only)."
  },
  {
    covers: /^routine\./,
    isTargetedBy: /^routine[.*]/,
    reason: "Routine changes require explicit per-action approval (allow_once only)."
  },
  {
    covers: /^expense\./,
    isTargetedBy: /^expense[.*]/,
    reason: "Deleting an expense requires explicit per-action approval (allow_once only)."
  }
];

/**
 * Why an action needs the owner every single time, or undefined if a standing grant may cover it.
 * No rule ever allows such an action, not even `*`, and nobody can choose `always_allow` for it.
 */
export function describePerActionApproval(actionKey: string): string | undefined {
  const key = actionKey.trim().toLowerCase();
  return PER_ACTION_APPROVALS.find(({ covers }) => covers.test(key))?.reason;
}

/** Why an allow rule for `actionPattern` is refused: it targets actions that no rule can allow. */
export function describeRefusedAllowPattern(actionPattern: string): string | undefined {
  const pattern = actionPattern.trim().toLowerCase();
  return PER_ACTION_APPROVALS.find(({ isTargetedBy }) => isTargetedBy.test(pattern))?.reason;
}

function matchesActionPattern(pattern: string, actionKey: string): boolean {
  const normalizedPattern = pattern.trim().toLowerCase();
  const normalizedAction = actionKey.trim().toLowerCase();

  if (normalizedPattern === "*") {
    return normalizedAction.length > 0;
  }

  return normalizedPattern.endsWith("*")
    ? normalizedAction.startsWith(normalizedPattern.slice(0, -1))
    : normalizedAction === normalizedPattern;
}

function isMcpScopedRuleOrAction(
  rule: AllowAutomaticallyRule,
  action: ToolActionDescriptor
): boolean {
  return (
    action.actionKey.trim().toLowerCase().startsWith("mcp.") ||
    rule.actionPattern.trim().toLowerCase().startsWith("mcp.") ||
    rule.boundDestination !== undefined
  );
}

function matchesRule(rule: ApprovalRule, action: ToolActionDescriptor): boolean {
  if (!matchesActionPattern(rule.actionPattern, action.actionKey)) {
    return false;
  }

  if (rule.kind === "ask_first") {
    return true;
  }

  if (isMcpScopedRuleOrAction(rule, action)) {
    return (
      typeof rule.boundSkillHash === "string" &&
      rule.boundSkillHash.length > 0 &&
      typeof rule.boundDestination === "string" &&
      rule.boundDestination.length > 0 &&
      rule.boundSkillHash === action.skillHash &&
      rule.boundDestination === action.destination
    );
  }

  return rule.boundSkillHash === action.skillHash && rule.boundDestination === action.destination;
}

/**
 * Evaluates deterministic governance rules before executing a tool call.
 * Enforces opt-in read-only proactivity limits and Grok Bot's Ask-First precedence. A standing
 * allow rule applies only if its skill hash and destination bindings equal those of the action, and
 * never to a sandbox command, a page button, or a new routine.
 */
export function evaluateApprovalRules(
  rules: readonly ApprovalRule[],
  action: ToolActionDescriptor
): PolicyEvaluationResult {
  const normalizedAction = action.actionKey.trim();
  if (normalizedAction.length === 0) {
    return {
      verdict: "deny",
      reason: "Tool actionKey cannot be empty."
    };
  }

  if (action.isProactiveBackground) {
    if (action.proactivityEnabled !== true) {
      return {
        verdict: "deny",
        reason: "Proactive background actions require explicit opt-in on the bot."
      };
    }
    if (!action.readOnlyHint) {
      return {
        verdict: "deny",
        reason: "Proactive background actions are restricted to readOnlyHint: true tools."
      };
    }
  }

  const parsedRules = rules.map((rule) => ApprovalRuleSchema.parse(rule));

  const askFirstMatch = parsedRules.find(
    (rule) => rule.kind === "ask_first" && matchesRule(rule, action)
  );
  if (askFirstMatch !== undefined) {
    return {
      verdict: "ask",
      reason: `Matched ask_first rule (${askFirstMatch.id}); ask_first always overrides allow.`
    };
  }

  const perActionReason = describePerActionApproval(normalizedAction);
  if (perActionReason !== undefined) {
    return { verdict: "ask", reason: perActionReason };
  }

  const allowMatch = parsedRules.find(
    (rule) => rule.kind === "allow_automatically" && matchesRule(rule, action)
  );
  if (allowMatch !== undefined) {
    return {
      verdict: "allow",
      reason: `Matched allow_automatically rule (${allowMatch.id}).`
    };
  }

  if (action.readOnlyHint) {
    return {
      verdict: "allow",
      reason: "Read-only tool without matching ask_first rule."
    };
  }

  return {
    verdict: "ask",
    reason: "Write or side-effecting tool requires explicit approval by default."
  };
}

export function isApprovalActionAllowed(
  userAction: ApprovalUserAction,
  options: { readonly isGroupChat: boolean; readonly isOriginatingUser: boolean }
): boolean {
  if (options.isGroupChat && !options.isOriginatingUser) {
    return false;
  }
  if (options.isGroupChat && userAction === "always_allow") {
    return false;
  }
  return true;
}

export interface AuditCorrelationKeys {
  readonly conversationId: ConversationId;
  readonly turnId: TurnId;
  readonly toolCallId?: ToolCallId;
  readonly decisionId?: DecisionId;
}

export interface AuditEvent {
  readonly timestampIso: string;
  readonly eventType:
    | "bot_lifecycle"
    | "tool_call"
    | "approval_decision"
    | "proactive_check"
    | "context_compaction";
  readonly correlation: AuditCorrelationKeys;
  readonly summary: string;
}
