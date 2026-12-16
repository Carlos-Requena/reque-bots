import {
  CreateVaultSecretRequestSchema,
  RotateVaultSecretRequestSchema,
  type CreateVaultSecretRequest,
  type RotateVaultSecretRequest,
  type VaultSecretMetadata
} from "@requena-bots/shared";
import { canonicalJson } from "./canonical.js";
import {
  controlPlaneCorrelation,
  newId,
  type CorrelationInput,
  type GovernanceContext
} from "./context.js";
import {
  canonicalizeEgressHosts,
  EgressDestinationError,
  parseEgressUrl,
  readBoundedText,
  readTextChunks,
  sendEgress
} from "./egress.js";
import { ControlPlaneError, describeError, parseInput } from "./errors.js";
import { REDACTED } from "./observability.js";
import type { VaultCipher } from "./vault-cipher.js";

const PROXY_TIMEOUT_MS = 30_000;
const MAX_PROXY_RESPONSE_BYTES = 10 * 1024 * 1024;
const MIN_ENCODED_FRAGMENT_CHARS = 10;
const REQUEST_FAILED = "Credentialed egress request failed.";
const HOST_REJECTED = "Egress host rejected by vault policy.";
const SAFE_RESPONSE_HEADERS = [
  "content-type",
  "content-length",
  "etag",
  "date",
  "cache-control",
  "x-request-id",
  "mcp-session-id"
];
const PROXY_OWNED_HEADERS = [
  "connection",
  "content-length",
  "expect",
  "host",
  "keep-alive",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade"
];
const HTTP_METHOD_RE = /^(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/;

function secretBinding(metadata: VaultSecretMetadata): string {
  return canonicalJson({
    purpose: "vault_secret",
    secretId: metadata.id,
    name: metadata.name,
    allowedHosts: metadata.allowedHosts,
    injectionHeader: metadata.injectionHeader,
    injectionPrefix: metadata.injectionPrefix
  });
}

/** Write-only secret storage. No method returns a stored value, its ciphertext, or any part of it. */
export class SecretVault {
  constructor(
    private readonly context: GovernanceContext,
    private readonly cipher: VaultCipher
  ) {}

  list(): readonly VaultSecretMetadata[] {
    return this.context.store.listVaultSecrets();
  }

  create(input: CreateVaultSecretRequest): VaultSecretMetadata {
    const { value, ...request } = parseInput(CreateVaultSecretRequestSchema, input);
    const { store } = this.context;
    const metadata: VaultSecretMetadata = {
      ...request,
      id: newId("secret"),
      allowedHosts: canonicalizeEgressHosts(request.allowedHosts, this.context.allowLoopback),
      createdAtIso: this.context.now().toISOString()
    };
    return store.transaction(() => {
      if (store.listVaultSecrets().some((secret) => secret.name === metadata.name)) {
        throw new ControlPlaneError("conflict", `A secret named '${metadata.name}' already exists.`);
      }
      const sealedValue = this.cipher.seal(value, secretBinding(metadata));
      store.insertVaultSecret({ metadata, sealedValue });
      this.auditChange(`Stored '${metadata.name}' for ${metadata.allowedHosts.join(", ")}.`);
      return metadata;
    });
  }

  rotate(id: string, input: RotateVaultSecretRequest): VaultSecretMetadata {
    const { value } = parseInput(RotateVaultSecretRequestSchema, input);
    const { store } = this.context;
    return store.transaction(() => {
      const { metadata } = this.require(id);
      const rotatedAtIso = this.context.now().toISOString();
      store.rotateVaultSecret(id, this.cipher.seal(value, secretBinding(metadata)), rotatedAtIso);
      this.auditChange(`Rotated '${metadata.name}'.`);
      return { ...metadata, rotatedAtIso };
    });
  }

  delete(id: string): void {
    this.context.store.transaction(() => {
      const { metadata } = this.require(id);
      this.context.store.deleteVaultSecret(id);
      this.auditChange(`Deleted '${metadata.name}'.`);
    });
  }

  private require(
    id: string
  ): NonNullable<ReturnType<GovernanceContext["store"]["getVaultSecret"]>> {
    const secret = this.context.store.getVaultSecret(id);
    if (secret === undefined) {
      throw new ControlPlaneError("not_found", `Unknown vault secret: ${id}`);
    }
    return secret;
  }

  private auditChange(summary: string): void {
    this.context.audit("vault_change", controlPlaneCorrelation(), `Vault: ${summary}`);
  }
}

function base64Fragments(value: Buffer): readonly string[] {
  return [0, 1, 2].map((offset) => {
    const encoded = Buffer.concat([Buffer.alloc(offset), value]).toString("base64");
    const start = Math.ceil((offset * 8) / 6);
    const end = Math.floor(((offset + value.length) * 8) / 6);
    return encoded.slice(start, end);
  });
}

function characterForms(char: string): readonly string[] {
  const hex = char.charCodeAt(0).toString(16).padStart(2, "0");
  return [
    `\\u00${hex}`,
    `\\u00${hex.toUpperCase()}`,
    `%${hex}`,
    `%${hex.toUpperCase()}`,
    `\\${char}`,
    char,
    ...(char === " " ? ["+"] : [])
  ];
}

function findEscapedEnd(
  text: string,
  start: number,
  secret: readonly (readonly string[])[]
): number | undefined {
  let end = start;
  for (const forms of secret) {
    const form = forms.find((candidate) => text.startsWith(candidate, end));
    if (form === undefined) {
      return undefined;
    }
    end += form.length;
  }
  return end;
}

function scrubEscaped(text: string, secret: readonly (readonly string[])[]): string {
  const leads = new Set(secret[0]?.map((form) => form.charAt(0)));
  let scrubbed = "";
  let copiedTo = 0;
  for (let index = 0; index < text.length; index += 1) {
    const end = leads.has(text.charAt(index)) ? findEscapedEnd(text, index, secret) : undefined;
    if (end !== undefined) {
      scrubbed += text.slice(copiedTo, index) + REDACTED;
      copiedTo = end;
      index = end - 1;
    }
  }
  return scrubbed + text.slice(copiedTo);
}

/**
 * Builds a function that removes a secret from text: raw, with any character JSON-escaped or
 * percent-encoded, in hex, and in base64 or base64url, including base64 of a longer string that
 * contains the secret.
 */
export function createSecretScrubber(secret: string): (text: string) => string {
  const bytes = Buffer.from(secret, "utf8");
  const base64 = [
    bytes.toString("base64"),
    ...base64Fragments(bytes).filter((part) => part.length >= MIN_ENCODED_FRAGMENT_CHARS)
  ];
  const variants = new Set([
    secret,
    bytes.toString("hex"),
    bytes.toString("hex").toUpperCase(),
    ...base64,
    ...base64.map((part) => part.replaceAll("+", "-").replaceAll("/", "_")),
    ...base64.map((part) => part.replaceAll("/", "\\/")),
    ...base64.map(encodeURIComponent)
  ]);
  const ordered = [...variants].toSorted((a, b) => b.length - a.length);
  const escapedForms = Array.from(secret, characterForms);
  return (text) =>
    scrubEscaped(
      ordered.reduce((current, part) => current.replaceAll(part, REDACTED), text),
      escapedForms
    );
}

/** `signal` replaces the default deadline of 30 seconds. */
export interface VaultEgressRequest {
  readonly secretId: string;
  readonly url: string;
  readonly method?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly signal?: AbortSignal;
  readonly correlation: CorrelationInput;
}

export interface VaultEgressResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly bodyText: string;
}

