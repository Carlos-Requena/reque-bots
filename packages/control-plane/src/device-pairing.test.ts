import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  MAX_PAIRED_DEVICES,
  PairingStateSchema,
  type PairingClaimResponse,
  type PairingStartResponse
} from "@requena-bots/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DevicePairing,
  PAIRED_DEVICE_TTL_MS,
  PAIRING_CHALLENGE_TTL_MS,
  PAIRING_DELIVERY_TTL_MS,
  PAIRING_FAILURE_LIMIT,
  PAIRING_FAILURE_WINDOW_MS
} from "./device-pairing.js";
import { ControlPlaneError, type ControlPlaneErrorCode } from "./errors.js";

const PHONE = "100.64.0.2";
const WRONG_SECRET = "a".repeat(43);

let directory = "";
let databasePath = "";
let nowMs = 0;
let audits: string[] = [];
let open: DevicePairing[] = [];

function createPairing(): DevicePairing {
  const pairing = new DevicePairing({
    databasePath,
    now: () => new Date(nowMs),
    audit: (summary) => audits.push(summary)
  });
  open.push(pairing);
  return pairing;
}

function errorCode(work: () => unknown): ControlPlaneErrorCode | undefined {
  try {
    work();
  } catch (error) {
    if (error instanceof ControlPlaneError) {
      return error.code;
    }
    throw error;
  }
  return undefined;
}

function claim(
  pairing: DevicePairing,
  name = "Phone"
): { readonly started: PairingStartResponse; readonly claimed: PairingClaimResponse } {
  const started = pairing.start();
  return { started, claimed: pairing.claim({ ticket: started.ticket, name }, PHONE) };
}

function pair(pairing: DevicePairing, name = "Phone"): { readonly id: string; readonly token: string } {
  const { started, claimed } = claim(pairing, name);
  const state = pairing.approve({ id: started.id, code: claimed.code });
  const result = pairing.poll({ pollToken: claimed.pollToken }, PHONE);
  if (result.status !== "approved") {
    throw new Error("The pairing was not approved.");
  }
  return { id: state.devices.at(-1)?.id ?? "", token: result.token };
}

function storedRows(): readonly Record<string, unknown>[] {
  const database = new DatabaseSync(databasePath);
  const rows = database.prepare("SELECT * FROM paired_devices").all();
  database.close();
  return rows.map((row) => ({ ...row }));
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "requena-pairing-"));
  databasePath = join(directory, "pairing.sqlite");
  nowMs = Date.parse("2026-01-01T00:00:00.000Z");
  audits = [];
});

afterEach(() => {
  for (const pairing of open) {
    pairing.close();
  }
  open = [];
  rmSync(directory, { recursive: true, force: true });
});

