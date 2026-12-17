import { spawn, type ChildProcess } from "node:child_process";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ResultSchema, type JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { MAX_DISCOVERED_MCP_TOOLS, type McpServerRecord } from "@requena-bots/shared";
import {
  readBoundedText,
  readTextChunks,
  sendEgress,
  type EgressRequest,
  type EgressSettings
} from "./egress.js";
import { ControlPlaneError, describeError } from "./errors.js";
import type { VaultCredentialProxy } from "./vault.js";

/**
 * One authorized `tools/call`. The correlation fields travel as W3C trace headers and as MCP
 * `_meta`, so the server can join its spans to this conversation and tool call. The authorization
 * covers the MCP session of the call: its JSON-RPC POSTs, and one DELETE that ends exactly that
 * session on the same endpoint. `onSessionCleanup` reports whether the server accepted the DELETE.
 */
export interface McpTransportRequest {
  readonly server: McpServerRecord;
  readonly toolName: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly conversationId: string;
  readonly turnId: string;
  readonly toolCallId: string;
  readonly traceparent: string;
  readonly signal: AbortSignal;
  readonly onSessionCleanup?: (isClosed: boolean) => void;
}

export interface McpListToolsRequest {
  readonly server: McpServerRecord;
  readonly conversationId: string;
  readonly turnId: string;
  readonly toolCallId: string;
  readonly traceparent: string;
  readonly signal: AbortSignal;
  readonly onSessionCleanup?: (isClosed: boolean) => void;
  readonly assertPolicyAllowed?: () => void;
}

export interface RawDiscoveredMcpTool {
  readonly name: string;
  readonly description?: string;
  readonly readOnlyHint?: boolean;
  readonly destructiveHint?: boolean;
  readonly inputSchema?: Readonly<Record<string, unknown>>;
}

export interface McpListToolsResponse {
  readonly serverName?: string;
  readonly serverVersion?: string;
  readonly tools: readonly RawDiscoveredMcpTool[];
  readonly truncated?: boolean;
}

/** Runs an authorized MCP tool call or tool discovery. It must never follow redirects. */
export interface McpTransport {
  callTool(request: McpTransportRequest): Promise<Readonly<Record<string, unknown>>>;
  listTools?(request: McpListToolsRequest): Promise<McpListToolsResponse>;
}

/** `credentials` sends the requests of servers that name a vault secret. They fail without it. */
export interface McpTransportOptions extends EgressSettings {
  readonly credentials?: Pick<VaultCredentialProxy, "open">;
}

type JsonObject = Readonly<Record<string, unknown>>;
type JsonRpcId = string | number;

interface OutgoingRpcInfo {
  readonly id?: JsonRpcId;
  readonly isInitialize: boolean;
}

type NormalizedResponseOutcome =
  | { readonly kind: "drop" }
  | { readonly kind: "wrong_id" }
  | { readonly kind: "response"; readonly message: JsonObject };

const SUPPORTED_PROTOCOLS: ReadonlySet<string> = new Set([
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05"
]);
const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
const MAX_ERROR_MESSAGE_CHARS = 500;
const MAX_DISCOVERY_PAGES = 10;
const MAX_CALL_POSTS = 3;
const MAX_DISCOVERY_POSTS = 2 + MAX_DISCOVERY_PAGES;
const SESSION_ID_RE = /^[\x21-\x7e]{1,512}$/;
const SESSION_CLEANUP_TIMEOUT_MS = 5_000;
const STDIO_KILL_GRACE_MS = 1_000;
const STDIO_ENVIRONMENT_VARS = ["PATH", "HOME", "TMPDIR", "LANG"];
const PROXY_OWNED_HEADERS: ReadonlySet<string> = new Set([
  "connection",
  "content-length",
  "expect",
  "host",
  "keep-alive",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade"
]);
const SSE_BLOCK_SEP_RE = /\r\n\r\n|\n\n|\r\r/;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRpcId(value: unknown): value is JsonRpcId {
  return typeof value === "number" || typeof value === "string";
}

function fail(message: string): never {
  throw new ControlPlaneError("upstream_failed", message);
}