async function* scrubLines(
  chunks: AsyncIterable<string>,
  scrub: (text: string) => string
): AsyncGenerator<string, void, undefined> {
  let pending = "";
  for await (const chunk of chunks) {
    pending += chunk;
    const end = chunk.includes("\n") ? pending.lastIndexOf("\n") + 1 : 0;
    if (end > 0) {
      yield scrub(pending.slice(0, end));
      pending = pending.slice(end);
    }
  }
  yield scrub(pending);
}

async function* readScrubbed(
  response: Response,
  scrub: (text: string) => string,
  signal: AbortSignal,
  toFailure: (error: unknown) => ControlPlaneError
): AsyncGenerator<Uint8Array, void, undefined> {
  const encoder = new TextEncoder();
  try {
    const chunks = readTextChunks(response, MAX_PROXY_RESPONSE_BYTES, signal);
    for await (const text of scrubLines(chunks, scrub)) {
      yield encoder.encode(text);
    }
  } catch (error) {
    throw toFailure(error);
  }
}

function sanitizeResponse(
  response: Response,
  scrub: (text: string) => string,
  signal: AbortSignal,
  toFailure: (error: unknown) => ControlPlaneError
): Response {
  const { status, body } = response;
  const headers = SAFE_RESPONSE_HEADERS.flatMap((name): [string, string][] => {
    const value = response.headers.get(name);
    return value === null ? [] : [[name, scrub(value)]];
  });
  if (body === null) {
    return new Response(null, { status, headers });
  }
  const chunks = readScrubbed(response, scrub, signal, toFailure);
  const scrubbed = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const { done, value } = await chunks.next();
        if (done === true) {
          controller.close();
        } else {
          controller.enqueue(value);
        }
      },
      async cancel() {
        await chunks.return();
        if (!body.locked) {
          await body.cancel();
        }
      }
    },
    { highWaterMark: 0 }
  );
  return new Response(scrubbed, { status, headers });
}

