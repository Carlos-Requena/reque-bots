import {
  AnthropicApiAdapter,
  OpenAiCompatibleAdapter,
  type HttpProviderAdapter,
  type HttpProviderTransport
} from "@requena-bots/providers";
import {
  CreateProviderEndpointRequestSchema,
  PatchProviderEndpointRequestSchema,
  ProviderEndpointRecordSchema,
  ProviderEndpointTestResultSchema,
  type CreateProviderEndpointRequest,
  type PatchProviderEndpointRequest,
  type ProviderEndpointKind,
  type ProviderEndpointRecord,
  type ProviderEndpointTestResult
} from "@requena-bots/shared";
import {
  controlPlaneCorrelation,
  newId,
  type CorrelationInput,
  type GovernanceContext
} from "./context.js";
import { EgressDestinationError, parseEgressUrl, sendEgress } from "./egress.js";
import { ControlPlaneError, parseInput } from "./errors.js";
import { redactSecrets } from "./observability.js";
import type { VaultCredentialProxy } from "./vault.js";

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "localhost"]);
const COMMON_ADAPTER_HEADERS: ReadonlySet<string> = new Set([
  "accept",
  "accept-encoding",
  "content-type"
]);
const ANTHROPIC_ADAPTER_HEADERS: ReadonlySet<string> = new Set([
  "accept",
  "accept-encoding",
  "content-type",
  "anthropic-version"
]);

interface ValidatedBaseUrl {
  readonly baseUrl: string;
  readonly host: string;
}

