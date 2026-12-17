import {
  InstallIntegrationRequestSchema,
  InstallIntegrationResultSchema,
  INTEGRATION_CATALOG,
  type InstallIntegrationRequest,
  type InstallIntegrationResult,
  type IntegrationCatalogEntry,
  type IntegrationCatalogView,
  type McpDiscoveryResult,
  type McpServerRecord,
  type VaultSecretMetadata
} from "@requena-bots/shared";
import { controlPlaneCorrelation, newId, type GovernanceContext } from "./context.js";
import { parseEgressUrl } from "./egress.js";
import { ControlPlaneError, describeError, parseInput } from "./errors.js";
import type { McpGateway } from "./mcp-gateway.js";
import { redactSecrets } from "./observability.js";
import type { SecretVault } from "./vault.js";

export interface IntegrationCatalogDeps {
  readonly context: GovernanceContext;
  readonly allowStdioServers: boolean;
  readonly vault: SecretVault;
  readonly mcp: McpGateway;
}

export interface IntegrationCatalogSnapshot {
  readonly integrations: readonly IntegrationCatalogView[];
  readonly allowStdioMcpServers: boolean;
}

function findEntry(id: string): IntegrationCatalogEntry {
  const entry = INTEGRATION_CATALOG.find((item) => item.id === id);
  if (entry === undefined) {
    throw new ControlPlaneError("not_found", `Unknown catalog integration: ${id}`);
  }
  return entry;
}

const MAX_VAULT_SECRET_NAME_CHARS = 128;
const MAX_DISCOVERY_ERROR_CHARS = 500;

function uniqueVaultSecretName(existingNames: ReadonlySet<string>, serverId: string): string {
  const base = `integration-${serverId}`.slice(0, MAX_VAULT_SECRET_NAME_CHARS);
  if (!existingNames.has(base)) {
    return base;
  }
  const suffix = `-${newId("key").slice(-8)}`;
  return `${base.slice(0, MAX_VAULT_SECRET_NAME_CHARS - suffix.length)}${suffix}`;
}

/**
 * Curated 1-click integration installer. Atomically provisions Write-Only Vault credentials and
 * governed MCP server registrations, with optional dynamic `tools/list` discovery.
 */
export class IntegrationCatalogService {
  constructor(private readonly deps: IntegrationCatalogDeps) {}

  listCatalog(): IntegrationCatalogSnapshot {
    const servers = this.deps.mcp.listServers();
    const integrations: IntegrationCatalogView[] = INTEGRATION_CATALOG.map((entry) => {
      const installedServerIds = servers
        .filter(
          (server) =>
            server.id === entry.defaultServerId ||
            server.id.startsWith(`${entry.defaultServerId}-`) ||
            (entry.defaultEndpointUrl !== undefined && server.endpointUrl === entry.defaultEndpointUrl)
        )
        .map((server) => server.id);
      return {
        ...entry,
        installedServerIds
      };
    });
    return {
      integrations,
      allowStdioMcpServers: this.deps.allowStdioServers
    };
  }

