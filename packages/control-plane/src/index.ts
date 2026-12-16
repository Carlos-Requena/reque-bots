import {
  ApprovalRuleSchema,
  BotProfileSchema,
  evaluateApprovalRules,
  MAX_RULES_PER_KIND,
  type ApprovalRule,
  type BotProfile,
  type PolicyEvaluationResult,
  type ToolActionDescriptor
} from "@requena-bots/shared";
import type { ProviderRegistry } from "@requena-bots/providers";
import type { SandboxZoneManager } from "@requena-bots/sandbox";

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
    if (this.rules.some((existing) => existing.id === parsed.id)) {
      throw new Error(`Approval rule already exists: ${parsed.id}`);
    }

    const sameKindCount = this.rules.filter((existing) => existing.kind === parsed.kind).length;
    if (sameKindCount >= MAX_RULES_PER_KIND) {
      if (parsed.kind === "ask_first") {
        throw new Error(`Maximum of ${MAX_RULES_PER_KIND} ask_first rules reached.`);
      }
      const evictIndex = this.rules.findIndex(
        (existing) => existing.kind === "allow_automatically" && !existing.lockedByOwner
      );
      if (evictIndex === -1) {
        throw new Error(
          `Maximum of ${MAX_RULES_PER_KIND} allow_automatically rules reached and all are locked.`
        );
      }
      this.rules.splice(evictIndex, 1);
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