/**
 * Phantom token proxy: callers name a secret by id, and its value exists only between decryption
 * and the outbound request. The destination must be an exact member of the hosts of the secret and
 * resolve to public addresses only, and redirects are refused.
 *
 * - `open` streams the answer, and `send` returns it whole. Both keep only a short allowlist of
 *   response headers and scrub the secret, line by line, from the headers and the body.
 * - Once a request may have left, every failure is one fixed message. The scrubbed cause goes to the
 *   audit log only, because the text of an upstream error is controlled by the upstream.
 */
export class VaultCredentialProxy {
  constructor(
    private readonly context: GovernanceContext,
    private readonly cipher: VaultCipher
  ) {}

  async send(request: VaultEgressRequest): Promise<VaultEgressResponse> {
    const signal = request.signal ?? AbortSignal.timeout(PROXY_TIMEOUT_MS);
    const response = await this.open({ ...request, signal });
    return {
      status: response.status,
      headers: Object.fromEntries(response.headers),
      bodyText: await readBoundedText(response, MAX_PROXY_RESPONSE_BYTES, signal).catch(() => {
        throw new ControlPlaneError("upstream_failed", REQUEST_FAILED);
      })
    };
  }

  async open(request: VaultEgressRequest): Promise<Response> {
    let host = "an invalid destination";
    let scrub = (text: string): string => text;
    let isSending = false;
    const signal = AbortSignal.any([
      request.signal ?? AbortSignal.timeout(PROXY_TIMEOUT_MS),
      this.context.shutdown
    ]);
    try {
      const target = parseEgressUrl(request.url, this.context.allowLoopback);
      ({ host } = target);
      const stored = this.context.store.getVaultSecret(request.secretId);
      if (stored === undefined) {
        throw new ControlPlaneError("not_found", "Unknown vault secret.");
      }
      const { metadata, sealedValue } = stored;
      const secret = this.cipher.open(sealedValue, secretBinding(metadata));
      scrub = createSecretScrubber(secret);
      if (!metadata.allowedHosts.includes(host)) {
        throw new EgressDestinationError(
          "forbidden",
          `'${host}' is not an allowed host of the secret '${metadata.name}'.`
        );
      }
      const headers = this.buildHeaders(request, metadata, secret);
      const method = this.parseMethod(request.method);
      this.context.store.touchVaultSecret(metadata.id, this.context.now().toISOString());

      isSending = true;
      const response = await sendEgress(this.context, {
        url: target.url,
        method,
        headers,
        ...(request.body === undefined ? {} : { body: request.body }),
        signal
      });
      this.record(request, host, "allowed", `Sent '${metadata.name}' to ${host}.`);
      return sanitizeResponse(response, scrub, signal, (error) =>
        this.fail(request, host, scrub, error)
      );
    } catch (error) {
      const isSafeInputError =
        !isSending &&
        !(error instanceof EgressDestinationError) &&
        error instanceof ControlPlaneError &&
        (error.code === "not_found" || error.code === "invalid");
      const failure = this.fail(request, host, scrub, error);
      throw isSafeInputError
        ? new ControlPlaneError(failure.code, scrub(describeError(error)))
        : failure;
    }
  }

  private fail(
    request: VaultEgressRequest,
    host: string,
    scrub: (text: string) => string,
    error: unknown
  ): ControlPlaneError {
    const reason = error instanceof ControlPlaneError ? scrub(error.message) : REQUEST_FAILED;
    this.record(request, host, "blocked", `Request to ${host} failed or was blocked: ${reason}`);
    return new ControlPlaneError(
      error instanceof ControlPlaneError ? error.code : "upstream_failed",
      error instanceof EgressDestinationError ? HOST_REJECTED : REQUEST_FAILED
    );
  }

  private buildHeaders(
    request: VaultEgressRequest,
    metadata: VaultSecretMetadata,
    secret: string
  ): Readonly<Record<string, string>> {
    const headers = Object.fromEntries(
      Object.entries(request.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value])
    );
    const reserved = [...PROXY_OWNED_HEADERS, metadata.injectionHeader];
    const conflict = reserved.find((name) => name in headers);
    if (conflict !== undefined) {
      throw new ControlPlaneError("invalid", `The caller cannot set '${conflict}'.`);
    }
    return { ...headers, [metadata.injectionHeader]: metadata.injectionPrefix + secret };
  }

  private parseMethod(method = "GET"): string {
    if (!HTTP_METHOD_RE.test(method)) {
      throw new ControlPlaneError("invalid", "Unsupported HTTP method.");
    }
    return method;
  }

  private record(
    request: VaultEgressRequest,
    host: string,
    outcome: "allowed" | "blocked",
    summary: string
  ): void {
    this.context.audit("vault_access", request.correlation, `Vault: ${summary}`);
    this.context.recordAction({
      eventKind: "vault_egress",
      correlation: request.correlation,
      metadata: {
        "requena.vault.entry_id": request.secretId,
        "requena.vault.outcome": outcome,
        "server.address": host
      }
    });
  }
}