function normalizeAndValidateBaseUrl(
  rawUrl: string,
  allowLoopback: boolean,
  contextAllowLoopback: boolean
): ValidatedBaseUrl {
  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  if (trimmed.length === 0 || /[?#\\\s]/.test(trimmed)) {
    throw new ControlPlaneError(
      "invalid",
      "The provider endpoint baseUrl must be a plain URL without query strings, fragments, or whitespace."
    );
  }
  const parsed = parseEgressUrl(trimmed, allowLoopback || contextAllowLoopback);
  const normalized = parsed.url.replace(/\/+$/, "");
  if (normalized !== trimmed) {
    throw new ControlPlaneError(
      "invalid",
      "The provider endpoint baseUrl must already be canonical without dot segments or trailing query data."
    );
  }
  const url = new URL(parsed.url);
  if (url.search.length > 0 || url.hash.length > 0) {
    throw new ControlPlaneError(
      "invalid",
      "The provider endpoint baseUrl cannot contain query parameters or fragments."
    );
  }
  if (allowLoopback) {
    if (!LOOPBACK_HOSTS.has(parsed.host)) {
      throw new ControlPlaneError(
        "invalid",
        "Loopback provider endpoints must target 127.0.0.1 or localhost."
      );
    }
    return { baseUrl: normalized, host: parsed.host };
  }
  const strict = parseEgressUrl(normalized, contextAllowLoopback);
  return { baseUrl: strict.url.replace(/\/+$/, ""), host: strict.host };
}

/**
 * Manages stored local and cloud HTTP provider endpoints with SSRF protection and Write-Only Vault
 * credential injection.
 */
export class ProviderEndpointManager {
  constructor(
    private readonly context: GovernanceContext,
    private readonly credentials: VaultCredentialProxy
  ) {}

  list(): readonly ProviderEndpointRecord[] {
    return this.context.store.listProviderEndpoints();
  }

  get(id: string): ProviderEndpointRecord {
    const endpoint = this.context.store.getProviderEndpoint(id);
    if (endpoint === undefined) {
      throw new ControlPlaneError("not_found", `Unknown provider endpoint: ${id}`);
    }
    return endpoint;
  }

  create(input: CreateProviderEndpointRequest): ProviderEndpointRecord {
    const request = parseInput(CreateProviderEndpointRequestSchema, input);
    const validated = this.validateEndpointConfig(
      request.baseUrl,
      request.allowLoopback,
      request.kind,
      request.vaultSecretId
    );
    const nowIso = this.context.now().toISOString();
    const record = ProviderEndpointRecordSchema.parse({
      id: request.id ?? newId("endpoint"),
      name: request.name,
      preset: request.preset,
      kind: request.kind,
      baseUrl: validated.baseUrl,
      defaultModel: request.defaultModel,
      ...(request.vaultSecretId === undefined ? {} : { vaultSecretId: request.vaultSecretId }),
      allowLoopback: request.allowLoopback,
      enabled: request.enabled,
      createdAtIso: nowIso,
      updatedAtIso: nowIso
    });
    return this.context.store.transaction(() => {
      if (this.context.store.getProviderEndpoint(record.id) !== undefined) {
        throw new ControlPlaneError("conflict", `Provider endpoint already exists: ${record.id}`);
      }
      if (this.context.store.listProviderEndpoints().some((entry) => entry.name === record.name)) {
        throw new ControlPlaneError(
          "conflict",
          `A provider endpoint named '${record.name}' already exists.`
        );
      }
      this.assertVaultBinding(record.vaultSecretId, validated.host, record.kind);
      this.context.store.insertProviderEndpoint(record);
      this.auditChange(
        `Registered provider endpoint '${record.name}' (${record.preset}/${record.kind}) for ${validated.host}.`
      );
      return record;
    });
  }

  update(id: string, input: PatchProviderEndpointRequest): ProviderEndpointRecord {
    const patch = parseInput(PatchProviderEndpointRequestSchema, input);
    return this.context.store.transaction(() => {
      const current = this.get(id);
      const nextKind = patch.kind ?? current.kind;
      const nextAllowLoopback = patch.allowLoopback ?? current.allowLoopback;
      const nextBaseUrlRaw = patch.baseUrl ?? current.baseUrl;
      const nextVaultSecretId =
        patch.vaultSecretId === undefined
          ? current.vaultSecretId
          : (patch.vaultSecretId ?? undefined);
      const validated = this.validateEndpointConfig(
        nextBaseUrlRaw,
        nextAllowLoopback,
        nextKind,
        nextVaultSecretId
      );
      const nextName = patch.name ?? current.name;
      if (
        nextName !== current.name &&
        this.context.store
          .listProviderEndpoints()
          .some((entry) => entry.id !== id && entry.name === nextName)
      ) {
        throw new ControlPlaneError(
          "conflict",
          `A provider endpoint named '${nextName}' already exists.`
        );
      }
      const bindingChanged =
        nextVaultSecretId !== current.vaultSecretId ||
        validated.baseUrl !== current.baseUrl ||
        nextKind !== current.kind ||
        nextAllowLoopback !== current.allowLoopback ||
        (patch.enabled === true && !current.enabled);
      if (bindingChanged) {
        this.assertVaultBinding(nextVaultSecretId, validated.host, nextKind);
      }
      const updated = ProviderEndpointRecordSchema.parse({
        id: current.id,
        name: nextName,
        preset: patch.preset ?? current.preset,
        kind: nextKind,
        baseUrl: validated.baseUrl,
        defaultModel: patch.defaultModel ?? current.defaultModel,
        ...(nextVaultSecretId === undefined ? {} : { vaultSecretId: nextVaultSecretId }),
        allowLoopback: nextAllowLoopback,
        enabled: patch.enabled ?? current.enabled,
        createdAtIso: current.createdAtIso,
        updatedAtIso: this.context.now().toISOString()
      });
      this.context.store.updateProviderEndpoint(updated);
      this.auditChange(`Updated provider endpoint '${updated.name}': ${Object.keys(patch).join(", ")}.`);
      return updated;
    });
  }

  delete(id: string): void {
    this.context.store.transaction(() => {
      const current = this.get(id);
      const referencing = this.context.store
        .listBots()
        .filter(
          (bot) =>
            bot.providerEndpointId === id ||
            (bot.fallbackChain?.some((target) => target.endpointId === id) ?? false)
        );
      if (referencing.length > 0) {
        const names = referencing.map((bot) => bot.id).join(", ");
        throw new ControlPlaneError(
          "conflict",
          `Provider endpoint '${id}' is still referenced by bots: ${names}.`
        );
      }
      this.context.store.deleteProviderEndpoint(id);
      this.auditChange(`Deleted provider endpoint '${current.name}'.`);
    });
  }

  createAdapter(
    endpointId: string,
    correlation: CorrelationInput,
    allowVaultEndpoints = true
  ): { readonly endpoint: ProviderEndpointRecord; readonly adapter: HttpProviderAdapter } {
    const endpoint = this.get(endpointId);
    if (!endpoint.enabled) {
      throw new ControlPlaneError(
        "conflict",
        `Provider endpoint '${endpoint.name}' is disabled.`
      );
    }
    if (!allowVaultEndpoints && endpoint.vaultSecretId !== undefined) {
      throw new ControlPlaneError(
        "forbidden",
        "A verified bearer token is required to call a vault-backed provider endpoint."
      );
    }
    const validated = this.validateEndpointConfig(
      endpoint.baseUrl,
      endpoint.allowLoopback,
      endpoint.kind,
      endpoint.vaultSecretId
    );
    const transport = this.buildTransport(endpoint, validated.baseUrl, correlation);
    const adapterOptions = {
      baseUrl: validated.baseUrl,
      defaultModel: endpoint.defaultModel,
      transport,
      now: () => this.context.now().getTime()
    };
    const adapter: HttpProviderAdapter =
      endpoint.kind === "anthropic_api"
        ? new AnthropicApiAdapter(adapterOptions)
        : new OpenAiCompatibleAdapter(adapterOptions);
    return { endpoint, adapter };
  }

  async test(id: string): Promise<ProviderEndpointTestResult> {
    const endpoint = this.get(id);
    const validated = this.validateEndpointConfig(
      endpoint.baseUrl,
      endpoint.allowLoopback,
      endpoint.kind,
      endpoint.vaultSecretId
    );
    const correlation = controlPlaneCorrelation();
    const transport = this.buildTransport(endpoint, validated.baseUrl, correlation);
    const adapterOptions = {
      baseUrl: validated.baseUrl,
      defaultModel: endpoint.defaultModel,
      transport,
      now: () => this.context.now().getTime()
    };
    const adapter: HttpProviderAdapter =
      endpoint.kind === "anthropic_api"
        ? new AnthropicApiAdapter(adapterOptions)
        : new OpenAiCompatibleAdapter(adapterOptions);
    const health = await adapter.checkHealth(this.context.shutdown);
    const result = ProviderEndpointTestResultSchema.parse({
      endpointId: endpoint.id,
      ok: health.ok,
      ...(health.statusCode === undefined ? {} : { statusCode: health.statusCode }),
      detail: redactSecrets(health.detail),
      discoveredModels: [...health.discoveredModels],
      latencyMs: health.latencyMs
    });
    this.auditChange(
      `Tested provider endpoint '${endpoint.name}': ${result.ok ? "ok" : "failed"} (${result.latencyMs}ms).`
    );
    return result;
  }

  private validateEndpointConfig(
    rawUrl: string,
    allowLoopback: boolean,
    kind: ProviderEndpointKind,
    vaultSecretId: string | undefined
  ): ValidatedBaseUrl {
    if (allowLoopback && vaultSecretId !== undefined) {
      throw new ControlPlaneError(
        "invalid",
        "Loopback provider endpoints cannot attach a vault secret."
      );
    }
    const validated = normalizeAndValidateBaseUrl(
      rawUrl,
      allowLoopback,
      this.context.allowLoopback
    );
    if (kind === "anthropic_api" && allowLoopback && !this.context.allowLoopback) {
      throw new ControlPlaneError(
        "invalid",
        "Anthropic API endpoints must use an HTTPS host rather than loopback."
      );
    }
    return validated;
  }

  private assertVaultBinding(
    vaultSecretId: string | undefined,
    host: string,
    kind: ProviderEndpointKind
  ): void {
    if (vaultSecretId === undefined) {
      return;
    }
    const secret = this.context.store.getVaultSecret(vaultSecretId);
    if (secret === undefined) {
      throw new ControlPlaneError("not_found", `Unknown vault secret: ${vaultSecretId}`);
    }
    if (!secret.metadata.allowedHosts.includes(host)) {
      throw new ControlPlaneError(
        "forbidden",
        `Vault secret '${secret.metadata.name}' does not allow host '${host}'.`
      );
    }
    const adapterHeaders =
      kind === "anthropic_api" ? ANTHROPIC_ADAPTER_HEADERS : COMMON_ADAPTER_HEADERS;
    if (adapterHeaders.has(secret.metadata.injectionHeader)) {
      throw new ControlPlaneError(
        "invalid",
        `Provider vault secrets cannot inject the adapter-owned header '${secret.metadata.injectionHeader}'.`
      );
    }
  }

  private buildTransport(
    endpoint: ProviderEndpointRecord,
    normalizedBaseUrl: string,
    correlation: CorrelationInput
  ): HttpProviderTransport {
    return async (request) => {
      if (!request.url.startsWith(`${normalizedBaseUrl}/`)) {
        throw new EgressDestinationError(
          "forbidden",
          "Provider request URL escaped the configured endpoint baseUrl."
        );
      }
      if (endpoint.vaultSecretId !== undefined) {
        return this.credentials.open({
          secretId: endpoint.vaultSecretId,
          url: request.url,
          method: request.method,
          headers: request.headers,
          ...(request.body === undefined ? {} : { body: request.body }),
          signal: request.signal,
          correlation
        });
      }
      if (endpoint.allowLoopback) {
        const parsed = parseEgressUrl(request.url, true);
        if (!LOOPBACK_HOSTS.has(parsed.host)) {
          throw new EgressDestinationError(
            "forbidden",
            "Loopback provider endpoints may only contact 127.0.0.1 or localhost."
          );
        }
      }
      return sendEgress(
        {
          ...this.context,
          allowLoopback: this.context.allowLoopback || endpoint.allowLoopback
        },
        {
          url: request.url,
          method: request.method,
          headers: request.headers,
          ...(request.body === undefined ? {} : { body: request.body }),
          signal: request.signal
        }
      );
    };
  }

  private auditChange(summary: string): void {
    this.context.audit("provider_endpoint_change", controlPlaneCorrelation(), summary);
  }
}
