import { createHash, randomBytes, randomInt } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  MAX_PAIRED_DEVICES,
  PairedDeviceSchema,
  PairingApproveRequestSchema,
  PairingClaimRequestSchema,
  PairingIdRequestSchema,
  PairingPollRequestSchema,
  type PairingClaimResponse,
  type PairingPollResponse,
  type PairingStartResponse,
  type PairingState
} from "@requena-bots/shared";
import { newId } from "./context.js";
import { ControlPlaneError, parseInput, type InputSchema } from "./errors.js";

export const PAIRING_CHALLENGE_TTL_MS = 5 * 60_000;
export const PAIRING_DELIVERY_TTL_MS = 2 * 60_000;
export const PAIRED_DEVICE_TTL_MS = 90 * 24 * 60 * 60_000;
export const PAIRING_FAILURE_LIMIT = 10;
export const PAIRING_FAILURE_WINDOW_MS = 60_000;

const MAX_TRACKED_SOURCES = 256;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS paired_devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  token_digest TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  collect_by TEXT
) STRICT;
`;

interface Claim {
  readonly name: string;
  readonly code: string;
  readonly pollDigest: string;
}

interface Challenge {
  readonly id: string;
  readonly ticketDigest: string;
  readonly expiresAtMs: number;
  claim?: Claim;
}

interface Delivery {
  readonly deviceId: string;
  readonly token: string;
  readonly expiresAt: string;
  readonly collectByMs: number;
}

export interface DevicePairingDeps {
  readonly databasePath: string;
  readonly now: () => Date;
  readonly audit: (summary: string) => void;
}

function createSecret(): string {
  return randomBytes(32).toString("base64url");
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * Pairs phones with a daemon. At most one challenge is pending, and it lives in memory, so a restart
 * or a new `start` voids it. A ticket takes one claim. The owner approves a claim by repeating its
 * verification code, which creates the device, and the next poll of the claimant collects the bearer
 * token once. A token that is not collected within `PAIRING_DELIVERY_TTL_MS` removes its device.
 * Only SHA-256 digests of tokens are stored.
 *
 * `claim` and `poll` take unauthenticated input. After `PAIRING_FAILURE_LIMIT` rejected calls from
 * one `source` within `PAIRING_FAILURE_WINDOW_MS`, both answer `rate_limited` to it.
 * A loopback proxy shares an address across phones. Holders of a matching live 256-bit invitation
 * or poll secret can finish pairing there without trusting forwarded client headers.
 */
export class DevicePairing {
  private readonly db: DatabaseSync;
  private readonly deliveries = new Map<string, Delivery>();
  private readonly failures = new Map<string, { count: number; readonly resetAtMs: number }>();
  private challenge: Challenge | undefined;

  constructor(private readonly deps: DevicePairingDeps) {
    this.db = new DatabaseSync(deps.databasePath, { timeout: 5_000 });
    this.db.exec(`PRAGMA synchronous = FULL; ${SCHEMA_SQL}`);
  }

  close(): void {
    this.challenge = undefined;
    this.deliveries.clear();
    this.db.close();
  }

  authenticate(bearer: string | undefined): string | undefined {
    if (bearer === undefined) {
      return undefined;
    }
    const row = this.db
      .prepare("SELECT id FROM paired_devices WHERE token_digest = ? AND expires_at > ?")
      .get(digest(bearer), this.nowIso());
    return row === undefined ? undefined : String(row["id"]);
  }

  isActive(deviceId: string): boolean {
    return (
      this.db
        .prepare("SELECT 1 FROM paired_devices WHERE id = ? AND expires_at > ?")
        .get(deviceId, this.nowIso()) !== undefined
    );
  }

  state(): PairingState {
    this.purge();
    const devices = this.db
      .prepare(
        `SELECT id, name, created_at AS createdAt, expires_at AS expiresAt
         FROM paired_devices ORDER BY created_at, rowid`
      )
      .all()
      .map((row) => PairedDeviceSchema.parse({ ...row }));
    const challenge = this.liveChallenge();
    return {
      devices,
      pending:
        challenge === undefined
          ? null
          : {
              id: challenge.id,
              expiresAt: new Date(challenge.expiresAtMs).toISOString(),
              claim:
                challenge.claim === undefined
                  ? null
                  : { name: challenge.claim.name, code: challenge.claim.code }
            }
    };
  }

  start(): PairingStartResponse {
    this.purge();
    this.assertCapacity(
      Number(this.db.prepare("SELECT COUNT(*) AS total FROM paired_devices").get()?.["total"]) <
        MAX_PAIRED_DEVICES
    );
    const ticket = createSecret();
    const challenge: Challenge = {
      id: newId("pairing"),
      ticketDigest: digest(ticket),
      expiresAtMs: this.nowMs() + PAIRING_CHALLENGE_TTL_MS
    };
    this.challenge = challenge;
    this.deps.audit(`Started device pairing '${challenge.id}'.`);
    return { id: challenge.id, ticket, expiresAt: new Date(challenge.expiresAtMs).toISOString() };
  }

  claim(input: unknown, source: string): PairingClaimResponse {
    const { ticket, name } = this.parsePublic(PairingClaimRequestSchema, input, source);
    const challenge = this.liveChallenge();
    if (
      challenge === undefined ||
      challenge.claim !== undefined ||
      challenge.ticketDigest !== digest(ticket)
    ) {
      return this.reject(source, "not_found", "This pairing ticket is not valid anymore.");
    }
    const pollToken = createSecret();
    const code = String(randomInt(1_000_000)).padStart(6, "0");
    challenge.claim = { name, code, pollDigest: digest(pollToken) };
    this.deps.audit(`A device claimed pairing '${challenge.id}'.`);
    return { pollToken, code, expiresAt: new Date(challenge.expiresAtMs).toISOString() };
  }

  poll(input: unknown, source: string): PairingPollResponse {
    const { pollToken } = this.parsePublic(PairingPollRequestSchema, input, source);
    const key = digest(pollToken);
    this.purge();
    if (this.liveChallenge()?.claim?.pollDigest === key) {
      return { status: "pending" };
    }
    const delivery = this.deliveries.get(key);
    this.deliveries.delete(key);
    if (
      delivery === undefined ||
      this.db
        .prepare("UPDATE paired_devices SET collect_by = NULL WHERE id = ?")
        .run(delivery.deviceId).changes === 0
    ) {
      return this.reject(source, "not_found", "This pairing request is not valid anymore.");
    }
    return { status: "approved", token: delivery.token, expiresAt: delivery.expiresAt };
  }

  approve(input: unknown): PairingState {
    const { id, code } = parseInput(PairingApproveRequestSchema, input);
    this.purge();
    const challenge = this.liveChallenge();
    if (challenge?.id !== id || challenge.claim === undefined) {
      throw new ControlPlaneError("not_found", "No claimed pairing with this id is pending.");
    }
    if (challenge.claim.code !== code) {
      throw new ControlPlaneError("conflict", "The verification code does not match.");
    }
    const deviceId = newId("device");
    const token = createSecret();
    const nowMs = this.nowMs();
    const expiresAt = new Date(nowMs + PAIRED_DEVICE_TTL_MS).toISOString();
    const collectByMs = nowMs + PAIRING_DELIVERY_TTL_MS;
    const { changes } = this.db
      .prepare(
        `INSERT INTO paired_devices (id, name, token_digest, created_at, expires_at, collect_by)
         SELECT ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM paired_devices) < ?`
      )
      .run(
        deviceId,
        challenge.claim.name,
        digest(token),
        new Date(nowMs).toISOString(),
        expiresAt,
        new Date(collectByMs).toISOString(),
        MAX_PAIRED_DEVICES
      );
    this.assertCapacity(changes === 1);
    this.deliveries.set(challenge.claim.pollDigest, { deviceId, token, expiresAt, collectByMs });
    this.challenge = undefined;
    this.deps.audit(`The owner approved pairing '${id}' as device '${deviceId}'.`);
    return this.state();
  }

  cancel(input: unknown): PairingState {
    const { id } = parseInput(PairingIdRequestSchema, input);
    if (this.challenge?.id === id) {
      this.challenge = undefined;
      this.deps.audit(`The owner cancelled pairing '${id}'.`);
    }
    return this.state();
  }

  revoke(input: unknown): PairingState {
    const { id } = parseInput(PairingIdRequestSchema, input);
    const { changes } = this.db.prepare("DELETE FROM paired_devices WHERE id = ?").run(id);
    for (const [key, delivery] of this.deliveries) {
      if (delivery.deviceId === id) {
        this.deliveries.delete(key);
      }
    }
    if (changes !== 0) {
      this.deps.audit(`The owner revoked device '${id}'.`);
    }
    return this.state();
  }

  private nowMs(): number {
    return this.deps.now().getTime();
  }

  private nowIso(): string {
    return this.deps.now().toISOString();
  }

  private liveChallenge(): Challenge | undefined {
    if (this.challenge !== undefined && this.challenge.expiresAtMs <= this.nowMs()) {
      this.challenge = undefined;
    }
    return this.challenge;
  }

  private purge(): void {
    const now = this.nowIso();
    this.db
      .prepare("DELETE FROM paired_devices WHERE expires_at <= ? OR collect_by <= ?")
      .run(now, now);
    for (const [key, delivery] of this.deliveries) {
      if (delivery.collectByMs <= this.nowMs()) {
        this.deliveries.delete(key);
      }
    }
  }

  private assertCapacity(hasRoom: boolean): void {
    if (!hasRoom) {
      throw new ControlPlaneError(
        "conflict",
        `At most ${MAX_PAIRED_DEVICES} devices can be paired. Revoke one first.`
      );
    }
  }

  private hasProxyProof(input: unknown, source: string): boolean {
    if (source !== "127.0.0.1" && source !== "::1" && source !== "::ffff:127.0.0.1") return false;
    if (!input || typeof input !== "object") return false;
    const challenge = this.liveChallenge();
    if ("ticket" in input && typeof input.ticket === "string") {
      return challenge?.claim === undefined && challenge?.ticketDigest === digest(input.ticket);
    }
    if ("pollToken" in input && typeof input.pollToken === "string") {
      const key = digest(input.pollToken);
      const delivery = this.deliveries.get(key);
      return challenge?.claim?.pollDigest === key || (delivery !== undefined && delivery.collectByMs > this.nowMs());
    }
    return false;
  }

  private parsePublic<T>(schema: InputSchema<T>, input: unknown, source: string): T {
    const failure = this.failures.get(source);
    if (
      failure !== undefined &&
      failure.count >= PAIRING_FAILURE_LIMIT &&
      failure.resetAtMs > this.nowMs() &&
      !this.hasProxyProof(input, source)
    ) {
      throw new ControlPlaneError("rate_limited", "Too many failed pairing attempts. Wait.");
    }
    const result = schema.safeParse(input);
    return result.success
      ? result.data
      : this.reject(source, "invalid", "The pairing request is not valid.");
  }

  private reject(source: string, code: "invalid" | "not_found", message: string): never {
    const current = this.failures.get(source);
    if (current !== undefined && current.resetAtMs > this.nowMs()) {
      current.count += 1;
    } else {
      this.failures.delete(source);
      const oldest = this.failures.keys().next().value;
      if (this.failures.size >= MAX_TRACKED_SOURCES && oldest !== undefined) {
        this.failures.delete(oldest);
      }
      this.failures.set(source, { count: 1, resetAtMs: this.nowMs() + PAIRING_FAILURE_WINDOW_MS });
    }
    throw new ControlPlaneError(code, message);
  }
}
