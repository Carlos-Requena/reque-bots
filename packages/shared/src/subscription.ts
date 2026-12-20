import { z } from "zod";

export const EffortSchema = z.enum([
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "persistent"
]);
export type Effort = z.infer<typeof EffortSchema>;

export const QuotaWindowSchema = z
  .object({
    minutes: z.number().int().positive(),
    remaining: z.number().min(0).max(100),
    resetsAt: z.number().int().positive().max(8_640_000_000_000)
  })
  .strict();
export type QuotaWindow = z.infer<typeof QuotaWindowSchema>;

export const SubscriptionSnapshotSchema = z
  .object({
    models: z
      .array(
        z
          .object({
            id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]{0,127}$/),
            efforts: z.array(EffortSchema)
          })
          .strict()
      )
      .max(150),
    windows: z.array(QuotaWindowSchema).max(8),
    checkedAt: z.number().nonnegative()
  })
  .strict();
export type SubscriptionSnapshot = z.infer<typeof SubscriptionSnapshotSchema>;
