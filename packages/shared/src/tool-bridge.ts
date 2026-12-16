import { z } from "zod";
import { IdSchema } from "./api.js";
import { McpServerIdSchema, McpToolNameSchema } from "./mcp.js";
import { SandboxExecCommandSchema } from "./sandbox.js";

/** How many actions one bot turn may run. Each one is followed by another reply of the bot. */
export const MAX_TOOL_ROUNDS = 3;
export const BOT_ACTION_FENCE = "requena-action";

/**
 * An action that a bot asks for in a fenced `requena-action` block of its reply. It carries no
 * authority: the gateway, the sandbox, or the page library checks it again before it runs.
 */
export const BotActionSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("mcp"),
      serverId: McpServerIdSchema,
      toolName: McpToolNameSchema,
      arguments: z.record(z.unknown()).default({}),
      skillId: IdSchema.optional()
    })
    .strict(),
  SandboxExecCommandSchema.extend({ kind: z.literal("sandbox_exec") }).strict(),
  z
    .object({
      kind: z.literal("page_update"),
      pageId: IdSchema,
      blockId: IdSchema,
      comment: z.string(),
      updatedBlock: z.record(z.unknown()).optional()
    })
    .strict()
]);
export type BotAction = z.output<typeof BotActionSchema>;