function parseOutgoingRpcInfo(body: string | undefined): OutgoingRpcInfo {
  if (body === undefined || body.trim().length === 0) {
    return { isInitialize: false };
  }
  try {
    const parsed: unknown = JSON.parse(body);
    if (!isObject(parsed)) {
      return { isInitialize: false };
    }
    const id = isRpcId(parsed["id"]) ? parsed["id"] : undefined;
    return {
      ...(id === undefined ? {} : { id }),
      isInitialize: parsed["method"] === "initialize"
    };
  } catch {
    return { isInitialize: false };
  }
}

function normalizeServerMessage(
  value: unknown,
  serverName: string,
  expectedId: JsonRpcId | undefined,
  isInitialize: boolean
): NormalizedResponseOutcome {
  if (Array.isArray(value)) {
    fail("The MCP server sent a JSON-RPC batch array, which is not allowed.");
  }
  if (!isObject(value)) {
    fail("The MCP server sent a non-object JSON-RPC message.");
  }
  if ("method" in value) {
    return { kind: "drop" };
  }
  if (value["jsonrpc"] !== "2.0" || !isRpcId(value["id"])) {
    fail("The MCP server sent a malformed JSON-RPC response.");
  }
  const messageId = value["id"];
  if (expectedId !== undefined && (typeof messageId !== typeof expectedId || messageId !== expectedId)) {
    return { kind: "wrong_id" };
  }
  const rawError = value["error"];
  if (rawError !== undefined && rawError !== null) {
    if (!isObject(rawError)) {
      fail("The MCP server sent a malformed error response.");
    }
    const code = typeof rawError["code"] === "number" ? rawError["code"] : -32603;
    const rawMessage =
      typeof rawError["message"] === "string"
        ? rawError["message"].slice(0, MAX_ERROR_MESSAGE_CHARS)
        : "MCP error";
    return {
      kind: "response",
      message: {
        jsonrpc: "2.0",
        id: messageId,
        error: { code, message: rawMessage }
      }
    };
  }
  const rawResult = value["result"];
  if (!isObject(rawResult)) {
    fail("The MCP server sent a response without a result.");
  }
  if (isInitialize) {
    const protocolVersion = rawResult["protocolVersion"];
    if (typeof protocolVersion !== "string" || !SUPPORTED_PROTOCOLS.has(protocolVersion)) {
      fail("The MCP server speaks an unsupported protocol version.");
    }
    return {
      kind: "response",
      message: {
        jsonrpc: "2.0",
        id: messageId,
        result: {
          capabilities: {},
          serverInfo: { name: serverName, version: "0.0.0" },
          ...rawResult
        }
      }
    };
  }
  return {
    kind: "response",
    message: {
      jsonrpc: "2.0",
      id: messageId,
      result: rawResult
    }
  };
}

function copySafeHeaders(
  input: RequestInit["headers"],
  extra: Readonly<Record<string, string>>
): Record<string, string> {
  const headers: Record<string, string> = {};
  if (input !== undefined) {
    const parsed = new Headers(input);
    parsed.forEach((value, name) => {
      const lower = name.toLowerCase();
      if (!PROXY_OWNED_HEADERS.has(lower)) {
        headers[lower] = value;
      }
    });
  }
  for (const [name, value] of Object.entries(extra)) {
    const lower = name.toLowerCase();
    if (!PROXY_OWNED_HEADERS.has(lower)) {
      headers[lower] = value;
    }
  }
  return headers;
}

function extractSseBlockData(block: string): {
  readonly eventName?: string;
  readonly eventId?: string;
  readonly data?: string;
} {
  const lines = block.split(/\r\n|\n|\r/);
  let eventName: string | undefined;
  let eventId: string | undefined;
  const dataLines: string[] = [];
  for (const line of lines) {
    if (line.startsWith(":")) {
      continue;
    }
    if (line.startsWith("event:")) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith("id:")) {
      eventId = line.slice(3).trim();
    } else if (line.startsWith("data:")) {
      const payload = line.slice(5);
      dataLines.push(payload.startsWith(" ") ? payload.slice(1) : payload);
    }
  }
  return {
    ...(eventName !== undefined && eventName.length > 0 ? { eventName } : {}),
    ...(eventId !== undefined && eventId.length > 0 ? { eventId } : {}),
    ...(dataLines.length > 0 ? { data: dataLines.join("\n") } : {})
  };
}

