import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EgressTransport } from "@requena-bots/control-plane";
import { ProviderRegistry } from "@requena-bots/providers";
import {
  ProviderEndpointRecordSchema,
  ProviderEndpointTestResultSchema,
  type ProviderStreamChunk,
  type ProviderTurnRequest,
  type SubscriptionProvider
} from "@requena-bots/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createDaemonServer, type DaemonServer } from "./index.js";

const TOKEN = "provider-routes-secret-token";
const API_KEY = "sk_live_route_test_secret_value_888";

function makeRegistry(
  handlers: Partial<
    Record<SubscriptionProvider, (request: ProviderTurnRequest) => AsyncIterable<ProviderStreamChunk>>
  > = {}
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
          yield { type: "text_delta", text: `ok-${provider}` };
          yield { type: "completed", estimatedInputTokens: 8, estimatedOutputTokens: 4 };
        })();
      }
    });
  }
  return registry;
}

describe("Provider endpoint daemon routes", () => {
  const servers: DaemonServer[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()?.close();
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir !== undefined) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  async function startDaemon(options: {
    readonly bearerToken?: string;
    readonly egressTransport?: EgressTransport;
    readonly handlers?: Partial<
      Record<SubscriptionProvider, (request: ProviderTurnRequest) => AsyncIterable<ProviderStreamChunk>>
    >;
  } = {}): Promise<{ readonly url: string; readonly server: DaemonServer }> {
    const dir = mkdtempSync(join(tmpdir(), "requena-daemon-providers-"));
    tempDirs.push(dir);
    const server = createDaemonServer({
      databasePath: join(dir, "daemon.sqlite"),
      config: { bindHost: "127.0.0.1", port: 0 },
      bearerToken: options.bearerToken,
      vaultMasterKey: Buffer.alloc(32, 9),
      providers: makeRegistry(options.handlers),
      egressResolver: async (host) =>
        host === "127.0.0.1" || host === "localhost" ? ["127.0.0.1"] : ["93.184.216.34"],
      ...(options.egressTransport === undefined ? {} : { egressTransport: options.egressTransport })
    });
    servers.push(server);
    const address = await server.listen();
    return { url: address.url, server };
  }

  it("protects subscription details even on loopback and validates the provider", async () => {
    const local = await startDaemon();
    expect((await fetch(local.url + "/api/subscriptions/codex")).status).toBe(401);
    const {url} = await startDaemon({bearerToken:TOKEN});
    const headers = { authorization: "Bearer " + TOKEN };
    expect((await fetch(url + "/api/subscriptions/codex")).status).toBe(401);
    expect((await fetch(url + "/api/subscriptions/invalid", {headers})).status).toBe(400);
    const response = await fetch(url + "/api/subscriptions/codex", {headers});
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({models:[],windows:[]});
  });

  it("requires a bearer token on loopback for provider-endpoints and bot fallback configuration", async () => {
    const { url } = await startDaemon();

    const listRes = await fetch(`${url}/api/provider-endpoints`);
    expect(listRes.status).toBe(401);
    expect(listRes.headers.get("www-authenticate")).toContain("Bearer");

    const createRes = await fetch(`${url}/api/provider-endpoints`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Ollama",
        preset: "ollama",
        kind: "openai_compatible",
        baseUrl: "http://127.0.0.1:11434/v1",
        defaultModel: "llama3.2",
        allowLoopback: true
      })
    });
    expect(createRes.status).toBe(401);

    const patchBotRes = await fetch(`${url}/api/bots/mihari`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fallbackChain: [{ provider: "claude" }] })
    });
    expect(patchBotRes.status).toBe(401);
  });

  it("supports authenticated CRUD, live endpoint testing, SSE fallback, and zero secret leaks", async () => {
    const { url } = await startDaemon({
      bearerToken: TOKEN,
      handlers: {
        codex: async function* () {
          yield { type: "error", message: "HTTP 429: rate_limit_exceeded" };
        }
      },
      egressTransport: async (request) => {
        if (request.url === "https://api.openai.com/v1/models") {
          return new Response(
            JSON.stringify({ data: [{ id: "gpt-4.1" }, { id: "gpt-4.1-mini" }] }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        if (request.url === "https://api.openai.com/v1/chat/completions") {
          const encoder = new TextEncoder();
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({
                    choices: [{ delta: { content: `Fallback works! (${API_KEY})` } }]
                  })}\n\ndata: [DONE]\n\n`
                )
              );
              controller.close();
            }
          });
          return new Response(stream, {
            status: 200,
            headers: { "content-type": "text/event-stream" }
          });
        }
        throw new Error(`Unexpected URL: ${request.url}`);
      }
    });

    const authHeaders = {
      authorization: `Bearer ${TOKEN}`,
      "content-type": "application/json"
    };

    const secretRes = await fetch(`${url}/api/vault/secrets`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        name: "openai-prod",
        value: API_KEY,
        allowedHosts: ["api.openai.com"]
      })
    });
    expect(secretRes.status).toBe(201);
    const secret = (await secretRes.json()) as { id: string };

    const epRes = await fetch(`${url}/api/provider-endpoints`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        name: "OpenAI Fallback",
        preset: "openai",
        kind: "openai_compatible",
        baseUrl: "https://api.openai.com/v1",
        defaultModel: "gpt-4.1",
        vaultSecretId: secret.id
      })
    });
    expect(epRes.status).toBe(201);
    const endpoint = ProviderEndpointRecordSchema.parse(await epRes.json());

    const testRes = await fetch(`${url}/api/provider-endpoints/${endpoint.id}/test`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}` }
    });
    expect(testRes.status).toBe(200);
    const probe = ProviderEndpointTestResultSchema.parse(await testRes.json());
    expect(probe.ok).toBe(true);
    expect(probe.discoveredModels).toEqual(["gpt-4.1", "gpt-4.1-mini"]);

    const patchRes = await fetch(`${url}/api/bots/mihari`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ fallbackChain: [{ endpointId: endpoint.id }] })
    });
    expect(patchRes.status).toBe(200);

    const sessionRes = await fetch(`${url}/api/sessions`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ botIds: ["mihari"] })
    });
    const session = (await sessionRes.json()) as { id: string };

    const msgRes = await fetch(`${url}/api/sessions/${session.id}/messages`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ content: "Run with fallback" })
    });
    expect(msgRes.status).toBe(200);
    const sseText = await msgRes.text();
    expect(sseText).toContain("Fallback works!");
    expect(sseText).not.toContain(API_KEY);
    expect(sseText).toContain("event: turn_completed");

    const auditJson = await (
      await fetch(`${url}/api/audit`, { headers: { authorization: `Bearer ${TOKEN}` } })
    ).text();
    expect(auditJson).toContain("provider_fallback");
    expect(auditJson).not.toContain(API_KEY);

    const auditCsv = await (
      await fetch(`${url}/api/audit?format=csv`, { headers: { authorization: `Bearer ${TOKEN}` } })
    ).text();
    expect(auditCsv).not.toContain(API_KEY);
  });

  it("blocks ungoverned provider/modelHint edits and vault-backed endpoint turns after restart without a token", async () => {
    const dir = mkdtempSync(join(tmpdir(), "requena-daemon-m1-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "daemon.sqlite");
    let vaultCalls = 0;
    const transport: EgressTransport = async () => {
      vaultCalls += 1;
      return new Response(
        JSON.stringify({ choices: [{ message: { content: "paid response" } }] }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    };

    const first = createDaemonServer({
      databasePath: dbPath,
      config: { bindHost: "127.0.0.1", port: 0 },
      bearerToken: TOKEN,
      vaultMasterKey: Buffer.alloc(32, 5),
      providers: makeRegistry(),
      egressResolver: async () => ["93.184.216.34"],
      egressTransport: transport
    });
    const firstAddr = await first.listen();
    const authHeaders = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
    const secret = (await (
      await fetch(`${firstAddr.url}/api/vault/secrets`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          name: "openai-paid",
          value: API_KEY,
          allowedHosts: ["api.openai.com"]
        })
      })
    ).json()) as { id: string };
    const ep = (await (
      await fetch(`${firstAddr.url}/api/provider-endpoints`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          name: "Paid OpenAI",
          preset: "openai",
          kind: "openai_compatible",
          baseUrl: "https://api.openai.com/v1",
          defaultModel: "gpt-4.1",
          vaultSecretId: secret.id
        })
      })
    ).json()) as { id: string };
    expect(
      (
        await fetch(`${firstAddr.url}/api/bots/mihari`, {
          method: "PATCH",
          headers: authHeaders,
          body: JSON.stringify({ providerEndpointId: ep.id, modelHint: "gpt-4.1-mini" })
        })
      ).status
    ).toBe(200);
    await first.close();

    const second = createDaemonServer({
      databasePath: dbPath,
      config: { bindHost: "127.0.0.1", port: 0 },
      vaultMasterKey: Buffer.alloc(32, 5),
      providers: makeRegistry(),
      egressResolver: async () => ["93.184.216.34"],
      egressTransport: transport
    });
    servers.push(second);
    const secondAddr = await second.listen();

    expect(
      (
        await fetch(`${secondAddr.url}/api/bots/mihari`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ provider: "claude" })
        })
      ).status
    ).toBe(401);

    expect(
      (
        await fetch(`${secondAddr.url}/api/bots/mihari`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ modelHint: "expensive-model" })
        })
      ).status
    ).toBe(401);

    const session = (await (
      await fetch(`${secondAddr.url}/api/sessions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ botIds: ["mihari"] })
      })
    ).json()) as { id: string };
    const msgRes = await fetch(`${secondAddr.url}/api/sessions/${session.id}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "spend my vault key" })
    });
    const sseBody = await msgRes.text();
    expect(vaultCalls).toBe(0);
    expect(sseBody).toContain("event: error");
    expect(sseBody).toContain("verified bearer token");
  });
});
