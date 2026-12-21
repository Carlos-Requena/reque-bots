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

type OpenAiContent =
  | string
  | readonly (
      | { readonly type: "text"; readonly text: string }
      | { readonly type: "image_url"; readonly image_url: { readonly url: string } }
    )[];

function buildUserContent(request: ProviderTurnRequest): OpenAiContent {
  const images = (request.attachments ?? []).filter(
    (attachment) => attachment.mimeType.startsWith("image/") && attachment.dataBase64 !== undefined
  );
  if (images.length === 0) {
    return request.prompt;
  }
  return [
    { type: "text", text: request.prompt },
    ...images.map((image) => ({
      type: "image_url" as const,
      image_url: { url: `data:${image.mimeType};base64,${image.dataBase64 ?? ""}` }
    }))
  ];
}

interface ParsedUsage {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
}

function readUsage(payload: Record<string, unknown>): ParsedUsage {
  const usage = payload["usage"];
  if (!isRecord(usage)) {
    return {};
  }
  const input =
    typeof usage["prompt_tokens"] === "number" ? Math.round(usage["prompt_tokens"]) : undefined;
  const output =
    typeof usage["completion_tokens"] === "number"
      ? Math.round(usage["completion_tokens"])
      : undefined;
  return {
    ...(input !== undefined && input >= 0 ? { inputTokens: input } : {}),
    ...(output !== undefined && output >= 0 ? { outputTokens: output } : {})
  };
}

function extractTextFromChoice(choice: unknown, isStreaming: boolean): string {
  if (!isRecord(choice)) {
    return "";
  }
  const container = isStreaming ? choice["delta"] : choice["message"];
  if (!isRecord(container)) {
    return "";
  }
  const content = container["content"];
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => (isRecord(part) && typeof part["text"] === "string" ? part["text"] : ""))
      .join("");
  }
  return "";
}

function collectToolCalls(collector: ToolCallCollector, choice: unknown, isStreaming: boolean): void {
  const container = isRecord(choice) ? choice[isStreaming ? "delta" : "message"] : undefined;
  const calls = isRecord(container) ? container["tool_calls"] : undefined;
  for (const [position, call] of (Array.isArray(calls) ? calls : []).entries()) {
    const target = isRecord(call) ? call["function"] : undefined;
    if (!isRecord(call) || !isRecord(target)) {
      continue;
    }
    const argumentValue = target["arguments"];
    const isText = typeof argumentValue === "string" || (isStreaming && argumentValue === null);
    collector.add({
      index: isStreaming ? call["index"] : position,
      callId: call["id"],
      name: target["name"],
      argumentText: isText ? argumentValue : JSON.stringify(argumentValue)
    });
  }
}

function hasFinishReason(choice: unknown): boolean {
  if (!isRecord(choice)) {
    return false;
  }
  const reason = choice["finish_reason"];
  return typeof reason === "string" && reason.trim().length > 0;
}

function hasPayloadError(payload: Record<string, unknown>): boolean {
  return payload["error"] !== undefined && payload["error"] !== null;
}

/**
 * Streams chat completions from any OpenAI-compatible HTTP server (Ollama, LM Studio, OpenAI,
 * Google Gemini OpenAI endpoint, xAI Grok, OpenRouter, DeepSeek, or custom HTTPS servers).
 */
export class OpenAiCompatibleAdapter implements HttpProviderAdapter {
  readonly kind = "openai_compatible" as const;
  private readonly baseUrl: string;
  private readonly defaultModel: string;
  private readonly timeoutMs: number;
  private readonly healthTimeoutMs: number;
  private readonly maxResponseBytes: number;
  private readonly now: () => number;

  constructor(private readonly options: HttpProviderAdapterOptions) {
    this.baseUrl = trimTrailingSlashes(options.baseUrl);
    this.defaultModel = options.defaultModel;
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
        url: `${this.baseUrl}/models`,
        method: "GET",
        headers: { accept: "application/json" },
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
        url: `${this.baseUrl}/chat/completions`,
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream, application/json"
        },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: buildUserContent(request) }],
          stream: true,
          stream_options: { include_usage: true },
          ...toolFields(request.tools, (tools) => ({
            tools: tools.map((tool) => ({
              type: "function",
              function: {
                name: tool.name,
                description: tool.description,
                parameters: tool.inputSchema
              }
            })),
            tool_choice: "auto"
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
          yield { type: "error", message: "Provider returned a non-object JSON payload." };
          return;
        }
        if (hasPayloadError(parsed)) {
          const parsedError = parseHttpErrorPayload(response.status, body);
          yield {
            type: "error",
            message: parsedError.message,
            ...(parsedError.statusCode === undefined ? {} : { statusCode: parsedError.statusCode }),
            ...(parsedError.errorCode === undefined ? {} : { errorCode: parsedError.errorCode })
          };
          return;
        }
        const choices = Array.isArray(parsed["choices"]) ? parsed["choices"] : [];
        const text = extractTextFromChoice(choices[0], false);
        if (text.length > 0) {
          yield { type: "text_delta", text };
        }
        const calls = new ToolCallCollector();
        collectToolCalls(calls, choices[0], false);
        yield* calls.take();
        const usage = readUsage(parsed);
        yield {
          type: "completed",
          estimatedInputTokens: usage.inputTokens ?? estimateRoughTokens(request.prompt),
          estimatedOutputTokens: usage.outputTokens ?? estimateRoughTokens(text)
        };
        return;
      }

      const calls = new ToolCallCollector();
      let fullText = "";
      let inputTokens: number | undefined;
      let outputTokens: number | undefined;
      let sawDone = false;
      let sawFinishReason = false;
      for await (const frame of readSseFrames(response, this.maxResponseBytes, signal)) {
        const trimmed = frame.data.trim();
        if (trimmed.length === 0) {
          continue;
        }
        if (trimmed === "[DONE]") {
          sawDone = true;
          break;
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
        if (hasPayloadError(parsed)) {
          const parsedError = parseHttpErrorPayload(undefined, trimmed);
          yield {
            type: "error",
            message: parsedError.message,
            ...(parsedError.statusCode === undefined ? {} : { statusCode: parsedError.statusCode }),
            ...(parsedError.errorCode === undefined ? {} : { errorCode: parsedError.errorCode })
          };
          return;
        }
        const usage = readUsage(parsed);
        if (usage.inputTokens !== undefined) {
          inputTokens = usage.inputTokens;
        }
        if (usage.outputTokens !== undefined) {
          outputTokens = usage.outputTokens;
        }
        const choices = Array.isArray(parsed["choices"]) ? parsed["choices"] : [];
        if (hasFinishReason(choices[0])) {
          sawFinishReason = true;
        }
        const delta = extractTextFromChoice(choices[0], true);
        if (delta.length > 0) {
          fullText += delta;
          yield { type: "text_delta", text: delta };
        }
        collectToolCalls(calls, choices[0], true);
      }

      if (!sawDone && !sawFinishReason) {
        yield {
          type: "error",
          message: "OpenAI-compatible stream ended without completing ([DONE] or finish_reason missing)."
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