describe("device pairing", () => {
  it("shows the same code on both ends and hands the token out once", () => {
    const pairing = createPairing();
    const started = pairing.start();
    expect(Buffer.from(started.ticket, "base64url")).toHaveLength(32);
    expect(pairing.state().pending).toEqual({
      id: started.id,
      expiresAt: started.expiresAt,
      claim: null
    });

    const claimed = pairing.claim({ ticket: started.ticket, name: "  Carlos’s iPhone " }, PHONE);
    expect(claimed.code).toMatch(/^\d{6}$/);
    expect(pairing.state().pending?.claim).toEqual({
      name: "Carlos’s iPhone",
      code: claimed.code
    });
    expect(pairing.poll({ pollToken: claimed.pollToken }, PHONE)).toEqual({ status: "pending" });

    const state = PairingStateSchema.parse(
      pairing.approve({ id: started.id, code: claimed.code })
    );
    expect(state.pending).toBeNull();
    expect(state.devices).toMatchObject([{ name: "Carlos’s iPhone" }]);

    const result = pairing.poll({ pollToken: claimed.pollToken }, PHONE);
    if (result.status !== "approved") {
      throw new Error("The pairing was not approved.");
    }
    expect(Buffer.from(result.token, "base64url")).toHaveLength(32);
    expect(Date.parse(result.expiresAt) - nowMs).toBe(PAIRED_DEVICE_TTL_MS);
    expect(pairing.authenticate(result.token)).toBe(state.devices[0]?.id);
    expect(errorCode(() => pairing.poll({ pollToken: claimed.pollToken }, PHONE))).toBe(
      "not_found"
    );
  });

  it("persists only the token digest and keeps secrets out of the audit", () => {
    const pairing = createPairing();
    const { started, claimed } = claim(pairing);
    pairing.approve({ id: started.id, code: claimed.code });
    const result = pairing.poll({ pollToken: claimed.pollToken }, PHONE);
    const token = result.status === "approved" ? result.token : "";

    const rows = storedRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.["token_digest"]).toBe(createHash("sha256").update(token).digest("hex"));
    const persisted = JSON.stringify([rows, audits]);
    for (const secret of [token, started.ticket, claimed.pollToken, claimed.code]) {
      expect(persisted).not.toContain(secret);
    }
    expect(audits).toHaveLength(3);
  });

  it("takes one claim per ticket and voids a replaced or cancelled challenge", () => {
    const pairing = createPairing();
    const { started, claimed } = claim(pairing);
    expect(errorCode(() => pairing.claim({ ticket: started.ticket, name: "Other" }, PHONE))).toBe(
      "not_found"
    );
    expect(pairing.state().pending?.claim?.name).toBe("Phone");

    const replacement = pairing.start();
    expect(errorCode(() => pairing.poll({ pollToken: claimed.pollToken }, PHONE))).toBe(
      "not_found"
    );
    expect(errorCode(() => pairing.approve({ id: started.id, code: claimed.code }))).toBe(
      "not_found"
    );

    expect(pairing.cancel({ id: started.id }).pending?.id).toBe(replacement.id);
    expect(pairing.cancel({ id: replacement.id }).pending).toBeNull();
    expect(
      errorCode(() => pairing.claim({ ticket: replacement.ticket, name: "Phone" }, PHONE))
    ).toBe("not_found");
  });

  it("creates no device for a wrong code, an unclaimed ticket, or a repeated approval", () => {
    const pairing = createPairing();
    const started = pairing.start();
    expect(errorCode(() => pairing.approve({ id: started.id, code: "000000" }))).toBe("not_found");
    const claimed = pairing.claim({ ticket: started.ticket, name: "Phone" }, PHONE);
    const wrong = claimed.code === "000000" ? "000001" : "000000";
    expect(errorCode(() => pairing.approve({ id: started.id, code: wrong }))).toBe("conflict");
    expect(pairing.state().devices).toEqual([]);
    pairing.approve({ id: started.id, code: claimed.code });
    expect(errorCode(() => pairing.approve({ id: started.id, code: claimed.code }))).toBe(
      "not_found"
    );
    expect(pairing.state().devices).toHaveLength(1);
  });

  it("expires the ticket, the claim, and the device", () => {
    const pairing = createPairing();
    const unclaimed = pairing.start();
    nowMs += PAIRING_CHALLENGE_TTL_MS;
    expect(errorCode(() => pairing.claim({ ticket: unclaimed.ticket, name: "Phone" }, PHONE))).toBe(
      "not_found"
    );

    const { started, claimed } = claim(pairing);
    nowMs += PAIRING_CHALLENGE_TTL_MS;
    expect(errorCode(() => pairing.approve({ id: started.id, code: claimed.code }))).toBe(
      "not_found"
    );
    expect(errorCode(() => pairing.poll({ pollToken: claimed.pollToken }, PHONE))).toBe(
      "not_found"
    );

    const device = pair(pairing);
    nowMs += PAIRED_DEVICE_TTL_MS - 1;
    expect(pairing.authenticate(device.token)).toBe(device.id);
    nowMs += 1;
    expect(pairing.authenticate(device.token)).toBeUndefined();
    expect(pairing.isActive(device.id)).toBe(false);
    expect(pairing.state().devices).toEqual([]);
  });

  it("removes a device whose token is never collected, also after a restart", () => {
    const pairing = createPairing();
    const { started, claimed } = claim(pairing);
    pairing.approve({ id: started.id, code: claimed.code });
    nowMs += PAIRING_DELIVERY_TTL_MS;
    expect(errorCode(() => pairing.poll({ pollToken: claimed.pollToken }, PHONE))).toBe(
      "not_found"
    );
    expect(storedRows()).toEqual([]);

    const second = claim(pairing);
    pairing.approve({ id: second.started.id, code: second.claimed.code });
    pairing.close();
    open = [];
    const restarted = createPairing();
    expect(errorCode(() => restarted.poll({ pollToken: second.claimed.pollToken }, PHONE))).toBe(
      "not_found"
    );
    nowMs += PAIRING_DELIVERY_TTL_MS;
    expect(restarted.state().devices).toEqual([]);
  });

  it("keeps devices and forgets challenges across a restart", () => {
    const pairing = createPairing();
    const device = pair(pairing);
    const started = pairing.start();
    pairing.close();
    open = [];

    const restarted = createPairing();
    expect(restarted.authenticate(device.token)).toBe(device.id);
    expect(restarted.state().pending).toBeNull();
    expect(errorCode(() => restarted.claim({ ticket: started.ticket, name: "Phone" }, PHONE))).toBe(
      "not_found"
    );
  });

  it("revokes a device at once, even before it collects its token", () => {
    const pairing = createPairing();
    const first = pair(pairing, "First");
    const second = pair(pairing, "Second");
    expect(pairing.revoke({ id: first.id }).devices).toMatchObject([{ name: "Second" }]);
    expect(pairing.authenticate(first.token)).toBeUndefined();
    expect(pairing.authenticate(second.token)).toBe(second.id);
    expect(pairing.revoke({ id: first.id }).devices).toHaveLength(1);

    const { started, claimed } = claim(pairing);
    const id = pairing.approve({ id: started.id, code: claimed.code }).devices.at(-1)?.id;
    pairing.revoke({ id });
    expect(errorCode(() => pairing.poll({ pollToken: claimed.pollToken }, PHONE))).toBe(
      "not_found"
    );
  });

  it("does not exempt expired deliveries from the loopback failure limit", () => {
    const pairing = createPairing();
    const {started, claimed} = claim(pairing);
    pairing.approve({id:started.id,code:claimed.code});
    nowMs += PAIRING_DELIVERY_TTL_MS - 1;
    const proxy = "127.0.0.1";
    for (let count=0;count<PAIRING_FAILURE_LIMIT;count++) {
      expect(errorCode(() => pairing.claim({ticket:WRONG_SECRET,name:"Phone"},proxy))).toBe("not_found");
    }
    nowMs += 1;
    expect(errorCode(() => pairing.poll({pollToken:claimed.pollToken},proxy))).toBe("rate_limited");
  });

  it("limits failed claims and polls per source without locking the others out", () => {
    const pairing = createPairing();
    const started = pairing.start();
    const guess = (): unknown => pairing.claim({ ticket: WRONG_SECRET, name: "x" }, "10.0.0.9");
    for (let attempt = 0; attempt < PAIRING_FAILURE_LIMIT - 1; attempt += 1) {
      expect(errorCode(guess)).toBe("not_found");
    }
    expect(errorCode(() => pairing.poll({ pollToken: "short" }, "10.0.0.9"))).toBe("invalid");
    expect(errorCode(guess)).toBe("rate_limited");
    expect(errorCode(() => pairing.poll({ pollToken: WRONG_SECRET }, "10.0.0.9"))).toBe(
      "rate_limited"
    );
    expect(
      errorCode(() => pairing.claim({ ticket: started.ticket, name: "x" }, "10.0.0.9"))
    ).toBe("rate_limited");

    expect(pairing.claim({ ticket: started.ticket, name: "Phone" }, PHONE).code).toBeDefined();
    nowMs += PAIRING_FAILURE_WINDOW_MS;
    expect(errorCode(guess)).toBe("not_found");
  });

  it("rejects unsafe names and extra fields without echoing the input or using the ticket", () => {
    const pairing = createPairing();
    const started = pairing.start();
    for (const input of [
      { ticket: started.ticket, name: "" },
      { ticket: started.ticket, name: "x".repeat(65) },
      { ticket: started.ticket, name: "spoof‮gnp" },
      { ticket: started.ticket, name: "two\nlines" },
      { ticket: started.ticket, name: "Phone", [started.ticket]: true }
    ]) {
      expect(() => pairing.claim(input, PHONE)).toThrow(/^The pairing request is not valid\.$/);
    }
    expect(pairing.claim({ ticket: started.ticket, name: "Phone" }, PHONE).code).toBeDefined();
  });

  it("bounds the number of paired devices", () => {
    const pairing = createPairing();
    const devices = Array.from({ length: MAX_PAIRED_DEVICES }, (_, index) =>
      pair(pairing, `Phone ${index}`)
    );
    expect(errorCode(() => pairing.start())).toBe("conflict");
    pairing.revoke({ id: devices[0]?.id });
    expect(pairing.start().ticket).toBeDefined();
  });
});
