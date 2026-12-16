import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const DEFAULT_HOOK_TOLERANCE_SECONDS = 300;

const SECRET_PREFIX = "whsec_";
const SECRET_RE = /^whsec_[A-Za-z0-9+/]{43}=$/;
const SIGNATURE_VERSION = "v1=";
const SIGNATURE_RE = /^v1=[0-9a-f]{64}$/;

export interface HookSignatureInput {
  readonly secret: string;
  readonly timestampSec: number;
  readonly rawBody: string;
}

export interface HookVerificationInput extends HookSignatureInput {
  readonly signature: string;
  readonly nowSec?: number;
  readonly toleranceSec?: number;
}

export function generateHookSecret(): string {
  return SECRET_PREFIX + randomBytes(32).toString("base64");
}

/**
 * Signs `${timestampSec}.${rawBody}` with HMAC-SHA256 and returns `v1=<hex>`. The key is the
 * base64-decoded part of the secret after `whsec_`.
 *
 * Every delivery carries a unique `X-Requena-Delivery-Id` header, which repeats the `deliveryId` of
 * the signed body. A receiver should check the signature, require both ids to be equal, and refuse
 * an id it has already seen within the timestamp tolerance. That rejects replays in the window.
 */
export function signInferenceHookPayload(input: HookSignatureInput): string {
  if (!SECRET_RE.test(input.secret)) {
    throw new Error("Inference hook secrets look like whsec_<base64 of 32 bytes>.");
  }
  if (!Number.isSafeInteger(input.timestampSec)) {
    throw new Error("The signature timestamp must be whole seconds.");
  }
  const key = Buffer.from(input.secret.slice(SECRET_PREFIX.length), "base64");
  const digest = createHmac("sha256", key)
    .update(`${input.timestampSec}.${input.rawBody}`, "utf8")
    .digest("hex");
  return SIGNATURE_VERSION + digest;
}

/**
 * Verifies a signature in constant time and rejects timestamps more than `toleranceSec` away from
 * `nowSec` in either direction, which bounds replays.
 */
export function verifyInferenceHookSignature(input: HookVerificationInput): boolean {
  const nowSec = input.nowSec ?? Math.floor(Date.now() / 1000);
  const toleranceSec = input.toleranceSec ?? DEFAULT_HOOK_TOLERANCE_SECONDS;
  if (
    !Number.isSafeInteger(input.timestampSec) ||
    !(Math.abs(nowSec - input.timestampSec) <= toleranceSec) ||
    !SIGNATURE_RE.test(input.signature)
  ) {
    return false;
  }
  return timingSafeEqual(
    Buffer.from(signInferenceHookPayload(input), "utf8"),
    Buffer.from(input.signature, "utf8")
  );
}
