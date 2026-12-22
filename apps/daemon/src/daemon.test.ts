import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderRegistry } from "@requena-bots/providers";
import {
  ChatStreamEventSchema,
  DEFAULT_SPECIALIST_FLEET,
  GeneratedFileRecordSchema,
  InboxCaptureResponseSchema,
  PairingClaimResponseSchema,
  PairingPollResponseSchema,
  PairingStartResponseSchema,
  PairingStateSchema,
  SessionDetailSchema,
  SessionRecordSchema,
  type ChatStreamEvent,
  type GeneratedFileRecord,
  type ProviderStreamChunk,
  type ProviderTurnRequest,
  type SubscriptionProvider
} from "@requena-bots/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseDaemonArguments } from "./config.js";
import { createDaemonServer, type DaemonServer, type DaemonServerOptions } from "./index.js";
import { isAuthorized, isTrustedHostname, isTrustedOrigin } from "./network.js";

type TurnScript = (request: ProviderTurnRequest) => AsyncIterable<ProviderStreamChunk>;

const TOKEN = "correct-horse-battery-staple";
const JSON_BODY_LIMIT = 5 * 1024 * 1024;

let directory = "";
let daemons: DaemonServer[] = [];
let healthChecks = 0;
let turns: ProviderTurnRequest[] = [];
let script: TurnScript;

async function* defaultScript(): AsyncGenerator<ProviderStreamChunk> {
  yield { type: "status", message: "Thinking" };
  yield { type: "text_delta", text: "Hola " };
  yield { type: "text_delta", text: "🐐\n\nbye" };
  yield { type: "completed", estimatedInputTokens: 20, estimatedOutputTokens: 4 };
}

function fakeProviders(): ProviderRegistry {
  const registry = new ProviderRegistry();
  const providers: readonly SubscriptionProvider[] = ["codex", "claude", "antigravity"];
  for (const provider of providers) {
    registry.register({
      provider,
      async checkHealth() {
        healthChecks += 1;
        return { provider, available: true, binaryOrSdk: "fake", detail: "fake" };
      },
      runTurn(request) {
        turns.push(request);
        return script(request);
      }
    });
  }
  return registry;
}

async function start(options: Partial<DaemonServerOptions> = {}): Promise<string> {
  const daemon = createDaemonServer({
    databasePath: join(directory, "daemon.sqlite"),
    providers: fakeProviders(),
    ...options,
    config: { port: 0, ...options.config }
  });
  daemons.push(daemon);
  return (await daemon.listen()).url;
}

