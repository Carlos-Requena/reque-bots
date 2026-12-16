import { z } from "zod";
import { IdSchema, IsoTimestampSchema, PendingApprovalRecordSchema, UserSchema } from "./api.js";
import { McpDestinationSchema } from "./governance.js";

export const McpServerIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,127}$/, "Server ids use lowercase letters, digits, '-' and '_'.");
export const McpToolNameSchema = z
  .string()
  .regex(/^[A-Za-z0-9_.-]{1,128}$/, "Tool names use letters, digits, '.', '-' and '_'.");
const ProcessArgumentSchema = z
  .string()
  .max(4096)
  .refine((value) => !value.includes("\0"), { message: "No NUL bytes." });
const SkillHashSchema = z.string().trim().min(1).max(256);
const MAX_SKILL_CONTENT_CHARS = 1_000_000;
const TraceparentSchema = z
  .string()
  .regex(/^00-(?!0{32})[0-9a-f]{32}-(?!0{16})[0-9a-f]{16}-[0-9a-f]{2}$/, "Not a W3C traceparent.");

export const McpNetworkPolicySchema = z.enum(["allow_all", "allowlist", "deny_all"]);
export type McpNetworkPolicy = z.infer<typeof McpNetworkPolicySchema>;

export const McpToolClassSchema = z.enum(["read", "write", "destructive"]);
export type McpToolClass = z.infer<typeof McpToolClassSchema>;

/** As in the MCP specification, a tool that is not read-only counts as destructive unless stated. */
export const McpToolDescriptorSchema = z
  .object({
    name: McpToolNameSchema,
    description: z.string().max(4000).default(""),
    readOnlyHint: z.boolean().default(false),
    destructiveHint: z.boolean().optional()
  })
  .strict()
  .transform((tool) => ({ ...tool, destructiveHint: tool.destructiveHint ?? !tool.readOnlyHint }))
  .refine((tool) => !(tool.readOnlyHint && tool.destructiveHint), {
    message: "A tool cannot be read-only and destructive at once."
  });
export type McpToolDescriptor = z.output<typeof McpToolDescriptorSchema>;

export function classifyMcpTool(tool: McpToolDescriptor): McpToolClass {
  if (tool.readOnlyHint) {
    return "read";
  }
  return tool.destructiveHint ? "destructive" : "write";
}

const ToolsSchema = z
  .array(McpToolDescriptorSchema)
  .max(500)
  .refine((tools) => new Set(tools.map((tool) => tool.name.toLowerCase())).size === tools.length, {
    message: "Tool names must be unique, ignoring case."
  });

const ServerFields = {
  name: z.string().trim().min(1).max(128),
  endpointUrl: z.string().min(1).max(2048),
  command: ProcessArgumentSchema.refine((value) => value.trim().length > 0, {
    message: "The command cannot be blank."
  }),
  args: z.array(ProcessArgumentSchema).max(64),
  networkPolicy: McpNetworkPolicySchema,
  allowedHosts: z.array(z.string().max(253)).max(100),
  enabled: z.boolean(),
  tools: ToolsSchema,
  vaultSecretId: IdSchema
} as const;

interface ServerShape {
  readonly transport: "streamable_http" | "stdio";
  readonly endpointUrl?: string | undefined;
  readonly command?: string | undefined;
  readonly args?: readonly string[] | undefined;
  readonly networkPolicy: McpNetworkPolicy;
  readonly allowedHosts: readonly string[];
  readonly vaultSecretId?: string | undefined;
}

function checkServerShape(server: ServerShape, context: z.RefinementCtx): void {
  const reject = (path: string, message: string): void =>
    context.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });

  if (server.transport === "streamable_http") {
    if (server.endpointUrl === undefined) {
      reject("endpointUrl", "Streamable HTTP servers need an endpointUrl.");
    }
    if (server.command !== undefined || server.args !== undefined) {
      reject("command", "Streamable HTTP servers have no command or args.");
    }
  } else {
    if (server.command === undefined) {
      reject("command", "stdio servers need a command.");
    }
    if (server.endpointUrl !== undefined) {
      reject("endpointUrl", "stdio servers have no endpointUrl.");
    }
    if (server.vaultSecretId !== undefined) {
      reject("vaultSecretId", "stdio servers cannot carry a vault credential.");
    }
    if (server.networkPolicy !== "allow_all") {
      reject(
        "networkPolicy",
        "The network of a local stdio process cannot be restricted. Set allow_all to accept that."
      );
    }
  }
  if ((server.networkPolicy === "allowlist") !== (server.allowedHosts.length > 0)) {
    reject("allowedHosts", "'allowlist' needs at least one host, and other policies take none.");
  }
}

