import { z } from "zod";
import { IdSchema, IsoTimestampSchema } from "./api.js";
import { McpToolClassSchema } from "./governance.js";
import { McpServerIdSchema, McpToolNameSchema } from "./mcp.js";

const ReasonSchema = z.string().trim().min(1).max(500);

/** `rejectedAtIso` is when the owner turned proactivity down. Only a new opt-in clears it. */
export const ProactivityStateSchema = z
  .object({
    botId: IdSchema,
    enabled: z.boolean(),
    rejectedAtIso: IsoTimestampSchema.optional()
  })
  .strict();
export type ProactivityState = z.infer<typeof ProactivityStateSchema>;

export const SetProactivityRequestSchema = z
  .object({ enabled: z.boolean(), reason: ReasonSchema.optional() })
  .strict();
export type SetProactivityRequest = z.infer<typeof SetProactivityRequestSchema>;

export const RejectProactivityRequestSchema = z
  .object({ reason: ReasonSchema.optional() })
  .strict();
export type RejectProactivityRequest = z.infer<typeof RejectProactivityRequestSchema>;

export const ProactiveActionSchema = z
  .object({
    serverId: McpServerIdSchema,
    toolName: McpToolNameSchema,
    arguments: z.record(z.unknown()).default({}),
    skillId: IdSchema.optional()
  })
  .strict();
export type ProactiveAction = z.input<typeof ProactiveActionSchema>;

/** Without a `botId`, every candidate is offered to every bot that opted in. */
export const ProactivityTickRequestSchema = z
  .object({
    botId: IdSchema.optional(),
    now: IsoTimestampSchema.optional(),
    candidateActions: z.array(ProactiveActionSchema).max(50)
  })
  .strict();
export type ProactivityTickRequest = z.input<typeof ProactivityTickRequestSchema>;

export const ProactiveCallSchema = z
  .object({
    toolCallId: IdSchema,
    serverId: McpServerIdSchema,
    toolName: McpToolNameSchema,
    status: z.enum(["completed", "approval_required", "blocked", "failed"]),
    toolClass: McpToolClassSchema.optional(),
    reason: z.string().optional(),
    approvalId: IdSchema.optional(),
    result: z.record(z.unknown()).optional()
  })
  .strict();
export type ProactiveCall = z.infer<typeof ProactiveCallSchema>;

export const ProactivityTickResultSchema = z
  .object({
    tickedAtIso: IsoTimestampSchema,
    bots: z.array(
      z
        .object({
          botId: IdSchema,
          status: z.enum(["skipped", "evaluated"]),
          calls: z.array(ProactiveCallSchema)
        })
        .strict()
    )
  })
  .strict();
export type ProactivityTickResult = z.infer<typeof ProactivityTickResultSchema>;
