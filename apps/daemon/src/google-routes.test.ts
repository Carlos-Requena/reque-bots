import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderRegistry } from "@requena-bots/providers";
import { GoogleStatusSchema, StartGoogleResultSchema } from "@requena-bots/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGoogleRoutes } from "./google-routes.js";
import { createDaemonServer, type DaemonServer, type DaemonServerOptions } from "./index.js";
import type { RequestContext } from "./routing.js";

const TOKEN = "google-routes-owner-token";
const CLIENT = {
  clientId: "1234567890-abcdef.apps.googleusercontent.com",
  clientSecret: "GOCSPX-client-secret-value"
};
const ROUTES = [
  ["GET", "/api/google", undefined],
  ["POST", "/api/google/configure", CLIENT],
  ["POST", "/api/google/start", { services: ["gmail"] }],
  ["POST", "/api/google/cancel", {}],
  ["POST", "/api/google/disconnect", {}]
] as const;

let directory: string;
let daemons: DaemonServer[];

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "requena-google-routes-"));
  daemons = [];
});

afterEach(async () => {
  await Promise.all(daemons.map((daemon) => daemon.close()));
  rmSync(directory, { recursive: true, force: true });
});

async function listen(options: Partial<DaemonServerOptions> = {}): Promise<DaemonServer & { url: string }> {
  const daemon = createDaemonServer({
    databasePath: join(directory, `daemon-${daemons.length}.sqlite`),
    config: { port: 0 },
    bearerToken: TOKEN,
    providers: new ProviderRegistry(),
    egressResolver: async () => ["93.184.216.34"],
    egressTransport: async ({ url, body }) => {
      if (url !== "https://oauth2.googleapis.com/token") {
        return new Response("{}");
      }
      const claims = {
        iss: "https://accounts.google.com",
        aud: new URLSearchParams(body).get("client_id"),
        exp: Date.now() / 1000 + 600,
        sub: "subject-1",
        email: "owner@example.com",
        email_verified: true
      };
      return Response.json({
        access_token: "ya29.daemon-access",
        refresh_token: "1//daemon-refresh",
        token_type: "Bearer",
        expires_in: 3600,
        scope: "openid https://www.googleapis.com/auth/gmail.readonly",
        id_token: `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`
      });
    },
    ...options
  });
  daemons.push(daemon);
  return { ...daemon, url: (await daemon.listen()).url };
}

function call(url: string, method: string, body?: unknown, token?: string): Promise<Response> {
  return fetch(url, {
    method,
    headers: {
      ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }),
      ...(body === undefined ? {} : { "Content-Type": "application/json" })
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}

describe("Google daemon routes", () => {
  it("accepts only the owner token, even under the test flag for tokenless daemons", async () => {
    const guarded = await listen();
    const tokenless = await listen({
      bearerToken: undefined,
      dangerouslyAllowUnauthenticatedGovernedRoutesForTests: true
    });
    for (const [method, path, body] of ROUTES) {
      expect((await call(guarded.url + path, method, body)).status).toBe(401);
      expect((await call(guarded.url + path, method, body, "wrong")).status).toBe(401);
      expect((await call(tokenless.url + path, method, body)).status).toBe(401);
      expect((await call(tokenless.url + path, method, body, TOKEN)).status).toBe(401);
    }
    expect(guarded.controlPlane.google.status().configured).toBe(false);
  });

  it("refuses a credential that the dispatcher verified but that is not the owner token", async () => {
    const daemon = await listen();
    const context = {
      hasVerifiedBearer: true,
      isAuthenticated: true,
      hasGovernedAccess: true,
      presentedBearer: "paired-device-token"
    } as RequestContext;
    for (const { handle } of createGoogleRoutes(daemon.controlPlane, TOKEN)) {
      expect(() => handle(context)).toThrow(expect.objectContaining({ code: "forbidden" }));
    }
  });

  it("follows the client contract from configuration to disconnection", async () => {
    const { url } = await listen();
    const read = async (method: string, path: string, body?: unknown): Promise<unknown> => {
      const response = await call(url + path, method, body, TOKEN);
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).not.toMatch(/GOCSPX|ya29|1\/\//);
      return JSON.parse(text);
    };
    const idle = { configured: false, connected: false, services: [], pending: false };
    expect(await read("GET", "/api/google")).toEqual(idle);
    expect(await read("POST", "/api/google/configure", CLIENT)).toEqual({ ...idle, configured: true });

    const started = StartGoogleResultSchema.parse(
      await read("POST", "/api/google/start", { services: ["gmail"] })
    );
    expect(await read("GET", "/api/google")).toMatchObject({ pending: true });
    expect(await read("POST", "/api/google/cancel", {})).toMatchObject({ pending: false });
    const { searchParams: stale } = new URL(started.url);
    await expect(fetch(stale.get("redirect_uri") ?? "")).rejects.toThrow();

    const again = StartGoogleResultSchema.parse(
      await read("POST", "/api/google/start", { services: ["gmail"] })
    );
    const { searchParams: query } = new URL(again.url);
    const landing = await fetch(
      `${query.get("redirect_uri")}/?state=${query.get("state")}&code=4/0Acode`,
      { redirect: "error" }
    );
    expect(landing.status).toBe(200);
    await expect
      .poll(async () => GoogleStatusSchema.parse(await read("GET", "/api/google")))
      .toEqual({
        configured: true,
        connected: true,
        services: ["gmail"],
        email: "owner@example.com",
        pending: false
      });
    expect(await read("POST", "/api/google/disconnect", {})).toEqual({ ...idle, configured: true });
  });

  it("rejects malformed input without repeating it", async () => {
    const { url } = await listen();
    for (const [path, body] of [
      ["configure", { ...CLIENT, clientId: "GOCSPX-pasted-in-the-wrong-field" }],
      ["configure", { ...CLIENT, authUri: "https://evil.example.com" }],
      ["start", { services: [] }],
      ["start", { services: ["gmail", "gmail"] }],
      ["start", { services: ["admin"] }],
      ["start", { services: ["gmail"], redirectUri: "https://evil.example.com" }],
      ["cancel", { force: true }],
      ["disconnect", { force: true }]
    ] as const) {
      const response = await call(`${url}/api/google/${path}`, "POST", body, TOKEN);
      expect([path, response.status]).toEqual([path, 400]);
      expect(await response.text()).not.toMatch(/GOCSPX|evil\.example/);
    }
    expect((await call(`${url}/api/google/start`, "POST", { services: ["gmail"] }, TOKEN)).status).toBe(409);
    expect((await call(`${url}/api/google`, "DELETE", undefined, TOKEN)).status).toBe(405);
  });
});
