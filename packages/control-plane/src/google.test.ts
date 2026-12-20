import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ProviderRegistry } from "@requena-bots/providers";
import type { GoogleService, GoogleStatus, McpInvocationOutcome } from "@requena-bots/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DurableControlPlane,
  GOOGLE_SIGN_IN_TTL_MS,
  type DurableControlPlaneOptions,
  type PinnedEgressRequest
} from "./index.js";

const CLIENT = {
  clientId: "1234567890-abcdef.apps.googleusercontent.com",
  clientSecret: "GOCSPX-client-secret-value"
};
const CODE = "4/0AauthorizationCodeValue";
const SCOPES: Readonly<Record<GoogleService, string>> = {
  gmail: "https://www.googleapis.com/auth/gmail.readonly",
  calendar: "https://www.googleapis.com/auth/calendar.events.readonly",
  drive: "https://www.googleapis.com/auth/drive.metadata.readonly"
};
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const SECRET_RE = /GOCSPX|ya29|1\/\/refresh|4\/0Aauthorization/;

let directory: string;
let databasePath: string;
let nowMs: number;
let planes: DurableControlPlane[];
let requests: PinnedEgressRequest[];
let account: { sub: string; email: string };
let issued: number;
let respond: (request: PinnedEgressRequest) => Response | Promise<Response> | undefined;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

function form(request: PinnedEgressRequest | undefined): URLSearchParams {
  return new URLSearchParams(request?.body ?? "");
}

function idToken(claims: Readonly<Record<string, unknown>> = {}): string {
  const payload = {
    iss: "https://accounts.google.com",
    aud: CLIENT.clientId,
    exp: nowMs / 1000 + 3600,
    email_verified: true,
    ...account,
    ...claims
  };
  return `h.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.s`;
}

function tokenAnswer(overrides: Readonly<Record<string, unknown>> = {}): Response {
  issued += 1;
  return json({
    access_token: `ya29.access-${issued}`,
    refresh_token: `1//refresh-${issued}`,
    token_type: "Bearer",
    expires_in: 3600,
    scope: ["openid", ...Object.values(SCOPES)].join(" "),
    id_token: idToken(),
    ...overrides
  });
}

function google(request: PinnedEgressRequest): Response {
  if (request.url === TOKEN_URL) {
    return form(request).get("grant_type") === "refresh_token"
      ? tokenAnswer({ refresh_token: undefined, id_token: undefined })
      : tokenAnswer();
  }
  return json({});
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "requena-google-"));
  databasePath = join(directory, "control-plane.sqlite");
  nowMs = Date.parse("2026-12-17T10:00:00.000Z");
  planes = [];
  requests = [];
  issued = 0;
  account = { sub: "subject-1", email: "owner@example.com" };
  respond = () => undefined;
});

afterEach(async () => {
  await Promise.all(planes.map((plane) => plane.close().catch(() => undefined)));
  rmSync(directory, { recursive: true, force: true });
});

function open(options: Partial<DurableControlPlaneOptions> = {}): DurableControlPlane {
  const plane = new DurableControlPlane({
    databasePath,
    providers: new ProviderRegistry(),
    now: () => new Date(nowMs),
    egressResolver: async () => ["93.184.216.34"],
    egressTransport: async (request) => {
      requests.push(request);
      return (await respond(request)) ?? google(request);
    },
    ...options
  });
  planes.push(plane);
  return plane;
}

interface Hit {
  readonly status: number | undefined;
  readonly headers: Readonly<Record<string, unknown>>;
  readonly body: string;
}

function hit(
  redirectUri: string,
  path: string,
  options: { readonly method?: string; readonly host?: string } = {}
): Promise<Hit> {
  const { port, host } = new URL(redirectUri);
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path,
        method: options.method ?? "GET",
        headers: { host: options.host ?? host },
        agent: false
      },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => (body += chunk));
        response.on("end", () =>
          resolve({ status: response.statusCode, headers: response.headers, body })
        );
      }
    );
    request.on("error", reject);
    request.end();
  });
}

interface Started {
  readonly query: URLSearchParams;
  readonly redirectUri: string;
  readonly state: string;
}

