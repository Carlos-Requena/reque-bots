import type { ProviderStreamChunk, ProviderTurnRequest, TurnAbortSignal } from "@requena-bots/shared";
import {
  createTurnSignal,
  DEFAULT_HTTP_HEALTH_TIMEOUT_MS,
  DEFAULT_HTTP_PROVIDER_TIMEOUT_MS,
  DEFAULT_MAX_PROVIDER_RESPONSE_BYTES,
  describeProviderError,
  estimateRoughTokens,
  extractModelIds,
  isRecord,
  MAX_PROVIDER_ERROR_BODY_BYTES,
  parseHttpErrorPayload,
  readBoundedBodyText,
  readSseFrames,
  ToolCallCollector,
  toolFields,
  trimTrailingSlashes,
  type HttpProviderAdapter,
  type HttpProviderAdapterOptions,
  type HttpProviderHealthResult
} from "./http-provider.js";

const ANTHROPIC_API_VERSION = "2023-06-01";
const DEFAULT_ANTHROPIC_MAX_TOKENS = 8192;

export interface AnthropicApiAdapterOptions extends HttpProviderAdapterOptions {
  readonly maxTokens?: number;
}

type AnthropicContent =
  | string
  | readonly (
      | { readonly type: "text"; readonly text: string }
      | {
          readonly type: "image" | "document";
          readonly source: {
            readonly type: "base64";
            readonly media_type: string;
            readonly data: string;
          };
        }
    )[];

function buildUserContent(request: ProviderTurnRequest): AnthropicContent {
  const blocks = (request.attachments ?? []).flatMap((attachment) => {
    const isImage = attachment.mimeType.startsWith("image/");
    if (attachment.dataBase64 === undefined || (!isImage && attachment.mimeType !== "application/pdf")) {
      return [];
    }
    return [
      {
        type: isImage ? ("image" as const) : ("document" as const),
        source: {
          type: "base64" as const,
          media_type: attachment.mimeType,
          data: attachment.dataBase64
        }
      }
    ];
  });
  return blocks.length === 0 ? request.prompt : [{ type: "text", text: request.prompt }, ...blocks];
}

function resolveAnthropicPath(baseUrl: string, resource: "messages" | "models"): string {
  const clean = trimTrailingSlashes(baseUrl);
  return clean.endsWith("/v1") ? `${clean}/${resource}` : `${clean}/v1/${resource}`;
}

function extractAnthropicTextBlocks(content: unknown): string {
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .map((block) =>
      isRecord(block) && block["type"] === "text" && typeof block["text"] === "string"
        ? block["text"]
        : ""
    )
    .join("");
}

function openToolUse(
  collector: ToolCallCollector,
  index: unknown,
  block: unknown,
  isStreaming: boolean
): void {
  if (!isRecord(block) || block["type"] !== "tool_use") {
    return;
  }
  const input = block["input"];
  const isPending =
    isStreaming &&
    (input === null || input === "" || (isRecord(input) && Object.keys(input).length === 0));
  collector.add({
    index,
    callId: block["id"],
    name: block["name"],
    ...(isPending ? {} : { argumentText: JSON.stringify(input) })
  });
}

function hasPayloadError(payload: Record<string, unknown>): boolean {
  return payload["error"] !== undefined && payload["error"] !== null;
}

/** Streams turns through the Anthropic Messages API with vault-injected credentials. */
export class AnthropicApiAdapter implements HttpProviderAdapter {
  readonly kind = "anthropic_api" as const;
  private readonly messagesUrl: string;
  private readonly modelsUrl: string;
  private readonly defaultModel: string;
  private readonly maxTokens: number;
  private readonly timeoutMs: number;
  private readonly healthTimeoutMs: number;
  private readonly maxResponseBytes: number;
  private readonly now: () => number;

