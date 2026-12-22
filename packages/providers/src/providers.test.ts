import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  asConversationId,
  asTurnId,
  BotProfileSchema,
  type ProviderStreamChunk,
  type ProviderTurnRequest,
  type SubscriptionProvider
} from "@requena-bots/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AntigravityAdapter,
  AsyncEventQueue,
  buildChildEnvironment,
  ClaudeCliAdapter,
  CodexCliAdapter,
  createAntigravityInterpreter,
  createDefaultProviderRegistry,
  NodeProcessRunner,
  ProcessRunError,
  type ProcessEvent,
  type ProcessRunner,
  type ProcessRunRequest
} from "./index.js";

const EXIT_OK: ProcessEvent = { type: "exit", code: 0, signal: null };

class ScriptedRunner implements ProcessRunner {
  readonly requests: ProcessRunRequest[] = [];

  constructor(
    private readonly script: (
      request: ProcessRunRequest
    ) => readonly (ProcessEvent | ProcessRunError)[]
  ) {}

  async *run(request: ProcessRunRequest): AsyncGenerator<ProcessEvent> {
    this.requests.push(request);
    for (const event of this.script(request)) {
      if (event instanceof ProcessRunError) {
        throw event;
      }
      yield event;
    }
  }
}

function jsonLines(...values: readonly unknown[]): string {
  return values.map((value) => `${JSON.stringify(value)}\n`).join("");
}

function stdout(text: string): ProcessEvent {
  return { type: "stdout", text };
}

function splitEvery(text: string, size: number): readonly ProcessEvent[] {
  return Array.from({ length: Math.ceil(text.length / size) }, (_, index) =>
    stdout(text.slice(index * size, (index + 1) * size))
  );
}

function turnRequest(
  provider: SubscriptionProvider,
  overrides: Partial<ProviderTurnRequest> & { readonly modelHint?: string } = {}
): ProviderTurnRequest {
  const { modelHint, ...rest } = overrides;
  return {
    bot: BotProfileSchema.parse({
      id: "bot",
      name: "Bot",
      roleTitle: "Tester",
      provider,
      securityZoneId: "zone",
      modelHint
    }),
    conversationId: asConversationId("session"),
    turnId: asTurnId("turn"),
    prompt: "hello $(touch /tmp/pwned); `id`",
    ...rest
  };
}

async function collect<T>(source: AsyncIterable<T>): Promise<readonly T[]> {
  const items: T[] = [];
  for await (const item of source) {
    items.push(item);
  }
  return items;
}

function textOf(chunks: readonly ProviderStreamChunk[]): string {
  return chunks.map((chunk) => (chunk.type === "text_delta" ? chunk.text : "")).join("");
}

const CODEX_STREAM = jsonLines(
  { type: "thread.started", thread_id: "t" },
  { type: "turn.started" },
  { type: "item.started", item: { id: "i0", type: "command_execution", command: "ls" } },
  { type: "item.completed", item: { id: "i1", type: "error", message: "Model metadata missing" } },
  { type: "item.completed", item: { id: "i2", type: "agent_message", text: "¡Hola, señor! 🐐" } },
  {
    type: "item.completed",
    item: { id: "i3", type: "agent_message", text: "pong", phase: "final_answer" }
  },
  { type: "turn.completed", usage: { input_tokens: 13_785, output_tokens: 5 } }
);