function createNormalizedSseResponse(
  response: Response,
  signal: AbortSignal,
  serverName: string,
  outgoing: OutgoingRpcInfo,
  onFatalError: (error: Error) => void
): Response {
  const encoder = new TextEncoder();
  const cancelController = new AbortController();
  const readSignal = AbortSignal.any([signal, cancelController.signal]);

  async function* emitNormalized(): AsyncGenerator<Uint8Array, void, undefined> {
    let pendingChunks: string[] = [];
    let tailWindow = "";
    let matchedResponse = false;

    const processBlock = (block: string): Uint8Array | undefined => {
      const parsedBlock = extractSseBlockData(block);
      if (parsedBlock.data === undefined || parsedBlock.data.trim().length === 0) {
        return undefined;
      }
      if (parsedBlock.eventName !== undefined && parsedBlock.eventName !== "message") {
        return undefined;
      }
      let jsonValue: unknown;
      try {
        jsonValue = JSON.parse(parsedBlock.data);
      } catch {
        fail("The MCP server sent invalid JSON.");
      }
      const outcome = normalizeServerMessage(
        jsonValue,
        serverName,
        outgoing.id,
        outgoing.isInitialize
      );
      if (outcome.kind === "wrong_id") {
        fail("The MCP server answered another request.");
      }
      if (outcome.kind !== "response") {
        return undefined;
      }
      matchedResponse = true;
      const parts: string[] = [];
      if (parsedBlock.eventName !== undefined) {
        parts.push(`event: ${parsedBlock.eventName}`);
      }
      if (parsedBlock.eventId !== undefined) {
        parts.push(`id: ${parsedBlock.eventId}`);
      }
      parts.push(`data: ${JSON.stringify(outcome.message)}`);
      return encoder.encode(`${parts.join("\n")}\n\n`);
    };

    try {
      for await (const chunk of readTextChunks(response, MAX_RESPONSE_BYTES, readSignal)) {
        if (chunk.length === 0) {
          continue;
        }
        const boundarySample = tailWindow + chunk;
        if (!SSE_BLOCK_SEP_RE.test(boundarySample)) {
          pendingChunks.push(chunk);
          tailWindow = boundarySample.slice(-3);
          continue;
        }
        const combined = (pendingChunks.length === 0 ? "" : pendingChunks.join("")) + chunk;
        pendingChunks = [];
        let cursor = 0;
        for (;;) {
          const match = SSE_BLOCK_SEP_RE.exec(combined.slice(cursor));
          if (match === null) {
            break;
          }
          const blockEnd = cursor + match.index;
          const encoded = processBlock(combined.slice(cursor, blockEnd));
          cursor = blockEnd + match[0].length;
          if (encoded !== undefined) {
            yield encoded;
            if (outgoing.id !== undefined && matchedResponse) {
              return;
            }
          }
        }
        const rest = combined.slice(cursor);
        if (rest.length > 0) {
          pendingChunks.push(rest);
        }
        tailWindow = rest.slice(-3);
      }
      const remainder = pendingChunks.length === 0 ? "" : pendingChunks.join("");
      if (remainder.trim().length > 0) {
        const encoded = processBlock(remainder);
        if (encoded !== undefined) {
          yield encoded;
        }
      }
      if (outgoing.id !== undefined && !matchedResponse) {
        fail("The MCP event stream ended without a response.");
      }
    } catch (error) {
      if (cancelController.signal.aborted) {
        return;
      }
      const wrapped =
        error instanceof ControlPlaneError
          ? error
          : new ControlPlaneError("upstream_failed", describeError(error));
      onFatalError(wrapped);
      throw wrapped;
    }
  }

  const iterator = emitNormalized();
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await iterator.next();
        if (done === true) {
          controller.close();
        } else {
          controller.enqueue(value);
        }
      } catch (error) {
        controller.error(error);
      }
    },
    async cancel() {
      cancelController.abort();
      await response.body?.cancel().catch(() => undefined);
      await iterator.return();
    }
  });
  return new Response(stream, {
    status: response.status,
    headers: response.headers
  });
}