  async install(input: InstallIntegrationRequest): Promise<InstallIntegrationResult> {
    const request = parseInput(InstallIntegrationRequestSchema, input);
    const entry = findEntry(request.integrationId);
    const serverId = request.serverId ?? entry.defaultServerId;
    const name = request.name ?? entry.name;

    if (entry.transport === "stdio") {
      if (!this.deps.allowStdioServers) {
        throw new ControlPlaneError(
          "forbidden",
          `Integration '${entry.name}' uses stdio and requires starting the daemon with --allow-stdio-mcp.`
        );
      }
      if (
        request.endpointUrl !== undefined ||
        request.apiKey !== undefined ||
        request.vaultSecretId !== undefined ||
        request.vaultHeader !== undefined ||
        request.vaultPrefix !== undefined
      ) {
        throw new ControlPlaneError(
          "invalid",
          `stdio integration '${entry.name}' does not accept HTTP endpoint or vault credential options.`
        );
      }
      const command = request.command ?? entry.defaultCommand;
      if (command === undefined) {
        throw new ControlPlaneError("invalid", `Integration '${entry.name}' requires a command.`);
      }
      let args: string[];
      if (request.command === undefined) {
        const extraArgs = request.args ?? [];
        if (entry.id === "filesystem_stdio") {
          if (extraArgs.length === 0) {
            throw new ControlPlaneError(
              "invalid",
              "Local Filesystem integration requires at least one allowed directory path in args."
            );
          }
          if (extraArgs.some((arg) => arg.trim().length === 0 || arg.startsWith("-"))) {
            throw new ControlPlaneError(
              "invalid",
              "Allowed directory paths cannot be blank or start with '-'."
            );
          }
        }
        args = [...(entry.defaultArgs ?? []), ...extraArgs];
      } else {
        args = request.args ?? [];
      }
      const server = this.deps.context.store.transaction(() => {
        const registered = this.deps.mcp.registerServer({
          id: serverId,
          name,
          transport: "stdio",
          command,
          args,
          networkPolicy: "allow_all",
          allowedHosts: [],
          enabled: true,
          tools: [...entry.starterTools]
        });
        this.deps.context.audit(
          "integration_installed",
          controlPlaneCorrelation(),
          `Installed catalog integration '${entry.id}' as stdio MCP server '${registered.id}'.`
        );
        return registered;
      });
      return this.finishInstall(entry.id, server, undefined, request.discoverTools);
    }

    if (request.command !== undefined || request.args !== undefined) {
      throw new ControlPlaneError(
        "invalid",
        `HTTP integration '${entry.name}' does not accept stdio command or args.`
      );
    }
    const rawEndpoint = request.endpointUrl ?? entry.defaultEndpointUrl;
    if (rawEndpoint === undefined) {
      throw new ControlPlaneError(
        "invalid",
        `Integration '${entry.name}' requires an endpointUrl.`
      );
    }
    const target = parseEgressUrl(rawEndpoint, this.deps.context.allowLoopback);
    if (entry.requiresApiKey && request.apiKey === undefined && request.vaultSecretId === undefined) {
      throw new ControlPlaneError(
        "invalid",
        `Integration '${entry.name}' requires either an apiKey or an existing vaultSecretId.`
      );
    }
    if (
      request.apiKey === undefined &&
      (request.vaultHeader !== undefined || request.vaultPrefix !== undefined)
    ) {
      throw new ControlPlaneError(
        "invalid",
        "vaultHeader and vaultPrefix apply only when creating a new secret with apiKey."
      );
    }

    const { server, vaultSecret } = this.deps.context.store.transaction(() => {
      let createdSecret: VaultSecretMetadata | undefined;
      let secretId = request.vaultSecretId;
      if (request.apiKey !== undefined) {
        const existingNames = new Set(
          this.deps.context.store.listVaultSecrets().map((secret) => secret.name)
        );
        createdSecret = this.deps.vault.create({
          name: uniqueVaultSecretName(existingNames, serverId),
          value: request.apiKey,
          allowedHosts: [target.host],
          injectionHeader: request.vaultHeader ?? entry.vaultHeader ?? "authorization",
          injectionPrefix: request.vaultPrefix ?? entry.vaultPrefix ?? "Bearer "
        });
        secretId = createdSecret.id;
      }
      const registered = this.deps.mcp.registerServer({
        id: serverId,
        name,
        transport: "streamable_http",
        endpointUrl: target.url,
        ...(secretId === undefined ? {} : { vaultSecretId: secretId }),
        networkPolicy: "allowlist",
        allowedHosts: [target.host],
        enabled: true,
        tools: [...entry.starterTools]
      });
      this.deps.context.audit(
        "integration_installed",
        controlPlaneCorrelation(),
        `Installed catalog integration '${entry.id}' as MCP server '${registered.id}' (${target.host}).`
      );
      return { server: registered, vaultSecret: createdSecret };
    });

    return this.finishInstall(entry.id, server, vaultSecret, request.discoverTools);
  }

  private async finishInstall(
    integrationId: IntegrationCatalogEntry["id"],
    server: McpServerRecord,
    vaultSecret: VaultSecretMetadata | undefined,
    discoverTools: boolean
  ): Promise<InstallIntegrationResult> {
    let discovery: McpDiscoveryResult | undefined;
    let discoveryError: string | undefined;
    let finalServer = server;
    if (discoverTools) {
      try {
        discovery = await this.deps.mcp.discoverTools(server.id, { apply: true });
        finalServer = this.deps.context.store.getMcpServer(server.id) ?? server;
      } catch (error) {
        discoveryError = redactSecrets(describeError(error).slice(0, MAX_DISCOVERY_ERROR_CHARS));
      }
    }
    return InstallIntegrationResultSchema.parse({
      integrationId,
      server: finalServer,
      ...(vaultSecret === undefined ? {} : { vaultSecret }),
      ...(discovery === undefined ? {} : { discovery }),
      ...(discoveryError === undefined ? {} : { discoveryError })
    });
  }
}