describe("CodexCliAdapter", () => {
  it("passes the prompt over stdin only and pins the read-only, user-config-free invocation", async () => {
    const runner = new ScriptedRunner(() => [stdout(CODEX_STREAM), EXIT_OK]);
    const request = turnRequest("codex", {
      modelHint: "gpt-6.3-astra",
      workingDirectory: "/work"
    });
    await collect(new CodexCliAdapter({ runner }).runTurn(request));

    expect(runner.requests).toHaveLength(1);
    expect(runner.requests[0]).toMatchObject({
      command: "codex",
      stdin: request.prompt,
      workingDirectory: "/work"
    });
    expect(runner.requests[0]?.args).toEqual([
      "exec",
      "--json",
      "--skip-git-repo-check",
      "--ephemeral",
      "--ignore-user-config",
      "--sandbox",
      "read-only",
      "-m",
      "gpt-6.3-astra",
      "-c",
      'web_search="disabled"',
      "-C",
      "/work",
      "-"
    ]);
  });

  it.each([1, 7, 64, 10_000])("parses the same JSONL when split every %i characters", async (size) => {
    const runner = new ScriptedRunner(() => [...splitEvery(CODEX_STREAM, size), EXIT_OK]);
    const chunks = await collect(new CodexCliAdapter({ runner }).runTurn(turnRequest("codex")));

    expect(textOf(chunks)).toBe("¡Hola, señor! 🐐\n\npong");
    expect(chunks.filter((chunk) => chunk.type === "status")).toEqual([
      { type: "status", message: "Running a read-only command", isRead: true },
      { type: "status", message: "Model metadata missing" }
    ]);
    expect(chunks.at(-1)).toEqual({
      type: "completed",
      estimatedInputTokens: 13_785,
      estimatedOutputTokens: 5
    });
  });

  it("skips malformed lines, tolerates a missing final newline, and keeps transient errors non-fatal", async () => {
    const stream = `not json\n[1,2]\n\n{"type":\n${jsonLines({
      type: "error",
      message: "Reconnecting 1/5"
    })}${CODEX_STREAM.trimEnd()}`;
    const runner = new ScriptedRunner(() => [stdout(stream), EXIT_OK]);
    const chunks = await collect(new CodexCliAdapter({ runner }).runTurn(turnRequest("codex")));

    expect(chunks[0]).toEqual({ type: "status", message: "Reconnecting 1/5" });
    expect(chunks.at(-1)?.type).toBe("completed");
  });

  it("reports turn.failed once even when the process also exits non-zero", async () => {
    const runner = new ScriptedRunner(() => [
      stdout(jsonLines({ type: "turn.failed", error: { message: "model is not supported" } })),
      { type: "exit", code: 1, signal: null }
    ]);
    expect(await collect(new CodexCliAdapter({ runner }).runTurn(turnRequest("codex")))).toEqual([
      { type: "error", message: "model is not supported" }
    ]);
  });

  it("surfaces non-zero exits with stderr and rejects completion claims from a failed process", async () => {
    const runner = new ScriptedRunner(() => [
      stdout(CODEX_STREAM),
      { type: "stderr", text: "fatal: disk full\n" },
      { type: "exit", code: 137, signal: null }
    ]);
    const chunks = await collect(new CodexCliAdapter({ runner }).runTurn(turnRequest("codex")));
    expect(chunks.at(-1)).toEqual({
      type: "error",
      message: "'codex' exited with code 137: fatal: disk full"
    });
    expect(chunks.some((chunk) => chunk.type === "completed")).toBe(false);
  });

  it("treats a clean exit without a completion event as an error", async () => {
    const runner = new ScriptedRunner(() => [stdout("garbage\n"), EXIT_OK]);
    expect(await collect(new CodexCliAdapter({ runner }).runTurn(turnRequest("codex")))).toEqual([
      {
        type: "error",
        message: "'codex' ended without a completion event (1 unreadable lines)."
      }
    ]);
  });

  it("refuses a model hint that would be parsed as a CLI flag", async () => {
    const runner = new ScriptedRunner(() => [EXIT_OK]);
    const request = turnRequest("codex", {
      modelHint: "--dangerously-bypass-approvals-and-sandbox"
    });
    const chunks = await collect(new CodexCliAdapter({ runner }).runTurn(request));
    expect(chunks).toEqual([
      { type: "error", message: expect.stringContaining("Invalid model hint") }
    ]);
    expect(runner.requests).toHaveLength(0);
  });
});

function claudeDelta(text: string, parentToolUseId: string | null = null): unknown {
  return {
    type: "stream_event",
    event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    parent_tool_use_id: parentToolUseId
  };
}

function claudeBlockStart(block: unknown): unknown {
  return {
    type: "stream_event",
    event: { type: "content_block_start", content_block: block },
    parent_tool_use_id: null
  };
}

