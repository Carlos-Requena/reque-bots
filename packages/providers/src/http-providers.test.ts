import {
  asConversationId,
  asTurnId,
  BotProfileSchema,
  MAX_GENERATED_FILE_CONTENT_CHARS,
  type ProviderStreamChunk,
  type ProviderTurnRequest
} from "@requena-bots/shared";
import { describe, expect, it } from "vitest";
import {
  AnthropicApiAdapter,
  buildProviderExecutionPlan,
  classifyProviderFailure,
  isRetryableProviderFailure,
  MAX_TOOL_ARGUMENT_BYTES,
  OpenAiCompatibleAdapter,
  type HttpProviderRequest
} from "./index.js";

function sseResponse(
  chunks: readonly string[],
  status = 200,
  contentType = "text/event-stream; charset=utf-8"
): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    }
  });
  return new Response(stream, {
    status,
    headers: { "content-type": contentType }
  });
}

function makeRequest(
  overrides: Partial<ProviderTurnRequest> & { readonly modelHint?: string } = {}
): ProviderTurnRequest {
  const { modelHint, ...rest } = overrides;
  return {
    bot: BotProfileSchema.parse({
      id: "code",
      name: "Code Bot",
      roleTitle: "Developer",
      provider: "codex",
      ...(modelHint === undefined ? {} : { modelHint }),
      securityZoneId: "zone-code"
    }),
    conversationId: asConversationId("session-1"),
    turnId: asTurnId("turn-1"),
    prompt: "Explain Rust lifetimes briefly.",
    ...rest
  };
}

async function collect(chunks: AsyncIterable<ProviderStreamChunk>): Promise<ProviderStreamChunk[]> {
  const out: ProviderStreamChunk[] = [];
  for await (const chunk of chunks) {
    out.push(chunk);
  }
  return out;
}

