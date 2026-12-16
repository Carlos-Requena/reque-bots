import { describe, expect, it } from "vitest";
import {
  ApprovalActionKeySchema,
  BotPatchSchema,
  BotProfileSchema,
  CreateSessionRequestSchema,
  DaemonSseEventSchema,
  DEFAULT_SPECIALIST_FLEET,
  IsoTimestampSchema,
  SendMessageRequestSchema
} from "./index.js";

describe("default specialist fleet", () => {
  it("contains the five validated presets with opt-in proactivity off", () => {
    expect(
      DEFAULT_SPECIALIST_FLEET.map(({ id, provider, modelHint }) => [id, provider, modelHint])
    ).toEqual([
      ["research", "claude", undefined],
      ["copy", "antigravity", undefined],
      ["code", "codex", undefined],
      ["design", "codex", "gpt-6.3-astra"],
      ["ops", "codex", undefined]
    ]);
    for (const bot of DEFAULT_SPECIALIST_FLEET) {
      expect(BotProfileSchema.parse(bot)).toEqual(bot);
      expect(bot.proactivity.enabled).toBe(false);
      expect(Object.isFrozen(bot)).toBe(true);
    }
  });
});

describe("API request contracts", () => {
  it("keeps bot patches strict and partial", () => {
    expect(BotPatchSchema.parse({ appearance: { wearingHat: true } })).toEqual({
      appearance: { wearingHat: true }
    });
    expect(BotPatchSchema.parse({ modelHint: null })).toEqual({ modelHint: null });
    for (const patch of [
      {},
      { id: "new-id" },
      { compaction: { autoCompactAtTokens: 54_999 } },
      { compaction: { autoCompactAtTokens: 60_001 } },
      { proactivity: { enabled: true, allowedToolAccess: "write" } },
      { modelHint: "-c evil=true" }
    ]) {
      expect(BotPatchSchema.safeParse(patch).success).toBe(false);
    }
  });

  it("bounds session membership and message content", () => {
    const accepts = (value: unknown): boolean => CreateSessionRequestSchema.safeParse(value).success;
    expect(accepts({ botIds: ["a"] })).toBe(true);
    expect(accepts({ botIds: ["a", "b"], isGroupChat: true })).toBe(true);
    expect(accepts({ botIds: ["a", "b"], isGroupChat: false })).toBe(false);
    expect(accepts({ botIds: [] })).toBe(false);
    expect(accepts({ botIds: ["1", "2", "3", "4", "5", "6", "7"] })).toBe(false);
    expect(SendMessageRequestSchema.safeParse({ content: " \n" }).success).toBe(false);
    expect(SendMessageRequestSchema.parse({ content: "  code\n" }).content).toBe("  code\n");
  });

  it("normalizes instants to UTC and rejects wildcard action keys", () => {
    expect(IsoTimestampSchema.parse("2026-12-16T15:00:00+01:00")).toBe("2026-12-16T14:00:00.000Z");
    expect(IsoTimestampSchema.safeParse("tomorrow").success).toBe(false);
    expect(ApprovalActionKeySchema.safeParse("mail.*").success).toBe(false);
  });

  it("discriminates server-sent events by type", () => {
    expect(
      DaemonSseEventSchema.safeParse({ type: "text_delta", turnId: "t", text: "hi" }).success
    ).toBe(true);
    expect(DaemonSseEventSchema.safeParse({ type: "text_delta", turnId: "t" }).success).toBe(false);
    expect(DaemonSseEventSchema.safeParse({ type: "unknown", turnId: "t" }).success).toBe(false);
  });
});
