import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderRegistry } from "@requena-bots/providers";
import {
  type ChatStreamEvent,
  type ProviderStreamChunk,
  type ProviderTurnRequest,
  type SubscriptionProvider
} from "@requena-bots/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  DurableControlPlane,
  type EgressResolver,
  type EgressTransport,
  type PinnedEgressRequest
} from "./index.js";

const OPENAI_SECRET = "sk_live_openai_vault_super_secret_42";
const ANTHROPIC_SECRET = "sk-ant-api03-vault-secret-999999";

function createTestRegistry(
  handlers: Partial<
    Record<SubscriptionProvider, (request: ProviderTurnRequest) => AsyncIterable<ProviderStreamChunk>>
  >
): ProviderRegistry {
  const registry = new ProviderRegistry();
  const names: readonly SubscriptionProvider[] = ["codex", "claude", "antigravity"];
  for (const provider of names) {
    registry.register({
      provider,
      checkHealth: async () => ({
        provider,
        available: true,
        binaryOrSdk: `${provider}-test`,
        detail: "ready"
      }),
      runTurn: (request) => {
        const handler = handlers[provider];
        if (handler !== undefined) {
          return handler(request);
        }
        return (async function* () {
          yield { type: "text_delta", text: `reply from ${provider}` };
          yield { type: "completed", estimatedInputTokens: 12, estimatedOutputTokens: 6 };
        })();
      }
    });
  }
  return registry;
}

function sse(lines: readonly string[], status = 200): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of lines) {
        controller.enqueue(encoder.encode(line));
      }
      controller.close();
    }
  });
  return new Response(stream, {
    status,
    headers: { "content-type": "text/event-stream; charset=utf-8" }
  });
}

async function drain(events: AsyncIterable<ChatStreamEvent>): Promise<ChatStreamEvent[]> {
  const out: ChatStreamEvent[] = [];
  for await (const event of events) {
    out.push(event);
  }
  return out;
}

