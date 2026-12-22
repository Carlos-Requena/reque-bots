import {
  ControlPlaneError,
  parseInput,
  type DurableControlPlane
} from "@requena-bots/control-plane";
import {
  SandboxZoneError,
  type ContainerRuntimeTransport,
  type SandboxZoneManager
} from "@requena-bots/sandbox";
import {
  asSecurityZoneId,
  CreateInferenceHookRequestSchema,
  CreateMcpServerRequestSchema,
  CreateProviderEndpointRequestSchema,
  CreateVaultSecretRequestSchema,
  DiscoverMcpToolsRequestSchema,
  InstallIntegrationRequestSchema,
  InvokeMcpToolRequestSchema,
  PatchInferenceHookRequestSchema,
  PatchMcpServerRequestSchema,
  PatchProviderEndpointRequestSchema,
  PROVIDER_ENDPOINT_PRESETS,
  RotateVaultSecretRequestSchema,
  SandboxExecRequestSchema,
  UpdateSandboxPolicyRequestSchema,
  type SandboxExecResult,
  type SecurityZoneId
} from "@requena-bots/shared";
import { json, param, route, type RequestContext, type Route } from "./routing.js";

const GOVERNED_GROUPS: ReadonlySet<string> = new Set([
  "sandboxes",
  "mcp",
  "vault",
  "hooks",
  "rules",
  "skills",
  "routines",
  "pages",
  "proactivity",
  "provider-endpoints",
  "integrations",
  "google",
  "files",
  "today",
  "notifications",
  "watches",
  "expenses"
]);
const GOVERNED_MEMORY_PATHS: ReadonlySet<string> = new Set(["search", "proposals", "distill"]);
const BOT_MEMORY_ENTRY_SEGMENTS = 6;

/**
 * Tells whether a decoded path belongs to a privileged route group: sandboxes, MCP, vault, hooks,
 * approval rules, skills, routines, pages, generated files, Google, the daily view, notifications, web
 * watches, expenses, or proactivity, which includes the proactivity routes of a bot. So does memory
 * search, its proposals and distillation, and a single bot memory entry. These need a bearer token even
 * on loopback, because any local process can reach them.
 */
export function isGovernedPath(segments: readonly string[]): boolean {
  const [, api, group = "", section = "", subgroup] = segments;
  const isGovernedMemory =
    group === "memory" &&
    (GOVERNED_MEMORY_PATHS.has(section) ||
      (section === "bots" && segments.length >= BOT_MEMORY_ENTRY_SEGMENTS));
  return (
    api === "api" &&
    (GOVERNED_GROUPS.has(group) ||
      isGovernedMemory ||
      (group === "bots" && subgroup === "proactivity"))
  );
}

export interface SandboxRuntime {
  readonly zones: SandboxZoneManager;
  readonly transport: ContainerRuntimeTransport;
}

function zoneParam(context: RequestContext): SecurityZoneId {
  const zoneId = param(context, "zoneId");
  if (zoneId.trim().length === 0) {
    throw new SandboxZoneError("not_found", "Security zone not registered.");
  }
  return asSecurityZoneId(zoneId);
}

function assertBotZone(
  controlPlane: DurableControlPlane,
  botId: string | undefined,
  zoneId: SecurityZoneId
): void {
  if (botId !== undefined && controlPlane.getBot(botId).securityZoneId !== zoneId) {
    throw new ControlPlaneError("forbidden", `Bot '${botId}' does not belong to zone '${zoneId}'.`);
  }
}

/**
 * Routes over the security zones. `exec` wakes the zone and runs the command inside its container,
 * never on the host, and answers 503 without a working runtime. A command that names a bot runs
 * only in the zone of that bot.
 */
export function createSandboxRoutes(
  controlPlane: DurableControlPlane,
  { zones, transport }: SandboxRuntime
): readonly Route[] {
  return [
    route("GET", "/api/sandboxes", async () => {
      const [runtime, summaries] = await Promise.all([transport.probeRuntime(), zones.listZones()]);
      return json({ runtime, zones: summaries });
    }),
    route("POST", "/api/sandboxes/:zoneId/wake", async (context) => {
      const zoneId = zoneParam(context);
      await zones.wakeZone(zoneId);
      controlPlane.auditSandbox(`Woke sandbox zone '${zoneId}'.`);
      return json(await zones.summarizeZone(zoneId));
    }),
    route("POST", "/api/sandboxes/:zoneId/hibernate", async (context) => {
      const zoneId = zoneParam(context);
      await zones.hibernateZone(zoneId);
      controlPlane.auditSandbox(`Hibernated sandbox zone '${zoneId}'.`);
      return json(await zones.summarizeZone(zoneId));
    }),
    route("PUT", "/api/sandboxes/:zoneId/policy", async (context) => {
      const zoneId = zoneParam(context);
      const patch = parseInput(UpdateSandboxPolicyRequestSchema, await context.readBody());
      return json(await zones.updateZonePolicy(zoneId, patch));
    }),
    route("POST", "/api/sandboxes/:zoneId/exec", async (context) => {
      const zoneId = zoneParam(context);
      const { botId, ...command } = parseInput(SandboxExecRequestSchema, await context.readBody());
      assertBotZone(controlPlane, botId, zoneId);
      const actor = botId === undefined ? "the owner" : `bot '${botId}'`;
      let result: SandboxExecResult;
      try {
        result = await zones.runInZone(zoneId, command);
      } catch (error) {
        controlPlane.auditSandbox(`A command of ${actor} did not run in zone '${zoneId}'.`);
        throw error;
      }
      controlPlane.auditSandbox(
        `Ran a command of ${actor} in zone '${zoneId}' (exit ${result.exitCode}).`
      );
      return json(result);
    })
  ];
}

