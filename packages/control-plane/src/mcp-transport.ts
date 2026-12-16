import { spawn, type ChildProcess } from "node:child_process";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import type { McpServerRecord } from "@requena-bots/shared";
import {
  raceAbort,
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

/** Runs a tool call that the gateway has already authorized. It must never follow redirects. */
export interface McpTransport {
  callTool(request: McpTransportRequest): Promise<Readonly<Record<string, unknown>>>;
}

/** `credentials` sends the requests of servers that name a vault secret. They fail without it. */
export interface McpTransportOptions extends EgressSettings {
  readonly credentials?: Pick<VaultCredentialProxy, "open">;
}

type JsonObject = Readonly<Record<string, unknown>>;

interface JsonRpcChannel {
  request(id: number, method: string, params: JsonObject): Promise<JsonObject>;
  notify(method: string): Promise<void>;
  useProtocol?(version: string): void;
}

const PROTOCOL_VERSION = "2025-11-25";
const SUPPORTED_PROTOCOLS = new Set(["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]);
const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
const SESSION_ID_RE = /^[\x21-\x7e]{1,512}$/;
const SESSION_CLEANUP_TIMEOUT_MS = 5_000;
const STDIO_KILL_GRACE_MS = 1_000;
const STDIO_ENVIRONMENT_VARS = ["PATH", "HOME", "TMPDIR", "LANG"];

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(message: string): never {
  throw new ControlPlaneError("upstream_failed", message);
}

function parseMessage(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return fail("The MCP server sent invalid JSON.");
  }
}

function matchResponse(message: unknown, id: number): JsonObject | undefined {
  if (!isObject(message) || message["id"] !== id || "method" in message) {
    return undefined;
  }
  const { error, result } = message;
  if (isObject(error)) {
    return fail(
      `The MCP server refused the call (${String(error["code"])}): ${String(error["message"]).slice(0, 500)}`
    );
  }
  return isObject(result) ? result : fail("The MCP server sent a response without a result.");
}

async function runToolCall(
  channel: JsonRpcChannel,
  request: McpTransportRequest
): Promise<JsonObject> {
  const { protocolVersion } = await channel.request(1, "initialize", {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: "requena-bots", version: "0.1.0" }
  });
  if (typeof protocolVersion !== "string" || !SUPPORTED_PROTOCOLS.has(protocolVersion)) {
    return fail("The MCP server speaks an unsupported protocol version.");
  }
  channel.useProtocol?.(protocolVersion);
  await channel.notify("notifications/initialized");
  return channel.request(2, "tools/call", {
    name: request.toolName,
    arguments: request.arguments,
    _meta: {
      traceparent: request.traceparent,
      "gen_ai.conversation.id": request.conversationId,
      "gen_ai.tool.call.id": request.toolCallId
    }
  });
}

async function readEventStream(
  response: Response,
  id: number,
  signal: AbortSignal
): Promise<JsonObject> {
  let pending = "";
  for await (const chunk of readTextChunks(response, MAX_RESPONSE_BYTES, signal)) {
    pending += chunk;
    const blocks = pending.split(/\r\n\r\n|\n\n|\r\r/);
    pending = blocks.pop() ?? "";
    for (const block of blocks) {
      const data = block
        .split(/\r\n|\n|\r/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice("data:".length).replace(/^ /, ""))
        .join("\n");
      const result = data.length === 0 ? undefined : matchResponse(parseMessage(data), id);
      if (result !== undefined) {
        return result;
      }
    }
  }
  return fail("The MCP event stream ended without a response.");
}

class StreamableHttpChannel implements JsonRpcChannel {
  private sessionId: string | undefined;
  private protocolVersion: string | undefined;

  constructor(
    private readonly options: McpTransportOptions,
    private readonly call: McpTransportRequest
  ) {}

  useProtocol(version: string): void {
    this.protocolVersion = version;
  }

  async request(id: number, method: string, params: JsonObject): Promise<JsonObject> {
    const response = await this.post({ jsonrpc: "2.0", id, method, params });
    this.sessionId ??= this.readSessionId(response);
    const mediaType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (mediaType === "text/event-stream") {
      return readEventStream(response, id, this.call.signal);
    }
    const text = await readBoundedText(response, MAX_RESPONSE_BYTES, this.call.signal);
    return (
      matchResponse(parseMessage(text), id) ?? fail("The MCP server answered another request.")
    );
  }

  async notify(method: string): Promise<void> {
    const response = await this.post({ jsonrpc: "2.0", method });
    await response.body?.cancel();
  }

  async close(): Promise<void> {
    if (this.sessionId === undefined) {
      return;
    }
    let isClosed = false;
    try {
      const response = await this.send("DELETE", {}, AbortSignal.timeout(SESSION_CLEANUP_TIMEOUT_MS));
      await response.body?.cancel();
      isClosed = response.ok;
    } catch {
      isClosed = false;
    }
    this.call.onSessionCleanup?.(isClosed);
  }

  private readSessionId(response: Response): string | undefined {
    const value = response.headers.get("mcp-session-id") ?? undefined;
    return value === undefined || SESSION_ID_RE.test(value)
      ? value
      : fail("The MCP server sent an invalid session id.");
  }

  private async post(message: JsonObject): Promise<Response> {
    const response = await this.send(
      "POST",
      { body: JSON.stringify(message) },
      this.call.signal
    );
    if (!response.ok) {
      await response.body?.cancel();
      return fail(`The MCP server answered with HTTP ${response.status}.`);
    }
    return response;
  }

  private send(
    method: "POST" | "DELETE",
    content: Pick<EgressRequest, "body">,
    signal: AbortSignal
  ): Promise<Response> {
    const { server, conversationId, turnId, toolCallId, traceparent } = this.call;
    const request: EgressRequest = {
      ...content,
      url: server.endpointUrl ?? "",
      method,
      headers: {
        accept: "application/json, text/event-stream",
        traceparent,
        baggage: `gen_ai.conversation.id=${encodeURIComponent(conversationId)},gen_ai.tool.call.id=${encodeURIComponent(toolCallId)}`,
        ...(content.body === undefined ? {} : { "content-type": "application/json" }),
        ...(this.sessionId === undefined ? {} : { "mcp-session-id": this.sessionId }),
        ...(this.protocolVersion === undefined
          ? {}
          : { "mcp-protocol-version": this.protocolVersion })
      },
      signal
    };
    if (server.vaultSecretId === undefined) {
      return sendEgress(this.options, request);
    }
    return (
      this.options.credentials?.open({
        ...request,
        secretId: server.vaultSecretId,
        correlation: { conversationId, turnId, toolCallId }
      }) ?? fail("This transport has no credential proxy.")
    );
  }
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

class StdioChannel implements JsonRpcChannel {
  private readonly child: ChildProcess;
  private readonly waiting = new Map<
    number,
    { readonly resolve: (result: JsonObject) => void; readonly reject: (error: unknown) => void }
  >();
  private failure: unknown;

  constructor(private readonly call: McpTransportRequest) {
    const { command = "", args = [] } = call.server;
    const child = spawn(command, args, {
      shell: false,
      detached: true,
      cwd: tmpdir(),
      env: stdioEnvironment(),
      stdio: ["pipe", "pipe", "ignore"]
    });
    this.child = child;
    liveServers.add(child);
    child.once("error", (error) => this.stop(`Could not start the MCP server: ${error.message}`));
    child.once("close", () => this.stop("The MCP server exited before it answered."));
    child.stdin.on("error", () => undefined);
    this.readMessages(child.stdout);
  }

  private readMessages(stdout: Readable): void {
    let size = 0;
    stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_RESPONSE_BYTES) {
        this.stop(`The MCP server sent more than ${MAX_RESPONSE_BYTES} bytes.`);
        stdout.destroy();
      }
    });
    createInterface({ input: stdout }).on("line", (line) => {
      if (line.trim().length === 0) {
        return;
      }
      for (const [id, { resolve, reject }] of this.waiting) {
        try {
          const result = matchResponse(parseMessage(line), id);
          if (result !== undefined) {
            this.waiting.delete(id);
            resolve(result);
          }
        } catch (error) {
          this.waiting.delete(id);
          reject(error);
        }
      }
    });
  }

  private stop(reason: string): void {
    this.failure ??= new ControlPlaneError("upstream_failed", reason);
    for (const { reject } of this.waiting.values()) {
      reject(this.failure);
    }
    this.waiting.clear();
  }

  async request(id: number, method: string, params: JsonObject): Promise<JsonObject> {
    if (this.failure !== undefined) {
      throw this.failure;
    }
    const answer = new Promise<JsonObject>((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
    });
    this.write({ jsonrpc: "2.0", id, method, params });
    return raceAbort(answer, this.call.signal);
  }

  async notify(method: string): Promise<void> {
    this.write({ jsonrpc: "2.0", method });
  }

  private write(message: JsonObject): void {
    this.child.stdin?.write(`${JSON.stringify(message)}\n`);
  }

  async close(): Promise<void> {
    const { child } = this;
    this.child.stdin?.end();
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
  }
}

/**
 * JSON-RPC 2.0 transport for both MCP bindings. Each call opens its own session: initialize, call
 * the tool, close. HTTP refuses redirects, and the requests of a server with a `vaultSecretId` go
 * through the credential proxy. A stdio server runs without a shell, in its own process
 * group, with a short environment allowlist, and its whole group is killed after the call.
 */
export class JsonRpcMcpTransport implements McpTransport {
  constructor(private readonly options: McpTransportOptions) {}

  async callTool(request: McpTransportRequest): Promise<JsonObject> {
    const channel =
      request.server.transport === "streamable_http"
        ? new StreamableHttpChannel(this.options, request)
        : new StdioChannel(request);
    try {
      return await runToolCall(channel, request);
    } catch (error) {
      if (error instanceof ControlPlaneError) {
        throw error;
      }
      return fail(`The MCP call failed: ${describeError(error)}`);
    } finally {
      await channel.close();
    }
  }
}