  constructor(private readonly options: AnthropicApiAdapterOptions) {
    this.messagesUrl = resolveAnthropicPath(options.baseUrl, "messages");
    this.modelsUrl = resolveAnthropicPath(options.baseUrl, "models");
    this.defaultModel = options.defaultModel;
    this.maxTokens = options.maxTokens ?? DEFAULT_ANTHROPIC_MAX_TOKENS;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_HTTP_PROVIDER_TIMEOUT_MS;
    this.healthTimeoutMs = options.healthTimeoutMs ?? DEFAULT_HTTP_HEALTH_TIMEOUT_MS;
    this.maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_PROVIDER_RESPONSE_BYTES;
    this.now = options.now ?? (() => Date.now());
  }

  async checkHealth(externalSignal?: TurnAbortSignal): Promise<HttpProviderHealthResult> {
    const startedAt = this.now();
    const { signal, cleanup } = createTurnSignal(externalSignal, this.healthTimeoutMs);
    try {
      const response = await this.options.transport({
        url: this.modelsUrl,
        method: "GET",
        headers: {
          accept: "application/json",
          "anthropic-version": ANTHROPIC_API_VERSION
        },
        signal
      });
      const latencyMs = Math.max(0, this.now() - startedAt);
      if (!response.ok) {
        const body = await readBoundedBodyText(response, MAX_PROVIDER_ERROR_BODY_BYTES, signal).catch(
          () => ""
        );
        const parsedError = parseHttpErrorPayload(response.status, body);
        return {
          ok: false,
          statusCode: parsedError.statusCode ?? response.status,
          detail: parsedError.message,
          discoveredModels: [],
          latencyMs
        };
      }
      const body = await readBoundedBodyText(response, this.maxResponseBytes, signal);
      let discoveredModels: readonly string[] = [];
      try {
        discoveredModels = extractModelIds(JSON.parse(body));
      } catch {
        discoveredModels = [];
      }
      return {
        ok: true,
        statusCode: response.status,
        detail:
          discoveredModels.length > 0
            ? `Reachable (${discoveredModels.length} models listed).`
            : "Reachable.",
        discoveredModels,
        latencyMs
      };
    } catch (error) {
      return {
        ok: false,
        detail: describeProviderError(error),
        discoveredModels: [],
        latencyMs: Math.max(0, this.now() - startedAt)
      };
    } finally {
      cleanup();
    }
  }

