import {
  MAX_GENERATED_FILE_CONTENT_CHARS,
  type ProviderEndpointKind,
  type ProviderStreamChunk,
  type ProviderToolDefinition,
  type ProviderTurnRequest,
  type TurnAbortSignal
} from "@requena-bots/shared";

export const DEFAULT_HTTP_PROVIDER_TIMEOUT_MS = 600_000;
export const DEFAULT_HTTP_HEALTH_TIMEOUT_MS = 10_000;
export const DEFAULT_MAX_PROVIDER_RESPONSE_BYTES = 10 * 1024 * 1024;
export const MAX_PROVIDER_ERROR_BODY_BYTES = 16 * 1024;
export const MAX_DISCOVERED_MODELS = 100;
export const MAX_TOOL_CALLS_PER_REPLY = 8;
/** Fits the largest `file_create` call even when JSON escapes every character as `\uXXXX`. */
export const MAX_TOOL_ARGUMENT_BYTES = 6 * MAX_GENERATED_FILE_CONTENT_CHARS + 64 * 1024;

export interface HttpProviderRequest {
  readonly url: string;
  readonly method: "GET" | "POST";
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly signal: AbortSignal;
}

/** Sends one HTTP request for a model provider. The control plane supplies a DNS-pinned, vault-aware transport. */
export type HttpProviderTransport = (request: HttpProviderRequest) => Promise<Response>;

export interface HttpProviderHealthResult {
  readonly ok: boolean;
  readonly statusCode?: number;
  readonly detail: string;
  readonly discoveredModels: readonly string[];
  readonly latencyMs: number;
}

export interface HttpProviderAdapter {
  readonly kind: ProviderEndpointKind;
  checkHealth(signal?: TurnAbortSignal): Promise<HttpProviderHealthResult>;
  runTurn(request: ProviderTurnRequest): AsyncIterable<ProviderStreamChunk>;
}

export interface HttpProviderAdapterOptions {
  readonly baseUrl: string;
  readonly defaultModel: string;
  readonly transport: HttpProviderTransport;
  readonly timeoutMs?: number;
  readonly healthTimeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly now?: () => number;
}

export interface SseEventFrame {
  readonly event?: string;
  readonly data: string;
}

export interface ParsedHttpError {
  readonly statusCode?: number;
  readonly errorCode?: string;
  readonly message: string;
}

export function trimTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, "");
}

export function estimateRoughTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export function describeProviderError(error: unknown): string {
  if (error instanceof AggregateError) {
    if (error.message.trim().length > 0) {
      return error.message;
    }
    const nested = error.errors
      .map((entry) => describeProviderError(entry))
      .filter((text) => text.trim().length > 0 && text !== "Unknown provider transport error.");
    if (nested.length > 0) {
      return nested.join("; ");
    }
  }
  if (error instanceof Error) {
    const code = (error as { readonly code?: unknown }).code;
    const codeText = typeof code === "string" && code.trim().length > 0 ? code.trim() : undefined;
    if (error.message.trim().length > 0) {
      return codeText !== undefined && !error.message.includes(codeText)
        ? `${codeText}: ${error.message}`
        : error.message;
    }
    if (codeText !== undefined) {
      return codeText;
    }
    if (error.cause !== undefined) {
      const causeText = describeProviderError(error.cause);
      if (causeText !== "Unknown provider transport error.") {
        return causeText;
      }
    }
  }
  return typeof error === "string" && error.trim().length > 0
    ? error
    : "Unknown provider transport error.";
}

export function createTurnSignal(
  external: TurnAbortSignal | undefined,
  timeoutMs: number
): { readonly signal: AbortSignal; readonly cleanup: () => void } {
  const controller = new AbortController();
  const onExternalAbort = (): void => {
    controller.abort(new Error("Turn cancelled by caller."));
  };
  if (external?.aborted === true) {
    onExternalAbort();
  } else {
    external?.addEventListener("abort", onExternalAbort);
  }
  const timer = setTimeout(() => {
    controller.abort(new Error(`Provider request timed out after ${timeoutMs}ms.`));
  }, timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      external?.removeEventListener("abort", onExternalAbort);
    }
  };
}

