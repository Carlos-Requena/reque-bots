import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  ConfigureGoogleRequestSchema,
  StartGoogleRequestSchema,
  type ConfigureGoogleRequest,
  type CreateMcpServerRequest,
  type GoogleService,
  type GoogleStatus,
  type StartGoogleRequest,
  type StartGoogleResult
} from "@requena-bots/shared";
import { canonicalJson } from "./canonical.js";
import { controlPlaneCorrelation, newId, type GovernanceContext } from "./context.js";
import { raceAbort, readBoundedText, sendEgress } from "./egress.js";
import { ControlPlaneError, parseInput } from "./errors.js";
import { listenForGoogleCallback, type GoogleCallbackListener } from "./google-callback.js";
import {
  buildGoogleAuthorizationUrl,
  GoogleOAuthApi,
  GoogleOAuthError,
  isJsonObject,
  parseJsonObject,
  readGoogleIdentity,
  type GoogleClient,
  type GoogleGrant,
  type GoogleIdentity
} from "./google-oauth.js";
import {
  describeGoogleServer,
  GOOGLE_SERVICE_IDS,
  GOOGLE_SERVICES,
  readGoogleGrantRef,
  type GoogleGrantRef
} from "./google-services.js";
import type { VaultCipher } from "./vault-cipher.js";

export const GOOGLE_SIGN_IN_TTL_MS = 10 * 60 * 1000;

const EXPIRY_MARGIN_MS = 60_000;
const MAX_API_ANSWER_BYTES = 10 * 1024 * 1024;
const CODE_RE = /^[\x21-\x7e]{1,2048}$/;
const CALLBACK_FIELDS = ["state", "code", "error", "iss"] as const;
const GOOGLE_ISSUER = "https://accounts.google.com";
const CLIENT_BINDING = canonicalJson({ purpose: "google_oauth_client" });
const CONNECTION_BINDING = canonicalJson({ purpose: "google_oauth_connection" });
const UNREADABLE = "The stored Google access cannot be read. Disconnect, then import the client again.";
const NOT_CONNECTED = "This Google account is no longer connected.";
const SIGN_IN_EXPIRED = "The Google sign-in expired. Start again.";
const SIGN_IN_REPLACED = "This Google sign-in was cancelled or replaced.";
const RATE_LIMIT_REASONS: ReadonlySet<unknown> = new Set([
  "rateLimitExceeded",
  "userRateLimitExceeded",
  "quotaExceeded",
  "dailyLimitExceeded"
]);

export interface GoogleConnectorDeps {
  readonly context: GovernanceContext;
  readonly cipher: VaultCipher;
  readonly track: <T>(work: Promise<T>) => Promise<T>;
  readonly registerServer: (server: CreateMcpServerRequest) => void;
  readonly deleteServer: (serverId: string) => void;
}

interface GoogleConnection extends GoogleIdentity {
  readonly id: string;
  readonly clientId: string;
  readonly services: readonly GoogleService[];
  readonly accessToken: string;
  readonly accessExpiresAtMs: number;
  readonly refreshToken: string;
}

interface SignIn {
  readonly client: GoogleClient;
  readonly services: readonly GoogleService[];
  readonly state: string;
  readonly verifier: string;
  readonly expiresAtMs: number;
  listener?: GoogleCallbackListener;
  timer?: NodeJS.Timeout;
  isAnswered: boolean;
}

function isSameSecret(left: string, right: string): boolean {
  const digest = (value: string): Buffer => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(left), digest(right));
}

function readCallback(
  query: URLSearchParams
): Readonly<Partial<Record<(typeof CALLBACK_FIELDS)[number], string>>> | undefined {
  const isRepeated = CALLBACK_FIELDS.some((name) => query.getAll(name).length > 1);
  return isRepeated ? undefined : Object.fromEntries(query);
}

