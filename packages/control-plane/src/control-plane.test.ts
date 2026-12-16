import { describe, expect, it } from "vitest";
import { ProviderRegistry } from "@requena-bots/providers";
import { SandboxZoneManager } from "@requena-bots/sandbox";
import { MAX_RULES_PER_KIND, type SandboxDriver, type SecurityZoneId } from "@requena-bots/shared";
import { ControlPlane } from "./index.js";

function createControlPlane(): ControlPlane {
  const stubDriver: SandboxDriver = {
    async ensureZoneRunning(spec) {
      return { zoneId: spec.zoneId, status: "running" };
    },
    async hibernateZone(zoneId: SecurityZoneId) {
      return { zoneId, status: "hibernated" };
    },
    async getZoneState(zoneId: SecurityZoneId) {
      return { zoneId, status: "hibernated" };
    }
  };
  return new ControlPlane({
    providers: new ProviderRegistry(),
    sandboxes: new SandboxZoneManager(stubDriver)
  });
}

describe("ControlPlane state integrity and governance enforcement", () => {
  it("freezes stored bots and rules and rejects duplicate bot registrations", () => {
    const cp = createControlPlane();
    const bot = cp.registerBot({
      id: "ralsei-chief",
      name: "Chief Ralsei",
      roleTitle: "Coordinator",
      provider: "antigravity",
      securityZoneId: "zone-main"
    });

    expect(() =>
      cp.registerBot({
        id: "ralsei-chief",
        name: "Hijack",
        roleTitle: "Hijack",
        provider: "codex",
        securityZoneId: "zone-other"
      })
    ).toThrow("already registered");

    expect(Object.isFrozen(bot)).toBe(true);
    expect(Object.isFrozen(bot.compaction)).toBe(true);
    expect(() => {
      (bot.compaction as { autoCompactAtTokens: number }).autoCompactAtTokens = 999_999;
    }).toThrow();

    const rule = cp.addApprovalRule({
      id: "ask-delete",
      kind: "ask_first",
      actionPattern: "repo.delete"
    });
    expect(Object.isFrozen(rule)).toBe(true);
  });

  it("validates rules and enforces MAX_RULES_PER_KIND with oldest allow eviction and strict ask_first cap", () => {
    const cp = createControlPlane();

    expect(() =>
      cp.addApprovalRule({ id: "", kind: "bogus", actionPattern: "" })
    ).toThrow();

    for (let index = 0; index < MAX_RULES_PER_KIND; index += 1) {
      cp.addApprovalRule({
        id: `allow-${index}`,
        kind: "allow_automatically",
        actionPattern: `tool.read.${index}`
      });
    }

    cp.addApprovalRule({
      id: "allow-20",
      kind: "allow_automatically",
      actionPattern: "tool.read.20"
    });

    const allowIds = cp
      .listApprovalRules()
      .filter((r) => r.kind === "allow_automatically")
      .map((r) => r.id);
    expect(allowIds).toHaveLength(MAX_RULES_PER_KIND);
    expect(allowIds).not.toContain("allow-0");
    expect(allowIds).toContain("allow-20");

    for (let index = 0; index < MAX_RULES_PER_KIND; index += 1) {
      cp.addApprovalRule({
        id: `ask-${index}`,
        kind: "ask_first",
        actionPattern: `tool.write.${index}`
      });
    }

    expect(() =>
      cp.addApprovalRule({
        id: "ask-overflow",
        kind: "ask_first",
        actionPattern: "tool.write.20"
      })
    ).toThrow("Maximum of 20 ask_first rules");
  });

  it("enforces per-bot opt-in proactivity and rejects non-finite token counts", () => {
    const cp = createControlPlane();
    cp.registerBot({
      id: "quiet-bot",
      name: "Quiet",
      roleTitle: "Default opt-out",
      provider: "claude",
      securityZoneId: "zone-research"
    });
    cp.registerBot({
      id: "proactive-bot",
      name: "Watcher",
      roleTitle: "Opted-in reader",
      provider: "claude",
      securityZoneId: "zone-research",
      proactivity: {
        enabled: true,
        allowedToolAccess: "read_only",
        logAllBackgroundCalls: true
      }
    });

    const denied = cp.evaluateToolCall("quiet-bot", {
      actionKey: "calendar.list",
      readOnlyHint: true,
      isProactiveBackground: true
    });
    expect(denied.verdict).toBe("deny");

    const allowed = cp.evaluateToolCall("proactive-bot", {
      actionKey: "calendar.list",
      readOnlyHint: true,
      isProactiveBackground: true
    });
    expect(allowed.verdict).toBe("allow");

    expect(() => cp.shouldCompactContext("quiet-bot", Number.NaN)).toThrow();
    expect(() => cp.shouldCompactContext("quiet-bot", -1)).toThrow();
    expect(cp.shouldCompactContext("quiet-bot", 58_000)).toBe(true);
  });
});