describe("ClaudeCliAdapter", () => {
  it("streams deltas without duplicating the final message and sums cached input tokens", async () => {
    const stream = jsonLines(
      { type: "system", subtype: "init", model: "claude-opus-5-5" },
      claudeBlockStart({ type: "text", text: "" }),
      claudeDelta("po"),
      claudeDelta("subagent text", "toolu_1"),
      claudeDelta("ng"),
      { type: "assistant", message: { content: [{ type: "text", text: "pong" }] } },
      claudeBlockStart({ type: "tool_use", name: "Read" }),
      claudeBlockStart({ type: "text", text: "" }),
      claudeDelta("done"),
      {
        type: "result",
        is_error: false,
        result: "done",
        usage: {
          input_tokens: 2,
          cache_creation_input_tokens: 100,
          cache_read_input_tokens: 50,
          output_tokens: 4
        }
      }
    );
    const runner = new ScriptedRunner(() => [...splitEvery(stream, 13), EXIT_OK]);
    const chunks = await collect(new ClaudeCliAdapter({ runner }).runTurn(turnRequest("claude")));

    expect(textOf(chunks)).toBe("pong\n\ndone");
    expect(chunks).toContainEqual({ type: "status", message: "Using Read", isRead: true });
    expect(chunks.at(-1)).toEqual({
      type: "completed",
      estimatedInputTokens: 152,
      estimatedOutputTokens: 4
    });
  });

  it("restricts Claude to read-only tools with MCP disabled", async () => {
    const runner = new ScriptedRunner(() => [EXIT_OK]);
    const request = turnRequest("claude", { modelHint: "claude-opus-5-5" });
    await collect(new ClaudeCliAdapter({ runner }).runTurn(request));

    expect(runner.requests[0]?.stdin).toBe(request.prompt);
    expect(runner.requests[0]?.args).toEqual([
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--no-session-persistence",
      "--restricted",
      "--strict-mcp-config",
      "--tools",
      "Read,Glob,Grep",
      "--model",
      "claude-opus-5-5"
    ]);
  });

  it("adds only search and the weather service when a turn may search the web", async () => {
    const runner = new ScriptedRunner(() => [EXIT_OK]);
    const webSearch = { webSearch: true };
    await collect(new ClaudeCliAdapter({ runner }).runTurn({ ...turnRequest("claude"), ...webSearch }));
    await collect(new CodexCliAdapter({ runner }).runTurn({ ...turnRequest("codex"), ...webSearch }));
    const [claude, codex] = runner.requests.map(({ args }) => args.join(" "));
    expect(claude).toContain(
      "--tools Read,Glob,Grep,WebSearch,WebFetch --allowedTools WebSearch,WebFetch(domain:api.open-meteo.com),WebFetch(domain:geocoding-api.open-meteo.com)"
    );
    expect(codex).toContain('-c web_search="cached"');
    await collect(new CodexCliAdapter({ runner }).runTurn(turnRequest("codex")));
    expect(runner.requests[2]?.args.join(" ")).toContain('-c web_search="disabled"');
  });

  it("falls back to the result text when no partial deltas arrive", async () => {
    const runner = new ScriptedRunner(() => [
      stdout(jsonLines({ type: "result", is_error: false, result: "whole answer" })),
      EXIT_OK
    ]);
    const chunks = await collect(new ClaudeCliAdapter({ runner }).runTurn(turnRequest("claude")));
    expect(textOf(chunks)).toBe("whole answer");
  });

  it("maps is_error results to a single error chunk", async () => {
    const runner = new ScriptedRunner(() => [
      stdout(jsonLines({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["limit"] })),
      { type: "exit", code: 1, signal: null }
    ]);
    expect(await collect(new ClaudeCliAdapter({ runner }).runTurn(turnRequest("claude")))).toEqual([
      { type: "error", message: "limit" }
    ]);
  });
});

