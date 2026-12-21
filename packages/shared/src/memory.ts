import { z } from "zod";
import {
  AccountMemoryKeySchema,
  BotMemoryCategorySchema,
  IdSchema,
  IsoTimestampSchema,
  MemoryContentSchema,
  MemoryLayerSchema
} from "./api.js";

export const MAX_MEMORY_SEARCH_RESULTS = 100;

export const MemoryScopeSchema = z.enum(["account", "bot"]);
export type MemoryScope = z.infer<typeof MemoryScopeSchema>;

/** Any text is a valid query: punctuation and search operators are ignored. */
export const MemorySearchRequestSchema = z
  .object({
    query: z.string().max(500),
    botId: IdSchema.optional(),
    limit: z.number().int().min(1).max(MAX_MEMORY_SEARCH_RESULTS).default(20)
  })
  .strict();
export type MemorySearchRequest = z.input<typeof MemorySearchRequestSchema>;

/** `id` is the key of an account fact, or the id of a bot memory entry. `snippet` is plain text. */
export const MemorySearchResultSchema = z
  .object({
    scope: MemoryScopeSchema,
    id: IdSchema,
    botId: IdSchema.optional(),
    key: AccountMemoryKeySchema.optional(),
    category: BotMemoryCategorySchema.optional(),
    layer: MemoryLayerSchema.optional(),
    content: z.string(),
    snippet: z.string()
  })
  .strict();
export type MemorySearchResult = z.infer<typeof MemorySearchResultSchema>;

function checkProposalScope(
  proposal: {
    readonly scope: MemoryScope;
    readonly botId?: string | undefined;
    readonly key?: string | undefined;
  },
  context: z.RefinementCtx
): void {
  const isAccount = proposal.scope === "account";
  if (isAccount !== (proposal.key !== undefined)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["key"],
      message: "An 'account' proposal names its key, and a 'bot' proposal has none."
    });
  }
  if (isAccount !== (proposal.botId === undefined)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["botId"],
      message: "A 'bot' proposal names its botId, and an 'account' proposal has none."
    });
  }
}

export const MemoryProposalStatusSchema = z.enum(["pending", "accepted", "dismissed"]);
export type MemoryProposalStatus = z.infer<typeof MemoryProposalStatusSchema>;

const ProposalFields = {
  scope: MemoryScopeSchema,
  botId: IdSchema.optional(),
  key: AccountMemoryKeySchema.optional(),
  content: MemoryContentSchema,
  sourceSessionId: IdSchema.optional()
} as const;

/** Something worth remembering that waits for the owner. Nothing is remembered until it is accepted. */
export const MemoryProposalRecordSchema = z
  .object({
    ...ProposalFields,
    id: IdSchema,
    category: BotMemoryCategorySchema,
    layer: MemoryLayerSchema,
    status: MemoryProposalStatusSchema,
    createdAtIso: IsoTimestampSchema,
    resolvedAtIso: IsoTimestampSchema.optional()
  })
  .strict()
  .superRefine(checkProposalScope);
export type MemoryProposalRecord = z.infer<typeof MemoryProposalRecordSchema>;

export const CreateMemoryProposalRequestSchema = z
  .object({
    ...ProposalFields,
    category: BotMemoryCategorySchema.default("preference"),
    layer: MemoryLayerSchema.default("long_term")
  })
  .strict()
  .superRefine(checkProposalScope);
export type CreateMemoryProposalRequest = z.input<typeof CreateMemoryProposalRequestSchema>;

/**
 * `commit` stores the distilled entries, and `propose` leaves them for the owner to accept. Notes
 * beyond `maxEntries` stay in the daily layer for the next check-in.
 */
export const DistillMemoryRequestSchema = z
  .object({
    botId: IdSchema.default("azusa"),
    mode: z.enum(["commit", "propose"]).default("commit"),
    maxEntries: z.number().int().min(1).max(50).default(12)
  })
  .strict();
export type DistillMemoryRequest = z.input<typeof DistillMemoryRequestSchema>;

/** `distilledDailyCount` counts the daily notes that this check-in used up. */
export const DistillMemoryResultSchema = z
  .object({
    botId: IdSchema,
    distilledDailyCount: z.number().int().nonnegative(),
    createdMemoryIds: z.array(IdSchema),
    createdProposalIds: z.array(IdSchema),
    summary: z.string().min(1),
    notificationId: IdSchema.optional()
  })
  .strict();
export type DistillMemoryResult = z.infer<typeof DistillMemoryResultSchema>;