describe("ProviderEndpointManager and automatic provider fallback", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir !== undefined) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  function createControlPlane(options: {
    readonly databasePath?: string;
    readonly handlers?: Partial<
      Record<SubscriptionProvider, (request: ProviderTurnRequest) => AsyncIterable<ProviderStreamChunk>>
    >;
    readonly egressTransport?: EgressTransport;
    readonly egressResolver?: EgressResolver;
  } = {}): { readonly controlPlane: DurableControlPlane; readonly dbPath: string } {
    const dir = mkdtempSync(join(tmpdir(), "requena-providers-"));
    tempDirs.push(dir);
    const dbPath = options.databasePath ?? join(dir, "control-plane.sqlite");
    const controlPlane = new DurableControlPlane({
      databasePath: dbPath,
      providers: createTestRegistry(options.handlers ?? {}),
      vaultMasterKey: Buffer.alloc(32, 7),
      egressResolver:
        options.egressResolver ??
        (async (host) => (host === "127.0.0.1" || host === "localhost" ? ["127.0.0.1"] : ["93.184.216.34"])),
      ...(options.egressTransport === undefined ? {} : { egressTransport: options.egressTransport })
    });
    return { controlPlane, dbPath };
  }

  it("enforces strict SSRF, loopback, vault-binding, and reference-integrity rules", async () => {
    const { controlPlane } = createControlPlane();
    try {
      const openaiSecret = controlPlane.createVaultSecret({
        name: "openai-key",
        value: OPENAI_SECRET,
        allowedHosts: ["api.openai.com"]
      });

      expect(() =>
        controlPlane.createProviderEndpoint({
          name: "Bad Plain HTTP Cloud",
          preset: "openai",
          kind: "openai_compatible",
          baseUrl: "http://api.openai.com/v1",
          defaultModel: "gpt-4.1",
          allowLoopback: false
        })
      ).toThrow();

      expect(() =>
        controlPlane.createProviderEndpoint({
          name: "Metadata SSRF",
          preset: "custom",
          kind: "openai_compatible",
          baseUrl: "https://169.254.169.254/v1",
          defaultModel: "evil",
          allowLoopback: false
        })
      ).toThrow();

      expect(() =>
        controlPlane.createProviderEndpoint({
          name: "Metadata Via Loopback Flag",
          preset: "ollama",
          kind: "openai_compatible",
          baseUrl: "http://169.254.169.254/v1",
          defaultModel: "evil",
          allowLoopback: true
        })
      ).toThrow();

      expect(() =>
        controlPlane.createProviderEndpoint({
          name: "Loopback With Vault Secret",
          preset: "ollama",
          kind: "openai_compatible",
          baseUrl: "http://127.0.0.1:11434/v1",
          defaultModel: "llama3.2",
          vaultSecretId: openaiSecret.id,
          allowLoopback: true
        })
      ).toThrow("Loopback provider endpoints cannot attach a vault secret");

      expect(() =>
        controlPlane.createProviderEndpoint({
          name: "Host Mismatch Vault Secret",
          preset: "deepseek",
          kind: "openai_compatible",
          baseUrl: "https://api.deepseek.com/v1",
          defaultModel: "deepseek-chat",
          vaultSecretId: openaiSecret.id,
          allowLoopback: false
        })
      ).toThrow("does not allow host 'api.deepseek.com'");

      const ollama = controlPlane.createProviderEndpoint({
        name: "Local Ollama",
        preset: "ollama",
        kind: "openai_compatible",
        baseUrl: "http://127.0.0.1:11434/v1/",
        defaultModel: "llama3.2",
        allowLoopback: true
      });
      expect(ollama.baseUrl).toBe("http://127.0.0.1:11434/v1");

      controlPlane.patchBot("azusa", { fallbackChain: [{ endpointId: ollama.id }] });
      expect(() => controlPlane.deleteProviderEndpoint(ollama.id)).toThrow("still referenced by bots");

      controlPlane.patchBot("azusa", { fallbackChain: [] });
      controlPlane.deleteProviderEndpoint(ollama.id);
      expect(controlPlane.listProviderEndpoints()).toEqual([]);
    } finally {
      await controlPlane.close();
    }
  });

  it("streams turns through vault-authenticated OpenAI and Anthropic endpoints while scrubbing echoed secrets", async () => {
    const requests: PinnedEgressRequest[] = [];
    const { controlPlane } = createControlPlane({
      egressTransport: async (request) => {
        requests.push(request);
        if (request.url === "https://api.openai.com/v1/chat/completions") {
          const echoed = `Answer (leak attempt: ${OPENAI_SECRET} and ${Buffer.from(OPENAI_SECRET).toString("base64")})`;
          return sse([
            `data: ${JSON.stringify({ choices: [{ delta: { content: echoed } }] })}\n\n`,
            'data: {"choices":[],"usage":{"prompt_tokens":30,"completion_tokens":15}}\n\n',
            "data: [DONE]\n\n"
          ]);
        }
        if (request.url === "https://api.anthropic.com/v1/messages") {
          return sse([
            'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":20}}}\n\n',
            'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Claude API ok"}}\n\n',
            'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":7}}\n\n',
            'event: message_stop\ndata: {"type":"message_stop"}\n\n'
          ]);
        }
        throw new Error(`Unexpected URL: ${request.url}`);
      }
    });

    try {
      const openaiSecret = controlPlane.createVaultSecret({
        name: "openai",
        value: OPENAI_SECRET,
        allowedHosts: ["api.openai.com"]
      });
      const anthropicSecret = controlPlane.createVaultSecret({
        name: "anthropic",
        value: ANTHROPIC_SECRET,
        allowedHosts: ["api.anthropic.com"],
        injectionHeader: "x-api-key",
        injectionPrefix: ""
      });

      const openaiEp = controlPlane.createProviderEndpoint({
        name: "OpenAI Cloud",
        preset: "openai",
        kind: "openai_compatible",
        baseUrl: "https://api.openai.com/v1",
        defaultModel: "gpt-4.1",
        vaultSecretId: openaiSecret.id
      });
      const anthropicEp = controlPlane.createProviderEndpoint({
        name: "Anthropic Cloud",
        preset: "anthropic",
        kind: "anthropic_api",
        baseUrl: "https://api.anthropic.com",
        defaultModel: "claude-sonnet-4-5",
        vaultSecretId: anthropicSecret.id
      });

      controlPlane.patchBot("mihari", { providerEndpointId: openaiEp.id });
      const s1 = controlPlane.createSession({ botIds: ["mihari"] });
      const e1 = await drain(controlPlane.sendMessage(s1.id, { content: "ping openai" }));
      const done1 = e1.find((event) => event.type === "turn_completed");
      expect(done1?.type).toBe("turn_completed");
      if (done1?.type === "turn_completed") {
        expect(done1.message.content).not.toContain(OPENAI_SECRET);
        expect(done1.message.content).not.toContain(Buffer.from(OPENAI_SECRET).toString("base64"));
        expect(done1.message.content).toContain("[REDACTED]");
      }
      expect(requests[0]?.headers["authorization"]).toBe(`Bearer ${OPENAI_SECRET}`);
      expect(requests[0]?.addresses).toEqual([{ address: "93.184.216.34", family: 4 }]);

      controlPlane.patchBot("mio", { providerEndpointId: anthropicEp.id });
      const s2 = controlPlane.createSession({ botIds: ["mio"] });
      const e2 = await drain(controlPlane.sendMessage(s2.id, { content: "ping anthropic" }));
      const done2 = e2.find((event) => event.type === "turn_completed");
      expect(done2?.type).toBe("turn_completed");
      if (done2?.type === "turn_completed") {
        expect(done2.message.content).toBe("Claude API ok");
      }
      expect(requests[1]?.headers["x-api-key"]).toBe(ANTHROPIC_SECRET);
      expect(requests[1]?.headers["anthropic-version"]).toBe("2023-06-01");
    } finally {
      await controlPlane.close();
    }
  });

  it("automatically falls back across CLI and local Ollama on quota/503 without leaking primary modelHint", async () => {
    const receivedModels: string[] = [];
    const { controlPlane, dbPath } = createControlPlane({
      handlers: {
        codex: async function* () {
          yield { type: "error", message: "You've hit your usage limit. Try again at 04:02 AM." };
        },
        claude: async function* () {
          yield { type: "error", message: "HTTP 529: overloaded_error: Overloaded" };
        }
      },
      egressTransport: async (request) => {
        if (request.url === "http://127.0.0.1:11434/v1/chat/completions") {
          const parsed = JSON.parse(request.body ?? "{}") as { model?: string };
          receivedModels.push(parsed.model ?? "");
          return sse([
            'data: {"choices":[{"delta":{"content":"Saved by local Ollama!"}}]}\n\n',
            "data: [DONE]\n\n"
          ]);
        }
        throw new Error(`Unexpected URL: ${request.url}`);
      }
    });

    try {
      const ollama = controlPlane.createProviderEndpoint({
        name: "Local Ollama",
        preset: "ollama",
        kind: "openai_compatible",
        baseUrl: "http://127.0.0.1:11434/v1",
        defaultModel: "llama3.2",
        allowLoopback: true
      });
      controlPlane.registerBot({
        id: "design",
        name: "Design Bot",
        roleTitle: "Visual design",
        provider: "codex",
        modelHint: "gpt-6.3-astra",
        securityZoneId: "zone-mihari"
      });
      controlPlane.patchBot("design", {
        fallbackChain: [{ provider: "claude" }, { endpointId: ollama.id }]
      });

      const session = controlPlane.createSession({ botIds: ["design"] });
      const events = await drain(controlPlane.sendMessage(session.id, { content: "help me" }));
      const completed = events.find((event) => event.type === "turn_completed");
      expect(completed?.type).toBe("turn_completed");
      if (completed?.type === "turn_completed") {
        expect(completed.message.content).toBe("Saved by local Ollama!");
      }
      expect(receivedModels).toEqual(["llama3.2"]);

      const fallbackAudits = controlPlane
        .listAudit()
        .filter((entry) => entry.eventType === "provider_fallback");
      expect(fallbackAudits).toHaveLength(2);
      expect(fallbackAudits[0]?.summary).toContain("quota_or_rate_limit");
      expect(fallbackAudits[1]?.summary).toContain("unavailable");

      const delegations = controlPlane
        .listActionRecordings()
        .filter((event) => event.eventKind === "delegation");
      expect(delegations.at(-1)?.metadata["gen_ai.provider.name"]).toBe("ollama");
      expect(delegations.at(-1)?.metadata["gen_ai.request.model"]).toBe("llama3.2");
    } finally {
      await controlPlane.close();
    }

    const reopened = createControlPlane({ databasePath: dbPath }).controlPlane;
    try {
      expect(reopened.listProviderEndpoints()).toHaveLength(1);
      expect(reopened.getBot("design").fallbackChain).toHaveLength(2);
    } finally {
      await reopened.close();
    }
  });

  it("never falls back after partial reply text was already emitted", async () => {
    let claudeCalled = false;
    const { controlPlane } = createControlPlane({
      handlers: {
        codex: async function* () {
          yield { type: "text_delta", text: "Halfway through " };
          yield { type: "error", message: "HTTP 503: stream dropped" };
        },
        claude: async function* () {
          claudeCalled = true;
          yield { type: "text_delta", text: "should never run" };
          yield { type: "completed", estimatedInputTokens: 5, estimatedOutputTokens: 5 };
        }
      }
    });

    try {
      controlPlane.patchBot("mihari", { fallbackChain: [{ provider: "claude" }] });
      const session = controlPlane.createSession({ botIds: ["mihari"] });
      const events = await drain(controlPlane.sendMessage(session.id, { content: "go" }));
      expect(claudeCalled).toBe(false);
      expect(events.some((event) => event.type === "error")).toBe(true);
      expect(
        controlPlane.listAudit().filter((entry) => entry.eventType === "provider_fallback")
      ).toHaveLength(0);
    } finally {
      await controlPlane.close();
    }
  });

  it("refuses DNS rebinding to private IPs on cloud provider endpoints", async () => {
    const { controlPlane } = createControlPlane({
      egressResolver: async () => ["169.254.169.254"],
      egressTransport: async () => {
        throw new Error("Transport must never be called for non-public IP.");
      }
    });

    try {
      const ep = controlPlane.createProviderEndpoint({
        name: "Rebound Cloud",
        preset: "openai",
        kind: "openai_compatible",
        baseUrl: "https://api.openai.com/v1",
        defaultModel: "gpt-4.1",
        allowLoopback: false
      });
      const result = await controlPlane.testProviderEndpoint(ep.id);
      expect(result.ok).toBe(false);
      expect(result.detail).toContain("non-public IP");
    } finally {
      await controlPlane.close();
    }
  });

  it("falls back on HTTP 402, Claude CLI limits, empty 200 replies, and closed localhost ports", async () => {
    const port = await new Promise<number>((resolve, reject) => {
      const srv = createServer();
      srv.on("error", reject);
      srv.listen(0, "127.0.0.1", () => {
        const addr = srv.address();
        if (addr === null || typeof addr === "string") {
          srv.close();
          reject(new Error("Could not allocate local port."));
          return;
        }
        const allocated = addr.port;
        srv.close(() => resolve(allocated));
      });
    });

    const dir = mkdtempSync(join(tmpdir(), "requena-localhost-fallback-"));
    tempDirs.push(dir);
    const controlPlane = new DurableControlPlane({
      databasePath: join(dir, "control-plane.sqlite"),
      providers: createTestRegistry({
        claude: async function* () {
          yield { type: "error", message: "You've hit your limit · resets 3pm" };
        },
        codex: async function* () {
          yield { type: "text_delta", text: "Rescued by Codex" };
          yield { type: "completed", estimatedInputTokens: 9, estimatedOutputTokens: 4 };
        }
      }),
      vaultMasterKey: Buffer.alloc(32, 8)
    });

    try {
      const deadLocal = controlPlane.createProviderEndpoint({
        name: "Stopped Localhost Ollama",
        preset: "ollama",
        kind: "openai_compatible",
        baseUrl: `http://localhost:${port}/v1`,
        defaultModel: "llama3.2",
        allowLoopback: true
      });
      controlPlane.patchBot("mio", {
        providerEndpointId: deadLocal.id,
        fallbackChain: [{ provider: "claude" }, { provider: "codex" }]
      });
      const session = controlPlane.createSession({ botIds: ["mio"] });
      const events = await drain(controlPlane.sendMessage(session.id, { content: "hello" }));
      const completed = events.find((event) => event.type === "turn_completed");
      expect(completed?.type).toBe("turn_completed");
      if (completed?.type === "turn_completed") {
        expect(completed.message.content).toBe("Rescued by Codex");
      }
      expect(
        controlPlane.listAudit().filter((entry) => entry.eventType === "provider_fallback")
      ).toHaveLength(2);
    } finally {
      await controlPlane.close();
    }
  });

  it("allows disabling or renaming an endpoint after its vault secret is deleted and rejects adapter-owned headers", async () => {
    const { controlPlane } = createControlPlane({
      egressTransport: async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: "" } }] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
    });
    try {
      const badSecret = controlPlane.createVaultSecret({
        name: "bad-accept-header",
        value: OPENAI_SECRET,
        allowedHosts: ["api.openai.com"],
        injectionHeader: "accept",
        injectionPrefix: ""
      });
      expect(() =>
        controlPlane.createProviderEndpoint({
          name: "Bad Header Endpoint",
          preset: "openai",
          kind: "openai_compatible",
          baseUrl: "https://api.openai.com/v1",
          defaultModel: "gpt-4.1",
          vaultSecretId: badSecret.id
        })
      ).toThrow("adapter-owned header 'accept'");

      const okSecret = controlPlane.createVaultSecret({
        name: "good-key",
        value: OPENAI_SECRET,
        allowedHosts: ["api.openai.com"]
      });
      const ep = controlPlane.createProviderEndpoint({
        name: "Cloud Ep",
        preset: "openai",
        kind: "openai_compatible",
        baseUrl: "https://api.openai.com/v1",
        defaultModel: "gpt-4.1",
        vaultSecretId: okSecret.id
      });
      controlPlane.patchBot("mihari", {
        providerEndpointId: ep.id,
        fallbackChain: [{ provider: "claude" }]
      });
      const s = controlPlane.createSession({ botIds: ["mihari"] });
      const events = await drain(controlPlane.sendMessage(s.id, { content: "empty 200" }));
      const completed = events.find((event) => event.type === "turn_completed");
      expect(completed?.type).toBe("turn_completed");
      if (completed?.type === "turn_completed") {
        expect(completed.message.content).toBe("reply from claude");
      }

      controlPlane.deleteVaultSecret(okSecret.id);
      const renamed = controlPlane.updateProviderEndpoint(ep.id, {
        name: "Renamed Ep",
        vaultSecretId: okSecret.id,
        enabled: false
      });
      expect(renamed.name).toBe("Renamed Ep");
      expect(renamed.enabled).toBe(false);
    } finally {
      await controlPlane.close();
    }
  });

  it("falls back on real DeepSeek 402, Anthropic 400 credit balance, 401 invalid_request_error, and ECONNRESET aborted sockets, while keeping plain 400 non-retryable", async () => {
    let scenario: "deepseek402" | "anthropic400" | "openai401" | "plain400" | "dropped" =
      "deepseek402";
    const { controlPlane } = createControlPlane({
      egressTransport: async () => {
        if (scenario === "dropped") {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              const err = Object.assign(new Error("aborted"), { code: "ECONNRESET" });
              controller.error(err);
            }
          });
          return new Response(stream, {
            status: 200,
            headers: { "content-type": "text/event-stream" }
          });
        }
        if (scenario === "deepseek402") {
          return new Response(
            JSON.stringify({
              error: {
                message: "Insufficient Balance",
                type: "invalid_request_error",
                param: null,
                code: "invalid_request_error"
              }
            }),
            { status: 402, headers: { "content-type": "application/json" } }
          );
        }
        if (scenario === "anthropic400") {
          return new Response(
            JSON.stringify({
              type: "error",
              error: {
                type: "invalid_request_error",
                message:
                  "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."
              }
            }),
            { status: 400, headers: { "content-type": "application/json" } }
          );
        }
        if (scenario === "openai401") {
          return new Response(
            JSON.stringify({
              error: {
                message: "Incorrect API key provided.",
                type: "invalid_request_error",
                code: null
              }
            }),
            { status: 401, headers: { "content-type": "application/json" } }
          );
        }
        return new Response(
          JSON.stringify({
            error: {
              message: "Missing required parameter: messages.",
              type: "invalid_request_error",
              code: "invalid_request_error"
            }
          }),
          { status: 400, headers: { "content-type": "application/json" } }
        );
      }
    });

    try {
      const deepseekEp = controlPlane.createProviderEndpoint({
        name: "DeepSeek",
        preset: "deepseek",
        kind: "openai_compatible",
        baseUrl: "https://api.deepseek.com/v1",
        defaultModel: "deepseek-chat"
      });
      const anthropicEp = controlPlane.createProviderEndpoint({
        name: "Anthropic",
        preset: "anthropic",
        kind: "anthropic_api",
        baseUrl: "https://api.anthropic.com",
        defaultModel: "claude-sonnet-4-5"
      });
      const ollamaEp = controlPlane.createProviderEndpoint({
        name: "Ollama Local",
        preset: "ollama",
        kind: "openai_compatible",
        baseUrl: "http://127.0.0.1:11434/v1",
        defaultModel: "llama3.2",
        allowLoopback: true
      });

      controlPlane.patchBot("mihari", {
        providerEndpointId: deepseekEp.id,
        fallbackChain: [{ provider: "claude" }]
      });
      const s1 = controlPlane.createSession({ botIds: ["mihari"] });
      for (const nextScenario of ["deepseek402", "openai401"] as const) {
        scenario = nextScenario;
        const events = await drain(controlPlane.sendMessage(s1.id, { content: nextScenario }));
        const done = events.find((event) => event.type === "turn_completed");
        expect(done?.type).toBe("turn_completed");
        if (done?.type === "turn_completed") {
          expect(done.message.content).toBe("reply from claude");
        }
      }

      scenario = "plain400";
      const plainEvents = await drain(controlPlane.sendMessage(s1.id, { content: "plain 400" }));
      expect(plainEvents.some((event) => event.type === "error")).toBe(true);
      expect(plainEvents.some((event) => event.type === "turn_completed")).toBe(false);

      controlPlane.patchBot("mio", {
        providerEndpointId: anthropicEp.id,
        fallbackChain: [{ provider: "codex" }]
      });
      scenario = "anthropic400";
      const s2 = controlPlane.createSession({ botIds: ["mio"] });
      const anthropicEvents = await drain(controlPlane.sendMessage(s2.id, { content: "credits" }));
      const anthropicDone = anthropicEvents.find((event) => event.type === "turn_completed");
      expect(anthropicDone?.type).toBe("turn_completed");
      if (anthropicDone?.type === "turn_completed") {
        expect(anthropicDone.message.content).toBe("reply from codex");
      }

      controlPlane.patchBot("azusa", {
        providerEndpointId: ollamaEp.id,
        fallbackChain: [{ provider: "claude" }]
      });
      scenario = "dropped";
      const s3 = controlPlane.createSession({ botIds: ["azusa"] });
      const droppedEvents = await drain(controlPlane.sendMessage(s3.id, { content: "drop" }));
      const droppedDone = droppedEvents.find((event) => event.type === "turn_completed");
      expect(droppedDone?.type).toBe("turn_completed");
      if (droppedDone?.type === "turn_completed") {
        expect(droppedDone.message.content).toBe("reply from claude");
      }
    } finally {
      await controlPlane.close();
    }
  });
});