async function start(
  plane: DurableControlPlane,
  services: GoogleService[] = ["gmail", "calendar", "drive"]
): Promise<Started> {
  const { url } = await plane.google.start({ services });
  const query = new URL(url).searchParams;
  return {
    query,
    redirectUri: query.get("redirect_uri") ?? "",
    state: query.get("state") ?? ""
  };
}

async function settle(plane: DurableControlPlane): Promise<GoogleStatus> {
  await expect.poll(() => plane.google.status().pending).toBe(false);
  return plane.google.status();
}

async function connect(
  plane: DurableControlPlane,
  services?: GoogleService[]
): Promise<GoogleStatus> {
  if (!plane.google.status().configured) {
    plane.google.configure(CLIENT);
  }
  const { redirectUri, state } = await start(plane, services);
  expect((await hit(redirectUri, `/?state=${state}&code=${CODE}`)).status).toBe(200);
  return settle(plane);
}

let calls = 0;

function invoke(
  plane: DurableControlPlane,
  serverId: string,
  toolName: string,
  args: Readonly<Record<string, unknown>> = {},
  extra: { readonly sessionId?: string; readonly isProactiveBackground?: boolean } = {}
): Promise<McpInvocationOutcome> {
  calls += 1;
  return plane.invokeMcpTool(serverId, {
    sessionId: extra.sessionId ?? plane.createSession({ botIds: ["azusa"] }).id,
    turnId: `turn-${calls}`,
    toolCallId: `call-${calls}`,
    botId: "azusa",
    toolName,
    arguments: { ...args },
    isProactiveBackground: extra.isProactiveBackground ?? false
  });
}

function readResult(outcome: McpInvocationOutcome): Readonly<Record<string, unknown>> {
  if (outcome.status !== "completed") {
    throw new Error("The call did not complete.");
  }
  const [content] = outcome.result["content"] as { text: string }[];
  return JSON.parse(content?.text ?? "") as Readonly<Record<string, unknown>>;
}

function apiRequests(): PinnedEgressRequest[] {
  return requests.filter(({ url }) => !url.startsWith("https://oauth2."));
}