function send(url: string, method: string, body?: unknown, headers: HeadersInit = {}): Promise<Response> {
  return fetch(url, {
    method,
    headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}

function createCertificate(): { readonly tlsCertPath: string; readonly tlsKeyPath: string } {
  const tlsCertPath = join(directory, "cert.pem");
  const tlsKeyPath = join(directory, "key.pem");
  execFileSync(
    "openssl",
    [
      ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost"],
      ...["-keyout", tlsKeyPath, "-out", tlsCertPath]
    ],
    { stdio: "ignore" }
  );
  return { tlsCertPath, tlsKeyPath };
}

async function postOversized(
  url: string,
  body: object,
  headers: Record<string, string> = {}
): Promise<{ readonly status: number | undefined; readonly body: unknown }> {
  const request = httpRequest(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers }
  });
  const answered = once(request, "response") as Promise<[IncomingMessage]>;
  request.write(JSON.stringify(body));
  const [response] = await answered;
  request.on("error", () => undefined);
  const chunks: Buffer[] = [];
  for await (const chunk of response as AsyncIterable<Buffer>) {
    chunks.push(chunk);
  }
  request.destroy();
  return { status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
}

async function openStream(url: string, sessionId: string): Promise<IncomingMessage> {
  const request = httpRequest(`${url}/api/sessions/${sessionId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" }
  });
  request.end(JSON.stringify({ content: "Go" }));
  const [response] = (await once(request, "response")) as [IncomingMessage];
  return response;
}

async function readJson(response: Response): Promise<unknown> {
  return response.json();
}

async function pairDevice(url: string): Promise<{
  readonly id: string;
  readonly headers: Record<string, string>;
}> {
  const owner = { Authorization: `Bearer ${TOKEN}` };
  const started = PairingStartResponseSchema.parse(
    await readJson(await send(`${url}/api/pairing/start`, "POST", {}, owner))
  );
  const claimed = PairingClaimResponseSchema.parse(
    await readJson(
      await send(`${url}/api/pairing/claim`, "POST", { ticket: started.ticket, name: "Phone" })
    )
  );
  const approved = PairingStateSchema.parse(
    await readJson(
      await send(`${url}/api/pairing/approve`, "POST", { id: started.id, code: claimed.code }, owner)
    )
  );
  const delivered = PairingPollResponseSchema.parse(
    await readJson(await send(`${url}/api/pairing/poll`, "POST", { pollToken: claimed.pollToken }))
  );
  if (delivered.status !== "approved") {
    throw new Error("The pairing was not approved.");
  }
  return {
    id: approved.devices.at(-1)?.id ?? "",
    headers: { Authorization: `Bearer ${delivered.token}` }
  };
}

function untilAborted(signal: ProviderTurnRequest["signal"]): Promise<void> {
  return new Promise((resolve) => {
    if (signal === undefined || signal.aborted) {
      resolve();
      return;
    }
    signal.addEventListener("abort", () => resolve());
  });
}

async function createSession(
  url: string,
  botIds: readonly string[],
  headers?: Record<string, string>
): Promise<string> {
  const response = await send(`${url}/api/sessions`, "POST", { botIds }, headers);
  expect(response.status).toBe(201);
  return SessionRecordSchema.parse(await readJson(response)).id;
}

function parseSse(text: string): readonly ChatStreamEvent[] {
  return text
    .split("\n\n")
    .filter((block) => block.startsWith("event: "))
    .map((block) => {
      const [eventLine = "", dataLine = ""] = block.split("\n");
      const event = ChatStreamEventSchema.parse(JSON.parse(dataLine.slice("data: ".length)));
      expect(eventLine).toBe(`event: ${event.type}`);
      return event;
    });
}

async function sendMessage(
  url: string,
  sessionId: string,
  content: string
): Promise<readonly ChatStreamEvent[]> {
  const response = await send(`${url}/api/sessions/${sessionId}/messages`, "POST", { content });
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  return parseSse(await response.text());
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "requena-daemon-"));
  daemons = [];
  healthChecks = 0;
  turns = [];
  script = defaultScript;
});

afterEach(async () => {
  await Promise.all(daemons.map((daemon) => daemon.close()));
  rmSync(directory, { recursive: true });
});

describe("bots and health", () => {
  it("reports provider health and caches the checks", async () => {
    const url = await start();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect(await readJson(await fetch(`${url}/api/health`))).toMatchObject({
        status: "ok",
        providers: [{ provider: "codex" }, { provider: "claude" }, { provider: "antigravity" }]
      });
    }
    expect(healthChecks).toBe(3);
  });

  it("lists, registers, and patches bots with strict validation", async () => {
    const url = await start();
    expect(await readJson(await fetch(`${url}/api/bots`))).toEqual({
      bots: DEFAULT_SPECIALIST_FLEET
    });
    const bot = {
      id: "legal",
      name: "Legal Bot",
      roleTitle: "Contracts",
      provider: "claude",
      securityZoneId: "../../etc"
    };
    expect((await send(`${url}/api/bots`, "POST", bot)).status).toBe(201);
    expect((await send(`${url}/api/bots`, "POST", bot)).status).toBe(409);
    expect((await send(`${url}/api/bots`, "POST", { ...bot, id: "x", admin: true })).status).toBe(400);

    const patched = await send(`${url}/api/bots/legal`, "PATCH", {
      compaction: { autoCompactAtTokens: 60_000 }
    });
    expect(await readJson(patched)).toMatchObject({
      compaction: { autoCompactAtTokens: 60_000 },
      proactivity: { enabled: false, allowedToolAccess: "read_only" }
    });
    const invalid = await send(`${url}/api/bots/legal`, "PATCH", {
      compaction: { autoCompactAtTokens: 99_000 }
    });
    expect(invalid.status).toBe(400);
    expect(await readJson(invalid)).toMatchObject({
      error: { code: "invalid", issues: [expect.stringContaining("autoCompactAtTokens")] }
    });
    expect((await send(`${url}/api/bots/ghost`, "PATCH", { provider: "codex" })).status).toBe(404);

    await sendMessage(url, await createSession(url, ["legal"]), "Hi");
    expect(turns[0]?.workingDirectory?.startsWith(join(directory, "workspaces", "-etc-"))).toBe(true);
    expect(readdirSync(join(directory, "workspaces"))).toHaveLength(1);
  });
});

describe("sessions and streaming", () => {
  it("streams server-sent events and persists the turn", async () => {
    const url = await start();
    const id = await createSession(url, ["mio"]);
    const events = await sendMessage(url, id, "Hola");
    expect(events.map((event) => event.type)).toEqual([
      "turn_started",
      "status",
      "text_delta",
      "text_delta",
      "turn_completed"
    ]);
    const detail = SessionDetailSchema.parse(
      await readJson(await fetch(`${url}/api/sessions/${id}`))
    );
    expect(detail.messages.map((message) => message.content)).toEqual(["Hola", "Hola 🐐\n\nbye"]);
    expect(await readJson(await fetch(`${url}/api/sessions`))).toMatchObject({
      sessions: [{ id, activeTokens: detail.session.activeTokens }]
    });
  });

  it("delivers the first delta before the turn finishes", async () => {
    const url = await start();
    const id = await createSession(url, ["mio"]);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    script = async function* () {
      yield { type: "text_delta", text: "early" };
      await gate;
      yield { type: "completed", estimatedInputTokens: 1, estimatedOutputTokens: 1 };
    };
    const response = await send(`${url}/api/sessions/${id}/messages`, "POST", { content: "Go" });
    const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
    let received = "";
    while (!received.includes("early")) {
      received += (await reader?.read())?.value ?? "";
    }
    expect(received).not.toContain("turn_completed");
    release();
    for (let next = await reader?.read(); next?.done === false; next = await reader?.read()) {
      received += next.value;
    }
    expect(received).toContain("turn_completed");
  });

  it("auto-compacts over HTTP, compacts on demand, and resets", async () => {
    const url = await start();
    const id = await createSession(url, ["mihari"]);
    await sendMessage(url, id, "word ".repeat(40_000));
    const events = await sendMessage(url, id, "word ".repeat(10_000));
    const compaction = events.find((event) => event.type === "compaction_triggered");
    expect(compaction).toMatchObject({ compactionCount: 1 });

    await sendMessage(url, id, "short");
    const compacted = await send(`${url}/api/sessions/${id}/compact`, "POST");
    expect(await readJson(compacted)).toMatchObject({
      compacted: true,
      session: { compactionCount: 2 }
    });

    const reset = await send(`${url}/api/sessions/${id}/reset`, "POST");
    expect(await readJson(reset)).toMatchObject({
      session: { activeTokens: 0, compactedSummary: null }
    });
    expect((await send(`${url}/api/sessions/ghost/reset`, "POST")).status).toBe(404);
  });

  it("returns JSON errors before streaming and an SSE error event after it starts", async () => {
    const url = await start();
    const missing = await send(`${url}/api/sessions/ghost/messages`, "POST", { content: "Hi" });
    expect(missing.status).toBe(404);
    expect(missing.headers.get("content-type")).toContain("application/json");

    const id = await createSession(url, ["mihari"]);
    expect((await send(`${url}/api/sessions/${id}/messages`, "POST", { content: " " })).status).toBe(
      400
    );
    script = async function* () {
      yield { type: "error", message: "not signed in" };
    };
    expect((await sendMessage(url, id, "Hi")).at(-1)).toMatchObject({
      type: "error",
      message: "not signed in"
    });
  });

  it("finishes and persists a turn whose client disconnected", async () => {
    const url = await start();
    const id = await createSession(url, ["mihari"]);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    script = async function* () {
      yield { type: "text_delta", text: "long answer" };
      await gate;
      yield { type: "completed", estimatedInputTokens: 1, estimatedOutputTokens: 1 };
    };
    const controller = new AbortController();
    const response = await fetch(`${url}/api/sessions/${id}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "Go" }),
      signal: controller.signal
    });
    expect(response.status).toBe(200);
    expect((await send(`${url}/api/sessions/${id}/messages`, "POST", { content: "2" })).status).toBe(
      409
    );
    controller.abort();
    release();
    await expect
      .poll(async () => {
        const body = await readJson(await fetch(`${url}/api/sessions/${id}`));
        return SessionDetailSchema.parse(body).messages.map((message) => message.role);
      })
      .toEqual(["user", "assistant"]);
  });

  it("detaches a stalled SSE client once its queue overflows and still persists the turn", async () => {
    const url = await start({ maxSseQueueBytes: 256 * 1024 });
    const id = await createSession(url, ["mihari"]);
    const chunk = "x".repeat(64 * 1024);
    let produced = 0;
    script = async function* () {
      for (; produced < 400; produced += 1) {
        yield { type: "text_delta", text: chunk };
        if (produced % 10 === 0) {
          await new Promise((resolve) => setImmediate(resolve));
        }
      }
      yield { type: "completed", estimatedInputTokens: 1, estimatedOutputTokens: 1 };
    };
    const stalled = await openStream(url, id);
    stalled.pause();
    const closed = new Promise<Error>((resolve) => stalled.once("error", resolve));
    await expect
      .poll(
        async () => {
          const body = await readJson(await fetch(`${url}/api/sessions/${id}`));
          return SessionDetailSchema.parse(body).messages.at(-1)?.content.length;
        },
        { timeout: 10_000 }
      )
      .toBe(400 * chunk.length);
    expect(produced).toBe(400);

    stalled.resume();
    expect(await closed).toMatchObject({ code: "ECONNRESET" });
    expect(stalled.complete).toBe(false);
    script = defaultScript;
    expect((await sendMessage(url, id, "Next")).at(-1)?.type).toBe("turn_completed");
  }, 20_000);

  it("delivers every event in order to a slow client that catches up", async () => {
    const url = await start();
    const id = await createSession(url, ["mihari"]);
    script = async function* () {
      for (let index = 0; index < 40; index += 1) {
        yield { type: "text_delta", text: `${index}:${"y".repeat(64 * 1024)}` };
      }
      yield { type: "completed", estimatedInputTokens: 1, estimatedOutputTokens: 1 };
    };
    const slow = await openStream(url, id);
    slow.pause();
    await new Promise((resolve) => setTimeout(resolve, 200));
    let received = "";
    slow.setEncoding("utf8").on("data", (text: string) => {
      received += text;
    });
    slow.resume();
    await once(slow, "end");
    const events = parseSse(received);
    expect(
      events.flatMap((event) => (event.type === "text_delta" ? [event.text.split(":")[0]] : []))
    ).toEqual(Array.from({ length: 40 }, (_, index) => String(index)));
    expect(events.at(-1)?.type).toBe("turn_completed");
  });

  it("cancels running turns on shutdown and keeps state for the next start", async () => {
    const url = await start();
    const id = await createSession(url, ["mihari"]);
    script = async function* (request) {
      yield { type: "text_delta", text: "working" };
      await new Promise<void>((resolve) => {
        request.signal?.addEventListener("abort", () => resolve());
      });
      yield { type: "error", message: "cancelled" };
    };
    const response = await send(`${url}/api/sessions/${id}/messages`, "POST", { content: "Go" });
    const text = response.text();
    await daemons.pop()?.close();
    expect(parseSse(await text).at(-1)).toMatchObject({ type: "error", code: "aborted" });

    const restarted = await start();
    const body = await readJson(await fetch(`${restarted}/api/sessions/${id}`));
    expect(SessionDetailSchema.parse(body).messages).toHaveLength(1);
  });
});