function describeApiFailure(service: GoogleService, status: number, text: string): ControlPlaneError {
  const { apiName, name } = GOOGLE_SERVICES[service];
  const error = parseJsonObject(text)?.["error"];
  const lists = isJsonObject(error) ? [error["errors"], error["details"]] : [];
  const reasons = lists
    .flatMap((list: unknown): unknown[] => (Array.isArray(list) ? list : []))
    .map((item) => (isJsonObject(item) ? item["reason"] : undefined));
  if (status === 429 || reasons.some((reason) => RATE_LIMIT_REASONS.has(reason))) {
    return new ControlPlaneError("rate_limited", `${name} limits the number of requests. Try later.`);
  }
  switch (status) {
    case 400:
      return new ControlPlaneError("invalid", `${name} did not accept these arguments.`);
    case 401:
      return new ControlPlaneError("forbidden", `${name} rejected the access. Connect again.`);
    case 403:
      return new ControlPlaneError(
        "forbidden",
        reasons.includes("accessNotConfigured") || reasons.includes("SERVICE_DISABLED")
          ? `Enable the ${apiName} in the Google Cloud project of your OAuth client.`
          : `${name} denied this request.`
      );
    case 404:
      return new ControlPlaneError("not_found", `${name} has no such item.`);
    default:
      return new ControlPlaneError("upstream_failed", `${name} answered with HTTP ${status}.`);
  }
}

/**
 * The only holder of Google credentials. The owner imports one Desktop OAuth client, then signs in
 * through the system browser. Nothing here returns a client secret, a code, or a token.
 *
 * - A sign-in uses PKCE and one random state that works once, within `GOOGLE_SIGN_IN_TTL_MS`, on a
 *   temporary loopback listener. It lives in memory only, and a new one replaces it.
 * - The client and the connection are sealed separately under the control-plane key.
 * - Connecting registers one built-in MCP server per granted service, and losing or replacing the
 *   connection deletes them, so no approval or standing rule outlives its Google account.
 * - `fetchJson` adds the access token to GET requests for the fixed APIs of `GOOGLE_SERVICES`, and
 *   refreshes it once if it expired or was rejected.
 * - `disconnect` forgets the tokens before it asks Google to revoke them.
 */
export class GoogleConnector {
  private readonly oauth: GoogleOAuthApi;
  private signIn: SignIn | undefined;
  private notice: string | undefined;
  private previousRevocationFailed = false;
  private refreshing: { readonly connectionId: string; readonly token: Promise<string> } | undefined;

  constructor(private readonly deps: GoogleConnectorDeps) {
    this.oauth = new GoogleOAuthApi(deps.context);
    deps.context.shutdown.addEventListener("abort", () => this.endSignIn(), { once: true });
  }

  status(): GoogleStatus {
    this.expireSignIn();
    let connection: GoogleConnection | undefined;
    let error = this.notice;
    try {
      connection = this.readConnection();
    } catch {
      error = UNREADABLE;
    }
    if (this.previousRevocationFailed) {
      error = [
        error,
        "Google did not confirm revocation for the previous account. Remove the app from that account at https://myaccount.google.com/connections."
      ].filter(Boolean).join(" ");
    }
    return {
      configured: this.deps.context.store.getGoogleOAuth() !== undefined,
      connected: connection !== undefined,
      services: [...(connection?.services ?? [])],
      ...(connection?.email === undefined ? {} : { email: connection.email }),
      pending: this.signIn !== undefined,
      ...(error === undefined ? {} : { error })
    };
  }

  configure(input: ConfigureGoogleRequest): GoogleStatus {
    const client = parseInput(ConfigureGoogleRequestSchema, input);
    const { store } = this.deps.context;
    store.transaction(() => {
      const connection = this.readConnection();
      if (connection !== undefined && connection.clientId !== client.clientId) {
        throw new ControlPlaneError("conflict", "Disconnect Google before you change the client ID.");
      }
      store.saveGoogleClient(this.deps.cipher.seal(JSON.stringify(client), CLIENT_BINDING));
      this.audit("Stored the Google OAuth client.");
    });
    this.endSignIn();
    this.notice = undefined;
    return this.status();
  }