  async *runTurn(request: ProviderTurnRequest): AsyncIterable<ProviderStreamChunk> {
    const model = request.bot.modelHint ?? this.defaultModel;
    const { signal, cleanup } = createTurnSignal(request.signal, this.timeoutMs);
    try {
      const response = await this.options.transport({
        url: this.messagesUrl,
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream, application/json",
          "anthropic-version": ANTHROPIC_API_VERSION
        },
        body: JSON.stringify({
          model,
          max_tokens: this.maxTokens,
          stream: true,
          messages: [{ role: "user", content: buildUserContent(request) }],
          ...toolFields(request.tools, (tools) => ({
            tools: tools.map((tool) => ({
              name: tool.name,
              description: tool.description,
              input_schema: tool.inputSchema
            }))
          }))
        }),
        signal
      });

      if (!response.ok) {
        const body = await readBoundedBodyText(response, MAX_PROVIDER_ERROR_BODY_BYTES, signal).catch(
          () => ""
        );
        const parsedError = parseHttpErrorPayload(response.status, body);
        yield {
          type: "error",
          message: parsedError.message,
          ...(parsedError.statusCode === undefined ? {} : { statusCode: parsedError.statusCode }),
          ...(parsedError.errorCode === undefined ? {} : { errorCode: parsedError.errorCode })
        };
        return;
      }

      const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
      if (!contentType.includes("text/event-stream")) {
        const body = await readBoundedBodyText(response, this.maxResponseBytes, signal);
        const parsed: unknown = JSON.parse(body);
        if (!isRecord(parsed)) {
          yield { type: "error", message: "Anthropic returned a non-object JSON payload." };
          return;
        }
        if (parsed["type"] === "error" || hasPayloadError(parsed)) {
          const parsedError = parseHttpErrorPayload(response.status, body);
          yield {
            type: "error",
            message: parsedError.message,
            ...(parsedError.statusCode === undefined ? {} : { statusCode: parsedError.statusCode }),
            ...(parsedError.errorCode === undefined ? {} : { errorCode: parsedError.errorCode })
          };
          return;
        }
        const text = extractAnthropicTextBlocks(parsed["content"]);
        if (text.length > 0) {
          yield { type: "text_delta", text };
        }
        const calls = new ToolCallCollector();
        const blocks = Array.isArray(parsed["content"]) ? parsed["content"] : [];
        blocks.forEach((block, index) => openToolUse(calls, index, block, false));
        yield* calls.take();
        const usage = isRecord(parsed["usage"]) ? parsed["usage"] : undefined;
        const input =
          usage !== undefined && typeof usage["input_tokens"] === "number"
            ? Math.round(usage["input_tokens"])
            : estimateRoughTokens(request.prompt);
        const output =
          usage !== undefined && typeof usage["output_tokens"] === "number"
            ? Math.round(usage["output_tokens"])
            : estimateRoughTokens(text);
        yield {
          type: "completed",
          estimatedInputTokens: Math.max(0, input),
          estimatedOutputTokens: Math.max(0, output)
        };
        return;
      }

      const calls = new ToolCallCollector();
      let fullText = "";
      let inputTokens: number | undefined;
      let outputTokens: number | undefined;
      let sawMessageStop = false;
      for await (const frame of readSseFrames(response, this.maxResponseBytes, signal)) {
        const trimmed = frame.data.trim();
        if (trimmed.length === 0) {
          continue;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          continue;
        }
        if (!isRecord(parsed)) {
          continue;
        }
        const eventType = typeof parsed["type"] === "string" ? parsed["type"] : frame.event;
        if (eventType === "error" || hasPayloadError(parsed)) {
          const parsedError = parseHttpErrorPayload(undefined, trimmed);
          yield {
            type: "error",
            message: parsedError.message,
            ...(parsedError.statusCode === undefined ? {} : { statusCode: parsedError.statusCode }),
            ...(parsedError.errorCode === undefined ? {} : { errorCode: parsedError.errorCode })
          };
          return;
        }
        if (eventType === "message_start" && isRecord(parsed["message"])) {
          const usage = parsed["message"]["usage"];
          if (isRecord(usage) && typeof usage["input_tokens"] === "number") {
            inputTokens = Math.max(0, Math.round(usage["input_tokens"]));
          }
        } else if (eventType === "content_block_delta" && isRecord(parsed["delta"])) {
          if (
            parsed["delta"]["type"] === "text_delta" &&
            typeof parsed["delta"]["text"] === "string" &&
            parsed["delta"]["text"].length > 0
          ) {
            fullText += parsed["delta"]["text"];
            yield { type: "text_delta", text: parsed["delta"]["text"] };
          } else if (parsed["delta"]["type"] === "input_json_delta") {
            calls.add({ index: parsed["index"], argumentText: parsed["delta"]["partial_json"] });
          }
        } else if (eventType === "content_block_start") {
          openToolUse(calls, parsed["index"], parsed["content_block"], true);
        } else if (eventType === "content_block_stop" && typeof parsed["index"] === "number") {
          yield* calls.take(parsed["index"]);
        } else if (eventType === "message_delta" && isRecord(parsed["usage"])) {
          if (typeof parsed["usage"]["output_tokens"] === "number") {
            outputTokens = Math.max(0, Math.round(parsed["usage"]["output_tokens"]));
          }
        } else if (eventType === "message_stop") {
          sawMessageStop = true;
          break;
        }
      }

      if (!sawMessageStop) {
        yield {
          type: "error",
          message: "Anthropic stream ended without completing (message_stop missing)."
        };
        return;
      }

      yield* calls.take();
      yield {
        type: "completed",
        estimatedInputTokens: inputTokens ?? estimateRoughTokens(request.prompt),
        estimatedOutputTokens: outputTokens ?? estimateRoughTokens(fullText)
      };
    } catch (error) {
      yield { type: "error", message: describeProviderError(error) };
    } finally {
      cleanup();
    }
  }
}