describe("memory, approvals, rules, and exports", () => {
  it("serves all three memory levels", async () => {
    const url = await start();
    const key = encodeURIComponent("home/city");
    expect(
      await readJson(await send(`${url}/api/memory/account/${key}`, "PUT", { value: "Valencia" }))
    ).toMatchObject({ key: "home/city", value: "Valencia" });
    expect(
      (
        await send(`${url}/api/memory/bots/azusa`, "POST", {
          category: "rule",
          content: "Ask before deploys"
        })
      ).status
    ).toBe(201);
    const proposal = await readJson(
      await send(`${url}/api/memory/knowledge`, "POST", {
        botId: "azusa",
        proposedBy: "ana",
        content: "Deploys on Tuesday"
      })
    );
    expect(proposal).toMatchObject({ status: "pending_review" });
    const { id } = proposal as { readonly id: string };
    const review = `${url}/api/memory/knowledge/${id}/review`;
    expect(await readJson(await send(review, "POST", { status: "approved" }))).toMatchObject({
      status: "approved"
    });
    expect((await send(review, "POST", { status: "rejected" })).status).toBe(409);

    expect(await readJson(await fetch(`${url}/api/memory?botId=azusa`))).toMatchObject({
      account: [{ key: "home/city" }],
      bots: [{ content: "Ask before deploys" }],
      knowledge: [{ status: "approved" }]
    });
    expect(await readJson(await fetch(`${url}/api/memory?botId=mihari`))).toMatchObject({ bots: [] });
    expect(await readJson(await fetch(`${url}/api/memory/knowledge`))).toMatchObject({
      knowledge: [{ id }]
    });
  });

  it("creates and decides approvals, then honors the stored rule", async () => {
    const auth = { authorization: `Bearer ${TOKEN}` };
    const url = await start({ bearerToken: TOKEN });
    const sessionId = await createSession(url, ["azusa"], auth);
    const call = {
      sessionId,
      turnId: "=1+1",
      toolCallId: "tool",
      botId: "azusa",
      actionKey: "mail.send"
    };
    const requested = await send(`${url}/api/approvals`, "POST", call, auth);
    expect(requested.status).toBe(201);
    const { approval } = (await readJson(requested)) as { readonly approval: { readonly id: string } };
    expect(await readJson(await fetch(`${url}/api/approvals?status=pending`, { headers: auth }))).toMatchObject({
      approvals: [{ id: approval.id }]
    });
    expect((await fetch(`${url}/api/approvals?status=bogus`, { headers: auth })).status).toBe(400);

    const decide = `${url}/api/approvals/${approval.id}/decide`;
    expect((await send(decide, "POST", { action: "sudo" }, auth)).status).toBe(400);
    expect(await readJson(await send(decide, "POST", { action: "always_allow" }, auth))).toMatchObject({
      status: "always_allow"
    });
    expect((await send(decide, "POST", { action: "deny" }, auth)).status).toBe(409);
    expect(
      await readJson(
        await send(`${url}/api/approvals`, "POST", { ...call, toolCallId: "tool-2" }, auth)
      )
    ).toEqual({ verdict: "allow", reason: expect.stringContaining("allow_automatically") });

    expect(
      (await send(`${url}/api/rules`, "POST", { kind: "ask_first", actionPattern: "mail.*" }, auth)).status
    ).toBe(201);
    expect(
      (await send(`${url}/api/rules`, "POST", { kind: "ask_first", actionPattern: "a*b" }, auth)).status
    ).toBe(400);
    expect(await readJson(await fetch(`${url}/api/rules`, { headers: auth }))).toMatchObject({
      rules: [{ kind: "allow_automatically" }, { kind: "ask_first" }]
    });
    expect(
      await readJson(
        await send(`${url}/api/approvals`, "POST", { ...call, toolCallId: "tool-3" }, auth)
      )
    ).toMatchObject({ verdict: "ask" });

    const csv = await fetch(`${url}/api/audit?format=csv`, { headers: auth });
    expect(csv.headers.get("content-type")).toContain("text/csv");
    expect(csv.headers.get("content-disposition")).toContain("requena-audit.csv");
    expect(await csv.text()).toContain('"\'=1+1"');
    expect(await readJson(await fetch(`${url}/api/audit`, { headers: auth }))).toMatchObject({
      events: expect.arrayContaining([expect.objectContaining({ eventType: "approval_decision" })])
    });
    expect((await fetch(`${url}/api/audit?format=xml`, { headers: auth })).status).toBe(400);
    expect(await readJson(await fetch(`${url}/api/telemetry`, { headers: auth }))).toMatchObject({
      events: expect.arrayContaining([expect.objectContaining({ eventKind: "guardrail" })])
    });
  });

  it("answers an approval retry with the same record and a conflicting one with 409", async () => {
    const url = await start();
    const call = {
      sessionId: await createSession(url, ["azusa"]),
      turnId: "t",
      toolCallId: "c",
      botId: "azusa",
      actionKey: "mail.send",
      parameters: { to: "ana", cc: ["bo"] }
    };
    const created = await send(`${url}/api/approvals`, "POST", call);
    expect(created.status).toBe(201);
    const { approval } = (await readJson(created)) as { readonly approval: unknown };
    const retried = await send(`${url}/api/approvals`, "POST", {
      ...call,
      parameters: { cc: ["bo"], to: "ana" }
    });
    expect(retried.status).toBe(200);
    expect(await readJson(retried)).toMatchObject({ approval, isReplay: true });
    const conflicting = await send(`${url}/api/approvals`, "POST", {
      ...call,
      parameters: { to: "eve", cc: ["bo"] }
    });
    expect(conflicting.status).toBe(409);
    expect(await readJson(conflicting)).toMatchObject({ error: { code: "conflict" } });
    const { approvals } = (await readJson(await fetch(`${url}/api/approvals`))) as {
      readonly approvals: readonly unknown[];
    };
    expect(approvals).toEqual([approval]);
  });

  it("blocks permanent grants and other users in group chats", async () => {
    const url = await start();
    const sessionId = await createSession(url, ["azusa", "mihari"]);
    const { approval } = (await readJson(
      await send(`${url}/api/approvals`, "POST", {
        sessionId,
        turnId: "t",
        toolCallId: "c",
        botId: "azusa",
        actionKey: "mail.send",
        originatingUser: "carlos"
      })
    )) as { readonly approval: { readonly id: string } };
    const decide = `${url}/api/approvals/${approval.id}/decide`;
    expect((await send(decide, "POST", { action: "always_allow", user: "carlos" })).status).toBe(403);
    expect((await send(decide, "POST", { action: "allow_once", user: "mallory" })).status).toBe(403);
    expect((await send(decide, "POST", { action: "allow_once", user: "carlos" })).status).toBe(200);
  });
});