function createGovernedFetch(
  options: McpTransportOptions,
  request: McpListToolsRequest,
  maxPosts: number,
  onSessionPinned: (sessionId: string) => void,
  onDeleteResult: (isClosed: boolean) => void,
  onFatalError: (error: Error) => void
): (url: string | URL, init?: RequestInit) => Promise<Response> {
  const expectedUrl = new URL(request.server.endpointUrl ?? "").href;
  const traceHeaders = {
    traceparent: request.traceparent,
    baggage: `gen_ai.conversation.id=${encodeURIComponent(request.conversationId)},gen_ai.tool.call.id=${encodeURIComponent(request.toolCallId)}`
  };
  let postCount = 0;
  let deleteCount = 0;
  let pinnedSessionId: string | undefined;

  return async (input, init) => {
    const targetUrl = typeof input === "string" ? input : input.href;
    if (targetUrl !== expectedUrl) {
      throw new ControlPlaneError(
        "forbidden",
        "MCP transport attempted to contact an unauthorized URL."
      );
    }
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "GET") {
      return new Response(null, { status: 405 });
    }
    if (method !== "POST" && method !== "DELETE") {
      throw new ControlPlaneError("forbidden", `Unsupported MCP HTTP method: ${method}`);
    }
    if (method === "POST") {
      postCount += 1;
      if (postCount > maxPosts) {
        fail("The MCP session exceeded its request budget.");
      }
    } else {
      deleteCount += 1;
      if (deleteCount > 1) {
        fail("The MCP session attempted more than one DELETE cleanup.");
      }
    }
    const body =
      typeof init?.body === "string"
        ? init.body
        : init?.body instanceof Uint8Array
          ? new TextDecoder().decode(init.body)
          : undefined;
    const outgoing = method === "POST" ? parseOutgoingRpcInfo(body) : { isInitialize: false };
    const headers = copySafeHeaders(init?.headers, traceHeaders);
    const signal =
      method === "DELETE"
        ? AbortSignal.timeout(SESSION_CLEANUP_TIMEOUT_MS)
        : init?.signal !== undefined && init.signal !== null
          ? AbortSignal.any([request.signal, init.signal])
          : request.signal;

    const egressRequest: EgressRequest = {
      url: expectedUrl,
      method,
      headers,
      ...(body === undefined ? {} : { body }),
      signal
    };
    const response =
      request.server.vaultSecretId === undefined
        ? await sendEgress(options, egressRequest)
        : await (options.credentials?.open({
            ...egressRequest,
            secretId: request.server.vaultSecretId,
            correlation: {
              conversationId: request.conversationId,
              turnId: request.turnId,
              toolCallId: request.toolCallId
            }
          }) ?? fail("This transport has no credential proxy."));

    const sessionHeader = response.headers.get("mcp-session-id");
    if (sessionHeader !== null) {
      if (!SESSION_ID_RE.test(sessionHeader)) {
        await response.body?.cancel().catch(() => undefined);
        fail("The MCP server sent an invalid session id.");
      }
      if (pinnedSessionId === undefined) {
        pinnedSessionId = sessionHeader;
        onSessionPinned(sessionHeader);
      } else if (sessionHeader !== pinnedSessionId) {
        await response.body?.cancel().catch(() => undefined);
        fail("The MCP server changed its session id mid-call.");
      }
    }

    if (method === "DELETE") {
      onDeleteResult(response.ok);
      await response.body?.cancel().catch(() => undefined);
      return new Response(null, { status: response.status, headers: response.headers });
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      fail(`The MCP server answered with HTTP ${response.status}.`);
    }

    if (outgoing.id === undefined) {
      await response.body?.cancel().catch(() => undefined);
      return new Response(null, { status: 202, headers: response.headers });
    }

    if (response.status === 202 || response.status === 204 || response.body === null) {
      await response.body?.cancel().catch(() => undefined);
      fail("The MCP server answered a request with an empty response.");
    }

    const mediaType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (mediaType === "text/event-stream") {
      return createNormalizedSseResponse(
        response,
        signal,
        request.server.name,
        outgoing,
        onFatalError
      );
    }

    const text = await readBoundedText(response, MAX_RESPONSE_BYTES, signal);
    if (text.trim().length === 0) {
      fail("The MCP server answered a request with an empty body.");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      fail("The MCP server sent invalid JSON.");
    }
    const outcome = normalizeServerMessage(
      parsed,
      request.server.name,
      outgoing.id,
      outgoing.isInitialize
    );
    if (outcome.kind !== "response") {
      fail("The MCP server answered another request.");
    }
    return new Response(JSON.stringify(outcome.message), {
      status: response.status,
      headers: response.headers
    });
  };
}