  async start(input: StartGoogleRequest): Promise<StartGoogleResult> {
    const { services } = parseInput(StartGoogleRequestSchema, input);
    const client = this.requireClient();
    this.endSignIn();
    this.notice = undefined;
    const signIn: SignIn = {
      client,
      services,
      state: randomBytes(32).toString("base64url"),
      verifier: randomBytes(32).toString("base64url"),
      expiresAtMs: this.nowMs() + GOOGLE_SIGN_IN_TTL_MS,
      isAnswered: false
    };
    this.signIn = signIn;
    let listener: GoogleCallbackListener;
    try {
      listener = await listenForGoogleCallback((query) => this.receive(signIn, query));
    } catch {
      this.failSignIn(signIn, "The daemon could not listen for the Google sign-in.");
      throw new ControlPlaneError("conflict", "The daemon could not listen for the Google sign-in.");
    }
    if (this.signIn !== signIn) {
      listener.close();
      throw new ControlPlaneError("conflict", SIGN_IN_REPLACED);
    }
    signIn.listener = listener;
    signIn.timer = setTimeout(
      () => this.failSignIn(signIn, SIGN_IN_EXPIRED),
      GOOGLE_SIGN_IN_TTL_MS
    ).unref();
    return {
      url: buildGoogleAuthorizationUrl({
        clientId: client.clientId,
        redirectUri: listener.redirectUri,
        services,
        state: signIn.state,
        verifier: signIn.verifier
      })
    };
  }

  cancel(): GoogleStatus {
    this.endSignIn();
    this.notice = undefined;
    return this.status();
  }

  disconnect(): Promise<GoogleStatus> {
    return this.deps.track(this.forgetAndRevoke());
  }

  async fetchJson(
    grant: GoogleGrantRef,
    path: string,
    query: URLSearchParams,
    signal: AbortSignal
  ): Promise<Readonly<Record<string, unknown>>> {
    const url = `${GOOGLE_SERVICES[grant.service].endpoint}${path}?${query.toString()}`;
    const accessToken = await this.getAccessToken(grant, signal);
    let answer = await this.get(url, accessToken, signal);
    if (answer.status === 401) {
      answer = await this.get(url, await this.getAccessToken(grant, signal, accessToken), signal);
    }
    this.requireConnection(grant);
    if (answer.status !== 200) {
      throw describeApiFailure(grant.service, answer.status, answer.text);
    }
    const body = parseJsonObject(answer.text);
    if (body === undefined) {
      throw new ControlPlaneError("upstream_failed", "Google sent an invalid answer.");
    }
    return body;
  }

  private async get(
    url: string,
    accessToken: string,
    signal: AbortSignal
  ): Promise<{ readonly status: number; readonly text: string }> {
    try {
      const response = await sendEgress(this.deps.context, {
        url,
        method: "GET",
        headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
        signal
      });
      return {
        status: response.status,
        text: await readBoundedText(response, MAX_API_ANSWER_BYTES, signal)
      };
    } catch {
      throw new ControlPlaneError("upstream_failed", "Google could not be reached.");
    }
  }

  private async getAccessToken(
    grant: GoogleGrantRef,
    signal: AbortSignal,
    rejectedToken?: string
  ): Promise<string> {
    const connection = this.requireConnection(grant);
    const isFresh = connection.accessExpiresAtMs - EXPIRY_MARGIN_MS > this.nowMs();
    if (isFresh && connection.accessToken !== rejectedToken) {
      return connection.accessToken;
    }
    if (this.refreshing?.connectionId !== connection.id) {
      const token = this.deps.track(this.refresh(connection));
      const refreshing = { connectionId: connection.id, token };
      const clear = (): void => {
        if (this.refreshing === refreshing) {
          this.refreshing = undefined;
        }
      };
      token.then(clear, clear);
      this.refreshing = refreshing;
    }
    return raceAbort(this.refreshing.token, signal);
  }