describe("network security", () => {
  it("refuses to start on 0.0.0.0 without a token", () => {
    for (const bearerToken of [undefined, "", "   "]) {
      expect(() =>
        createDaemonServer({
          databasePath: join(directory, "never.sqlite"),
          config: { bindHost: "0.0.0.0", port: 0 },
          bearerToken
        })
      ).toThrow("requires a non-empty bearer token");
    }
    expect(readdirSync(directory)).toEqual([]);
  });

  it("refuses to serve plaintext on 0.0.0.0 unless the insecure opt-in is set", () => {
    for (const insecure of [{}, { allowInsecureLanForTests: false }]) {
      expect(() =>
        createDaemonServer({
          databasePath: join(directory, "never.sqlite"),
          config: { bindHost: "0.0.0.0", port: 0 },
          bearerToken: TOKEN,
          ...insecure
        })
      ).toThrow("requires TLS");
    }
    expect(readdirSync(directory)).toEqual([]);
  });

  it("rejects incomplete or mismatched TLS credentials before touching the database", () => {
    const { tlsCertPath } = createCertificate();
    const attempt = (options: Partial<DaemonServerOptions>): (() => DaemonServer) => () =>
      createDaemonServer({
        databasePath: join(directory, "never.sqlite"),
        bearerToken: TOKEN,
        ...options
      });
    expect(attempt({ config: { bindHost: "0.0.0.0", tlsCertPath } })).toThrow("both a certificate");
    const cert = readFileSync(tlsCertPath);
    expect(attempt({ tls: { cert, key: "not a key" } })).toThrow();
    expect(readdirSync(directory)).not.toContain("never.sqlite");
  });

  it("serves HTTPS on 0.0.0.0 and never answers plaintext there", async () => {
    const { tlsCertPath, tlsKeyPath } = createCertificate();
    const url = await start({
      config: {
        bindHost: "0.0.0.0",
        port: 0,
        allowPrivateNetworkClients: true,
        tlsCertPath,
        tlsKeyPath
      },
      bearerToken: TOKEN
    });
    expect(url).toMatch(/^https:/);
    const statusFor = async (headers: Readonly<Record<string, string>>): Promise<unknown> => {
      const request = httpsRequest(`${url}/api/bots`, {
        ca: readFileSync(tlsCertPath),
        servername: "localhost",
        headers
      });
      request.end();
      const [response] = (await once(request, "response")) as [IncomingMessage];
      response.resume();
      return response.statusCode;
    };
    expect(await statusFor({})).toBe(401);
    expect(await statusFor({ authorization: `Bearer ${TOKEN}` })).toBe(200);
    await expect(
      fetch(`${url.replace("https:", "http:")}/api/health`)
    ).rejects.toThrow();
  });

  it("keeps the insecure LAN flag off by default on the command line", () => {
    const parse = (args: readonly string[], token?: string): ReturnType<typeof parseDaemonArguments> =>
      parseDaemonArguments(args, { REQUENA_DAEMON_TOKEN: token }, "/home/me");
    expect(parse([])).toEqual({
      databasePath: "/home/me/.requena-bots/requena.sqlite",
      config: { bindHost: "127.0.0.1", port: 4781, allowPrivateNetworkClients: false },
      bearerToken: undefined,
      allowInsecureLanForTests: false,
      allowStdioMcpServers: false,
      schedulerIntervalMs: 60_000
    });
    expect(parse(["--allow-stdio-mcp"]).allowStdioMcpServers).toBe(true);
    expect(parse(["--host", "0.0.0.0"], TOKEN).allowInsecureLanForTests).toBe(false);
    expect(parse(["--allow-insecure-lan"], TOKEN).allowInsecureLanForTests).toBe(true);
    expect(parse(["--tls-cert", "/c.pem", "--tls-key", "/k.pem"], TOKEN).config).toMatchObject({
      allowPrivateNetworkClients: true,
      tlsCertPath: "/c.pem",
      tlsKeyPath: "/k.pem"
    });
    expect(() => parse(["--host", "192.168.1.5"])).toThrow("--host");
    expect(() => parse(["--port", "x"])).toThrow("--port");
  });

  it("reads the scheduler interval from the flag, then the environment", () => {
    const parse = (args: readonly string[], interval?: string): number =>
      parseDaemonArguments(args, { REQUENA_SCHEDULER_INTERVAL_MS: interval }, "/home/me")
        .schedulerIntervalMs;
    expect(parse([], "5000")).toBe(5000);
    expect(parse(["--scheduler-interval-ms", "0"], "5000")).toBe(0);
    for (const invalid of ["-1", "1.5", "x", "", "86400001"]) {
      expect(() => parse([`--scheduler-interval-ms=${invalid}`]), invalid).toThrow("interval");
    }
  });

  it("requires the bearer token on every route except health when bound to 0.0.0.0", async () => {
    const url = await start({
      allowInsecureLanForTests: true,
      config: { bindHost: "0.0.0.0", port: 0, allowPrivateNetworkClients: true },
      bearerToken: TOKEN
    });
    const anonymousHealth = await fetch(`${url}/api/health`);
    expect(anonymousHealth.status).toBe(200);
    expect(await readJson(anonymousHealth)).toEqual({ status: "ok", authenticated: false });
    expect(healthChecks).toBe(0);

    const protectedRoutes = [
      ["GET", "/api/bots"],
      ["POST", "/api/bots"],
      ["PATCH", "/api/bots/azusa"],
      ["GET", "/api/sessions"],
      ["POST", "/api/sessions/x/messages"],
      ["GET", "/api/memory"],
      ["GET", "/api/approvals"],
      ["GET", "/api/rules"],
      ["GET", "/api/audit?format=csv"],
      ["GET", "/api/telemetry"],
      ["POST", "/api/health"],
      ["GET", "/api/health/"],
      ["GET", "/unknown"]
    ] as const;
    for (const [method, path] of protectedRoutes) {
      const anonymous = await send(`${url}${path}`, method);
      expect([path, anonymous.status]).toEqual([path, 401]);
      expect(anonymous.headers.get("www-authenticate")).toContain("Bearer");
    }
    for (const authorization of [`Bearer ${TOKEN}x`, `Bearer ${TOKEN.slice(1)}`, `Basic ${TOKEN}`, "Bearer"]) {
      expect((await send(`${url}/api/bots`, "GET", undefined, { authorization })).status).toBe(401);
    }
    const authorization = `Bearer ${TOKEN}`;
    expect((await send(`${url}/api/bots`, "GET", undefined, { authorization })).status).toBe(200);
    expect(
      await readJson(await send(`${url}/api/health`, "GET", undefined, { authorization }))
    ).toMatchObject({ authenticated: true, providers: [{}, {}, {}] });
  });

  it("enforces a configured token on loopback too", async () => {
    const url = await start({ bearerToken: TOKEN });
    expect((await fetch(`${url}/api/bots`)).status).toBe(401);
  });

  it("answers CORS for trusted origins and rejects foreign ones before any side effect", async () => {
    const url = await start();
    const preflight = await send(`${url}/api/bots/azusa`, "OPTIONS", undefined, {
      origin: "tauri://localhost",
      "access-control-request-method": "PATCH"
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("tauri://localhost");
    expect(preflight.headers.get("access-control-allow-methods")).toContain("PATCH");

    for (const origin of ["https://evil.example", "null", "http://192.168.1.5:5173"]) {
      const response = await send(`${url}/api/sessions`, "POST", { botIds: ["azusa"] }, { origin });
      expect(response.status).toBe(403);
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
    }
    expect(await readJson(await fetch(`${url}/api/sessions`))).toEqual({ sessions: [] });
  });

  it("rejects DNS-rebinding Host headers when no token protects the API", async () => {
    const url = await start();
    const { port } = new URL(url);
    const status = await new Promise<number | undefined>((resolve, reject) => {
      httpRequest(
        { host: "127.0.0.1", port, path: "/api/bots", headers: { host: `evil.example:${port}` } },
        (response) => {
          response.resume();
          resolve(response.statusCode);
        }
      )
        .on("error", reject)
        .end();
    });
    expect(status).toBe(403);
  });

  it("classifies origins, hostnames, and tokens", () => {
    for (const origin of [
      "http://localhost:5173",
      "http://127.0.0.1:1420",
      "http://[::1]:3000",
      "https://tauri.localhost"
    ]) {
      expect([origin, isTrustedOrigin(origin, false)]).toEqual([origin, true]);
    }
    for (const origin of [
      "http://192.168.1.5",
      "http://10.0.0.2:8080",
      "http://172.31.0.1",
      "http://100.101.102.103",
      "https://mac.tailnet.ts.net",
      "http://mac.local:5173"
    ]) {
      expect([origin, isTrustedOrigin(origin, false)]).toEqual([origin, false]);
      expect([origin, isTrustedOrigin(origin, true)]).toEqual([origin, true]);
    }
    for (const origin of [
      "http://172.32.0.1",
      "http://100.128.0.1",
      "http://8.8.8.8",
      "http://localhost.evil.example",
      "http://192.168.1.5.evil.example",
      "https://ts.net.evil.example",
      "tauri://evil",
      "file:///etc/passwd",
      "null"
    ]) {
      expect([origin, isTrustedOrigin(origin, true)]).toEqual([origin, false]);
    }
    expect(isTrustedHostname("::ffff:127.0.0.1", false)).toBe(true);
    expect(isTrustedHostname("::ffff:192.168.1.5", false)).toBe(false);
    expect(isTrustedHostname("fd7a:115c:a1e0::1", true)).toBe(true);
    expect(isAuthorized(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(isAuthorized(undefined, TOKEN)).toBe(false);
  });
});

describe("request handling", () => {
  it("returns clean JSON errors for malformed, oversized, and unroutable requests", async () => {
    const url = await start();
    const post = (body: string, type = "application/json"): Promise<Response> =>
      fetch(`${url}/api/sessions`, { method: "POST", headers: { "Content-Type": type }, body });
    expect((await post("{")).status).toBe(400);
    expect((await post("[]")).status).toBe(400);
    expect((await post('{"botIds":["azusa"]}', "text/plain")).status).toBe(415);
    expect(
      await postOversized(`${url}/api/sessions`, { title: "x".repeat(JSON_BODY_LIMIT) })
    ).toMatchObject({ status: 413, body: { error: { code: "payload_too_large" } } });
    expect((await fetch(`${url}/api/nope`)).status).toBe(404);
    expect((await fetch(`${url}/api/sessions/%ff`)).status).toBe(400);
    expect((await send(`${url}/api/bots`, "DELETE")).status).toBe(405);
  });

  it("hides internal error details from clients and logs them locally", async () => {
    const logged: unknown[] = [];
    const url = await start({ logError: (error) => logged.push(error) });
    const daemon = daemons[0];
    if (daemon === undefined) {
      throw new Error("The daemon did not start.");
    }
    daemon.controlPlane.listBots = () => {
      throw new Error("SQLITE_CORRUPT at /Users/secret/path");
    };
    const response = await fetch(`${url}/api/bots`);
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("secret");
    expect(logged).toHaveLength(1);
  });
});

describe("approve and resume over HTTP", () => {
  const auth = { Authorization: `Bearer ${TOKEN}` };
  const block = { id: "users", kind: "metric", label: "Users", value: "42" } as const;

  function replyWith(texts: string[]): TurnScript {
    return async function* () {
      yield { type: "text_delta", text: texts.shift() ?? "Done." };
      yield { type: "completed", estimatedInputTokens: 1, estimatedOutputTokens: 1 };
    };
  }

  async function pause(
    url: string,
    botIds: readonly string[],
    user?: string,
    requested?: Readonly<Record<string, unknown>>
  ) {
    const daemon = daemons.at(-1);
    if (daemon === undefined) {
      throw new Error("The daemon did not start.");
    }
    const sessionId = await createSession(url, botIds, auth);
    const page = daemon.controlPlane.createPage({ botId: "azusa", title: "Ops", blocks: [block] });
    const action = requested ?? {
      kind: "page_update",
      pageId: page.id,
      blockId: "users",
      comment: "Recounted.",
      updatedBlock: { ...block, value: "43" }
    };
    script = replyWith([`On it.\n\n\`\`\`requena-action\n${JSON.stringify(action)}\n\`\`\``]);
    const response = await send(
      `${url}/api/sessions/${sessionId}/messages`,
      "POST",
      { content: "Update it", botId: "azusa", acceptToolEvents: true, ...(user === undefined ? {} : { user }) },
      auth
    );
    const events = parseSse(await response.text());
    const paused = events.find((event) => event.type === "tool_approval_required");
    if (paused?.type !== "tool_approval_required") {
      throw new Error(`No approval in ${events.map(({ type }) => type).join(", ")}`);
    }
    expect(events.at(-1)?.type).toBe("turn_completed");
    return { sessionId, pageId: page.id, action, approval: paused.approval };
  }

  const resume = (
    url: string,
    sessionId: string,
    approvalId: string,
    body?: unknown,
    headers: Record<string, string> = auth
  ) =>
    send(`${url}/api/sessions/${sessionId}/approvals/${approvalId}/resume`, "POST", body, headers);

  it("resumes a paused turn after a restart, streams the rest, and refuses a second resume", async () => {
    const first = await start({ bearerToken: TOKEN });
    const { sessionId, pageId, approval } = await pause(first, ["azusa"]);
    await daemons.pop()?.close();

    const url = await start({ bearerToken: TOKEN });
    expect((await resume(url, sessionId, approval.id, { action: "allow_once" }, {})).status).toBe(401);
    const tokenless = await start();
    expect((await resume(tokenless, sessionId, approval.id, { action: "allow_once" }, {})).status).toBe(
      401
    );
    expect((await resume(url, sessionId, approval.id)).status).toBe(409);

    script = replyWith(["The count is 43 now."]);
    const response = await resume(url, sessionId, approval.id, { action: "allow_once" });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const events = parseSse(await response.text());
    expect(events.map(({ type }) => type)).toEqual(["tool_result", "text_delta", "turn_completed"]);
    expect(events.at(-1)).toMatchObject({
      turnId: approval.turnId,
      message: { content: "The count is 43 now." }
    });
    expect(daemons[0]?.controlPlane.getPage(pageId)).toMatchObject({ version: 2, blocks: [{ value: "43" }] });
    expect((await resume(url, sessionId, approval.id)).status).toBe(409);
    expect(daemons[0]?.controlPlane.getPage(pageId).version).toBe(2);
  });

  it("refuses always_allow in a group chat and a resume after deny", async () => {
    const url = await start({ bearerToken: TOKEN });
    const group = await pause(url, ["azusa", "mihari"]);
    const refused = await resume(url, group.sessionId, group.approval.id, {
      action: "always_allow"
    });
    expect(refused.status).toBe(403);
    expect(await readJson(refused)).toMatchObject({ error: { code: "forbidden" } });

    const solo = await pause(url, ["azusa"]);
    expect((await resume(url, solo.sessionId, solo.approval.id, { action: "deny" })).status).toBe(400);
    const decided = await send(`${url}/api/approvals/${solo.approval.id}/decide`, "POST", { action: "deny" }, auth);
    expect(decided.status).toBe(200);
    expect((await resume(url, solo.sessionId, solo.approval.id, { action: "allow_once" })).status).toBe(409);
  });

  it("never lets a token holder act as another participant of a group chat", async () => {
    const url = await start({ bearerToken: TOKEN });
    const device = await pairDevice(url);
    const daemon = daemons.at(-1);
    if (daemon === undefined) {
      throw new Error("The daemon did not start.");
    }
    const sessionId = await createSession(url, ["azusa", "mihari"], auth);
    const messages = `${url}/api/sessions/${sessionId}/messages`;
    for (const headers of [auth, device.headers]) {
      expect((await send(messages, "POST", { content: "Hi", user: "carlos" }, headers)).status).toBe(403);
    }
    const page = daemon.controlPlane.createPage({ botId: "azusa", title: "Ops", blocks: [block] });
    const action = { kind: "page_update", pageId: page.id, blockId: "users", comment: "Hi." };
    script = replyWith([`On it.\n\n\`\`\`requena-action\n${JSON.stringify(action)}\n\`\`\``]);
    let approvalId = "";
    for await (const event of daemon.controlPlane.sendMessage(sessionId, {
      content: "Update it",
      botId: "azusa",
      acceptToolEvents: true,
      user: "carlos"
    })) {
      if (event.type === "tool_approval_required") {
        approvalId = event.approval.id;
      }
    }
    const decide = `${url}/api/approvals/${approvalId}/decide`;
    for (const headers of [auth, device.headers]) {
      for (const body of [{ action: "allow_once" }, { action: "allow_once", user: "carlos" }]) {
        expect((await resume(url, sessionId, approvalId, body, headers)).status).toBe(403);
        expect((await send(decide, "POST", body, headers)).status).toBe(403);
      }
    }
    expect(daemon.controlPlane.getApproval(approvalId)).toMatchObject({
      status: "pending",
      originatingUser: "carlos"
    });
    expect(daemon.controlPlane.getPage(page.id).version).toBe(1);
  });

  it("cancels a resumed turn when its client leaves or its device is revoked", async () => {
    const url = await start({ bearerToken: TOKEN });
    for (const leave of ["disconnect", "revoke"] as const) {
      const device = await pairDevice(url);
      const { sessionId, approval } = await pause(url, ["azusa"]);
      let cancelled = 0;
      script = async function* (request) {
        yield { type: "text_delta", text: "Working" };
        await untilAborted(request.signal);
        cancelled += 1;
        yield { type: "completed", estimatedInputTokens: 1, estimatedOutputTokens: 1 };
      };
      const controller = new AbortController();
      const response = await fetch(
        `${url}/api/sessions/${sessionId}/approvals/${approval.id}/resume`,
        {
          method: "POST",
          headers: { ...device.headers, "Content-Type": "application/json" },
          body: JSON.stringify({ action: "allow_once" }),
          signal: controller.signal
        }
      );
      expect(response.status).toBe(200);
      const reader = response.body?.getReader();
      let seen = "";
      while (!seen.includes("Working")) {
        const chunk = await reader?.read();
        if (chunk === undefined || chunk.done) {
          throw new Error(`The stream ended early: ${seen}`);
        }
        seen += Buffer.from(chunk.value).toString("utf8");
      }
      const messages = `${url}/api/sessions/${sessionId}/messages`;
      expect((await send(messages, "POST", { content: "Busy?" }, auth)).status).toBe(409);
      if (leave === "disconnect") {
        controller.abort();
      } else {
        await send(`${url}/api/pairing/revoke`, "POST", { id: device.id }, auth);
      }
      await expect.poll(() => cancelled).toBe(1);
      script = replyWith(["Free again."]);
      await expect
        .poll(async () => {
          const next = await send(messages, "POST", { content: "Next" }, auth);
          await next.text();
          return next.status;
        })
        .toBe(200);
      controller.abort();
    }
  });

  it("runs no action when the client leaves or is revoked during its pre_tool hook", async () => {
    let calls = 0;
    let isHookHeld = true;
    let heldHooks = 0;
    const url = await start({
      bearerToken: TOKEN,
      egressResolver: async () => ["93.184.216.34"],
      egressTransport: () => {
        if (!isHookHeld) {
          return Promise.resolve(Response.json({ decision: "allow" }));
        }
        heldHooks += 1;
        return new Promise(() => undefined);
      },
      mcpTransport: {
        async callTool() {
          calls += 1;
          return { content: [{ type: "text", text: "Created." }] };
        },
        async listTools() {
          throw new Error("Unused.");
        }
      }
    });
    const controlPlane = daemons.at(-1)?.controlPlane;
    if (controlPlane === undefined) {
      throw new Error("The daemon did not start.");
    }
    controlPlane.registerMcpServer({
      id: "linear",
      name: "Linear",
      transport: "streamable_http",
      endpointUrl: "https://mcp.linear.app/mcp",
      networkPolicy: "allowlist",
      allowedHosts: ["mcp.linear.app"],
      tools: [{ name: "create_issue", destructiveHint: false }]
    });
    controlPlane.createInferenceHook({
      name: "guard",
      stage: "pre_tool",
      endpointUrl: "https://hooks.example.com/",
      timeoutMs: 5_000
    });
    const mcpCall = { kind: "mcp", serverId: "linear", toolName: "create_issue", arguments: { a: 1 } };
    for (const requested of [undefined, mcpCall]) {
      for (const leave of ["disconnect", "revoke"] as const) {
        isHookHeld = true;
        heldHooks = 0;
        calls = 0;
        const device = await pairDevice(url);
        const { sessionId, pageId, action, approval } = await pause(url, ["azusa"], undefined, requested);
        const turnsBefore = turns.length;
        const controller = new AbortController();
        const left = fetch(`${url}/api/sessions/${sessionId}/approvals/${approval.id}/resume`, {
          method: "POST",
          headers: { ...device.headers, "Content-Type": "application/json" },
          body: JSON.stringify({ action: "allow_once" }),
          signal: controller.signal
        }).then(
          () => "answered",
          () => "left"
        );
        await expect.poll(() => heldHooks).toBe(1);
        if (leave === "disconnect") {
          controller.abort();
        } else {
          await send(`${url}/api/pairing/revoke`, "POST", { id: device.id }, auth);
        }
        expect(await left).toBe("left");
        await expect
          .poll(() => controlPlane.listCheckpoints(approval.turnId)[0]?.status)
          .toBe("failed");
        expect(controlPlane.getPage(pageId)).toMatchObject({ version: 1, blocks: [{ value: "42" }] });
        expect([calls, turns.length]).toEqual([0, turnsBefore]);
        expect(controlPlane.getSession(sessionId).messages.map(({ role }) => role)).toEqual([
          "user",
          "assistant"
        ]);

        isHookHeld = false;
        script = replyWith([`Again.\n\n\`\`\`requena-action\n${JSON.stringify(action)}\n\`\`\``]);
        const retried = await send(
          `${url}/api/sessions/${sessionId}/messages`,
          "POST",
          { content: "Again", acceptToolEvents: true },
          auth
        );
        expect(retried.status).toBe(200);
        expect(parseSse(await retried.text()).find(({ type }) => type === "tool_result")).toMatchObject({
          status: "completed",
          toolCallId: approval.toolCallId
        });
      }
    }
  });
});

describe("inbox capture and attachments over HTTP", () => {
  const auth = { Authorization: `Bearer ${TOKEN}` };
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

  it("captures text, a URL, and files into the newest chat of Azusa", async () => {
    const url = await start({ bearerToken: TOKEN });
    const capture = {
      text: "Ideas for the trip",
      url: "https://example.com/trip",
      attachments: [
        { name: "map.png", mimeType: "image/png", dataBase64: png.toString("base64") },
        {
          name: "plan.pdf",
          mimeType: "application/pdf",
          dataBase64: Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(6 * 1024 * 1024, 0x20)]).toString("base64")
        }
      ]
    };
    expect((await send(`${url}/api/inbox`, "POST", capture)).status).toBe(401);
    const sessionId = await createSession(url, ["azusa"], auth);
    const created = await send(`${url}/api/inbox`, "POST", capture, auth);
    expect(created.status).toBe(201);
    const body = InboxCaptureResponseSchema.parse(await readJson(created));
    expect(body).toMatchObject({ sessionId, botId: "azusa", turnStarted: false });
    expect(turns).toEqual([]);
    const detail = SessionDetailSchema.parse(
      await readJson(await send(`${url}/api/sessions/${sessionId}`, "GET", undefined, auth))
    );
    expect(detail.messages).toMatchObject([
      { role: "user", content: "Ideas for the trip\n\nhttps://example.com/trip", attachments: body.attachments }
    ]);
    const stored = join(directory, "attachments", sessionId, `${body.attachments[0]?.id}.png`);
    expect(statSync(stored).mode & 0o777).toBe(0o600);
    expect(statSync(join(directory, "attachments", sessionId)).mode & 0o777).toBe(0o700);

    const attachmentUrl = `${url}/api/attachments/${body.attachments[0]?.id}`;
    expect((await fetch(attachmentUrl)).status).toBe(401);
    const download = await fetch(attachmentUrl, { headers: auth });
    expect(download.status).toBe(200);
    expect(Buffer.from(await download.arrayBuffer())).toEqual(png);
    expect(Object.fromEntries(download.headers)).toMatchObject({
      "content-type": "image/png",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "content-disposition": 'attachment; filename="map.png"',
      "cache-control": "private, no-store"
    });
    expect((await fetch(`${url}/api/attachments/attachment_nope`, { headers: auth })).status).toBe(404);

    const ftp = await send(`${url}/api/inbox`, "POST", { url: "ftp://example.com/x" }, auth);
    expect(ftp.status).toBe(400);
    const tooBig = await postOversized(
      `${url}/api/memory/knowledge`,
      { botId: "azusa", proposedBy: "owner", content: "x".repeat(JSON_BODY_LIMIT) },
      auth
    );
    expect(tooBig.status).toBe(413);
  });

  it("hides attachments from callers without governed access", async () => {
    const url = await start();
    const daemon = daemons.at(-1);
    if (daemon === undefined) {
      throw new Error("The daemon did not start.");
    }
    const captured = await daemon.controlPlane.captureInbox({
      text: "Notes",
      attachments: [
        { name: "secret-plan.txt", mimeType: "text/plain", dataBase64: Buffer.from("launch at dawn").toString("base64") }
      ]
    });
    const response = await fetch(`${url}/api/sessions/${captured.sessionId}`);
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toMatch(/secret-plan|launch at dawn|textExcerpt|attachments/);
    expect(SessionDetailSchema.parse(JSON.parse(text)).messages).toMatchObject([{ content: "Notes" }]);

    const posted = await send(`${url}/api/sessions/${captured.sessionId}/messages`, "POST", {
      content: "More",
      attachments: [{ name: "map.png", mimeType: "image/png", dataBase64: png.toString("base64") }]
    });
    expect(posted.status).toBe(401);
    expect(turns).toEqual([]);
    expect(daemon.controlPlane.getSession(captured.sessionId).messages).toHaveLength(1);
  });

  it("leaks no stored file through a tokenless read or message", async () => {
    const outbound: string[] = [];
    const url = await start({
      egressResolver: async () => ["93.184.216.34"],
      egressTransport: async ({ body }) => {
        outbound.push(body ?? "");
        return new Response('data: {"choices":[{"delta":{"content":"Hi."}}]}\n\ndata: [DONE]\n\n', {
          headers: { "content-type": "text/event-stream" }
        });
      }
    });
    const controlPlane = daemons.at(-1)?.controlPlane;
    if (controlPlane === undefined) {
      throw new Error("The daemon did not start.");
    }
    const endpoint = controlPlane.createProviderEndpoint({
      name: "OpenAI",
      preset: "openai",
      kind: "openai_compatible",
      baseUrl: "https://api.openai.com/v1",
      defaultModel: "gpt-4.1"
    });
    controlPlane.patchBot("mihari", { providerEndpointId: endpoint.id });
    const leak = /2026-tax-return-secret|owed 4242|<attachments>|scan\.png/;
    for (const botId of ["azusa", "mihari"]) {
      const { sessionId } = await controlPlane.captureInbox({
        botId,
        attachments: [
          {
            name: "2026-tax-return-secret.txt",
            mimeType: "text/plain",
            dataBase64: Buffer.from("owed 4242").toString("base64")
          }
        ]
      });
      await controlPlane.captureInbox({
        botId,
        sessionId,
        attachments: [{ name: "scan.png", mimeType: "image/png", dataBase64: png.toString("base64") }]
      });
      const detail = await (await fetch(`${url}/api/sessions/${sessionId}`)).text();
      expect(detail).toContain("Shared an attachment.");
      expect(detail).not.toMatch(leak);
      const events = await sendMessage(url, sessionId, "What did I send?");
      expect(events.at(-1)?.type).toBe("turn_completed");
    }
    expect(turns).toHaveLength(1);
    expect(turns[0]?.attachments).toBeUndefined();
    expect(turns[0]?.prompt).toContain("What did I send?");
    expect(turns[0]?.prompt).not.toMatch(leak);
    expect(turns[0]?.workingDirectory).toBeDefined();
    expect(readdirSync(turns[0]?.workingDirectory ?? "")).not.toContain(".attachments");
    expect(outbound).toHaveLength(1);
    expect(outbound[0]).toContain("What did I send?");
    expect(outbound[0]).not.toMatch(leak);
    expect(outbound[0]).not.toContain(png.toString("base64"));
  });

  it("advertises limits that one request can reach together, and enforces the total", async () => {
    const url = await start({ bearerToken: TOKEN });
    const template = (await readJson(
      await fetch(`${url}/api/inbox/shortcut-template`, { headers: auth })
    )) as {
      readonly limits: {
        readonly maxAttachments: number;
        readonly maxAttachmentBytes: number;
        readonly maxTotalAttachmentBytes: number;
        readonly maxRequestBodyBytes: number;
      };
    };
    const { limits } = template;
    expect(limits.maxAttachmentBytes).toBeLessThanOrEqual(limits.maxTotalAttachmentBytes);
    expect(Math.ceil(limits.maxTotalAttachmentBytes / 3) * 4 + 64 * 1024).toBeLessThanOrEqual(
      limits.maxRequestBodyBytes
    );
    const pdf = (bytes: number): string =>
      Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(bytes - 9, 0x20)]).toString("base64");
    const half = limits.maxTotalAttachmentBytes / 2;
    const capture = (sizes: readonly number[]) =>
      send(
        `${url}/api/inbox`,
        "POST",
        {
          attachments: sizes.map((size, index) => ({
            name: `${index}.pdf`,
            mimeType: "application/pdf",
            dataBase64: pdf(size)
          }))
        },
        auth
      );
    const tooMuch = await capture([half, half + 1]);
    expect(tooMuch.status).toBe(400);
    expect(await readJson(tooMuch)).toMatchObject({ error: { code: "invalid" } });
    expect((await capture([half, half])).status).toBe(201);
  });

  it("serves the iOS Shortcut template only with a token", async () => {
    const url = await start({ bearerToken: TOKEN });
    expect((await fetch(`${url}/api/inbox/shortcut-template`)).status).toBe(401);
    const template = await fetch(`${url}/api/inbox/shortcut-template`, { headers: auth });
    expect(template.status).toBe(200);
    expect(await readJson(template)).toMatchObject({
      endpoint: "/api/inbox",
      method: "POST",
      headers: { Authorization: "Bearer <token>", "Content-Type": "application/json" },
      body: { botId: "azusa", source: "ios_shortcut" },
      steps: expect.arrayContaining([expect.stringContaining("Share Sheet")])
    });
  });
});