export function createMcpRoutes(controlPlane: DurableControlPlane): readonly Route[] {
  return [
    route("GET", "/api/mcp/servers", () => json({ servers: controlPlane.listMcpServers() })),
    route("POST", "/api/mcp/servers", async (context) =>
      json(
        controlPlane.registerMcpServer(
          parseInput(CreateMcpServerRequestSchema, await context.readBody())
        ),
        201
      )
    ),
    route("PATCH", "/api/mcp/servers/:id", async (context) =>
      json(
        controlPlane.patchMcpServer(
          param(context, "id"),
          parseInput(PatchMcpServerRequestSchema, await context.readBody())
        )
      )
    ),
    route("DELETE", "/api/mcp/servers/:id", (context) => {
      controlPlane.deleteMcpServer(param(context, "id"));
      return json({ deleted: true });
    }),
    route("POST", "/api/mcp/servers/:id/invoke", async (context) => {
      const outcome = await controlPlane.invokeMcpTool(
        param(context, "id"),
        parseInput(InvokeMcpToolRequestSchema, await context.readBody())
      );
      return json(outcome, outcome.status === "approval_required" ? 202 : 200);
    }),
    route("POST", "/api/mcp/servers/:id/discover", async (context) => {
      const body = parseInput(DiscoverMcpToolsRequestSchema, await context.readOptionalBody());
      if (body.apply) context.requireMcpDefinitionAccess();
      return json(await controlPlane.discoverMcpTools(param(context, "id"), body));
    })
  ];
}

export function createIntegrationRoutes(controlPlane: DurableControlPlane): readonly Route[] {
  return [
    route("GET", "/api/integrations/catalog", () => json(controlPlane.listIntegrations())),
    route("POST", "/api/integrations/install", async (context) =>
      json(
        await controlPlane.installIntegration(
          parseInput(InstallIntegrationRequestSchema, await context.readBody())
        ),
        201
      )
    )
  ];
}

export function createVaultRoutes(controlPlane: DurableControlPlane): readonly Route[] {
  return [
    route("GET", "/api/vault/secrets", () => json({ secrets: controlPlane.listVaultSecrets() })),
    route("POST", "/api/vault/secrets", async (context) =>
      json(
        controlPlane.createVaultSecret(
          parseInput(CreateVaultSecretRequestSchema, await context.readBody())
        ),
        201
      )
    ),
    route("POST", "/api/vault/secrets/:id/rotate", async (context) =>
      json(
        controlPlane.rotateVaultSecret(
          param(context, "id"),
          parseInput(RotateVaultSecretRequestSchema, await context.readBody())
        )
      )
    ),
    route("DELETE", "/api/vault/secrets/:id", (context) => {
      controlPlane.deleteVaultSecret(param(context, "id"));
      return json({ deleted: true });
    })
  ];
}

export function createHookRoutes(controlPlane: DurableControlPlane): readonly Route[] {
  return [
    route("GET", "/api/hooks", () => json({ hooks: controlPlane.listInferenceHooks() })),
    route("POST", "/api/hooks", async (context) =>
      json(
        controlPlane.createInferenceHook(
          parseInput(CreateInferenceHookRequestSchema, await context.readBody())
        ),
        201
      )
    ),
    route("PATCH", "/api/hooks/:id", async (context) =>
      json(
        controlPlane.patchInferenceHook(
          param(context, "id"),
          parseInput(PatchInferenceHookRequestSchema, await context.readBody())
        )
      )
    ),
    route("DELETE", "/api/hooks/:id", (context) => {
      controlPlane.deleteInferenceHook(param(context, "id"));
      return json({ deleted: true });
    }),
    route("POST", "/api/hooks/:id/rotate-secret", (context) =>
      json(controlPlane.rotateInferenceHookSecret(param(context, "id")))
    ),
    route("POST", "/api/hooks/:id/probe", async (context) =>
      json(await controlPlane.probeInferenceHook(param(context, "id")))
    )
  ];
}

export function createProviderEndpointRoutes(
  controlPlane: DurableControlPlane
): readonly Route[] {
  return [
    route("GET", "/api/provider-endpoints", () =>
      json({
        endpoints: controlPlane.listProviderEndpoints(),
        presets: PROVIDER_ENDPOINT_PRESETS
      })
    ),
    route("POST", "/api/provider-endpoints", async (context) =>
      json(
        controlPlane.createProviderEndpoint(
          parseInput(CreateProviderEndpointRequestSchema, await context.readBody())
        ),
        201
      )
    ),
    route("PATCH", "/api/provider-endpoints/:id", async (context) =>
      json(
        controlPlane.updateProviderEndpoint(
          param(context, "id"),
          parseInput(PatchProviderEndpointRequestSchema, await context.readBody())
        )
      )
    ),
    route("DELETE", "/api/provider-endpoints/:id", (context) => {
      controlPlane.deleteProviderEndpoint(param(context, "id"));
      return json({ deleted: true });
    }),
    route("POST", "/api/provider-endpoints/:id/test", async (context) =>
      json(await controlPlane.testProviderEndpoint(param(context, "id")))
    )
  ];
}
