import { z } from "zod";
import { IdSchema, IsoTimestampSchema } from "./api.js";

export const MIN_HOOK_TIMEOUT_MS = 2000;
export const MAX_HOOK_TIMEOUT_MS = 5000;
const MAX_HOOK_REASON_CHARS = 500;

export const InferenceHookStageSchema = z.enum(["pre_model", "pre_tool", "post_response"]);
export type InferenceHookStage = z.infer<typeof InferenceHookStageSchema>;

export const InferenceHookFailurePolicySchema = z.enum(["fail_open", "fail_closed"]);
export type InferenceHookFailurePolicy = z.infer<typeof InferenceHookFailurePolicySchema>;

const HookFields = {
  name: z.string().trim().min(1).max(128),
  endpointUrl: z.string().min(1).max(2048),
  timeoutMs: z.number().int().min(MIN_HOOK_TIMEOUT_MS).max(MAX_HOOK_TIMEOUT_MS),
  shadowMode: z.boolean(),
  failurePolicy: InferenceHookFailurePolicySchema,
  killSwitch: z.boolean(),
  failureThreshold: z.number().int().min(1).max(100),
  cooldownSeconds: z.number().int().min(1).max(86_400),
  enabled: z.boolean()
} as const;

/** Public view of a hook. The signing secret is returned once, on creation and on rotation. */
export const InferenceHookRecordSchema = z
  .object({
    id: IdSchema,
    stage: InferenceHookStageSchema,
    ...HookFields,
    consecutiveFailures: z.number().int().nonnegative(),
    circuitOpenedAtIso: IsoTimestampSchema.optional(),
    lastProbeStatus: z.enum(["healthy", "unhealthy"]).optional(),
    lastProbeAtIso: IsoTimestampSchema.optional(),
    lastProbeLatencyMs: z.number().int().nonnegative().optional(),
    createdAtIso: IsoTimestampSchema,
    updatedAtIso: IsoTimestampSchema
  })
  .strict();
export type InferenceHookRecord = z.infer<typeof InferenceHookRecordSchema>;

export const CreateInferenceHookRequestSchema = z
  .object({
    name: HookFields.name,
    stage: InferenceHookStageSchema,
    endpointUrl: HookFields.endpointUrl,
    timeoutMs: HookFields.timeoutMs.default(3000),
    shadowMode: HookFields.shadowMode.default(false),
    failurePolicy: HookFields.failurePolicy.default("fail_closed"),
    killSwitch: HookFields.killSwitch.default(false),
    failureThreshold: HookFields.failureThreshold.default(3),
    cooldownSeconds: HookFields.cooldownSeconds.default(60),
    enabled: HookFields.enabled.default(true)
  })
  .strict();
export type CreateInferenceHookRequest = z.input<typeof CreateInferenceHookRequestSchema>;

export const PatchInferenceHookRequestSchema = z
  .object(HookFields)
  .partial()
  .strict()
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
    message: "A hook patch must change at least one field."
  });
export type PatchInferenceHookRequest = z.infer<typeof PatchInferenceHookRequestSchema>;

export const InferenceHookWithSecretSchema = z
  .object({
    hook: InferenceHookRecordSchema,
    signingSecret: z.string().regex(/^whsec_[A-Za-z0-9+/]{43}=$/)
  })
  .strict();
export type InferenceHookWithSecret = z.infer<typeof InferenceHookWithSecretSchema>;

const HookReasonSchema = z
  .string()
  .trim()
  .min(1)
  .transform((value) => value.slice(0, MAX_HOOK_REASON_CHARS))
  .catch("The hook gave no reason.");

/** What a hook endpoint answers. A malformed reason never weakens a `block`. */
export const InferenceHookDecisionSchema = z.discriminatedUnion("decision", [
  z.object({ decision: z.literal("allow") }),
  z.object({ decision: z.literal("block"), reason: HookReasonSchema }),
  z.object({
    decision: z.literal("redact"),
    redactedText: z.string(),
    reason: HookReasonSchema
  })
]);
export type InferenceHookDecision = z.output<typeof InferenceHookDecisionSchema>;