describe("generated files over HTTP", () => {
  const auth = { Authorization: `Bearer ${TOKEN}` };
  const act = (action: object): string => `Here.\n\n\`\`\`requena-action\n${JSON.stringify(action)}\n\`\`\``;
  const replyWith = (...texts: readonly string[]): void => {
    const queue = [...texts];
    script = async function* () {
      yield { type: "text_delta", text: queue.shift() ?? "Done." };
      yield { type: "completed", estimatedInputTokens: 1, estimatedOutputTokens: 1 };
    };
  };
  const createFile = async (url: string, fields: object = {}): Promise<{ sessionId: string; file: GeneratedFileRecord }> => {
    const session = SessionRecordSchema.parse(
      await readJson(await send(`${url}/api/sessions`, "POST", { botIds: ["mio"] }, auth))
    );
    replyWith(
      act({ kind: "file_create", filename: "severance ñ.pdf", title: "Severance", format: "pdf", content: "owed 42x42", ...fields }),
      "Saved."
    );
    const stream = await send(
      `${url}/api/sessions/${session.id}/messages`,
      "POST",
      { content: "Go", acceptToolEvents: true },
      auth
    );
    await stream.text();
    const { files } = (await readJson(
      await fetch(`${url}/api/files?sessionId=${session.id}`, { headers: auth })
    )) as { files: GeneratedFileRecord[] };
    const [file] = files;
    if (file === undefined) {
      throw new Error("No file was created.");
    }
    return { sessionId: session.id, file: GeneratedFileRecordSchema.parse(file) };
  };

  it("lists, downloads as an inert attachment, and deletes with the token only", async () => {
    const url = await start({ bearerToken: TOKEN });
    const { sessionId, file } = await createFile(url);
    const fileUrl = `${url}/api/files/${file.id}`;
    for (const [path, method] of [
      [`${url}/api/files`, "GET"],
      [fileUrl, "GET"],
      [fileUrl, "DELETE"],
      [`${url}/api/files/nope`, "GET"]
    ] as const) {
      expect((await fetch(path, { method })).status).toBe(401);
    }
    const download = await fetch(fileUrl, { headers: auth });
    expect(download.status).toBe(200);
    expect(Object.fromEntries(download.headers)).toMatchObject({
      "content-type": "application/pdf",
      "content-length": String(file.sizeBytes),
      "content-disposition": 'attachment; filename="severance _.pdf"',
      "content-security-policy": "default-src 'none'; sandbox",
      "x-content-type-options": "nosniff",
      "cache-control": "private, no-store"
    });
    const bytes = Buffer.from(await download.arrayBuffer());
    expect(bytes.subarray(0, 8).toString()).toBe("%PDF-1.4");
    expect(bytes).toEqual(readFileSync(join(directory, "artifacts", sessionId, `${file.id}.pdf`)));

    expect((await fetch(`${url}/api/files/file_nope`, { headers: auth })).status).toBe(404);
    expect((await fetch(fileUrl, { method: "POST", headers: auth })).status).toBe(405);
    const deleted = await fetch(fileUrl, { method: "DELETE", headers: auth });
    expect([deleted.status, await deleted.json()]).toEqual([200, { deleted: true, id: file.id }]);
    expect(readdirSync(join(directory, "artifacts", sessionId))).toEqual([]);
    expect((await fetch(fileUrl, { headers: auth })).status).toBe(404);
    expect((await fetch(fileUrl, { method: "DELETE", headers: auth })).status).toBe(404);
    const audit = await (await fetch(`${url}/api/audit`, { headers: auth })).text();
    expect(audit).toContain(`Deleted generated file '${file.id}'`);
    expect(audit).not.toMatch(/severance/i);
  });

  it("quotes a hostile file name safely", async () => {
    const url = await start({ bearerToken: TOKEN });
    const { file } = await createFile(url, {
      filename: 'a"; filename="evil.html\r\nX-Bad: 1',
      format: "txt",
      content: "<script>alert(1)</script>"
    });
    const download = await fetch(`${url}/api/files/${file.id}`, { headers: auth });
    expect(download.headers.get("x-bad")).toBeNull();
    expect(download.headers.get("content-type")).toBe("text/plain");
    expect(download.headers.get("content-disposition")).toMatch(/^attachment; filename="[A-Za-z0-9._ -]+\.txt"$/);
  });

  it("closes the routes of a daemon without a token and hides files in its open ones", async () => {
    const first = await start({ bearerToken: TOKEN });
    const { sessionId } = await createFile(first);
    const governed = await (await fetch(`${first}/api/sessions/${sessionId}`, { headers: auth })).text();
    expect(governed).toMatch(/severance[\s\S]*42x42/);
    await daemons.pop()?.close();

    const url = await start();
    for (const method of ["GET", "DELETE"]) {
      expect((await fetch(`${url}/api/files/any`, { method })).status).toBe(401);
    }
    expect((await fetch(`${url}/api/files`)).status).toBe(401);
    turns = [];
    replyWith("Hi.");
    await sendMessage(url, sessionId, "What was in the file?");
    expect(turns[0]?.prompt).toContain("What was in the file?");
    expect(turns[0]?.prompt).not.toMatch(/severance|42x42/i);
    await send(`${url}/api/sessions/${sessionId}/compact`, "POST");
    for (const path of [`sessions/${sessionId}`, "sessions", "audit", "telemetry"]) {
      const body = await (await fetch(`${url}/api/${path}`)).text();
      expect(body, path).not.toMatch(/severance|42x42/i);
    }
    const detail = SessionDetailSchema.parse(
      await readJson(await fetch(`${url}/api/sessions/${sessionId}`))
    );
    expect(detail.messages.map(({ role, content }) => [role, content]).slice(0, 4)).toEqual([
      ["user", "Go"],
      ["assistant", "[A bot created a private file here.]"],
      ["tool", "[A bot created a private file here.]"],
      ["assistant", "Saved."]
    ]);
  });

  it("hides the cameo of a delegated file from the open routes", async () => {
    const first = await start({ bearerToken: TOKEN });
    const session = SessionRecordSchema.parse(
      await readJson(await send(`${first}/api/sessions`, "POST", { botIds: ["mio"] }, auth))
    );
    const sessionUrl = `/api/sessions/${session.id}`;
    replyWith(
      act({ kind: "delegate_to_bot", targetBotId: "mihari", task: "Write it." }),
      act({ kind: "file_create", filename: "a.md", format: "md", content: "owed 42x42" }),
      "Severance is 42x42.",
      "Saved."
    );
    const stream = await send(
      `${first}${sessionUrl}/messages`,
      "POST",
      { content: "Go", acceptToolEvents: true },
      auth
    );
    await stream.text();
    const governed = await (await fetch(`${first}${sessionUrl}`, { headers: auth })).text();
    const fileId = /file_[A-Za-z0-9-]+/.exec(governed)?.[0] ?? "";
    expect(governed).toContain("Severance is 42x42.");
    expect((await fetch(`${first}/api/files/${fileId}`, { headers: auth })).status).toBe(200);
    await daemons.pop()?.close();

    const url = await start();
    const open = async (): Promise<string> => (await fetch(`${url}${sessionUrl}`)).text();
    const before = await open();
    expect(before).toContain("[A bot created a private file here.]");
    turns = [];
    replyWith("Hi.");
    await sendMessage(url, session.id, "What was in the file?");
    const compacted = await (await send(`${url}${sessionUrl}/compact`, "POST")).text();
    expect(compacted).toContain("private file");
    for (const text of [before, turns[0]?.prompt ?? "", compacted, await open()]) {
      expect(text).not.toMatch(/Severance|42x42|fileIds/);
      expect(text).not.toContain(fileId);
    }
  });
});