describe("AntigravityAdapter", () => {
  it("strictly fails closed and never starts the CLI", async () => {
    const runner = new ScriptedRunner(() => [stdout("agy 1.5.30\n"), EXIT_OK]);
    const adapter = new AntigravityAdapter({ runner });
    const chunks = await collect(adapter.runTurn(turnRequest("antigravity")));
    expect(chunks).toEqual([
      { type: "error", message: expect.stringContaining("Switch this bot to the claude or codex") }
    ]);
    expect(await adapter.checkHealth()).toMatchObject({
      available: false,
      detail: expect.stringContaining("no mode that blocks every write")
    });
    expect(runner.requests).toEqual([]);
  });

  it("is disabled in the default registry even when agy is installed", async () => {
    const runner = new ScriptedRunner(() => [stdout("1.0.0\n"), EXIT_OK]);
    const registry = createDefaultProviderRegistry({ runner });
    const chunks = await collect(registry.get("antigravity").runTurn(turnRequest("antigravity")));
    expect(chunks.map((chunk) => chunk.type)).toEqual(["error"]);
    expect(runner.requests).toEqual([]);
  });

  it("interprets the documented NDJSON stream-json events purely", () => {
    const interpret = createAntigravityInterpreter();
    expect(interpret({ event: "init", conversation_id: "c", init: { cwd: "/", tools: [] } })).toEqual([
      { type: "status", message: "Antigravity ready" }
    ]);
    expect(
      interpret({
        event: "step_update",
        step_update: { step_type: "tool", state: "ACTIVE", tool_name: "view" }
      })
    ).toEqual([{ type: "status", message: "Using view", isRead: true }]);
    expect(
      interpret({
        event: "step_update",
        step_update: { step_type: "agent_response", text_delta: "ba" }
      })
    ).toEqual([{ type: "text_delta", text: "ba" }]);
    expect(
      interpret({
        event: "result",
        result: { status: "SUCCESS", response: "banana", usage: { input_tokens: 9, output_tokens: 3 } }
      })
    ).toEqual([{ type: "completed", estimatedInputTokens: 9, estimatedOutputTokens: 3 }]);
    expect(
      interpret({
        event: "result",
        result: { status: "ERROR", error: "quota" }
      })
    ).toEqual([{ type: "error", message: "quota" }]);
  });
});

describe("createDefaultProviderRegistry", () => {
  it("checks every provider and reports installed versions and failures", async () => {
    const runner = new ScriptedRunner((request) => {
      if (request.command === "codex") {
        return [stdout("codex-cli 0.177.3\n"), EXIT_OK];
      }
      return [new ProcessRunError("timeout", `'${request.command}' timed out after 10000 ms.`)];
    });
    const health = await createDefaultProviderRegistry({ runner }).checkAllHealth();
    expect(health.map(({ provider, available }) => [provider, available])).toEqual([
      ["codex", true],
      ["claude", false],
      ["antigravity", false]
    ]);
    expect(health[0]?.detail).toContain("codex-cli 0.177.3");
    expect(health[1]?.detail).toContain("timed out");
  });
});