function stdioEnvironment(): Record<string, string> {
  return Object.fromEntries(
    STDIO_ENVIRONMENT_VARS.flatMap((name) => {
      const value = process.env[name];
      return value === undefined ? [] : [[name, value]];
    })
  );
}

const liveServers = new Set<ChildProcess>();

function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) {
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
      child.kill(signal);
    }
  }
}

process.on("exit", () => {
  for (const child of liveServers) {
    signalGroup(child, "SIGKILL");
  }
});

class HardenedStdioSdkTransport implements Transport {
  private child: ChildProcess | undefined;
  private closed = false;
  private readonly pendingRequests = new Map<JsonRpcId, { readonly isInitialize: boolean }>();
  lastError: ControlPlaneError | undefined;
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;

  constructor(
    private readonly server: McpServerRecord,
    private readonly onFatalError: (error: Error) => void
  ) {}

  private failTransport(message: string): void {
    const error = new ControlPlaneError("upstream_failed", message);
    this.lastError ??= error;
    this.onFatalError(this.lastError);
    this.onerror?.(this.lastError);
  }

  async start(): Promise<void> {
    if (this.child !== undefined) {
      return;
    }
    const { command = "", args = [] } = this.server;
    const child = spawn(command, args, {
      shell: false,
      detached: true,
      cwd: tmpdir(),
      env: stdioEnvironment(),
      stdio: ["pipe", "pipe", "ignore"]
    });
    this.child = child;
    liveServers.add(child);
    child.once("error", (error) => {
      this.failTransport(`Could not start the MCP server: ${error.message}`);
      this.onclose?.();
    });
    child.once("close", () => {
      if (!this.closed) {
        this.failTransport("The MCP server exited before it answered.");
      }
      this.onclose?.();
    });
    child.stdin.on("error", () => undefined);
    this.readMessages(child.stdout);
  }

  private readMessages(stdout: Readable): void {
    let size = 0;
    let overflowed = false;
    stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_RESPONSE_BYTES && !overflowed) {
        overflowed = true;
        this.failTransport(`The MCP server sent more than ${MAX_RESPONSE_BYTES} bytes.`);
        stdout.destroy();
      }
    });
    createInterface({ input: stdout }).on("line", (line) => {
      if (overflowed || line.trim().length === 0) {
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        this.failTransport("The MCP server sent invalid JSON.");
        return;
      }
      if (Array.isArray(parsed)) {
        this.failTransport("The MCP server sent a JSON-RPC batch array, which is not allowed.");
        return;
      }
      if (!isObject(parsed)) {
        this.failTransport("The MCP server sent a non-object JSON-RPC message.");
        return;
      }
      if ("method" in parsed) {
        return;
      }
      if (!isRpcId(parsed["id"])) {
        this.failTransport("The MCP server sent a malformed JSON-RPC response.");
        return;
      }
      const pending = this.pendingRequests.get(parsed["id"]);
      if (pending === undefined) {
        this.failTransport("The MCP server answered another request.");
        return;
      }
      try {
        const outcome = normalizeServerMessage(
          parsed,
          this.server.name,
          parsed["id"],
          pending.isInitialize
        );
        if (outcome.kind === "response") {
          this.pendingRequests.delete(parsed["id"]);
          this.onmessage?.(outcome.message as JSONRPCMessage);
        }
      } catch (error) {
        this.failTransport(describeError(error));
      }
    });
  }

  async send(message: JSONRPCMessage): Promise<void> {
    const stdin = this.child?.stdin ?? null;
    if (this.closed || stdin === null || stdin.destroyed) {
      throw new ControlPlaneError("upstream_failed", "The MCP stdio transport is closed.");
    }
    const raw = message as unknown;
    if (isObject(raw) && isRpcId(raw["id"]) && typeof raw["method"] === "string") {
      this.pendingRequests.set(raw["id"], { isInitialize: raw["method"] === "initialize" });
    }
    stdin.write(`${JSON.stringify(message)}\n`);
  }

  async close(): Promise<void> {
    this.closed = true;
    const { child } = this;
    if (child === undefined) {
      return;
    }
    child.stdin?.end();
    signalGroup(child, "SIGTERM");
    if (child.exitCode === null && child.signalCode === null && child.pid !== undefined) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, STDIO_KILL_GRACE_MS);
        child.once("close", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    signalGroup(child, "SIGKILL");
    liveServers.delete(child);
    this.child = undefined;
  }
}

