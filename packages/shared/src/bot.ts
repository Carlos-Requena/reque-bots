import { z } from "zod";
import { RalseiAppearanceSchema } from "./ralsei.js";
import { IsoTimestampSchema } from "./time.js";

export const SubscriptionProviderSchema = z.enum(["codex", "claude", "antigravity"]);
export type SubscriptionProvider = z.infer<typeof SubscriptionProviderSchema>;

export const MAX_PROVIDER_FALLBACK_CHAIN = 5;

const ModelIdentifierSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]*$/, "Model hints must be plain model identifiers.");

/** One ordered fallback provider target: either a local CLI subscription or a stored HTTP endpoint. */
export const BotFallbackTargetSchema = z
  .object({
    provider: SubscriptionProviderSchema.optional(),
    endpointId: z.string().trim().min(1).max(256).optional(),
    modelHint: ModelIdentifierSchema.optional()
  })
  .strict()
  .refine((target) => (target.provider !== undefined) !== (target.endpointId !== undefined), {
    message:
      "Each fallback target must name either a subscription provider or an endpointId, not both."
  });
export type BotFallbackTarget = z.infer<typeof BotFallbackTargetSchema>;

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
    providerEndpointId: NonBlankString(256).optional(),
    modelHint: NonBlankString(128).optional(),
    fallbackChain: z.array(BotFallbackTargetSchema).max(MAX_PROVIDER_FALLBACK_CHAIN).optional(),
    securityZoneId: NonBlankString(128),
    appearance: RalseiAppearanceSchema.default({}),
    compaction: ContextCompactionPolicySchema.default({}),
    proactivity: ProactivityPolicySchema.default({})
  })
  .strict();

export type BotProfile = z.infer<typeof BotProfileSchema>;
