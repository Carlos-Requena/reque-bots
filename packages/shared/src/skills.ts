import { z } from "zod";
import { IdSchema, IsoTimestampSchema } from "./api.js";

const MAX_SKILL_FIELD_CHARS = 8_000;

const SkillFieldSchema = z.string().trim().min(1).max(MAX_SKILL_FIELD_CHARS);

/** The content of a skill. Its digest covers exactly these fields. */
export const SkillContentSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    whenToApply: SkillFieldSchema,
    inputsAndAccess: SkillFieldSchema,
    stepsAndDecisionRules: SkillFieldSchema,
    validation: SkillFieldSchema,
    deliveryFormat: SkillFieldSchema,
    approvalActions: SkillFieldSchema
  })
  .strict();
export type SkillContent = z.infer<typeof SkillContentSchema>;

export const SkillScopeSchema = z.enum(["private", "bot", "team"]);
export type SkillScope = z.infer<typeof SkillScopeSchema>;

export const SkillContentHashSchema = z.string().regex(/^sha256:[0-9a-f]{64}$/);

function checkSkillScope(
  skill: { readonly scope: SkillScope; readonly botId?: string | undefined },
  context: z.RefinementCtx
): void {
  if ((skill.scope === "bot") !== (skill.botId !== undefined)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["botId"],
      message: "A 'bot' skill names its botId, and other scopes have none."
    });
  }
}

/**
 * `contentHash` is computed by the control plane, never by a client. `version` increases only when
 * the content changes. A copy synced from the team catalog keeps its source in `syncedFromSkillId`, and
 * a skill installed from the Daily Skills Pack has `template:<template id>` there.
 */
export const SkillRecordSchema = SkillContentSchema.extend({
  id: IdSchema,
  scope: SkillScopeSchema,
  botId: IdSchema.optional(),
  contentHash: SkillContentHashSchema,
  version: z.number().int().positive(),
  isPublished: z.boolean(),
  syncedFromSkillId: IdSchema.optional(),
  syncedVersion: z.number().int().positive().optional(),
  createdAtIso: IsoTimestampSchema,
  updatedAtIso: IsoTimestampSchema
})
  .strict()
  .superRefine(checkSkillScope);
export type SkillRecord = z.infer<typeof SkillRecordSchema>;

export const CreateSkillRequestSchema = SkillContentSchema.extend({
  scope: SkillScopeSchema,
  botId: IdSchema.optional()
})
  .strict()
  .superRefine(checkSkillScope);
export type CreateSkillRequest = z.input<typeof CreateSkillRequestSchema>;

/** Only the content can change. The scope and the bot of a skill are fixed. */
export const PatchSkillRequestSchema = SkillContentSchema.partial()
  .strict()
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
    message: "A skill patch must change at least one field."
  });
export type PatchSkillRequest = z.input<typeof PatchSkillRequestSchema>;

export const SyncSkillRequestSchema = z.object({ targetBotId: IdSchema }).strict();
export type SyncSkillRequest = z.infer<typeof SyncSkillRequestSchema>;

export const SkillFilterSchema = z
  .object({
    scope: SkillScopeSchema.optional(),
    botId: IdSchema.optional(),
    isPublished: z.boolean().optional()
  })
  .strict();
export type SkillFilter = z.infer<typeof SkillFilterSchema>;
