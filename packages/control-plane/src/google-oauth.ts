import { createHash } from "node:crypto";
import type { GoogleService } from "@requena-bots/shared";
import { readBoundedText, sendEgress, type EgressSettings } from "./egress.js";
import { ControlPlaneError } from "./errors.js";
import { GOOGLE_SERVICES } from "./google-services.js";

// See https://accounts.google.com/.well-known/openid-configuration
const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const ISSUERS: ReadonlySet<unknown> = new Set(["https://accounts.google.com", "accounts.google.com"]);
const IDENTITY_SCOPES = ["openid", "email"];
const REQUEST_TIMEOUT_MS = 20_000;
const MAX_ANSWER_BYTES = 256 * 1024;
const MAX_TOKEN_LIFETIME_SECONDS = 24 * 60 * 60;
const TOKEN_RE = /^[\x21-\x7e]{1,8192}$/;

export interface GoogleClient {
  readonly clientId: string;
  readonly clientSecret: string;
}

export interface GoogleAccess {
  readonly accessToken: string;
  readonly accessExpiresAtMs: number;
  readonly refreshToken?: string | undefined;
}

export interface GoogleGrant extends GoogleAccess {
  readonly refreshToken: string;
  readonly grantedScopes: ReadonlySet<string>;
  readonly idToken: unknown;
}

export interface GoogleIdentity {
  readonly subject: string;
  readonly email?: string | undefined;
}

export interface GoogleOAuthContext extends EgressSettings {
  readonly shutdown: AbortSignal;
  now(): Date;
}

/** Google refused a grant or a client. `isGrantLost` means that only a new sign-in can help. */
export class GoogleOAuthError extends ControlPlaneError {
  constructor(
    message: string,
    readonly isGrantLost: boolean
  ) {
    super("forbidden", message);
  }
}

type JsonObject = Readonly<Record<string, unknown>>;

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseJsonObject(text: string): JsonObject | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return isJsonObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function incomplete(): never {
  throw new ControlPlaneError("upstream_failed", "Google sent an incomplete answer.");
}

function readToken(value: unknown): string {
  return typeof value === "string" && TOKEN_RE.test(value) ? value : incomplete();
}

export function buildGoogleAuthorizationUrl(input: {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly services: readonly GoogleService[];
  readonly state: string;
  readonly verifier: string;
}): string {
  const scopes = [...IDENTITY_SCOPES, ...input.services.map((id) => GOOGLE_SERVICES[id].scope)];
  const query = new URLSearchParams({
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    response_type: "code",
    scope: scopes.join(" "),
    code_challenge: createHash("sha256").update(input.verifier, "ascii").digest("base64url"),
    code_challenge_method: "S256",
    state: input.state,
    access_type: "offline",
    prompt: "consent select_account"
  });
  return `${AUTHORIZE_URL}?${query.toString()}`;
}

/**
 * Reads the account from an ID token that came straight from the token endpoint over TLS, which
 * replaces the signature check.
 *
 * See https://developers.google.com/identity/openid-connect/openid-connect#obtainuserinfo
 */
export function readGoogleIdentity(
  idToken: unknown,
  clientId: string,
  now: Date
): GoogleIdentity {
  const payload = typeof idToken === "string" ? (idToken.split(".")[1] ?? "") : "";
  const claims = parseJsonObject(Buffer.from(payload, "base64url").toString("utf8")) ?? {};
  const { iss, aud, exp, sub, email } = claims;
  const isValid =
    ISSUERS.has(iss) && aud === clientId && typeof exp === "number" && exp * 1000 > now.getTime();
  if (!isValid || typeof sub !== "string" || sub.length === 0) {
    throw new ControlPlaneError("upstream_failed", "Google did not identify the account.");
  }
  return {
    subject: sub,
    ...(typeof email === "string" && claims["email_verified"] === true ? { email } : {})
  };
}

/**
 * The OAuth endpoints of Google. Failures are fixed messages that never quote the answer. `revoke`
 * resolves to false unless Google confirmed that the token no longer works.
 */
export class GoogleOAuthApi {
  constructor(private readonly context: GoogleOAuthContext) {}

  async exchangeCode(
    client: GoogleClient,
    input: { readonly code: string; readonly verifier: string; readonly redirectUri: string }
  ): Promise<GoogleGrant> {
    const answer = await this.requestToken(client, {
      grant_type: "authorization_code",
      code: input.code,
      code_verifier: input.verifier,
      redirect_uri: input.redirectUri
    });
    const { scope } = answer;
    return {
      ...this.readAccess(answer),
      refreshToken: readToken(answer["refresh_token"]),
      grantedScopes: new Set(typeof scope === "string" ? scope.split(" ") : []),
      idToken: answer["id_token"]
    };
  }

  async refresh(client: GoogleClient, refreshToken: string): Promise<GoogleAccess> {
    return this.readAccess(
      await this.requestToken(client, { grant_type: "refresh_token", refresh_token: refreshToken })
    );
  }

  async revoke(token: string): Promise<boolean> {
    try {
      const { status, body } = await this.post(REVOKE_URL, { token });
      return status === 200 || body?.["error"] === "invalid_token";
    } catch {
      return false;
    }
  }

  private async requestToken(
    { clientId, clientSecret }: GoogleClient,
    fields: Readonly<Record<string, string>>
  ): Promise<JsonObject> {
    const { status, body } = await this.post(TOKEN_URL, {
      client_id: clientId,
      client_secret: clientSecret,
      ...fields
    });
    if (status === 200) {
      return body ?? incomplete();
    }
    switch (body?.["error"]) {
      case "invalid_grant":
        throw new GoogleOAuthError("Google access expired or was revoked. Connect again.", true);
      case "invalid_client":
      case "unauthorized_client":
      case "deleted_client":
        throw new GoogleOAuthError("Google rejected the client ID or the client secret.", false);
      default:
        throw new ControlPlaneError("upstream_failed", "Google could not issue a token.");
    }
  }

  private readAccess(answer: JsonObject): GoogleAccess {
    const { token_type: type, expires_in: lifetime, refresh_token: refreshToken } = answer;
    if (
      typeof type !== "string" ||
      type.toLowerCase() !== "bearer" ||
      typeof lifetime !== "number" ||
      !(lifetime > 0)
    ) {
      return incomplete();
    }
    const seconds = Math.min(lifetime, MAX_TOKEN_LIFETIME_SECONDS);
    return {
      accessToken: readToken(answer["access_token"]),
      accessExpiresAtMs: this.context.now().getTime() + seconds * 1000,
      ...(refreshToken === undefined ? {} : { refreshToken: readToken(refreshToken) })
    };
  }

  private async post(
    url: string,
    fields: Readonly<Record<string, string>>
  ): Promise<{ readonly status: number; readonly body: JsonObject | undefined }> {
    const signal = AbortSignal.any([AbortSignal.timeout(REQUEST_TIMEOUT_MS), this.context.shutdown]);
    try {
      const response = await sendEgress(this.context, {
        url,
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json"
        },
        body: new URLSearchParams(fields).toString(),
        signal
      });
      return {
        status: response.status,
        body: parseJsonObject(await readBoundedText(response, MAX_ANSWER_BYTES, signal))
      };
    } catch {
      throw new ControlPlaneError("upstream_failed", "Google could not be reached.");
    }
  }
}