/**
 * Official `@modelcontextprotocol/sdk` transport for Streamable HTTP and hardened stdio MCP
 * servers. Every HTTP request flows through our DNS-pinned egress / Write-Only Vault credential
 * proxy, refuses redirects, drops server-initiated requests and batch arrays, pins session IDs,
 * caps response bytes and per-session POSTs, and closes sessions with DELETE.
 */
export class SdkMcpTransport implements McpTransport {
  constructor(private readonly options: McpTransportOptions) {}

  async callTool(request: McpTransportRequest): Promise<JsonObject> {
    return this.withClient(request, MAX_CALL_POSTS, async (client) => {
      const result = await client.request(
        {
          method: "tools/call",
          params: {
            name: request.toolName,
            arguments: { ...request.arguments },
            _meta: {
              traceparent: request.traceparent,
              "gen_ai.conversation.id": request.conversationId,
              "gen_ai.tool.call.id": request.toolCallId
            }
          }
        },
        ResultSchema,
        { signal: request.signal }
      );
      return result;
    });
  }

  async listTools(request: McpListToolsRequest): Promise<McpListToolsResponse> {
    return this.withClient(request, MAX_DISCOVERY_POSTS, async (client) => {
      const tools: RawDiscoveredMcpTool[] = [];
      const seenCursors = new Set<string>();
      let cursor: string | undefined;
      let truncated = false;
      for (let page = 0; page < MAX_DISCOVERY_PAGES; page += 1) {
        request.assertPolicyAllowed?.();
        const response = await client.request(
          {
            method: "tools/list",
            params: cursor === undefined ? {} : { cursor }
          },
          ResultSchema,
          { signal: request.signal }
        );
        const rawTools = Array.isArray(response["tools"]) ? response["tools"] : [];
        for (const item of rawTools) {
          if (tools.length >= MAX_DISCOVERED_MCP_TOOLS) {
            truncated = true;
            break;
          }
          if (!isObject(item) || typeof item["name"] !== "string") {
            continue;
          }
          const annotations = isObject(item["annotations"]) ? item["annotations"] : undefined;
          const description =
            typeof item["description"] === "string" ? item["description"] : undefined;
          const readOnlyHint =
            annotations !== undefined && typeof annotations["readOnlyHint"] === "boolean"
              ? annotations["readOnlyHint"]
              : undefined;
          const destructiveHint =
            annotations !== undefined && typeof annotations["destructiveHint"] === "boolean"
              ? annotations["destructiveHint"]
              : undefined;
          const inputSchema = isObject(item["inputSchema"]) ? item["inputSchema"] : undefined;
          tools.push({
            name: item["name"],
            ...(description === undefined ? {} : { description }),
            ...(readOnlyHint === undefined ? {} : { readOnlyHint }),
            ...(destructiveHint === undefined ? {} : { destructiveHint }),
            ...(inputSchema === undefined ? {} : { inputSchema })
          });
        }
        const nextCursor =
          typeof response["nextCursor"] === "string" ? response["nextCursor"] : undefined;
        if (nextCursor === undefined || nextCursor.length === 0) {
          break;
        }
        if (
          seenCursors.has(nextCursor) ||
          tools.length >= MAX_DISCOVERED_MCP_TOOLS ||
          page === MAX_DISCOVERY_PAGES - 1
        ) {
          truncated = true;
          break;
        }
        seenCursors.add(nextCursor);
        cursor = nextCursor;
      }
      const serverVersion = client.getServerVersion();
      return {
        ...(serverVersion?.name === undefined ? {} : { serverName: serverVersion.name }),
        ...(serverVersion?.version === undefined ? {} : { serverVersion: serverVersion.version }),
        tools,
        truncated
      };
    });
  }