  private async refresh(connection: GoogleConnection): Promise<string> {
    const { store } = this.deps.context;
    try {
      const access = await this.oauth.refresh(this.requireClient(), connection.refreshToken);
      store.transaction(() => {
        if (this.readConnection()?.id !== connection.id) {
          throw new ControlPlaneError("forbidden", NOT_CONNECTED);
        }
        this.saveConnection({
          ...connection,
          accessToken: access.accessToken,
          accessExpiresAtMs: access.accessExpiresAtMs,
          refreshToken: access.refreshToken ?? connection.refreshToken
        });
      });
      return access.accessToken;
    } catch (error) {
      if (error instanceof GoogleOAuthError) {
        store.transaction(() => {
          if (this.readConnection()?.id !== connection.id) {
            return;
          }
          this.notice = error.message;
          if (error.isGrantLost) {
            this.forgetConnection();
            this.audit("Google ended the connection. Its tokens were deleted.");
          }
        });
      }
      throw error;
    }
  }

  private receive(signIn: SignIn, query: URLSearchParams): boolean {
    this.expireSignIn();
    const callback = readCallback(query);
    if (
      this.signIn !== signIn ||
      signIn.isAnswered ||
      callback === undefined ||
      !isSameSecret(callback.state ?? "", signIn.state)
    ) {
      return false;
    }
    signIn.isAnswered = true;
    clearTimeout(signIn.timer);
    const { code, error, iss = GOOGLE_ISSUER } = callback;
    if (error !== undefined) {
      this.failSignIn(
        signIn,
        error === "access_denied" ? "Google access was declined." : "Google refused the sign-in."
      );
    } else if (iss !== GOOGLE_ISSUER || code === undefined || !CODE_RE.test(code)) {
      this.failSignIn(signIn, "The Google sign-in answer was not valid.");
    } else {
      this.deps.track(this.finishSignIn(signIn, code)).catch(() => undefined);
    }
    return true;
  }

  private async finishSignIn(signIn: SignIn, code: string): Promise<void> {
    let grant: GoogleGrant | undefined;
    let identity: GoogleIdentity | undefined;
    try {
      grant = await this.oauth.exchangeCode(signIn.client, {
        code,
        verifier: signIn.verifier,
        redirectUri: signIn.listener?.redirectUri ?? ""
      });
      identity = readGoogleIdentity(grant.idToken, signIn.client.clientId, this.deps.context.now());
      const previous = this.connect(signIn, grant, identity);
      if (previous !== undefined && previous.subject !== identity.subject) {
        const revoked = await this.oauth.revoke(previous.refreshToken);
        if (!revoked) {
          this.previousRevocationFailed = true;
          this.audit("Google did not confirm revocation for the previous account.");
        }
      }
      if (this.signIn === signIn) this.endSignIn();
    } catch (error) {
      this.failSignIn(
        signIn,
        error instanceof ControlPlaneError ? error.message : "The Google sign-in failed."
      );
      if (grant !== undefined) {
        await this.revokeUnused(grant, identity);
      }
    }
  }

  private connect(
    signIn: SignIn,
    grant: GoogleGrant,
    identity: GoogleIdentity
  ): GoogleConnection | undefined {
    const isGranted = (id: GoogleService): boolean =>
      grant.grantedScopes.has(GOOGLE_SERVICES[id].scope);
    const services = signIn.services.filter(isGranted);
    const missing = signIn.services.filter((id) => !isGranted(id));
    const previous = this.deps.context.store.transaction(() => {
      if (this.signIn !== signIn) {
        throw new ControlPlaneError("conflict", SIGN_IN_REPLACED);
      }
      if (services.length === 0) {
        throw new ControlPlaneError("forbidden", "Google granted none of the selected services.");
      }
      const current = this.readConnection();
      const connection: GoogleConnection = {
        ...identity,
        id: newId("google"),
        clientId: signIn.client.clientId,
        services,
        accessToken: grant.accessToken,
        accessExpiresAtMs: grant.accessExpiresAtMs,
        refreshToken: grant.refreshToken
      };
      this.forgetConnection();
      this.saveConnection(connection);
      for (const service of services) {
        this.deps.registerServer(describeGoogleServer({ service, connectionId: connection.id }));
      }
      this.audit(`Connected Google for ${services.join(", ")}.`);
      return current;
    });
    this.notice =
      missing.length === 0
        ? undefined
        : `Google did not grant ${missing.map((id) => GOOGLE_SERVICES[id].name).join(", ")}.`;
    return previous;
  }

