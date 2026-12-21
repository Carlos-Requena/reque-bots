import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request as httpRequest, type ClientRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderRegistry } from "@requena-bots/providers";
import {
  PairingClaimResponseSchema,
  PairingPollResponseSchema,
  PairingStartResponseSchema,
  PairingStateSchema,
  SessionDetailSchema,
  SessionRecordSchema,
  TailscaleStatusSchema,
  type PairingState,
  type SubscriptionProvider
} from "@requena-bots/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDaemonServer, type DaemonServer, type DaemonServerOptions } from "./index.js";

const TAILSCALE_ROUTES = [
  ["GET", "/api/pairing/tailscale"],
  ["POST", "/api/pairing/tailscale/enable"],
  ["POST", "/api/pairing/tailscale/disable"]
] as const;

const TOKEN = "correct-horse-battery-staple";
const OWNER = { Authorization: `Bearer ${TOKEN}` };

let directory = "";
let daemons: DaemonServer[] = [];
let logged: unknown[] = [];
let releaseTurn: () => void = () => undefined;

function fakeProviders(): ProviderRegistry {
  const registry = new ProviderRegistry();
  const providers: readonly SubscriptionProvider[] = ["codex", "claude", "antigravity"];
  for (const provider of providers) {
    registry.register({
      provider,
      async checkHealth() {
        return { provider, available: true, binaryOrSdk: "fake", detail: "fake" };
      },
      async *runTurn() {
        yield { type: "text_delta", text: "first" };
        await new Promise<void>((resolve) => {
          releaseTurn = resolve;
        });
        yield { type: "completed", estimatedInputTokens: 1, estimatedOutputTokens: 1 };
      }
    });
  }
  return registry;
}

async function start(options: Partial<DaemonServerOptions> = {}): Promise<string> {
  const daemon = createDaemonServer({
    databasePath: join(directory, "daemon.sqlite"),
    providers: fakeProviders(),
    bearerToken: TOKEN,
    logError: (error) => logged.push(error),
    ...options,
    config: { port: 0, ...options.config }
  });
  daemons.push(daemon);
  return (await daemon.listen()).url;
}

function send(
  url: string,
  method: string,
  body?: unknown,
  headers: Record<string, string> = {}
): Promise<Response> {
  return fetch(url, {
    method,
    headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}

async function ownerState(url: string): Promise<PairingState> {
  const response = await send(`${url}/api/pairing`, "GET", undefined, OWNER);
  expect(response.status).toBe(200);
  return PairingStateSchema.parse(await response.json());
}

async function pair(url: string): Promise<{
  readonly id: string;
  readonly headers: Record<string, string>;
}> {
  const started = PairingStartResponseSchema.parse(
    await (await send(`${url}/api/pairing/start`, "POST", {}, OWNER)).json()
  );
  const claimed = PairingClaimResponseSchema.parse(
    await (
      await send(`${url}/api/pairing/claim`, "POST", { ticket: started.ticket, name: "Phone" })
    ).json()
  );
  expect((await ownerState(url)).pending?.claim?.code).toBe(claimed.code);
  const poll = async (): Promise<unknown> =>
    (await send(`${url}/api/pairing/poll`, "POST", { pollToken: claimed.pollToken })).json();
  expect(PairingPollResponseSchema.parse(await poll())).toEqual({ status: "pending" });
  const approved = await send(
    `${url}/api/pairing/approve`,
    "POST",
    { id: started.id, code: claimed.code },
    OWNER
  );
  const id = PairingStateSchema.parse(await approved.json()).devices.at(-1)?.id ?? "";
  const delivered = PairingPollResponseSchema.parse(await poll());
  if (delivered.status !== "approved") {
    throw new Error("The pairing was not approved.");
  }
  expect(delivered.token).not.toBe(TOKEN);
  return { id, headers: { Authorization: `Bearer ${delivered.token}` } };
}

async function revoke(url: string, id: string): Promise<void> {
  const response = await send(`${url}/api/pairing/revoke`, "POST", { id }, OWNER);
  expect(PairingStateSchema.parse(await response.json()).devices).toEqual([]);
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "requena-pairing-routes-"));
  logged = [];
});

afterEach(async () => {
  releaseTurn();
  await Promise.all(daemons.map((daemon) => daemon.close()));
  daemons = [];
  rmSync(directory, { recursive: true, force: true });
});