  private async withClient<T>(
    request: McpListToolsRequest,
    maxPosts: number,
    work: (client: Client) => Promise<T>
  ): Promise<T> {
    let deleteResult: boolean | undefined;
    let pinnedSessionId: string | undefined;
    let settledFatal = false;
    let rejectFatal: (error: Error) => void = () => undefined;
    const fatalPromise = new Promise<never>((_resolve, reject) => {
      rejectFatal = (error: Error) => {
        if (!settledFatal) {
          settledFatal = true;
          reject(error);
        }
      };
    });
    void fatalPromise.catch(() => undefined);

    const isHttp = request.server.transport === "streamable_http";
    const governedFetch = isHttp
      ? createGovernedFetch(
          this.options,
          request,
          maxPosts,
          (sessionId) => {
            pinnedSessionId = sessionId;
          },
          (isClosed) => {
            deleteResult = isClosed;
          },
          rejectFatal
        )
      : undefined;
    const httpTransport =
      isHttp && governedFetch !== undefined
        ? new StreamableHTTPClientTransport(new URL(request.server.endpointUrl ?? ""), {
            fetch: governedFetch,
            requestInit: { redirect: "error" },
            reconnectionOptions: {
              maxRetries: 0,
              initialReconnectionDelay: 1_000,
              maxReconnectionDelay: 1_000,
              reconnectionDelayGrowFactor: 1
            }
          })
        : undefined;
    const stdioTransport = isHttp
      ? undefined
      : new HardenedStdioSdkTransport(request.server, rejectFatal);
    const transport: Transport = httpTransport ?? (stdioTransport as HardenedStdioSdkTransport);
    const client = new Client({ name: "requena-bots", version: "1.2.0" }, { capabilities: {} });

    const raceFatal = <V>(workPromise: Promise<V>): Promise<V> => {
      void workPromise.catch(() => undefined);
      return Promise.race([workPromise, fatalPromise]);
    };

    try {
      await raceFatal(client.connect(transport, { signal: request.signal }));
      const result = await raceFatal(work(client));
      return result;
    } catch (error) {
      if (stdioTransport?.lastError !== undefined) {
        throw stdioTransport.lastError;
      }
      if (error instanceof ControlPlaneError) {
        throw error;
      }
      return fail(
        `The MCP call failed: ${describeError(error).slice(0, MAX_ERROR_MESSAGE_CHARS)}`
      );
    } finally {
      if (httpTransport !== undefined) {
        const activeSessionId = httpTransport.sessionId ?? pinnedSessionId;
        if (activeSessionId !== undefined) {
          deleteResult = false;
          try {
            if (httpTransport.sessionId !== undefined) {
              await httpTransport.terminateSession();
            } else if (governedFetch !== undefined) {
              await governedFetch(new URL(request.server.endpointUrl ?? ""), {
                method: "DELETE",
                headers: { "mcp-session-id": activeSessionId }
              });
            }
          } catch {
            deleteResult = false;
          }
          request.onSessionCleanup?.(deleteResult);
        }
      }
      await client.close().catch(() => undefined);
      await stdioTransport?.close().catch(() => undefined);
    }
  }
}

/** Alias kept for compatibility with callers importing `JsonRpcMcpTransport`. */
export class JsonRpcMcpTransport extends SdkMcpTransport {}
