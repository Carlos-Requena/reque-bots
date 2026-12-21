import {
  ApprovalRuleSchema,
  BotProfileSchema,
  evaluateApprovalRules,
  type ApprovalRule,
  type BotProfile,
  type PolicyEvaluationResult,
  type ToolActionDescriptor
} from "@requena-bots/shared";
import type { ProviderRegistry } from "@requena-bots/providers";
import type { SandboxZoneManager } from "@requena-bots/sandbox";
import { selectRuleEviction } from "./rules.js";

export type { CompactionInput, ConversationCompactor } from "./compaction.js";
export {
  DurableControlPlane,
  type CompactionResult,
  type DurableControlPlaneOptions,
  type MemorySnapshot,
  type SendMessageOptions
} from "./durable.js";
export { hashCodeScript, type SandboxExecutor } from "./code-mode.js";
export {
  DevicePairing,
  PAIRED_DEVICE_TTL_MS,
  PAIRING_CHALLENGE_TTL_MS,
  PAIRING_DELIVERY_TTL_MS,
  PAIRING_FAILURE_LIMIT,
  PAIRING_FAILURE_WINDOW_MS,
  type DevicePairingDeps
} from "./device-pairing.js";
export type { CorrelationInput, RecordActionInput } from "./context.js";
export { resolveHostAddresses } from "./egress.js";
export { isPublicIpAddress } from "./public-address.js";
export { withoutPrivateFiles } from "./generated-files.js";
export type {
  EgressRequest,
  EgressResolver,
  EgressSettings,
  EgressTransport,
  PinnedAddress,
  PinnedEgressRequest
} from "./egress.js";
export {
  ControlPlaneError,
  parseInput,
  type ControlPlaneErrorCode,
  type InputSchema
} from "./errors.js";
export {
  DEFAULT_HOOK_TOLERANCE_SECONDS,
  signInferenceHookPayload,
  verifyInferenceHookSignature,
  type HookSignatureInput,
  type HookVerificationInput
} from "./hook-signature.js";
export { GOOGLE_SIGN_IN_TTL_MS, GoogleConnector } from "./google-connector.js";
export {
  IntegrationCatalogService,
  type IntegrationCatalogDeps,
  type IntegrationCatalogSnapshot
} from "./integrations.js";
export {
  CAPABILITY_TOKEN_TTL_MS,
  McpGateway,
  type IssuedCapability,
  type McpCallIdentity,
  type McpGatewayDeps
} from "./mcp-gateway.js";
export {
  JsonRpcMcpTransport,
  SdkMcpTransport,
  type McpListToolsRequest,
  type McpListToolsResponse,
  type McpTransport,
  type McpTransportOptions,
  type McpTransportRequest,
  type RawDiscoveredMcpTool
} from "./mcp-transport.js";
export { hashSkillContent } from "./skills.js";
export { ProviderEndpointManager } from "./provider-endpoints.js";
export { SqliteStore } from "./sqlite-store.js";
export { VaultCredentialProxy, type VaultEgressRequest, type VaultEgressResponse } from "./vault.js";
export type {
  ApprovalRequestOutcome,
  DurableStep,
  DurableStepContext,
  DurableWorkflow,
  DurableWorkflowOutcome
} from "./workflow.js";

export interface ControlPlaneDeps {
  readonly providers: ProviderRegistry;
  readonly sandboxes: SandboxZoneManager;
}

export type ControlPlaneToolAction = Omit<ToolActionDescriptor, "proactivityEnabled">;

function freezeBotProfile(bot: BotProfile): BotProfile {
  return Object.freeze({
    ...bot,
    appearance: Object.freeze({ ...bot.appearance }),
    compaction: Object.freeze({ ...bot.compaction }),
    proactivity: Object.freeze({ ...bot.proactivity })
  });
}

function freezeRule(rule: ApprovalRule): ApprovalRule {
  return Object.freeze({ ...rule });
}

export class ControlPlane {
  private readonly bots = new Map<string, BotProfile>();
  private readonly rules: ApprovalRule[] = [];

  constructor(readonly deps: ControlPlaneDeps) {}

  registerBot(input: unknown): BotProfile {
    const parsed = BotProfileSchema.parse(input);
    if (this.bots.has(parsed.id)) {
      throw new Error(`Bot already registered: ${parsed.id}`);
    }
    const frozen = freezeBotProfile(parsed);
    this.bots.set(frozen.id, frozen);
    return frozen;
  }

  listBots(): readonly BotProfile[] {
    return Object.freeze(Array.from(this.bots.values()));
  }

  addApprovalRule(input: unknown): ApprovalRule {
    const parsed = ApprovalRuleSchema.parse(input);
    const evicted = selectRuleEviction(this.rules, parsed);
    if (evicted !== undefined) {
      this.rules.splice(this.rules.indexOf(evicted), 1);
    }

    const frozen = freezeRule(parsed);
    this.rules.push(frozen);
    return frozen;
  }

  listApprovalRules(): readonly ApprovalRule[] {
    return Object.freeze([...this.rules]);
  }

  evaluateToolCall(botId: string, action: ControlPlaneToolAction): PolicyEvaluationResult {
    const bot = this.bots.get(botId);
    if (bot === undefined) {
      throw new Error(`Unknown bot: ${botId}`);
    }
    return evaluateApprovalRules(this.rules, {
      ...action,
      proactivityEnabled: bot.proactivity.enabled
    });
  }

  shouldCompactContext(botId: string, activeTokens: number): boolean {
    if (!Number.isFinite(activeTokens) || activeTokens < 0) {
      throw new Error(`activeTokens must be a finite non-negative number, got: ${activeTokens}`);
    }
    const bot = this.bots.get(botId);
    if (bot === undefined) {
      throw new Error(`Unknown bot: ${botId}`);
    }
    return activeTokens >= bot.compaction.autoCompactAtTokens;
  }
}