describe("OpenAiCompatibleAdapter", () => {
  it("streams SSE deltas split across chunks and extracts usage counts", async () => {
    const seen: HttpProviderRequest[] = [];
    const payload = [
      'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"lo world"}}]}\n\n',
      'data: {"choices":[],"usage":{"prompt_tokens":42,"completion_tokens":17}}\n\n',
      "data: [DONE]\n\n"
    ].join("");
    const split = [payload.slice(0, 19), payload.slice(19, 63), payload.slice(63)];

    const adapter = new OpenAiCompatibleAdapter({
      baseUrl: "https://api.openai.com/v1/",
      defaultModel: "gpt-4.1",
      transport: async (request) => {
        seen.push(request);
        return sseResponse(split);
      }
    });

    const events = await collect(adapter.runTurn(makeRequest()));
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(JSON.parse(seen[0]?.body ?? "{}")).toMatchObject({
      model: "gpt-4.1",
      stream: true,
      stream_options: { include_usage: true }
    });
    expect(events).toEqual([
      { type: "text_delta", text: "Hel" },
      { type: "text_delta", text: "lo world" },
      { type: "completed", estimatedInputTokens: 42, estimatedOutputTokens: 17 }
    ]);
  });

  it("respects bot modelHint and handles non-streaming JSON fallback", async () => {
    const seen: HttpProviderRequest[] = [];
    const adapter = new OpenAiCompatibleAdapter({
      baseUrl: "http://127.0.0.1:11434/v1",
      defaultModel: "llama3.2",
      transport: async (request) => {
        seen.push(request);
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: "Local Ollama reply" } }],
            usage: { prompt_tokens: 10, completion_tokens: 4 }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
    });

    const events = await collect(adapter.runTurn(makeRequest({ modelHint: "qwen2.5-coder:14b" })));
    expect(JSON.parse(seen[0]?.body ?? "{}")).toMatchObject({ model: "qwen2.5-coder:14b" });
    expect(events).toEqual([
      { type: "text_delta", text: "Local Ollama reply" },
      { type: "completed", estimatedInputTokens: 10, estimatedOutputTokens: 4 }
    ]);
  });

  it("formats HTTP 429 error bodies cleanly for fallback classification", async () => {
    const adapter = new OpenAiCompatibleAdapter({
      baseUrl: "https://api.openai.com/v1",
      defaultModel: "gpt-4.1",
      transport: async () =>
        new Response(
          JSON.stringify({
            error: { code: "rate_limit_exceeded", message: "Quota exhausted for this minute." }
          }),
          { status: 429, headers: { "content-type": "application/json" } }
        )
    });

    const events = await collect(adapter.runTurn(makeRequest()));
    expect(events).toEqual([
      {
        type: "error",
        statusCode: 429,
        errorCode: "rate_limit_exceeded",
        message: "HTTP 429: rate_limit_exceeded: Quota exhausted for this minute."
      }
    ]);
    const err = events[0];
    expect(
      classifyProviderFailure(err?.type === "error" ? err.message : "", {
        ...(err?.type === "error" && err.statusCode !== undefined
          ? { statusCode: err.statusCode }
          : {}),
        ...(err?.type === "error" && err.errorCode !== undefined
          ? { errorCode: err.errorCode }
          : {})
      })
    ).toBe("quota_or_rate_limit");
  });

  it("handles HTTP 402, OpenRouter 200-wrapped numeric 429, null error fields, truncated streams, and in-stream policy errors", async () => {
    const deepseek402 = new OpenAiCompatibleAdapter({
      baseUrl: "https://api.deepseek.com/v1",
      defaultModel: "deepseek-chat",
      transport: async () =>
        new Response(JSON.stringify({ error: { message: "Insufficient Balance" } }), {
          status: 402,
          headers: { "content-type": "application/json" }
        })
    });
    const ev402 = await collect(deepseek402.runTurn(makeRequest()));
    expect(ev402[0]).toMatchObject({ type: "error", statusCode: 402 });

    const openrouter200 = new OpenAiCompatibleAdapter({
      baseUrl: "https://openrouter.ai/api/v1",
      defaultModel: "openrouter/auto",
      transport: async () =>
        new Response(
          JSON.stringify({ error: { code: 429, message: "Provider returned error" } }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
    });
    const ev200 = await collect(openrouter200.runTurn(makeRequest()));
    expect(ev200[0]).toEqual({
      type: "error",
      statusCode: 429,
      errorCode: "429",
      message: "HTTP 429: Provider returned error"
    });

    const nullErrorStream = new OpenAiCompatibleAdapter({
      baseUrl: "https://api.openai.com/v1",
      defaultModel: "gpt-4.1",
      transport: async () =>
        sseResponse([
          'data: {"error":null,"choices":[{"delta":{"content":"Clean reply"},"finish_reason":"stop"}]}\n\n'
        ])
    });
    const evNull = await collect(nullErrorStream.runTurn(makeRequest()));
    expect(evNull[0]).toEqual({ type: "text_delta", text: "Clean reply" });
    expect(evNull[1]?.type).toBe("completed");

    const truncated = new OpenAiCompatibleAdapter({
      baseUrl: "https://api.openai.com/v1",
      defaultModel: "gpt-4.1",
      transport: async () =>
        sseResponse(['data: {"choices":[{"delta":{"content":"half a sen"}}]}\n\n'])
    });
    const evTrunc = await collect(truncated.runTurn(makeRequest()));
    expect(evTrunc[0]).toEqual({ type: "text_delta", text: "half a sen" });
    expect(evTrunc[1]?.type).toBe("error");

    const policyErr = new OpenAiCompatibleAdapter({
      baseUrl: "https://api.openai.com/v1",
      defaultModel: "gpt-4.1",
      transport: async () =>
        sseResponse([
          'data: {"error":{"code":"content_policy_violation","message":"Blocked by safety"}}\n\n'
        ])
    });
    const evPolicy = await collect(policyErr.runTurn(makeRequest()));
    expect(evPolicy[0]).toEqual({
      type: "error",
      errorCode: "content_policy_violation",
      message: "Provider error: content_policy_violation: Blocked by safety"
    });
    expect(
      classifyProviderFailure(evPolicy[0]?.type === "error" ? evPolicy[0].message : "", {
        errorCode: "content_policy_violation"
      })
    ).toBe("non_retryable");
  });

  it("enforces maxResponseBytes and aborts on caller cancellation", async () => {
    const adapter = new OpenAiCompatibleAdapter({
      baseUrl: "https://api.openai.com/v1",
      defaultModel: "gpt-4.1",
      maxResponseBytes: 32,
      transport: async () =>
        sseResponse(['data: {"choices":[{"delta":{"content":"0123456789abcdef0123456789abcdef"}}]}\n\n'])
    });

    const events = await collect(adapter.runTurn(makeRequest()));
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe("error");
    if (events[0]?.type === "error") {
      expect(events[0].message).toContain("exceeded 32 bytes");
    }

    const controller = new AbortController();
    controller.abort();
    const cancelled = await collect(
      adapter.runTurn(makeRequest({ signal: controller.signal }))
    );
    expect(cancelled).toHaveLength(1);
    expect(cancelled[0]?.type).toBe("error");
  });

  it("discovers models from OpenAI and Ollama health endpoints", async () => {
    const openai = new OpenAiCompatibleAdapter({
      baseUrl: "https://api.openai.com/v1",
      defaultModel: "gpt-4.1",
      transport: async () =>
        new Response(
          JSON.stringify({ data: [{ id: "gpt-4.1" }, { id: "gpt-4.1-mini" }, { id: "gpt-4.1" }] }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
    });
    const openaiHealth = await openai.checkHealth();
    expect(openaiHealth.ok).toBe(true);
    expect(openaiHealth.discoveredModels).toEqual(["gpt-4.1", "gpt-4.1-mini"]);

    const ollama = new OpenAiCompatibleAdapter({
      baseUrl: "http://127.0.0.1:11434/v1",
      defaultModel: "llama3.2",
      transport: async () =>
        new Response(
          JSON.stringify({ models: [{ name: "llama3.2:latest" }, { name: "deepseek-r1:8b" }] }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
    });
    const ollamaHealth = await ollama.checkHealth();
    expect(ollamaHealth.ok).toBe(true);
    expect(ollamaHealth.discoveredModels).toEqual(["llama3.2:latest", "deepseek-r1:8b"]);
  });
});

describe("native tool calls", () => {
  const tools = [
    {
      name: "file_create",
      description: "Save a file.",
      inputSchema: { type: "object", properties: { filename: { type: "string" } } }
    }
  ];
  const json = (body: unknown): Response =>
    new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  const frames = (events: readonly object[], done = ""): Response =>
    sseResponse([...events.map((event) => `data: ${JSON.stringify(event)}\n\n`), done]);

  async function run(
    kind: "openai" | "anthropic",
    response: Response,
    request: Partial<ProviderTurnRequest> = { tools }
  ): Promise<{ readonly body: Record<string, unknown>; readonly events: ProviderStreamChunk[] }> {
    let body = "{}";
    const options = {
      baseUrl: "https://api.example.com/v1",
      defaultModel: "test-model",
      transport: async (sent: HttpProviderRequest) => {
        body = sent.body ?? "{}";
        return response;
      }
    };
    const adapter =
      kind === "openai" ? new OpenAiCompatibleAdapter(options) : new AnthropicApiAdapter(options);
    const events = await collect(adapter.runTurn(makeRequest(request)));
    return { body: JSON.parse(body) as Record<string, unknown>, events };
  }
  const openAi = (calls: readonly object[], finish: string | null = null): object => ({
    choices: [{ delta: { tool_calls: calls }, finish_reason: finish }]
  });
  const calls = (events: readonly ProviderStreamChunk[]) =>
    events.filter((event) => event.type === "tool_call");

  it("sends tools in the shape of each API, and none when there are none", async () => {
    const [{ name, description, inputSchema } = { name: "", description: "", inputSchema: {} }] = tools;
    const openai = await run("openai", json({ choices: [{ message: { content: "Hi" } }] }));
    expect(openai.body).toMatchObject({
      tools: [{ type: "function", function: { name, description, parameters: inputSchema } }],
      tool_choice: "auto"
    });
    const anthropic = await run("anthropic", json({ content: [{ type: "text", text: "Hi" }] }));
    expect(anthropic.body).toMatchObject({ tools: [{ name, description, input_schema: inputSchema }] });
    for (const kind of ["openai", "anthropic"] as const) {
      for (const request of [{}, { tools: [] }]) {
        const { body } = await run(kind, json({}), request);
        expect(body).not.toHaveProperty("tools");
        expect(body).not.toHaveProperty("tool_choice");
      }
    }
  });

  it("joins streamed OpenAI fragments of interleaved calls and emits them at the end", async () => {
    const { events } = await run(
      "openai",
      frames(
        [
          { choices: [{ delta: { content: "On it." } }] },
          openAi([{ index: 0, id: "c1", function: { name: "file_create", arguments: "" } }]),
          openAi([{ index: 1, id: "c2", function: { name: "ui_plan", arguments: '{"a"' } }]),
          openAi([{ index: 0, function: { arguments: '{"filename":' } }]),
          openAi([{ index: 1, function: { arguments: ":1}" } }]),
          openAi([{ index: 0, function: { arguments: '"ñ.md"}' } }], "tool_calls")
        ],
        "data: [DONE]\n\n"
      )
    );
    expect(events).toEqual([
      { type: "text_delta", text: "On it." },
      { type: "tool_call", callId: "c1", name: "file_create", arguments: { filename: "ñ.md" } },
      { type: "tool_call", callId: "c2", name: "ui_plan", arguments: { a: 1 } },
      expect.objectContaining({ type: "completed" })
    ]);
  });

  it("separates calls that a server streams under one index or without any", async () => {
    const { events } = await run(
      "openai",
      frames([
        openAi([{ index: 0, id: "c1", function: { name: "a", arguments: "{}" } }]),
        openAi([{ index: 0, id: "c2", function: { name: "b", arguments: { x: 1 } } }]),
        openAi([{ id: "c3", function: { name: "c", arguments: '{"y"' } }]),
        openAi([{ function: { arguments: ":2}" } }], "tool_calls")
      ])
    );
    expect(calls(events)).toMatchObject([
      { callId: "c1", name: "a", arguments: {} },
      { callId: "c2", name: "b", arguments: { x: 1 } },
      { callId: "c3", name: "c", arguments: { y: 2 } }
    ]);
  });

  it("reads OpenAI and Anthropic calls that are not streamed", async () => {
    const openai = await run(
      "openai",
      json({
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                { id: "c1", type: "function", function: { name: "a", arguments: '{"x":1}' } },
                { type: "function", function: { name: "b", arguments: "" } }
              ]
            }
          }
        ]
      })
    );
    expect(openai.events).toEqual([
      { type: "tool_call", callId: "c1", name: "a", arguments: { x: 1 } },
      { type: "tool_call", callId: "call_2", name: "b", arguments: {} },
      expect.objectContaining({ type: "completed" })
    ]);
    const anthropic = await run(
      "anthropic",
      json({
        content: [
          { type: "text", text: "On it." },
          { type: "tool_use", id: "t1", name: "a", input: { x: 1 } },
          { type: "tool_use", id: "t2", name: "b", input: {} }
        ]
      })
    );
    expect(anthropic.events).toEqual([
      { type: "text_delta", text: "On it." },
      { type: "tool_call", callId: "t1", name: "a", arguments: { x: 1 } },
      { type: "tool_call", callId: "t2", name: "b", arguments: {} },
      expect.objectContaining({ type: "completed" })
    ]);
  });

  it("joins streamed Anthropic input and emits each call once its block stops", async () => {
    const start = (index: number, id: string, name: string): object => ({
      type: "content_block_start",
      index,
      content_block: { type: "tool_use", id, name, input: {} }
    });
    const delta = (index: number, partial: string): object => ({
      type: "content_block_delta",
      index,
      delta: { type: "input_json_delta", partial_json: partial }
    });
    const stop = (index: number): object => ({ type: "content_block_stop", index });
    const { events } = await run(
      "anthropic",
      frames([
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "On it." } },
        stop(0),
        start(1, "t1", "file_create"),
        delta(1, ""),
        delta(1, '{"filename":'),
        delta(1, '"a.md"}'),
        stop(1),
        stop(1),
        start(2, "t2", "ui_plan"),
        stop(2),
        { type: "message_stop" }
      ])
    );
    expect(events).toEqual([
      { type: "text_delta", text: "On it." },
      { type: "tool_call", callId: "t1", name: "file_create", arguments: { filename: "a.md" } },
      { type: "tool_call", callId: "t2", name: "ui_plan", arguments: {} },
      expect.objectContaining({ type: "completed" })
    ]);
  });

  it("drops oversized, malformed, and nameless calls, and more than eight, with a status", async () => {
    const big = JSON.stringify({ content: "x".repeat(MAX_TOOL_ARGUMENT_BYTES) });
    const refused = await run(
      "openai",
      frames([
        openAi([
          { index: 0, id: "c1", function: { name: "a", arguments: big.slice(0, 40_000) } },
          { index: 1, id: "c2", function: { name: "b", arguments: "[1]" } },
          { index: 2, id: "c3", function: { name: "c", arguments: '{"x":' } },
          { index: 3, id: "c4", function: { arguments: "{}" } }
        ]),
        openAi([{ index: 0, function: { arguments: big.slice(40_000) } }], "tool_calls")
      ])
    );
    expect(calls(refused.events)).toEqual([]);
    expect(refused.events.map((event) => (event.type === "status" ? event.message : event.type))).toEqual([
      expect.stringContaining(`larger than ${MAX_TOOL_ARGUMENT_BYTES} bytes`),
      expect.stringContaining("not a JSON object"),
      expect.stringContaining("not a JSON object"),
      expect.stringContaining("no name"),
      "completed"
    ]);
    const many = Array.from({ length: 12 }, (_, index) => ({
      index,
      id: `c${index}`,
      function: { name: "a", arguments: "{}" }
    }));
    expect(calls((await run("openai", frames([openAi(many, "tool_calls")]))).events)).toHaveLength(8);
  });

  it.each(["x", "ñ", "🐐", "\u0001", "日"])("accepts the largest file written in %j", async (unit) => {
    const content = unit.repeat(MAX_GENERATED_FILE_CONTENT_CHARS / unit.length);
    const input = { filename: "a.md", format: "md", content };
    const escaped = JSON.stringify(input).replace(
      /[^\x20-\x7e]/g,
      (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`
    );
    const openai = await run(
      "openai",
      frames([
        openAi([{ index: 0, id: "c1", function: { name: "file_create", arguments: escaped } }], "tool_calls")
      ])
    );
    const anthropic = await run(
      "anthropic",
      json({ content: [{ type: "tool_use", id: "c1", name: "file_create", input }] })
    );
    for (const { events } of [openai, anthropic]) {
      expect(calls(events)).toHaveLength(1);
      expect(calls(events)[0]?.arguments["content"] === content).toBe(true);
    }
  });

  it.each([[["not", "an", "object"]], ["text"], [7], [true], [null]])(
    "refuses the arguments %j of a call that is not streamed",
    async (value) => {
      const openai = await run(
        "openai",
        json({ choices: [{ message: { tool_calls: [{ id: "c1", function: { name: "a", arguments: value } }] } }] })
      );
      const anthropic = await run(
        "anthropic",
        json({ content: [{ type: "tool_use", id: "c1", name: "a", input: value }] })
      );
      for (const { events } of [openai, anthropic]) {
        expect(events).toEqual([
          { type: "status", message: expect.stringContaining("not a JSON object") },
          expect.objectContaining({ type: "completed" })
        ]);
      }
    }
  );

  it("treats missing arguments, and null ones that open a stream, as pending", async () => {
    const openai = await run(
      "openai",
      frames([
        openAi([{ index: 0, id: "c1", function: { name: "a", arguments: null } }]),
        openAi([{ index: 0, function: { arguments: '{"x":1}' } }], "tool_calls")
      ])
    );
    const anthropic = await run(
      "anthropic",
      frames([
        { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "c1", name: "a", input: null } },
        { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"x":1}' } },
        { type: "message_stop" }
      ])
    );
    for (const { events } of [openai, anthropic]) {
      expect(calls(events)).toMatchObject([{ name: "a", arguments: { x: 1 } }]);
    }
    const missing = await run("anthropic", json({ content: [{ type: "tool_use", id: "c1", name: "a" }] }));
    expect(calls(missing.events)).toMatchObject([{ arguments: {} }]);
  });

  it("emits no OpenAI call of a stream that never finished", async () => {
    const { events } = await run(
      "openai",
      frames([openAi([{ index: 0, id: "c1", function: { name: "a", arguments: "{}" } }])])
    );
    expect(events.map(({ type }) => type)).toEqual(["error"]);
  });
});

describe("AnthropicApiAdapter", () => {
  it("streams Anthropic SSE events and injects anthropic-version without setting x-api-key", async () => {
    const seen: HttpProviderRequest[] = [];
    const stream = [
      'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":55}}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi "}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"from Claude"}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":12}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n'
    ];
    const adapter = new AnthropicApiAdapter({
      baseUrl: "https://api.anthropic.com",
      defaultModel: "claude-sonnet-4-5",
      transport: async (request) => {
        seen.push(request);
        return sseResponse(stream);
      }
    });

    const events = await collect(adapter.runTurn(makeRequest()));
    expect(seen[0]?.url).toBe("https://api.anthropic.com/v1/messages");
    expect(seen[0]?.headers["anthropic-version"]).toBe("2023-06-01");
    expect(seen[0]?.headers["x-api-key"]).toBeUndefined();
    expect(events).toEqual([
      { type: "text_delta", text: "Hi " },
      { type: "text_delta", text: "from Claude" },
      { type: "completed", estimatedInputTokens: 55, estimatedOutputTokens: 12 }
    ]);
  });

  it("handles inline SSE overloaded_error and /v1 baseUrl normalization", async () => {
    const seen: HttpProviderRequest[] = [];
    const adapter = new AnthropicApiAdapter({
      baseUrl: "https://api.anthropic.com/v1/",
      defaultModel: "claude-sonnet-4-5",
      transport: async (request) => {
        seen.push(request);
        return sseResponse([
          'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n'
        ]);
      }
    });

    const events = await collect(adapter.runTurn(makeRequest()));
    expect(seen[0]?.url).toBe("https://api.anthropic.com/v1/messages");
    expect(events).toEqual([
      {
        type: "error",
        errorCode: "overloaded_error",
        message: "Provider error: overloaded_error: Overloaded"
      }
    ]);
    expect(
      classifyProviderFailure(events[0]?.type === "error" ? events[0].message : "", {
        errorCode: "overloaded_error"
      })
    ).toBe("unavailable");

    const truncated = new AnthropicApiAdapter({
      baseUrl: "https://api.anthropic.com",
      defaultModel: "claude-sonnet-4-5",
      transport: async () =>
        sseResponse([
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"partial"}}\n\n'
        ])
    });
    const truncEvents = await collect(truncated.runTurn(makeRequest()));
    expect(truncEvents[0]).toEqual({ type: "text_delta", text: "partial" });
    expect(truncEvents[1]?.type).toBe("error");
  });
});

describe("multimodal attachments", () => {
  const image = {
    id: "attachment_1",
    name: "photo.png",
    mimeType: "image/png",
    sizeBytes: 4,
    dataBase64: "iVBORw=="
  } as const;
  const pdf = {
    id: "attachment_2",
    name: "doc.pdf",
    mimeType: "application/pdf",
    sizeBytes: 5,
    dataBase64: "JVBERi0="
  } as const;
  const text = {
    id: "attachment_3",
    name: "notes.txt",
    mimeType: "text/plain",
    sizeBytes: 3,
    textExcerpt: "abc"
  } as const;
  const done = sseResponse(["data: [DONE]\n\n"]);

  async function bodyOf(
    adapterFor: (transport: (request: HttpProviderRequest) => Promise<Response>) => {
      runTurn(request: ProviderTurnRequest): AsyncIterable<ProviderStreamChunk>;
    },
    request: ProviderTurnRequest
  ): Promise<unknown> {
    const seen: HttpProviderRequest[] = [];
    await collect(
      adapterFor(async (sent) => {
        seen.push(sent);
        return done.clone();
      }).runTurn(request)
    );
    return JSON.parse(seen[0]?.body ?? "{}");
  }

  const openai = (transport: (request: HttpProviderRequest) => Promise<Response>) =>
    new OpenAiCompatibleAdapter({ baseUrl: "https://api.openai.com/v1", defaultModel: "gpt-4.1", transport });
  const anthropic = (transport: (request: HttpProviderRequest) => Promise<Response>) =>
    new AnthropicApiAdapter({ baseUrl: "https://api.anthropic.com", defaultModel: "claude", transport });

  it("sends images to OpenAI-compatible endpoints as image_url blocks", async () => {
    const body = await bodyOf(openai, makeRequest({ attachments: [image, pdf, text] }));
    expect(body).toMatchObject({
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Explain Rust lifetimes briefly." },
            { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw==" } }
          ]
        }
      ]
    });
  });

  it("sends images and PDFs to Anthropic as image and document blocks", async () => {
    const body = await bodyOf(anthropic, makeRequest({ attachments: [image, pdf, text] }));
    expect(body).toMatchObject({
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Explain Rust lifetimes briefly." },
            { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw==" } },
            {
              type: "document",
              source: { type: "base64", media_type: "application/pdf", data: "JVBERi0=" }
            }
          ]
        }
      ]
    });
  });

  it("keeps the plain string payload for text turns and files without inline data", async () => {
    const bareImage = { id: image.id, name: image.name, mimeType: image.mimeType, sizeBytes: 4 };
    const onlyText = makeRequest({ attachments: [text, bareImage] });
    for (const adapterFor of [openai, anthropic]) {
      for (const request of [makeRequest(), onlyText]) {
        expect(await bodyOf(adapterFor, request)).toMatchObject({
          messages: [{ role: "user", content: "Explain Rust lifetimes briefly." }]
        });
      }
    }
  });
});

describe("provider fallback classification and planning", () => {
  it("classifies quota, unavailable, caller abort, and non-retryable failures accurately", () => {
    expect(classifyProviderFailure("You've hit your usage limit. Try again at 04:02 AM.")).toBe(
      "quota_or_rate_limit"
    );
    expect(classifyProviderFailure("You've hit your limit · resets 3pm")).toBe(
      "quota_or_rate_limit"
    );
    expect(classifyProviderFailure("session limit reached")).toBe("quota_or_rate_limit");
    expect(classifyProviderFailure("monthly spend limit reached")).toBe("quota_or_rate_limit");
    expect(classifyProviderFailure("HTTP 402: Insufficient Balance", { statusCode: 402 })).toBe(
      "quota_or_rate_limit"
    );
    expect(classifyProviderFailure("HTTP 402: Insufficient credits")).toBe("quota_or_rate_limit");
    expect(classifyProviderFailure("rate_limit_error: slow down")).toBe("quota_or_rate_limit");
    expect(classifyProviderFailure("rate_limit_exceeded")).toBe("quota_or_rate_limit");
    expect(classifyProviderFailure("Rate limited")).toBe("quota_or_rate_limit");
    expect(classifyProviderFailure("RESOURCE_EXHAUSTED")).toBe("quota_or_rate_limit");
    expect(classifyProviderFailure("HTTP 429: too many requests")).toBe("quota_or_rate_limit");
    expect(classifyProviderFailure("HTTP 408: Request Timeout")).toBe("unavailable");
    expect(classifyProviderFailure("HTTP 520: Cloudflare origin error")).toBe("unavailable");
    expect(classifyProviderFailure("HTTP 503: Service Unavailable")).toBe("unavailable");
    expect(classifyProviderFailure("Not logged in")).toBe("unavailable");
    expect(classifyProviderFailure("Antigravity turns are disabled")).toBe("unavailable");
    expect(classifyProviderFailure("connect ECONNREFUSED 127.0.0.1:11434")).toBe("unavailable");
    expect(classifyProviderFailure("getaddrinfo EAI_AGAIN api.openai.com")).toBe("unavailable");
    expect(classifyProviderFailure("socket hang up")).toBe("unavailable");
    expect(classifyProviderFailure("EHOSTUNREACH")).toBe("unavailable");
    expect(classifyProviderFailure("ENETUNREACH")).toBe("unavailable");
    expect(classifyProviderFailure("The provider finished without any reply text.")).toBe(
      "unavailable"
    );
    expect(classifyProviderFailure("HTTP 503: upstream socket aborted", false)).toBe("unavailable");
    expect(classifyProviderFailure("HTTP 429: rate limit", true)).toBe("aborted");
    expect(classifyProviderFailure("HTTP 400: invalid parameter", { statusCode: 400 })).toBe(
      "non_retryable"
    );
    expect(
      classifyProviderFailure("HTTP 402: invalid_request_error: Insufficient Balance", {
        statusCode: 402,
        errorCode: "invalid_request_error"
      })
    ).toBe("quota_or_rate_limit");
    expect(
      classifyProviderFailure("HTTP 400: invalid_request_error: Your credit balance is too low", {
        statusCode: 400,
        errorCode: "invalid_request_error"
      })
    ).toBe("quota_or_rate_limit");
    expect(classifyProviderFailure("5-hour limit reached")).toBe("quota_or_rate_limit");
    expect(classifyProviderFailure("You're out of extra usage")).toBe("quota_or_rate_limit");
    expect(classifyProviderFailure("API Error: 500 Internal server error")).toBe("unavailable");
    expect(classifyProviderFailure("OAuth token has expired")).toBe("unavailable");
    expect(classifyProviderFailure("ECONNRESET: aborted")).toBe("unavailable");
    expect(classifyProviderFailure('Unexpected token "<" is not valid JSON')).toBe("unavailable");
    expect(
      classifyProviderFailure("Provider error: content_policy_violation", {
        errorCode: "content_policy_violation"
      })
    ).toBe("non_retryable");
    expect(isRetryableProviderFailure("quota_or_rate_limit")).toBe(true);
    expect(isRetryableProviderFailure("unavailable")).toBe(true);
    expect(isRetryableProviderFailure("aborted")).toBe(false);
    expect(isRetryableProviderFailure("non_retryable")).toBe(false);
  });

  it("parses large chunked SSE lines in linear time without quadratic rescanning", async () => {
    const bigText = "a".repeat(256 * 1024);
    const fullLine = `data: ${JSON.stringify({ choices: [{ delta: { content: bigText }, finish_reason: "stop" }] })}\n\n`;
    const chunks: string[] = [];
    for (let index = 0; index < fullLine.length; index += 256) {
      chunks.push(fullLine.slice(index, index + 256));
    }
    const started = performance.now();
    const adapter = new OpenAiCompatibleAdapter({
      baseUrl: "https://api.openai.com/v1",
      defaultModel: "gpt-4.1",
      transport: async () => sseResponse(chunks)
    });
    const events = await collect(adapter.runTurn(makeRequest()));
    const elapsedMs = performance.now() - started;
    expect(events[0]).toEqual({ type: "text_delta", text: bigText });
    expect(events[1]?.type).toBe("completed");
    expect(elapsedMs).toBeLessThan(1500);
  });

  it("builds a deduplicated execution plan starting with primary endpoint or subscription", () => {
    const bot = BotProfileSchema.parse({
      id: "code",
      name: "Code Bot",
      roleTitle: "Engineer",
      provider: "codex",
      providerEndpointId: "ep_openai",
      modelHint: "gpt-4.1",
      fallbackChain: [
        { endpointId: "ep_openai", modelHint: "gpt-4.1" },
        { provider: "claude" },
        { provider: "claude" },
        { endpointId: "ep_ollama", modelHint: "qwen2.5-coder" }
      ],
      securityZoneId: "zone-code"
    });

    const plan = buildProviderExecutionPlan(bot);
    expect(plan.map((target) => target.key)).toEqual([
      "endpoint:ep_openai:gpt-4.1",
      "subscription:claude:",
      "endpoint:ep_ollama:qwen2.5-coder"
    ]);
  });
});