/**
 * `vaultSecretId` names the vault secret that the credential proxy adds to every request of a
 * Streamable HTTP server. The record never holds the secret itself.
 */
export const McpServerRecordSchema = z
  .object({
    ...ServerFields,
    id: McpServerIdSchema,
    transport: z.enum(["streamable_http", "stdio"]),
    endpointUrl: ServerFields.endpointUrl.optional(),
    command: ServerFields.command.optional(),
    args: ServerFields.args.optional(),
    vaultSecretId: ServerFields.vaultSecretId.optional(),
    createdAtIso: IsoTimestampSchema,
    updatedAtIso: IsoTimestampSchema
  })
  .strict()
  .superRefine(checkServerShape);
export type McpServerRecord = z.output<typeof McpServerRecordSchema>;

export const CreateMcpServerRequestSchema = z
  .object({
    id: McpServerIdSchema.optional(),
    name: ServerFields.name,
    transport: z.enum(["streamable_http", "stdio"]),
    endpointUrl: ServerFields.endpointUrl.optional(),
    command: ServerFields.command.optional(),
    args: ServerFields.args.optional(),
    vaultSecretId: ServerFields.vaultSecretId.optional(),
    networkPolicy: McpNetworkPolicySchema.default("deny_all"),
    allowedHosts: ServerFields.allowedHosts.default([]),
    enabled: z.boolean().default(true),
    tools: ToolsSchema.default([])
  })
  .strict()
  .superRefine(checkServerShape);
export type CreateMcpServerRequest = z.input<typeof CreateMcpServerRequestSchema>;

/**
 * The transport is fixed. Leaving the `allowlist` policy without `allowedHosts` clears the hosts,
 * and `vaultSecretId: null` removes the credential.
 */
export const PatchMcpServerRequestSchema = z
  .object({ ...ServerFields, vaultSecretId: ServerFields.vaultSecretId.nullable() })
  .partial()
  .strict()
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
    message: "A server patch must change at least one field."
  });
export type PatchMcpServerRequest = z.input<typeof PatchMcpServerRequestSchema>;

/**
 * A call driven by a stored skill names its `skillId`, and the gateway uses the digest that the
 * control plane stored. Any other skill is sent in full as `skillContent`, and the gateway derives
 * its digest. `skillHash` is only a claim to check against that digest, and is refused on its own.
 */
export const InvokeMcpToolRequestSchema = z
  .object({
    sessionId: IdSchema,
    turnId: IdSchema,
    toolCallId: IdSchema,
    botId: IdSchema,
    toolName: McpToolNameSchema,
    arguments: z.record(z.unknown()).default({}),
    skillHash: SkillHashSchema.optional(),
    skillContent: z.string().min(1).max(MAX_SKILL_CONTENT_CHARS).optional(),
    skillId: IdSchema.optional(),
    originatingUser: UserSchema.optional(),
    isBackgroundRoutine: z.boolean().default(false),
    isProactiveBackground: z.boolean().default(false),
    traceparent: TraceparentSchema.optional()
  })
  .strict()
  .refine((call) => call.skillId === undefined || call.skillContent === undefined, {
    message: "Send either a skillId or the skillContent, not both."
  });
export type InvokeMcpToolRequest = z.input<typeof InvokeMcpToolRequestSchema>;

/**
 * Parameters of every approval the MCP gateway requests. The approver sees the exact target, and
 * the approval row is immutable, so an approval never covers another destination, credential, or
 * skill. `skillHash` is the digest the gateway derived.
 */
export const McpApprovalParametersSchema = z
  .object({
    arguments: z.record(z.unknown()),
    target: z
      .object({
        serverId: McpServerIdSchema,
        toolName: McpToolNameSchema,
        host: z.string(),
        path: z.string(),
        method: z.string(),
        destination: McpDestinationSchema,
        vaultSecretId: IdSchema.optional(),
        skillHash: SkillHashSchema.optional()
      })
      .strict()
  })
  .strict();
export type McpApprovalParameters = z.infer<typeof McpApprovalParametersSchema>;

export const McpInvocationOutcomeSchema = z.discriminatedUnion("status", [
  z
    .object({
      status: z.literal("completed"),
      toolClass: McpToolClassSchema,
      traceparent: TraceparentSchema,
      result: z.record(z.unknown())
    })
    .strict(),
  z
    .object({
      status: z.literal("approval_required"),
      toolClass: McpToolClassSchema,
      approval: PendingApprovalRecordSchema
    })
    .strict()
]);
export type McpInvocationOutcome = z.infer<typeof McpInvocationOutcomeSchema>;