async function raceSignal<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let onAbort: () => void = () => undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () =>
      reject(signal.reason instanceof Error ? signal.reason : new Error("Provider request aborted."));
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) {
      onAbort();
    }
  });
  void work.catch(() => undefined);
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

export async function* readBoundedTextStream(
  response: Response,
  maxBytes: number,
  signal: AbortSignal
): AsyncGenerator<string, void, undefined> {
  const reader = response.body?.getReader();
  if (reader === undefined) {
    return;
  }
  const decoder = new TextDecoder();
  let totalBytes = 0;
  try {
    for (;;) {
      const { done, value } = await raceSignal(reader.read(), signal);
      if (done) {
        break;
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        throw new Error(`Provider response exceeded ${maxBytes} bytes.`);
      }
      yield decoder.decode(value, { stream: true });
    }
    const tail = decoder.decode();
    if (tail.length > 0) {
      yield tail;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export async function readBoundedBodyText(
  response: Response,
  maxBytes: number,
  signal: AbortSignal
): Promise<string> {
  let text = "";
  for await (const chunk of readBoundedTextStream(response, maxBytes, signal)) {
    text += chunk;
  }
  return text;
}

export async function* readSseFrames(
  response: Response,
  maxBytes: number,
  signal: AbortSignal
): AsyncGenerator<SseEventFrame, void, undefined> {
  let pendingChunks: string[] = [];
  let currentEvent: string | undefined;
  let dataLines: string[] = [];

  const flush = (): SseEventFrame | undefined => {
    if (dataLines.length === 0) {
      currentEvent = undefined;
      return undefined;
    }
    const frame: SseEventFrame = {
      ...(currentEvent === undefined ? {} : { event: currentEvent }),
      data: dataLines.join("\n")
    };
    currentEvent = undefined;
    dataLines = [];
    return frame;
  };

  for await (const chunk of readBoundedTextStream(response, maxBytes, signal)) {
    const firstNewlineInChunk = chunk.indexOf("\n");
    if (firstNewlineInChunk === -1) {
      if (chunk.length > 0) {
        pendingChunks.push(chunk);
      }
      continue;
    }
    const prefix = pendingChunks.length === 0 ? "" : pendingChunks.join("");
    pendingChunks = [];
    const buffer = prefix + chunk;
    let lineStart = 0;
    let searchFrom = prefix.length + firstNewlineInChunk;
    for (;;) {
      const newline = buffer.indexOf("\n", searchFrom);
      if (newline === -1) {
        break;
      }
      const rawLine = buffer.slice(lineStart, newline);
      lineStart = newline + 1;
      searchFrom = lineStart;
      const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      if (line.length === 0) {
        const frame = flush();
        if (frame !== undefined) {
          yield frame;
        }
        continue;
      }
      if (line.startsWith(":")) {
        continue;
      }
      if (line.startsWith("event:")) {
        currentEvent = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        const value = line.slice(5);
        dataLines.push(value.startsWith(" ") ? value.slice(1) : value);
      }
    }
    if (lineStart < buffer.length) {
      pendingChunks.push(buffer.slice(lineStart));
    }
  }

  const remainder = pendingChunks.length === 0 ? "" : pendingChunks.join("");
  const trailing = remainder.endsWith("\r") ? remainder.slice(0, -1) : remainder;
  if (trailing.startsWith("data:")) {
    const value = trailing.slice(5);
    dataLines.push(value.startsWith(" ") ? value.slice(1) : value);
  }
  const finalFrame = flush();
  if (finalFrame !== undefined) {
    yield finalFrame;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cleanSnippet(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 400);
}

function parseHttpStatusValue(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value >= 400 && value <= 599) {
    return value;
  }
  if (typeof value === "string" && /^[45]\d\d$/.test(value.trim())) {
    return Number(value.trim());
  }
  return undefined;
}

export function parseHttpErrorPayload(
  httpStatus: number | undefined,
  bodyText: string
): ParsedHttpError {
  const baseStatus =
    httpStatus !== undefined && httpStatus >= 400 && httpStatus <= 599 ? httpStatus : undefined;
  const trimmed = bodyText.trim();
  const prefix = (status: number | undefined): string =>
    status !== undefined ? `HTTP ${status}` : "Provider error";
  if (trimmed.length === 0) {
    return {
      ...(baseStatus === undefined ? {} : { statusCode: baseStatus }),
      message: `${prefix(baseStatus)}: Provider returned an empty error response.`
    };
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (isRecord(parsed)) {
      const errorField = parsed["error"];
      if (isRecord(errorField)) {
        const rawCode = errorField["code"];
        const rawType = errorField["type"];
        const embeddedStatus =
          parseHttpStatusValue(rawCode) ?? parseHttpStatusValue(errorField["status"]);
        const effectiveStatus = embeddedStatus ?? baseStatus;
        const stringCode =
          typeof rawCode === "string" && rawCode.trim().length > 0
            ? rawCode.trim()
            : typeof rawType === "string" && rawType.trim().length > 0
              ? rawType.trim()
              : typeof rawCode === "number" && Number.isFinite(rawCode)
                ? String(rawCode)
                : undefined;
        const message = typeof errorField["message"] === "string" ? errorField["message"] : "";
        const codeLabel =
          stringCode !== undefined && stringCode !== String(effectiveStatus) ? stringCode : "";
        const detail = [codeLabel, message].filter((part) => part.trim().length > 0).join(": ");
        if (detail.length > 0) {
          return {
            ...(effectiveStatus === undefined ? {} : { statusCode: effectiveStatus }),
            ...(stringCode === undefined ? {} : { errorCode: stringCode }),
            message: `${prefix(effectiveStatus)}: ${cleanSnippet(detail)}`
          };
        }
      }
      if (typeof errorField === "string" && errorField.trim().length > 0) {
        return {
          ...(baseStatus === undefined ? {} : { statusCode: baseStatus }),
          message: `${prefix(baseStatus)}: ${cleanSnippet(errorField)}`
        };
      }
      if (typeof parsed["message"] === "string" && parsed["message"].trim().length > 0) {
        return {
          ...(baseStatus === undefined ? {} : { statusCode: baseStatus }),
          message: `${prefix(baseStatus)}: ${cleanSnippet(parsed["message"])}`
        };
      }
    }
  } catch {
    return {
      ...(baseStatus === undefined ? {} : { statusCode: baseStatus }),
      message: `${prefix(baseStatus)}: ${cleanSnippet(trimmed)}`
    };
  }
  return {
    ...(baseStatus === undefined ? {} : { statusCode: baseStatus }),
    message: `${prefix(baseStatus)}: ${cleanSnippet(trimmed)}`
  };
}

export function extractModelIds(payload: unknown): readonly string[] {
  if (!isRecord(payload)) {
    return [];
  }
  const rawList = Array.isArray(payload["data"])
    ? payload["data"]
    : Array.isArray(payload["models"])
      ? payload["models"]
      : [];
  const models: string[] = [];
  const seen = new Set<string>();
  for (const item of rawList) {
    if (models.length >= MAX_DISCOVERED_MODELS) {
      break;
    }
    let id: string | undefined;
    if (typeof item === "string") {
      id = item.trim();
    } else if (isRecord(item)) {
      if (typeof item["id"] === "string") {
        id = item["id"].trim();
      } else if (typeof item["name"] === "string") {
        id = item["name"].trim();
      }
    }
    if (id !== undefined && id.length > 0 && id.length <= 128 && !seen.has(id)) {
      seen.add(id);
      models.push(id);
    }
  }
  return models;
}

/** Maps the tools of a request with `toWire`, or gives nothing when the request has none. */
export function toolFields<T extends object>(
  tools: readonly ProviderToolDefinition[] | undefined,
  toWire: (tools: readonly ProviderToolDefinition[]) => T
): T | Record<string, never> {
  return tools === undefined || tools.length === 0 ? {} : toWire(tools);
}

interface PendingToolCall {
  readonly ordinal: number;
  readonly index: number | undefined;
  callId: string;
  name: string;
  argumentText: string;
  argumentBytes: number;
}

type ToolCallChunk = Extract<ProviderStreamChunk, { type: "tool_call" | "status" }>;

/**
 * Collects the tool calls of one reply from fragments. It keeps at most `MAX_TOOL_CALLS_PER_REPLY`
 * calls and stops storing arguments past `MAX_TOOL_ARGUMENT_BYTES`. A call without a name, or whose
 * arguments are too large or not a JSON object, never becomes a `tool_call`: a `status` reports it.
 * `take` returns each finished call once, all of them or only those of one stream index.
 */
export class ToolCallCollector {
  private calls: PendingToolCall[] = [];
  private opened = 0;

  add(fragment: {
    readonly index?: unknown;
    readonly callId?: unknown;
    readonly name?: unknown;
    readonly argumentText?: unknown;
  }): void {
    const callId = typeof fragment.callId === "string" ? fragment.callId : "";
    const index = typeof fragment.index === "number" ? fragment.index : undefined;
    const call = this.locate(index, callId) ?? this.open(index);
    if (call === undefined) {
      return;
    }
    call.callId ||= callId;
    call.name ||= typeof fragment.name === "string" ? fragment.name : "";
    if (typeof fragment.argumentText === "string") {
      call.argumentBytes += Buffer.byteLength(fragment.argumentText, "utf8");
      if (call.argumentBytes <= MAX_TOOL_ARGUMENT_BYTES) {
        call.argumentText += fragment.argumentText;
      }
    }
  }

  take(index?: number): readonly ToolCallChunk[] {
    const isTaken = (call: PendingToolCall): boolean => index === undefined || call.index === index;
    const taken = this.calls.filter(isTaken);
    this.calls = this.calls.filter((call) => !isTaken(call));
    return taken.map((call) => this.finish(call));
  }

  private locate(index: number | undefined, callId: string): PendingToolCall | undefined {
    const candidate =
      index !== undefined
        ? this.calls.findLast((call) => call.index === index)
        : callId.length > 0
          ? this.calls.findLast((call) => call.callId === callId)
          : this.calls.at(-1);
    const isAnotherCall =
      candidate !== undefined &&
      callId.length > 0 &&
      candidate.callId.length > 0 &&
      candidate.callId !== callId;
    return isAnotherCall ? undefined : candidate;
  }

  private open(index: number | undefined): PendingToolCall | undefined {
    if (this.opened >= MAX_TOOL_CALLS_PER_REPLY) {
      return undefined;
    }
    this.opened += 1;
    const call = { ordinal: this.opened, index, callId: "", name: "", argumentText: "", argumentBytes: 0 };
    this.calls.push(call);
    return call;
  }

  private finish(call: PendingToolCall): ToolCallChunk {
    const refuse = (reason: string): ToolCallChunk => ({
      type: "status",
      message: `A tool call was ignored: ${reason}.`
    });
    if (call.name.length === 0) {
      return refuse("it has no name");
    }
    if (call.argumentBytes > MAX_TOOL_ARGUMENT_BYTES) {
      return refuse(`its arguments are larger than ${MAX_TOOL_ARGUMENT_BYTES} bytes`);
    }
    const parsed = parseToolArguments(call.argumentText);
    return parsed === undefined
      ? refuse("its arguments are not a JSON object")
      : {
          type: "tool_call",
          callId: call.callId || `call_${call.ordinal}`,
          name: call.name,
          arguments: parsed
        };
  }
}

function parseToolArguments(text: string): Record<string, unknown> | undefined {
  if (text.trim().length === 0) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}