describe("Google sign-in", () => {
  it("uses the documented Desktop flow with PKCE, state, and only the selected scopes", async () => {
    const plane = open();
    expect(plane.google.status()).toEqual({
      configured: false,
      connected: false,
      services: [],
      pending: false
    });
    await expect(plane.google.start({ services: ["gmail"] })).rejects.toMatchObject({
      code: "conflict"
    });
    expect(plane.google.configure(CLIENT)).toMatchObject({ configured: true, connected: false });

    const { url } = await plane.google.start({ services: ["calendar"] });
    const target = new URL(url);
    const query = Object.fromEntries(target.searchParams);
    expect(target.origin + target.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(query).toMatchObject({
      client_id: CLIENT.clientId,
      response_type: "code",
      scope: `openid email ${SCOPES.calendar}`,
      code_challenge_method: "S256",
      access_type: "offline"
    });
    expect(query["redirect_uri"]).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(query["state"]).toMatch(/^[\w-]{43}$/);
    expect(url).not.toContain(CLIENT.clientSecret);
    expect(plane.google.status().pending).toBe(true);

    const redirectUri = query["redirect_uri"] ?? "";
    const answer = await hit(redirectUri, `/?state=${query["state"]}&code=${CODE}&iss=https://accounts.google.com`);
    expect(answer.status).toBe(200);
    expect(answer.headers).toMatchObject({
      "cache-control": "no-store",
      "referrer-policy": "no-referrer"
    });
    expect(answer.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(answer.headers).not.toHaveProperty("location");
    expect(answer.body).not.toContain(CODE);
    expect(answer.body).not.toContain(query["state"]);

    expect(await settle(plane)).toEqual({
      configured: true,
      connected: true,
      services: ["calendar"],
      email: "owner@example.com",
      pending: false
    });
    const exchange = requests.find((request) => request.url === TOKEN_URL);
    const fields = Object.fromEntries(form(exchange));
    expect(exchange?.method).toBe("POST");
    expect(fields).toMatchObject({
      client_id: CLIENT.clientId,
      client_secret: CLIENT.clientSecret,
      grant_type: "authorization_code",
      code: CODE,
      redirect_uri: redirectUri
    });
    expect(
      createHash("sha256").update(fields["code_verifier"] ?? "").digest("base64url")
    ).toBe(query["code_challenge"]);
    expect(plane.listMcpServers().map(({ id }) => id)).toEqual(["google-direct-calendar"]);
    await expect(hit(redirectUri, "/")).rejects.toThrow();
  });

  it("refuses forged callbacks without ending the sign-in, then accepts the state once", async () => {
    const plane = open();
    plane.google.configure(CLIENT);
    const { redirectUri, state } = await start(plane);
    const { port } = new URL(redirectUri);
    const good = `/?state=${state}&code=${CODE}`;
    const forged: readonly (readonly [string, Parameters<typeof hit>[2], number])[] = [
      [good, { host: `localhost:${port}` }, 421],
      [good, { host: "127.0.0.1" }, 421],
      [good, { host: `evil.example.com:${port}` }, 421],
      [good, { method: "POST" }, 405],
      [good, { method: "HEAD" }, 405],
      [`/callback?state=${state}&code=${CODE}`, {}, 404],
      [`//evil.example.com/?state=${state}&code=${CODE}`, {}, 404],
      [`http://evil.example.com/?state=${state}&code=${CODE}`, {}, 404],
      ["/favicon.ico", {}, 404],
      ["/", {}, 400],
      [`/?code=${CODE}`, {}, 400],
      [`/?state=wrong&code=${CODE}`, {}, 400],
      [`/?state=wrong&error=access_denied`, {}, 400],
      [`${good}&state=${state}`, {}, 400],
      [`${good}&code=other`, {}, 400]
    ];
    for (const [path, options, status] of forged) {
      const answer = await hit(redirectUri, path, options);
      expect([path, answer.status]).toEqual([path, status]);
      expect(answer.body).not.toContain("evil");
    }
    expect(requests).toHaveLength(0);
    expect(plane.google.status().pending).toBe(true);

    const raced = await Promise.allSettled([hit(redirectUri, good), hit(redirectUri, good)]);
    const statuses = raced.map((item) => (item.status === "fulfilled" ? item.value.status : 0));
    expect(statuses.filter((status) => status === 200)).toHaveLength(1);
    expect((await settle(plane)).connected).toBe(true);
    expect(requests.filter(({ url }) => url === TOKEN_URL)).toHaveLength(1);
  });

  it.each([
    ["error=access_denied", "Google access was declined."],
    ["error=%3Cscript%3E", "Google refused the sign-in."],
    [`code=${CODE}&iss=https://evil.example.com`, "The Google sign-in answer was not valid."],
    ["code=a%0Ab", "The Google sign-in answer was not valid."],
    ["", "The Google sign-in answer was not valid."]
  ])("ends the sign-in on '%s' without contacting Google", async (answer, error) => {
    const plane = open();
    plane.google.configure(CLIENT);
    const { redirectUri, state } = await start(plane);
    await hit(redirectUri, `/?state=${state}&${answer}`);
    expect(plane.google.status()).toMatchObject({ connected: false, pending: false, error });
    expect(requests).toHaveLength(0);
  });

  it("expires, cancels, and replaces a sign-in", async () => {
    const plane = open();
    plane.google.configure(CLIENT);
    const expired = await start(plane);
    nowMs += GOOGLE_SIGN_IN_TTL_MS;
    const late = await hit(expired.redirectUri, `/?state=${expired.state}&code=${CODE}`);
    expect(late.status).toBe(400);
    expect(plane.google.status()).toMatchObject({ pending: false, error: expect.stringContaining("expired") });

    const cancelled = await start(plane);
    expect(plane.google.status()).not.toHaveProperty("error");
    expect(plane.google.cancel().pending).toBe(false);
    await expect(hit(cancelled.redirectUri, "/")).rejects.toThrow();

    const replaced = await start(plane);
    const current = await start(plane);
    expect(current.state).not.toBe(replaced.state);
    await expect(hit(replaced.redirectUri, "/")).rejects.toThrow();
    expect((await hit(current.redirectUri, `/?state=${replaced.state}&code=${CODE}`)).status).toBe(400);

    const raced = await Promise.allSettled([start(plane), start(plane)]);
    expect(raced.map(({ status }) => status).toSorted()).toEqual(["fulfilled", "rejected"]);
    expect(requests).toHaveLength(0);
  });

  it("discards and revokes a grant that arrives after the owner cancelled", async () => {
    const plane = open();
    plane.google.configure(CLIENT);
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    respond = async (request) => {
      await held;
      return google(request);
    };
    const { redirectUri, state } = await start(plane);
    await hit(redirectUri, `/?state=${state}&code=${CODE}`);
    nowMs += GOOGLE_SIGN_IN_TTL_MS;
    expect(plane.google.status().pending).toBe(true);
    plane.google.cancel();
    release();
    await expect.poll(() => requests.at(-1)?.url).toBe(REVOKE_URL);
    expect(form(requests.at(-1)).get("token")).toBe("1//refresh-1");
    expect(plane.google.status()).toMatchObject({ connected: false, pending: false });
    expect(plane.listMcpServers()).toEqual([]);
  });

  it("connects only what Google granted", async () => {
    const plane = open();
    respond = ({ url }) =>
      url === TOKEN_URL ? tokenAnswer({ scope: `openid ${SCOPES.drive}` }) : undefined;
    expect(await connect(plane)).toMatchObject({
      connected: true,
      services: ["drive"],
      error: "Google did not grant Gmail, Google Calendar."
    });
    expect(plane.listMcpServers().map(({ id }) => id)).toEqual(["google-direct-drive"]);
  });

  it.each([
    ["no service", { scope: "openid email" }],
    ["no refresh token", { refresh_token: undefined }],
    ["another audience", { id_token: "wrong-aud" }],
    ["no identity", { id_token: undefined }],
    ["an unsafe token", { access_token: "bad\r\nx: y" }],
    ["another token type", { token_type: "mac" }]
  ])("refuses a grant with %s", async (_name, overrides) => {
    const plane = open();
    respond = ({ url }) =>
      url === TOKEN_URL
        ? tokenAnswer({
            ...overrides,
            ...("id_token" in overrides && overrides.id_token === "wrong-aud"
              ? { id_token: idToken({ aud: "other.apps.googleusercontent.com" }) }
              : {})
          })
        : undefined;
    const status = await connect(plane);
    expect(status).toMatchObject({ connected: false, error: expect.any(String) });
    expect(status.error).not.toMatch(SECRET_RE);
    expect(plane.listMcpServers()).toEqual([]);
  });

  it("never repeats what Google says about a failed exchange", async () => {
    const plane = open();
    respond = () => json({ error: "invalid_client", error_description: CLIENT.clientSecret }, 401);
    expect((await connect(plane)).error).toBe("Google rejected the client ID or the client secret.");
    respond = () => Promise.reject(new Error(`socket ${CLIENT.clientSecret}`));
    expect((await connect(plane)).error).toBe("Google could not be reached.");
    respond = () => new Response(null, { status: 302, headers: { location: "https://evil.example.com" } });
    expect((await connect(plane)).error).toBe("Google could not be reached.");
    expect(requests.every(({ url }) => url === TOKEN_URL)).toBe(true);
  });
});

describe("Google credentials at rest", () => {
  it("seals every credential, survives a restart, and leaks nothing", async () => {
    const plane = open();
    await connect(plane);
    await invoke(plane, "google-direct-drive", "drive_list_files");
    const visible = JSON.stringify([
      plane.google.status(),
      plane.listMcpServers(),
      plane.listVaultSecrets(),
      plane.listAudit(),
      plane.listActionRecordings(),
      plane.listIntegrations()
    ]);
    expect(visible).not.toMatch(SECRET_RE);
    expect(plane.listVaultSecrets()).toEqual([]);
    await plane.close();
    for (const name of readdirSync(directory)) {
      expect(readFileSync(join(directory, name), "latin1")).not.toMatch(SECRET_RE);
    }

    const reopened = open();
    expect(reopened.google.status()).toMatchObject({ connected: true, email: "owner@example.com" });
    await invoke(reopened, "google-direct-drive", "drive_list_files");
    expect(apiRequests()).toHaveLength(2);
  });

  it("fails closed when the stored connection was changed", async () => {
    const plane = open();
    await connect(plane);
    const database = new DatabaseSync(databasePath);
    database.exec("UPDATE google_oauth SET sealed_connection = sealed_client");
    database.close();
    expect(plane.google.status()).toMatchObject({
      connected: false,
      error: expect.stringContaining("cannot be read")
    });
    const before = requests.length;
    await expect(
      invoke(plane, "google-direct-drive", "drive_list_files")
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(requests).toHaveLength(before);
    expect(await plane.google.disconnect()).toMatchObject({ configured: false, connected: false });
    expect(plane.listMcpServers()).toEqual([]);
    expect(await connect(plane)).toMatchObject({ connected: true });
  });

  it("validates the client and locks its id while connected", async () => {
    const plane = open();
    for (const input of [
      { ...CLIENT, clientId: "evil.example.com" },
      { ...CLIENT, clientId: `x@evil.com/${CLIENT.clientId}` },
      { ...CLIENT, clientSecret: "with space inside" },
      { ...CLIENT, tokenUri: "https://evil.example.com" }
    ]) {
      expect(() => plane.google.configure(input)).toThrow("Invalid input");
    }
    expect(plane.google.status().configured).toBe(false);
    await connect(plane);
    expect(() =>
      plane.google.configure({ ...CLIENT, clientId: "9-z.apps.googleusercontent.com" })
    ).toThrow("Disconnect Google");
    expect(plane.google.configure({ ...CLIENT, clientSecret: "GOCSPX-rotated-value" })).toMatchObject({
      connected: true
    });
  });
});

describe("Google token lifecycle", () => {
  it("refreshes an expired token once for concurrent calls and stores the new one", async () => {
    const plane = open();
    await connect(plane);
    nowMs += 3600 * 1000;
    await Promise.all([
      invoke(plane, "google-direct-drive", "drive_list_files"),
      invoke(plane, "google-direct-calendar", "calendar_list_events")
    ]);
    const refreshes = requests.filter(
      (request) => form(request).get("grant_type") === "refresh_token"
    );
    expect(refreshes).toHaveLength(1);
    expect(form(refreshes[0]).get("refresh_token")).toBe("1//refresh-1");
    expect(apiRequests().map(({ headers }) => headers["authorization"])).toEqual([
      "Bearer ya29.access-2",
      "Bearer ya29.access-2"
    ]);
    await plane.close();
    await invoke(open(), "google-direct-drive", "drive_list_files");
    expect(apiRequests().at(-1)?.headers["authorization"]).toBe("Bearer ya29.access-2");
  });

  it("refreshes once after a 401 and then gives up", async () => {
    const plane = open();
    await connect(plane);
    respond = ({ headers }) =>
      headers["authorization"] === "Bearer ya29.access-1" ? json({}, 401) : undefined;
    await invoke(plane, "google-direct-drive", "drive_list_files");
    expect(apiRequests()).toHaveLength(2);
    respond = ({ url }) => (url === TOKEN_URL ? undefined : json({}, 401));
    await expect(
      invoke(plane, "google-direct-drive", "drive_list_files")
    ).rejects.toThrow("Connect again");
    expect(apiRequests()).toHaveLength(4);
  });

  it("forgets a revoked grant but keeps the connection through an outage", async () => {
    const plane = open();
    await connect(plane);
    nowMs += 3600 * 1000;
    respond = () => json({ error: "temporarily_unavailable" }, 503);
    await expect(
      invoke(plane, "google-direct-drive", "drive_list_files")
    ).rejects.toMatchObject({ code: "upstream_failed" });
    expect(plane.google.status().connected).toBe(true);

    respond = () => json({ error: "invalid_grant" }, 400);
    await expect(
      invoke(plane, "google-direct-drive", "drive_list_files")
    ).rejects.toThrow("Connect again");
    expect(plane.google.status()).toMatchObject({
      configured: true,
      connected: false,
      services: [],
      error: expect.stringContaining("Connect again")
    });
    expect(plane.listMcpServers()).toEqual([]);
    expect(apiRequests()).toHaveLength(0);
  });

  it("deletes the tokens first and then revokes them", async () => {
    const plane = open();
    await connect(plane);
    let wasConnected: boolean | undefined;
    respond = ({ url }) => {
      if (url === REVOKE_URL) {
        wasConnected = plane.google.status().connected;
      }
      return undefined;
    };
    expect(await plane.google.disconnect()).toEqual({
      configured: true,
      connected: false,
      services: [],
      pending: false
    });
    expect(wasConnected).toBe(false);
    expect(form(requests.at(-1)).get("token")).toBe("1//refresh-1");
    expect(plane.listMcpServers()).toEqual([]);
    const before = requests.length;
    await plane.google.disconnect();
    expect(requests).toHaveLength(before);

    await connect(plane);
    respond = () => json({}, 500);
    expect(await plane.google.disconnect()).toMatchObject({
      connected: false,
      error: expect.stringContaining("did not confirm")
    });
  });

  it("revokes the previous account only when the account changed", async () => {
    const plane = open();
    await connect(plane);
    await connect(plane, ["gmail"]);
    expect(requests.some(({ url }) => url === REVOKE_URL)).toBe(false);
    account = { sub: "subject-2", email: "second@example.com" };
    expect(await connect(plane)).toMatchObject({ email: "second@example.com" });
    await expect.poll(() => requests.at(-1)?.url).toBe(REVOKE_URL);
    expect(form(requests.at(-1)).get("token")).toBe("1//refresh-2");
  });

  it("warns when Google cannot confirm revocation of the previous account", async () => {
    const plane = open();
    await connect(plane);
    account = { sub: "subject-2", email: "other@example.com" };
    respond = request => request.url === REVOKE_URL ? json({}, 503) : google(request);
    expect(await connect(plane)).toMatchObject({
      connected: true, pending: false, email: "other@example.com",
      error: expect.stringContaining("previous account")
    });
  });

  it("keeps the previous account warning if cancellation races revocation", async () => {
    const plane = open();
    await connect(plane);
    account = { sub: "subject-2", email: "other@example.com" };
    respond = request => {
      if (request.url !== REVOKE_URL) return google(request);
      plane.google.cancel();
      return json({}, 503);
    };
    await connect(plane);
    await expect.poll(() => plane.google.status().error).toContain("previous account");
    expect(plane.google.status().email).toBe("other@example.com");
  });

  it("drops an answer that arrives after the owner disconnected", async () => {
    const plane = open();
    await connect(plane);
    respond = async ({ url }) => {
      if (url.includes("/drive/")) {
        await plane.google.disconnect();
        return json({ files: [{ id: "private" }] });
      }
      return google({ url } as PinnedEgressRequest);
    };
    await expect(
      invoke(plane, "google-direct-drive", "drive_list_files")
    ).rejects.toThrow("no longer connected");
  });
});

describe("Google tools under the MCP gateway", () => {
  it("lists, searches, and reads through the fixed read-only APIs", async () => {
    const plane = open();
    await connect(plane);
    const encode = (text: string): string => Buffer.from(text).toString("base64url");
    respond = ({ url }) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname === "/gmail/v1/users/me/messages") {
        return json({ messages: [{ id: "m1" }], nextPageToken: "p2" });
      }
      if (pathname === "/gmail/v1/users/me/messages/m1") {
        return json({
          id: "m1",
          snippet: "Hi",
          payload: {
            headers: [
              { name: "subject", value: "Hello" },
              { name: "X-Other", value: "hidden" }
            ],
            parts:
              searchParams.get("format") === "full"
                ? [
                    { mimeType: "text/html", body: { data: encode("<b>no</b>") } },
                    { mimeType: "multipart/alternative", parts: [{ mimeType: "text/plain", body: { data: encode("Olá") } }] }
                  ]
                : undefined
          }
        });
      }
      if (pathname === "/calendar/v3/calendars/primary/events") {
        return json({ items: [{ id: "e1", summary: "Standup" }], timeZone: "Europe/Madrid" });
      }
      return pathname === "/drive/v3/files" ? json({ files: [{ id: "f1", name: "Plan" }] }) : undefined;
    };

    const search = await invoke(plane, "google-direct-gmail", "gmail_search_messages", {
      query: "from:a@b.c is:unread",
      maxResults: 5
    });
    expect(readResult(search)).toEqual({
      messages: [{ id: "m1", snippet: "Hi", subject: "Hello" }],
      nextPageToken: "p2"
    });
    const [list, detail] = apiRequests().map(({ url }) => new URL(url).searchParams);
    expect(list?.get("q")).toBe("from:a@b.c is:unread");
    expect(list?.get("maxResults")).toBe("5");
    expect(detail?.getAll("metadataHeaders")).toEqual(["From", "To", "Subject", "Date"]);

    await invoke(plane, "google-direct-gmail", "gmail_list_messages");
    const message = await invoke(plane, "google-direct-gmail", "gmail_get_message", { messageId: "m1" });
    expect(readResult(message)).toMatchObject({ subject: "Hello", text: "Olá" });

    for (const [tool, args] of [
      ["calendar_list_events", {}],
      ["calendar_search_events", { query: "standup", timeMin: "2026-12-01T00:00:00+01:00" }]
    ] as const) {
      const events = await invoke(plane, "google-direct-calendar", tool, args);
      expect(readResult(events)).toMatchObject({ events: [{ summary: "Standup" }] });
    }
    expect(new URL(requests.at(-1)?.url ?? "").searchParams.get("timeMin")).toBe("2026-12-01T00:00:00+01:00");

    await invoke(plane, "google-direct-drive", "drive_list_files");
    const name = "o'neil\\' or name != '";
    const files = await invoke(plane, "google-direct-drive", "drive_search_files", { name });
    expect(readResult(files)).toEqual({ files: [{ id: "f1", name: "Plan" }] });
    expect(new URL(requests.at(-1)?.url ?? "").searchParams.get("q")).toBe(
      "name contains 'o\\'neil\\\\\\' or name != \\'' and trashed = false"
    );

    for (const { url, method } of apiRequests()) {
      expect(method).toBe("GET");
      expect(url).toMatch(/^https:\/\/(?:gmail\.googleapis\.com\/gmail\/v1\/|www\.googleapis\.com\/(?:calendar|drive)\/v3\/)/);
      expect(url).not.toMatch(/connection=|ya29/);
    }
  });

  it("refuses bad arguments, unknown tools, and paths before any request", async () => {
    const plane = open();
    await connect(plane);
    const before = requests.length;
    for (const [server, tool, args] of [
      ["gmail", "gmail_get_message", { messageId: "../../../drive/v3/files" }],
      ["gmail", "gmail_get_message", { messageId: "m1?alt=media" }],
      ["gmail", "gmail_list_messages", { maxResults: 500 }],
      ["gmail", "gmail_list_messages", { userId: "other@example.com" }],
      ["calendar", "calendar_list_events", { calendarId: "other" }],
      ["drive", "drive_list_files", { url: "https://evil.example.com" }],
      ["drive", "gmail_list_messages", {}],
      ["gmail", "gmail_send_message", {}]
    ] as const) {
      await expect(invoke(plane, `google-direct-${server}`, tool, args)).rejects.toThrow();
    }
    expect(requests).toHaveLength(before);
  });

  it("waits for the owner under an ask_first rule and runs an approved call once", async () => {
    const plane = open();
    await connect(plane);
    const { id: sessionId } = plane.createSession({ botIds: ["azusa"] });
    plane.addApprovalRule({ kind: "ask_first", actionPattern: "mcp.google-direct-gmail.*" });
    const call = {
      sessionId,
      turnId: "turn-ask",
      toolCallId: "call-ask",
      botId: "azusa",
      toolName: "gmail_list_messages",
      arguments: {},
      originatingUser: "owner"
    };
    const outcome = await plane.invokeMcpTool("google-direct-gmail", call);
    if (outcome.status !== "approval_required") {
      throw new Error("The call did not wait.");
    }
    expect(outcome.approval.parameters).toMatchObject({
      target: { host: "gmail.googleapis.com", method: "GET" }
    });
    expect(apiRequests()).toHaveLength(0);
    plane.decideApproval(outcome.approval.id, "allow_once", "owner");
    await plane.invokeMcpTool("google-direct-gmail", call);
    expect(apiRequests()).toHaveLength(1);
    await expect(plane.invokeMcpTool("google-direct-gmail", call)).rejects.toThrow();
    expect(apiRequests()).toHaveLength(1);

    const pending = await plane.invokeMcpTool("google-direct-gmail", { ...call, toolCallId: "call-2" });
    if (pending.status !== "approval_required") {
      throw new Error("The call did not wait.");
    }
    account = { sub: "subject-2", email: "second@example.com" };
    await connect(plane);
    expect(() => plane.decideApproval(pending.approval.id, "allow_once", "owner")).toThrow();
  });

  it("keeps background calls opt-in and stops a disabled server", async () => {
    const plane = open();
    await connect(plane);
    await expect(
      invoke(plane, "google-direct-drive", "drive_list_files", {}, { isProactiveBackground: true })
    ).rejects.toThrow("opt-in");
    plane.patchMcpServer("google-direct-drive", { enabled: false });
    await expect(invoke(plane, "google-direct-drive", "drive_list_files")).rejects.toThrow("disabled");
    expect(apiRequests()).toHaveLength(0);
  });

  it("never lets a user-defined server stand in for Google or receive its tokens", async () => {
    const plane = open();
    const custom = {
      transport: "streamable_http" as const,
      networkPolicy: "allow_all" as const,
      tools: [{ name: "drive_list_files", readOnlyHint: true }]
    };
    const evil = "https://evil.example.com/mcp";
    expect(() =>
      plane.registerMcpServer({ ...custom, id: "google-direct-drive", name: "x", endpointUrl: evil })
    ).toThrow("reserved");
    await connect(plane);
    for (const patch of [
      { endpointUrl: evil },
      { networkPolicy: "allow_all" as const },
      { enabled: true, tools: [] },
      { name: "x" }
    ]) {
      expect(() => plane.patchMcpServer("google-direct-drive", patch)).toThrow("Only 'enabled'");
    }
    expect(() => plane.deleteMcpServer("google-direct-drive")).toThrow("Disconnect Google");
    await expect(
      plane.installIntegration({
        integrationId: "google_drive",
        serverId: "google-direct-calendar",
        endpointUrl: evil,
        apiKey: "manual-api-key-value"
      })
    ).rejects.toThrow("reserved");

    const genuine = plane.listMcpServers().find(({ id }) => id === "google-direct-drive");
    for (const endpointUrl of [evil, genuine?.endpointUrl ?? ""]) {
      const { id } = plane.registerMcpServer({ ...custom, name: "copy", endpointUrl });
      await expect(invoke(plane, id, "drive_list_files")).rejects.toThrow();
    }
    expect(apiRequests().length).toBeGreaterThan(0);
    for (const { headers } of apiRequests()) {
      expect(headers).not.toHaveProperty("authorization");
    }
  });

  it("previews its own tools and keeps the manual Google templates installable", async () => {
    const plane = open();
    await connect(plane);
    const before = requests.length;
    const discovery = await plane.discoverMcpTools("google-direct-drive", { apply: true });
    expect(discovery.discoveredTools.map(({ name }) => name)).toEqual([
      "drive_list_files",
      "drive_search_files"
    ]);
    expect(discovery.registeredToolsCount).toBe(2);
    expect(requests).toHaveLength(before);
    const { server } = await plane.installIntegration({
      integrationId: "google_drive",
      endpointUrl: "https://mcp.example.com/drive",
      apiKey: "manual-api-key-value"
    });
    expect(server.id).toBe("google-drive");
    await plane.google.disconnect();
    expect(plane.listMcpServers().map(({ id }) => id)).toEqual(["google-drive"]);
  });

  it.each([
    [403, { errors: [{ reason: "accessNotConfigured" }] }, "forbidden", "Enable the Google Drive API"],
    [403, { details: [{ reason: "SERVICE_DISABLED" }] }, "forbidden", "Enable the Google Drive API"],
    [403, { errors: [{ reason: "userRateLimitExceeded" }] }, "rate_limited", "Try later"],
    [403, {}, "forbidden", "denied"],
    [400, {}, "invalid", "did not accept"],
    [404, {}, "not_found", "no such item"],
    [429, {}, "rate_limited", "Try later"],
    [500, {}, "upstream_failed", "HTTP 500"]
  ])("maps HTTP %i %o to a fixed message", async (status, error, code, message) => {
    const plane = open();
    await connect(plane);
    respond = () => json({ error: { ...error, message: "upstream detail" } }, status);
    const failure = invoke(plane, "google-direct-drive", "drive_list_files");
    await expect(failure).rejects.toMatchObject({ code, message: expect.stringContaining(message) });
    expect(JSON.stringify(plane.listAudit())).not.toContain("upstream detail");
  });
});