  private async revokeUnused(grant: GoogleGrant, identity?: GoogleIdentity): Promise<void> {
    const current = this.readConnection();
    const isShared =
      current !== undefined && (identity === undefined || identity.subject === current.subject);
    if (!isShared) {
      await this.oauth.revoke(grant.refreshToken);
    }
  }

  private async forgetAndRevoke(): Promise<GoogleStatus> {
    const { store } = this.deps.context;
    this.endSignIn();
    this.notice = undefined;
    const connection = store.transaction(() => {
      let current: GoogleConnection | undefined;
      let isReadable = true;
      try {
        current = this.readConnection();
      } catch {
        isReadable = false;
      }
      this.forgetConnection();
      if (!isReadable) {
        store.deleteGoogleOAuth();
      }
      if (!isReadable || current !== undefined) {
        this.audit("Disconnected Google and deleted its tokens.");
      }
      return isReadable ? current : null;
    });
    const isRevoked =
      connection === undefined ||
      (connection !== null && (await this.oauth.revoke(connection.refreshToken)));
    if (!isRevoked) {
      this.notice =
        "Disconnected here, but Google did not confirm it. Remove the app at https://myaccount.google.com/connections.";
    }
    return this.status();
  }

  private forgetConnection(): void {
    const { store } = this.deps.context;
    for (const service of GOOGLE_SERVICE_IDS) {
      const server = store.getMcpServer(GOOGLE_SERVICES[service].serverId);
      if (server !== undefined && readGoogleGrantRef(server) !== undefined) {
        this.deps.deleteServer(server.id);
      }
    }
    store.saveGoogleConnection(null);
  }

  private saveConnection(connection: GoogleConnection): void {
    this.deps.context.store.saveGoogleConnection(
      this.deps.cipher.seal(JSON.stringify(connection), CONNECTION_BINDING)
    );
  }

  private readConnection(): GoogleConnection | undefined {
    const sealed = this.deps.context.store.getGoogleOAuth()?.sealedConnection;
    return sealed === undefined
      ? undefined
      : (JSON.parse(this.deps.cipher.open(sealed, CONNECTION_BINDING)) as GoogleConnection);
  }

  private requireConnection({ service, connectionId }: GoogleGrantRef): GoogleConnection {
    const connection = this.readConnection();
    if (connection?.id !== connectionId || !connection.services.includes(service)) {
      throw new ControlPlaneError("forbidden", NOT_CONNECTED);
    }
    return connection;
  }

  private requireClient(): GoogleClient {
    const sealed = this.deps.context.store.getGoogleOAuth()?.sealedClient;
    if (sealed === undefined) {
      throw new ControlPlaneError("conflict", "Import the Google Desktop OAuth client first.");
    }
    return JSON.parse(this.deps.cipher.open(sealed, CLIENT_BINDING)) as GoogleClient;
  }

  private expireSignIn(): void {
    const { signIn } = this;
    if (signIn !== undefined && !signIn.isAnswered && this.nowMs() >= signIn.expiresAtMs) {
      this.failSignIn(signIn, SIGN_IN_EXPIRED);
    }
  }

  private failSignIn(signIn: SignIn, message: string): void {
    if (this.signIn === signIn) {
      this.endSignIn();
      this.notice = message;
    }
  }

  private endSignIn(): void {
    clearTimeout(this.signIn?.timer);
    this.signIn?.listener?.close();
    this.signIn = undefined;
  }

  private nowMs(): number {
    return this.deps.context.now().getTime();
  }

  private audit(summary: string): void {
    this.deps.context.audit("vault_change", controlPlaneCorrelation(), summary);
  }
}