function isAlive(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

function spawningScript(afterHelperIsReady: string): string {
  const helper =
    "process.on('SIGTERM',()=>{});process.stdout.write(process.pid+'\\n');setInterval(()=>{},1000)";
  return `
    const helper = require("node:child_process").spawn(
      process.execPath, ["-e", ${JSON.stringify(helper)}], { stdio: ["ignore", "pipe", "ignore"] }
    );
    helper.stdout.once("data", (data) => {
      process.stdout.write(process.pid + " " + data);
      ${afterHelperIsReady}
    });`;
}

describe("NodeProcessRunner", () => {
  const runner = new NodeProcessRunner();

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function runScript(
    script: string,
    overrides: Partial<ProcessRunRequest> = {}
  ): AsyncIterable<ProcessEvent> {
    return runner.run({
      command: process.execPath,
      args: ["-e", script],
      stdin: "",
      timeoutMs: 10_000,
      ...overrides
    });
  }

  it("never lets a shell interpret arguments and delivers stdin verbatim", async () => {
    const hostile = "$(echo injected); `id` && echo 'ñ🐐'";
    const events = await collect(
      runScript("process.stdout.write(process.argv[1] + '|'); process.stdin.pipe(process.stdout)", {
        args: [
          "-e",
          "process.stdout.write(process.argv[1] + '|'); process.stdin.pipe(process.stdout)",
          hostile
        ],
        stdin: hostile
      })
    );
    const output = events.map((event) => (event.type === "stdout" ? event.text : "")).join("");
    expect(output).toBe(`${hostile}|${hostile}`);
    expect(events.at(-1)).toEqual({ type: "exit", code: 0, signal: null });
  });

  it("decodes multi-byte characters split across raw chunks", async () => {
    const events = await collect(
      runScript(
        "const b=Buffer.from('🐐');process.stdout.write(b.subarray(0,2));setTimeout(()=>process.stdout.write(b.subarray(2)),50)"
      )
    );
    expect(events.map((event) => (event.type === "stdout" ? event.text : "")).join("")).toBe("🐐");
  });

  it("reports missing commands, timeouts, and aborts with typed errors", async () => {
    await expect(
      collect(runScript("", { command: "requena-no-such-binary", args: [] }))
    ).rejects.toMatchObject({ kind: "not_found" });

    await expect(
      collect(runScript("setInterval(()=>{}, 1000)", { timeoutMs: 150 }))
    ).rejects.toMatchObject({ kind: "timeout" });

    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    await expect(
      collect(runScript("setInterval(()=>{}, 1000)", { signal: controller.signal }))
    ).rejects.toMatchObject({ kind: "aborted" });

    await expect(
      collect(runScript("", { signal: AbortSignal.abort() }))
    ).rejects.toMatchObject({ kind: "aborted" });
  });

  it("kills the child when the consumer stops early", async () => {
    const directory = mkdtempSync(join(tmpdir(), "requena-runner-"));
    let pid = 0;
    for await (const event of runScript(
      "process.stdout.write(String(process.pid)); setInterval(()=>{}, 1000)",
      { workingDirectory: directory }
    )) {
      if (event.type === "stdout") {
        pid = Number(event.text);
        break;
      }
    }
    expect(pid).toBeGreaterThan(0);
    expect(isAlive(pid)).toBe(false);
    rmSync(directory, { recursive: true });
  });

  it.each([
    ["timeout", "", "timeout"],
    ["abort", "", "aborted"],
    ["early consumer exit", "", undefined],
    ["normal exit of the leader", "process.exit(0);", undefined]
  ])("leaves no SIGTERM-resistant helper behind after %s", async (cause, ending, errorKind) => {
    const controller = new AbortController();
    const pids: number[] = [];
    const run = async (): Promise<void> => {
      for await (const event of runScript(spawningScript(ending), {
        timeoutMs: cause === "timeout" ? 1_000 : 10_000,
        signal: controller.signal
      })) {
        if (event.type !== "stdout") {
          continue;
        }
        pids.push(...event.text.trim().split(" ").map(Number));
        if (cause === "abort") {
          controller.abort();
        } else if (cause === "early consumer exit") {
          break;
        }
      }
    };
    if (errorKind === undefined) {
      await run();
    } else {
      await expect(run()).rejects.toMatchObject({ kind: errorKind });
    }
    expect(pids).toHaveLength(2);
    expect(pids.map(isAlive)).toEqual([false, false]);
  }, 15_000);

  it("copies only allowlisted variables into provider environments", () => {
    const allowed = {
      PATH: "/bin",
      HOME: "/Users/me",
      USER: "me",
      LOGNAME: "me",
      SHELL: "/bin/zsh",
      LANG: "en_US.UTF-8",
      LC_ALL: "C",
      LC_CTYPE: "UTF-8",
      TERM: "xterm",
      TMPDIR: "/tmp",
      XDG_CONFIG_HOME: "/c",
      XDG_DATA_HOME: "/d",
      XDG_CACHE_HOME: "/e",
      CODEX_HOME: "/f",
      CLAUDE_CONFIG_DIR: "/g"
    };
    expect(
      buildChildEnvironment({
        ...allowed,
        REQUENA_DAEMON_TOKEN: "x",
        ANTHROPIC_API_KEY: "x",
        AWS_SECRET_ACCESS_KEY: "x",
        GH_TOKEN: "x",
        SSH_AUTH_SOCK: "x",
        NODE_OPTIONS: "x",
        path: "x",
        SOME_FUTURE_CREDENTIAL: "x"
      })
    ).toEqual(allowed);
  });

  it("hides host credentials from a real child process", async () => {
    for (const name of ["AWS_SECRET_ACCESS_KEY", "GH_TOKEN", "REQUENA_DAEMON_TOKEN"]) {
      vi.stubEnv(name, "leaked-credential");
    }
    const events = await collect(
      runScript("process.stdout.write(JSON.stringify(process.env))")
    );
    const output = events.map((event) => (event.type === "stdout" ? event.text : "")).join("");
    expect(output).toContain('"PATH"');
    expect(output).not.toContain("leaked-credential");
    expect(output).not.toMatch(/AWS_SECRET_ACCESS_KEY|GH_TOKEN|REQUENA_DAEMON_TOKEN/);
  });
});

describe("AsyncEventQueue", () => {
  it("drains buffered items before failing and ignores later pushes", async () => {
    const queue = new AsyncEventQueue<number>();
    queue.push(1);
    queue.fail(new Error("boom"));
    queue.push(2);
    const seen: number[] = [];
    await expect(
      (async () => {
        for await (const item of queue) {
          seen.push(item);
        }
      })()
    ).rejects.toThrow("boom");
    expect(seen).toEqual([1]);
  });
});

describe("Subscription metadata", () => {
  it("fetches only the catalog and limits, coalesces requests and filters private or invalid fields", async () => {
    const resetsAt = Math.floor(Date.now()/1000) + 300;
    const runner = new ScriptedRunner(() => splitEvery(jsonLines(
      { id: 1, result: { codexHome: "private-path" } },
      { id: 3, result: { data: [
        { model: "model-one", supportedReasoningEfforts: [{reasoningEffort:"high"},{reasoningEffort:"invalid"}] },
        { model: "hidden", hidden: true }, { model: "bad model" }
      ] } },
      { id: 2, result: { accountId: "private-account", rateLimits: {
        primary: { windowDurationMins: 300, usedPercent: 27, resetsAt },
        secondary: { windowDurationMins: 10080, usedPercent: 40, resetsAt: 1 }
      } } }
    ), 13));
    const adapter = new CodexCliAdapter({runner});
    const [one,two] = await Promise.all([adapter.subscription(),adapter.subscription()]);
    expect(one).toEqual(two);
    expect(one).toEqual({
      models:[{id:"model-one",efforts:["high"]}],
      windows:[{minutes:300,remaining:73,resetsAt}],
      checkedAt:expect.any(Number)
    });
    expect(runner.requests).toHaveLength(1);
    const first = runner.requests[0];
    expect(first?.args).toEqual(["app-server","--stdio"]);
    expect(first?.stdin).toContain("account/rateLimits/read");
    expect(first?.stdin).not.toContain("turn/start");
  });

  it("never infers a full quota from an unavailable command or missing usage", async () => {
    const runner = new ScriptedRunner(() => [new ProcessRunError("not_found","unavailable")]);
    const adapter = new CodexCliAdapter({runner});
    expect(await adapter.subscription()).toMatchObject({windows:[],models:[]});
  });

  it("uses only reported Claude windows and drops stale snapshots without starting another turn", async () => {
    const resetsAt = Math.floor(Date.now()/1000) + 3600;
    const limits = [
      {rateLimitType:"seven_day",utilization:0.25,resetsAt},
      {rateLimitType:"five_hour",utilization:1,resetsAt},
      {rateLimitType:"extra",utilization:0.5,resetsAt}
    ];
    const runner = new ScriptedRunner(() => [stdout(jsonLines(
      ...limits.map(rate_limit_info=>({type:"rate_limit_event",rate_limit_info})),
      {type:"result",result:"ok",usage:{}}
    )),EXIT_OK]);
    const adapter = new ClaudeCliAdapter({runner});
    expect((await adapter.subscription()).windows).toEqual([]);
    await collect(adapter.runTurn(turnRequest("claude")));
    expect((await adapter.subscription()).windows).toEqual([
      {minutes:300,remaining:0,resetsAt},{minutes:10080,remaining:75,resetsAt}
    ]);
    vi.useFakeTimers();
    try {
      vi.advanceTimersByTime(16*60_000);
      expect((await adapter.subscription()).windows).toEqual([]);
    } finally {vi.useRealTimers();}
    expect(runner.requests).toHaveLength(1);
  });

  it("passes the selected effort to the CLI as a separate argument", async () => {
    const runner = new ScriptedRunner(() => [EXIT_OK]);
    await collect(new CodexCliAdapter({runner}).runTurn(turnRequest("codex",{effort:"high"})));
    expect(runner.requests[0]?.args).toContain("model_reasoning_effort=high");
    expect(runner.requests[0]?.args).toContain("--ignore-user-config");
  });
});