describe("pairing routes", () => {
  it("fails closed on a daemon without a token", async () => {
    const url = await start({
      bearerToken: undefined,
      dangerouslyAllowUnauthenticatedGovernedRoutesForTests: true
    });
    expect((await send(`${url}/api/pairing`, "GET")).status).toBe(401);
    expect((await send(`${url}/api/pairing/start`, "POST", {})).status).toBe(401);
    expect((await send(`${url}/api/google`, "GET", undefined, OWNER)).status).toBe(401);
    const claim = await send(`${url}/api/pairing/claim`, "POST", {
      ticket: "a".repeat(43),
      name: "Phone"
    });
    expect(claim.status).toBe(404);
  });

  it("opens only the claim and poll requests to anonymous callers", async () => {
    const url = await start();
    for (const [method, path] of [
      ["GET", "/api/pairing"],
      ["GET", "/api/pairing/claim"],
      ["GET", "/api/pairing/poll"],
      ["POST", "/api/pairing/start"],
      ["POST", "/api/pairing/approve"],
      ["POST", "/api/pairing/cancel"],
      ["POST", "/api/pairing/revoke"],
      ["POST", "/api/pairing/claim/"],
      ["POST", "/api/pairing/cl%61im"],
      ["POST", "/api/%70airing/poll"],
      ["GET", "/api/bots"],
      ["GET", "/api/google"]
    ] as const) {
      const response = await send(`${url}${path}`, method, method === "POST" ? {} : undefined);
      expect([path, response.status]).toEqual([path, 401]);
    }
  });

  it("gives a paired device the bots and governed routes but never pairing or Google", async () => {
    const url = await start();
    const device = await pair(url);

    for (const path of ["/api/bots", "/api/rules", "/api/vault/secrets", "/api/approvals"]) {
      const response = await send(`${url}${path}`, "GET", undefined, device.headers);
      expect([path, response.status]).toEqual([path, 200]);
    }
    const health = await send(`${url}/api/health`, "GET", undefined, device.headers);
    expect(await health.json()).toMatchObject({ authenticated: true });

    for (const [method, path] of [
      ["GET", "/api/pairing"],
      ["GET", "/api/pairing/"],
      ["GET", "/api/%70airing"],
      ["POST", "/api/pairing/start"],
      ["POST", "/api/pairing/%61pprove"],
      ["POST", "/api/pairing/cancel"],
      ["POST", "/api/pairing/revoke"],
      ["GET", "/api/google"],
      ["GET", "/api/google/status"],
      ["POST", "/api/%67oogle/connect"],
      ["DELETE", "/api/g%6Fogle"],
      ["GET", "/%61pi/google?x=1"]
    ] as const) {
      const response = await send(
        `${url}${path}`,
        method,
        method === "POST" ? {} : undefined,
        device.headers
      );
      expect([path, response.status]).toEqual([path, 403]);
    }
    expect((await ownerState(url)).devices).toHaveLength(1);
  });

  it("revokes immediately and keeps a paired device across a restart", async () => {
    const url = await start();
    const device = await pair(url);
    await daemons.pop()?.close();

    const restarted = await start();
    const bots = (): Promise<Response> =>
      send(`${restarted}/api/bots`, "GET", undefined, device.headers);
    expect((await bots()).status).toBe(200);
    await revoke(restarted, device.id);
    expect((await bots()).status).toBe(401);
  });

  it("drops the open stream of a revoked device and still persists the turn", async () => {
    const url = await start();
    const device = await pair(url);
    const session = SessionRecordSchema.parse(
      await (
        await send(`${url}/api/sessions`, "POST", { botIds: ["mio"] }, device.headers)
      ).json()
    );
    const stream = await send(
      `${url}/api/sessions/${session.id}/messages`,
      "POST",
      { content: "Go" },
      device.headers
    );
    const reader = stream.body?.getReader();
    expect((await reader?.read())?.done).toBe(false);

    await revoke(url, device.id);
    await expect(
      (async () => {
        while ((await reader?.read())?.done === false);
      })()
    ).rejects.toThrow();

    releaseTurn();
    await expect
      .poll(async () => {
        const response = await send(`${url}/api/sessions/${session.id}`, "GET", undefined, OWNER);
        return SessionDetailSchema.parse(await response.json()).messages.map(
          (message) => message.role
        );
      })
      .toEqual(["user", "assistant"]);
  });

  it("withholds an in-flight JSON result when the device was revoked", async () => {
    const providers = fakeProviders();
    let enter!: () => void;
    let release!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const released = new Promise<void>(resolve => { release = resolve; });
    const adapter = providers.get("codex");
    adapter.subscription = async () => {
      enter();
      await released;
      return {models:[{id:"private-result", efforts:[]}], windows:[], checkedAt:Date.now()};
    };
    const url = await start({providers});
    const device = await pair(url);
    const result = send(url + "/api/subscriptions/codex", "GET", undefined, device.headers);
    await entered;
    try { await revoke(url, device.id); } finally { release(); }
    const response = await result;
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain("private-result");
  });

  it("refuses a request whose body arrives after the revocation", async () => {
    const url = await start();
    const device = await pair(url);
    const body = JSON.stringify({ botIds: ["mio"] });
    const request: ClientRequest = httpRequest(`${url}/api/sessions`, {
      method: "POST",
      headers: {
        ...device.headers,
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body),
        Expect: "100-continue"
      }
    });
    const answered = once(request, "response") as Promise<[IncomingMessage]>;
    request.flushHeaders();
    await once(request, "continue");
    await revoke(url, device.id);
    request.end(body);

    const [response] = await answered;
    response.resume();
    expect(response.statusCode).toBe(401);
    const sessions = await send(`${url}/api/sessions`, "GET", undefined, OWNER);
    expect(await sessions.json()).toEqual({ sessions: [] });
  });

  it("rate limits bad claims and bounds the public body", async () => {
    const url = await start();
    const claim = (body: unknown): Promise<Response> =>
      send(`${url}/api/pairing/claim`, "POST", body);
    expect((await claim({ ticket: "a".repeat(8_000), name: "Phone" })).status).toBe(413);
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect((await claim({ ticket: "a".repeat(43), name: "Phone" })).status).toBe(404);
    }
    const limited = await claim({ ticket: "a".repeat(43), name: "Phone" });
    expect(limited.status).toBe(429);
    expect(await limited.json()).toMatchObject({ error: { code: "rate_limited" } });
    expect((await pair(url)).id).toBeTruthy();
    expect((await claim({ ticket: "b".repeat(43), name: "Phone" })).status).toBe(429);
  });

  it("keeps the origin policy on the public requests", async () => {
    const url = await start();
    const foreign = await send(
      `${url}/api/pairing/claim`,
      "POST",
      {},
      { Origin: "https://evil.example" }
    );
    expect(foreign.status).toBe(403);
    const preflight = await send(`${url}/api/pairing/poll`, "OPTIONS", undefined, {
      Origin: "http://localhost:5173"
    });
    expect(preflight.status).toBe(204);
  });

  it("keeps tokens out of the audit and the logs", async () => {
    const url = await start();
    const device = await pair(url);
    const audit = await (await send(`${url}/api/audit`, "GET", undefined, OWNER)).text();
    expect(audit).toContain("device_pairing");
    expect(audit).not.toContain(device.headers["Authorization"]?.slice("Bearer ".length));
    expect(audit).not.toContain(TOKEN);
    expect(logged).toEqual([]);
  });

  it("stops a paired device from defining MCP servers while stdio is allowed", async () => {
    const url = await start({ allowStdioMcpServers: true });
    const device = await pair(url);
    for (const [method, path] of [
      ["POST", "/api/mcp/servers"],
      ["PATCH", "/api/mcp/servers/any"],
      ["DELETE", "/api/mcp/servers/any"],
      ["POST", "/api/integrations/install"]
    ] as const) {
      const response = await send(`${url}${path}`, method, {}, device.headers);
      expect([path, response.status]).toEqual([path, 403]);
    }
    expect((await send(`${url}/api/mcp/servers`, "GET", undefined, device.headers)).status).toBe(
      200
    );
    const discover = url + "/api/mcp/servers/unknown/discover";
    expect((await send(discover, "POST", {apply:true}, device.headers)).status).toBe(403);
    expect((await send(discover, "POST", {apply:false}, device.headers)).status).toBe(404);
    expect((await send(`${url}/api/mcp/servers`, "POST", {}, OWNER)).status).toBe(400);
  });

  it("lets a paired device define MCP servers when stdio is off", async () => {
    const url = await start();
    const device = await pair(url);
    expect((await send(`${url}/api/mcp/servers`, "POST", {}, device.headers)).status).toBe(400);
  });

  it("opens the Tailscale routes to the owner only", async () => {
    const commands: (readonly string[])[] = [];
    const url = await start({
      runTailscale: async (args) => {
        commands.push(args);
        return undefined;
      }
    });
    const device = await pair(url);
    const statusOf = async (
      method: string,
      path: string,
      headers?: Record<string, string>
    ): Promise<number> =>
      (await send(`${url}${path}`, method, method === "POST" ? {} : undefined, headers)).status;

    for (const [method, path] of [
      ...TAILSCALE_ROUTES,
      ["POST", "/api/%70airing/tailscale/%65nable"]
    ] as const) {
      expect([path, await statusOf(method, path)]).toEqual([path, 401]);
      expect([path, await statusOf(method, path, device.headers)]).toEqual([path, 403]);
    }
    expect(commands).toEqual([]);
    for (const [method, path] of TAILSCALE_ROUTES) {
      expect([path, await statusOf(method, path, OWNER)]).toEqual([path, 200]);
    }
  });

  it("serves the port that the daemon really bound, and nothing from the request", async () => {
    let proxy: string | undefined;
    const mutations: (readonly string[])[] = [];
    const url = await start({
      runTailscale: async (args) => {
        const answer = (value: unknown) => ({
          exitCode: 0,
          stdout: JSON.stringify(value),
          stderr: ""
        });
        if (args[0] === "status") {
          return answer({
            BackendState: "Running",
            Self: { DNSName: "mac.tail1.ts.net." },
            CurrentTailnet: { MagicDNSEnabled: true },
            CertDomains: ["mac.tail1.ts.net"]
          });
        }
        if (args[1] === "status") {
          return answer(
            proxy === undefined
              ? {}
              : {
                  TCP: { "443": { HTTPS: true } },
                  Web: { "mac.tail1.ts.net:443": { Handlers: { "/": { Proxy: proxy } } } }
                }
          );
        }
        mutations.push(args);
        proxy = args.at(-1) === "off" ? undefined : `http://127.0.0.1:${args.at(-1)}`;
        return answer({});
      }
    });
    const port = Number(new URL(url).port);

    for (const action of ["enable", "disable"]) {
      const path = `${url}/api/pairing/tailscale/${action}`;
      for (const body of [{ port: 22 }, { url: "https://evil.ts.net" }, [], "4781"]) {
        expect((await send(path, "POST", body, OWNER)).status).toBe(400);
      }
    }
    expect(mutations).toEqual([]);

    const enabled = await send(`${url}/api/pairing/tailscale/enable`, "POST", {}, OWNER);
    expect(TailscaleStatusSchema.parse(await enabled.json())).toEqual({
      status: "ready",
      installed: true,
      running: true,
      serving: true,
      url: "https://mac.tail1.ts.net",
      daemonPort: port,
      proxiedTarget: `http://127.0.0.1:${port}`,
      serveMode: "background"
    });
    expect(mutations).toEqual([["serve", "--bg", "--yes", String(port)]]);

    const disabled = await send(`${url}/api/pairing/tailscale/disable`, "POST", undefined, OWNER);
    expect(TailscaleStatusSchema.parse(await disabled.json()).status).toBe("serve_inactive");
  });

  it("refuses Tailscale setup on a daemon that listens beyond loopback", async () => {
    const commands: (readonly string[])[] = [];
    const url = await start({
      config: { bindHost: "0.0.0.0" },
      allowInsecureLanForTests: true,
      runTailscale: async (args) => {
        commands.push(args);
        return undefined;
      }
    });
    for (const [method, path] of TAILSCALE_ROUTES) {
      const response = await send(`${url}${path}`, method, undefined, OWNER);
      expect([path, response.status]).toEqual([path, 409]);
    }
    expect(commands).toEqual([]);
  });

  it("refuses Tailscale setup on a loopback daemon with its own certificate", async () => {
    const keyPath = join(directory, "key.pem");
    const certPath = join(directory, "cert.pem");
    execFileSync(
      "openssl",
      [
        ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1"],
        ...["-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"],
        ...["-keyout", keyPath, "-out", certPath]
      ],
      { stdio: "ignore" }
    );
    const cert = readFileSync(certPath);
    const commands: (readonly string[])[] = [];
    const url = await start({
      config: { bindHost: "127.0.0.1" },
      tls: { cert, key: readFileSync(keyPath) },
      runTailscale: async (args) => {
        commands.push(args);
        return undefined;
      }
    });
    expect(url).toMatch(/^https:\/\/127\.0\.0\.1:/);
    for (const [method, path] of TAILSCALE_ROUTES) {
      const answer = await new Promise<{ status: number | undefined; body: string }>(
        (resolve, reject) => {
          const request = httpsRequest(
            `${url}${path}`,
            { method, headers: OWNER, ca: cert, agent: false },
            (response) => {
              let body = "";
              response.setEncoding("utf8");
              response.on("data", (chunk: string) => (body += chunk));
              response.on("end", () => resolve({ status: response.statusCode, body }));
              response.on("error", reject);
            }
          );
          request.on("error", reject);
          request.end();
        }
      );
      expect([path, answer.status]).toEqual([path, 409]);
      expect(JSON.parse(answer.body)).toMatchObject({ error: { code: "conflict" } });
    }
    expect(commands).toEqual([]);
  });
});
