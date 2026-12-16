import { z } from "zod";
import { SandboxZoneSpecSchema, type SandboxRuntimeState, type SandboxZoneSpec } from "./contracts.js";
import { IdSchema } from "./api.js";
import { asSecurityZoneId } from "./ids.js";

export const MAX_SANDBOX_EXEC_SECONDS = 600;
export const DEFAULT_SANDBOX_IDLE_HIBERNATE_SECONDS = 900;

/** `activeLocksCleared` counts the stale lock files removed from the zone since it was registered. */
export interface SandboxZoneRuntimeState extends SandboxRuntimeState {
  readonly activeLocksCleared: number;
}

export type SandboxZoneSummary = SandboxZoneSpec & SandboxZoneRuntimeState;

/** Strict on purpose: a command carries no `env`, so no caller can hand a secret to a sandbox. */
export const SandboxExecCommandSchema = z
  .object({
    argv: z
      .array(z.string().max(32_768).refine((value) => !value.includes("\0"), "No NUL bytes."))
      .min(1)
      .max(256)
      .refine((argv) => argv[0] !== "", { message: "The command name cannot be empty." }),
    timeoutSeconds: z.number().int().min(1).max(MAX_SANDBOX_EXEC_SECONDS).default(60)
  })
  .strict();
export type SandboxExecCommandInput = z.input<typeof SandboxExecCommandSchema>;
export type SandboxExecCommand = z.output<typeof SandboxExecCommandSchema>;

/** `botId` attributes the command to a bot, which must belong to the zone it runs in. */
export const SandboxExecRequestSchema = SandboxExecCommandSchema.extend({
  botId: IdSchema.optional()
}).strict();
export type SandboxExecRequest = z.input<typeof SandboxExecRequestSchema>;

export const SandboxExecResultSchema = z
  .object({
    exitCode: z.number().int(),
    stdout: z.string(),
    stderr: z.string(),
    isTruncated: z.boolean()
  })
  .strict();
export type SandboxExecResult = Readonly<z.infer<typeof SandboxExecResultSchema>>;

export const SandboxRuntimeHealthSchema = z
  .object({
    available: z.boolean(),
    runtime: z.enum(["docker", "orbstack", "unknown"]),
    version: z.string().optional(),
    detail: z.string()
  })
  .strict();
export type SandboxRuntimeHealth = z.infer<typeof SandboxRuntimeHealthSchema>;

export const SandboxZoneSummarySchema = z
  .object({
    zoneId: z.string().min(1),
    label: z.string(),
    networkPolicy: z.enum(["deny_all", "allowlist_only"]),
    allowedHosts: z.array(z.string()),
    idleHibernateSeconds: z.number().int(),
    status: z.enum(["hibernated", "running", "stopped", "degraded"]),
    containerId: z.string().optional(),
    lastActivityAtIso: z.string().datetime().optional(),
    activeLocksCleared: z.number().int().nonnegative(),
    lastError: z.string().optional()
  })
  .strict();

export const SandboxListResponseSchema = z
  .object({ runtime: SandboxRuntimeHealthSchema, zones: z.array(SandboxZoneSummarySchema) })
  .strict();

/** `deny_all` without `allowedHosts` clears the allowlist of the zone. */
export const UpdateSandboxPolicyRequestSchema = z
  .object({
    networkPolicy: z.enum(["deny_all", "allowlist_only"]).optional(),
    allowedHosts: z.array(z.string().max(253)).max(100).optional(),
    idleHibernateSeconds: z.number().int().min(60).max(86_400).optional()
  })
  .strict()
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
    message: "A policy patch must change at least one field."
  });
export type UpdateSandboxPolicyRequest = z.infer<typeof UpdateSandboxPolicyRequestSchema>;

function defineZone(zoneId: string, label: string): SandboxZoneSpec {
  const spec = SandboxZoneSpecSchema.parse({
    zoneId,
    label,
    networkPolicy: "deny_all",
    allowedHosts: [],
    idleHibernateSeconds: DEFAULT_SANDBOX_IDLE_HIBERNATE_SECONDS
  });
  return Object.freeze({ ...spec, zoneId: asSecurityZoneId(spec.zoneId) });
}

export const DEFAULT_SANDBOX_ZONES: readonly SandboxZoneSpec[] = Object.freeze([
  defineZone("zone-research", "Research Bot"),
  defineZone("zone-copy", "Copy Bot"),
  defineZone("zone-code", "Code Bot"),
  defineZone("zone-design", "Design Bot"),
  defineZone("zone-ops", "Ops Bot")
]);
