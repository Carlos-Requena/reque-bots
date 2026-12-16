import { z } from "zod";
import { RalseiAppearanceSchema } from "./ralsei.js";
import { IsoTimestampSchema } from "./time.js";

export const SubscriptionProviderSchema = z.enum(["codex", "claude", "antigravity"]);
export type SubscriptionProvider = z.infer<typeof SubscriptionProviderSchema>;

export const CONTEXT_COMPACTION_MIN_TOKENS = 55_000;
export const CONTEXT_COMPACTION_MAX_TOKENS = 60_000;
export const CONTEXT_COMPACTION_DEFAULT_TOKENS = 58_000;

export const ContextCompactionPolicySchema = z
  .object({
    autoCompactAtTokens: z
      .number()
      .int()
      .min(CONTEXT_COMPACTION_MIN_TOKENS)
      .max(CONTEXT_COMPACTION_MAX_TOKENS)
      .default(CONTEXT_COMPACTION_DEFAULT_TOKENS),
    showContextMeter: z.literal(true).default(true),
    allowManualReset: z.literal(true).default(true)
  })
  .strict();

export type ContextCompactionPolicy = z.infer<typeof ContextCompactionPolicySchema>;

/** `rejectedAtIso` is when the owner turned proactivity down. Only the control plane sets it. */
export const ProactivityPolicySchema = z
  .object({
    enabled: z.boolean().default(false),
    allowedToolAccess: z.literal("read_only").default("read_only"),
    logAllBackgroundCalls: z.literal(true).default(true),
    rejectedAtIso: IsoTimestampSchema.optional()
  })
  .strict();

export type ProactivityPolicy = z.infer<typeof ProactivityPolicySchema>;

const NonBlankString = (maxLength?: number) => {
  const base = z.string().trim().min(1);
  return maxLength === undefined ? base : base.max(maxLength);
};

export const BotProfileSchema = z
  .object({
    id: NonBlankString(128),
    name: NonBlankString(64),
    roleTitle: NonBlankString(120),
    provider: SubscriptionProviderSchema,
    modelHint: NonBlankString(128).optional(),
    securityZoneId: NonBlankString(128),
    appearance: RalseiAppearanceSchema.default({}),
    compaction: ContextCompactionPolicySchema.default({}),
    proactivity: ProactivityPolicySchema.default({})
  })
  .strict();

export type BotProfile = z.infer<typeof BotProfileSchema>;
