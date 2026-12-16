import { describe, expect, it } from "vitest";
import {
  ApprovalRuleSchema,
  asBotId,
  BotProfileSchema,
  evaluateApprovalRules,
  isApprovalActionAllowed,
  type ApprovalRule
} from "./index.js";

describe("BotProfile invariants (Grok Bot corrections)", () => {
  it("defaults proactivity to opt-in false, read-only, and compaction within 55K-60K", () => {
    const bot = BotProfileSchema.parse({
      id: "research-bot",
      name: "Research Bot",
      roleTitle: "Investigación y síntesis",
      provider: "claude",
      securityZoneId: "zone-research"
    });

    expect(bot.proactivity.enabled).toBe(false);
    expect(bot.proactivity.allowedToolAccess).toBe("read_only");
    expect(bot.proactivity.logAllBackgroundCalls).toBe(true);
    expect(bot.compaction.autoCompactAtTokens).toBeGreaterThanOrEqual(55_000);
    expect(bot.compaction.autoCompactAtTokens).toBeLessThanOrEqual(60_000);
    expect(bot.appearance.furVariant).toBe("light");
    expect(bot.appearance.wearingHat).toBe(false);
  });

  it("rejects compaction thresholds above 60K and whitespace-only identifiers", () => {
    expect(() =>
      BotProfileSchema.parse({
        id: "unsafe-bot",
        name: "Unsafe Bot",
        roleTitle: "Test",
        provider: "codex",
        securityZoneId: "zone-dev",
        compaction: {
          autoCompactAtTokens: 200_000,
          showContextMeter: true,
          allowManualReset: true
        }
      })
    ).toThrow();

    expect(() =>
      BotProfileSchema.parse({
        id: "   ",
        name: "Blank",
        roleTitle: "Test",
        provider: "claude",
        securityZoneId: "   "
      })
    ).toThrow();
  });

  it("rejects empty branded IDs", () => {
    expect(() => asBotId("   ")).toThrow("BotId cannot be empty");
    expect(asBotId("copy-bot")).toBe("copy-bot");
  });
});

describe("Deterministic governance and approval precedence", () => {
  const overlappingRules: readonly ApprovalRule[] = [
    {
      id: "allow-mail",
      kind: "allow_automatically",
      actionPattern: "mail.*",
      lockedByOwner: false
    },
    {
      id: "ask-mail-send",
      kind: "ask_first",
      actionPattern: "mail.send",
      lockedByOwner: true
    }
  ];

  it("ensures ask_first always overrides allow_automatically", () => {
    const result = evaluateApprovalRules(overlappingRules, {
      actionKey: "mail.send",
      readOnlyHint: false,
      isProactiveBackground: false
    });

    expect(result.verdict).toBe("ask");
    expect(result.reason).toContain("ask_first");
  });

  it("rejects boundSkillHash on ask_first rules so guards can never fail open on tampering", () => {
    expect(() =>
      ApprovalRuleSchema.parse({
        id: "bad-ask",
        kind: "ask_first",
        actionPattern: "mail.send",
        boundSkillHash: "sha256:h1",
        lockedByOwner: true
      })
    ).toThrow();
  });

  it("rejects unsupported wildcard glob patterns instead of silently never matching", () => {
    for (const badPattern of ["*.delete", "mail.*.send", "mail.**", "**"]) {
      expect(() =>
        ApprovalRuleSchema.parse({
          id: "bad-glob",
          kind: "ask_first",
          actionPattern: badPattern,
          lockedByOwner: false
        })
      ).toThrow();
    }

    const catchAll = evaluateApprovalRules(
      [
        {
          id: "ask-all",
          kind: "ask_first",
          actionPattern: "*",
          lockedByOwner: true
        }
      ],
      {
        actionKey: "mail.send",
        readOnlyHint: false,
        isProactiveBackground: false
      }
    );
    expect(catchAll.verdict).toBe("ask");
  });

  it("denies proactive background calls unless opted in AND readOnlyHint is true", () => {
    const notOptedIn = evaluateApprovalRules(overlappingRules, {
      actionKey: "calendar.list",
      readOnlyHint: true,
      isProactiveBackground: true,
      proactivityEnabled: false
    });
    expect(notOptedIn.verdict).toBe("deny");

    const writeProactive = evaluateApprovalRules(overlappingRules, {
      actionKey: "mail.draft",
      readOnlyHint: false,
      isProactiveBackground: true,
      proactivityEnabled: true
    });
    expect(writeProactive.verdict).toBe("deny");

    const readOptedIn = evaluateApprovalRules(overlappingRules, {
      actionKey: "calendar.list",
      readOnlyHint: true,
      isProactiveBackground: true,
      proactivityEnabled: true
    });
    expect(readOptedIn.verdict).toBe("allow");
  });

  it("invalidates hash-bound allow rules when skill hash changes (CVE-2026-136998 mitigation)", () => {
    const hashBoundRules: readonly ApprovalRule[] = [
      {
        id: "allow-github-pr",
        kind: "allow_automatically",
        actionPattern: "github.pr.comment",
        boundSkillHash: "sha256:aaa111",
        lockedByOwner: false
      }
    ];

    const matching = evaluateApprovalRules(hashBoundRules, {
      actionKey: "github.pr.comment",
      readOnlyHint: false,
      isProactiveBackground: false,
      skillHash: "sha256:aaa111"
    });
    const tampered = evaluateApprovalRules(hashBoundRules, {
      actionKey: "github.pr.comment",
      readOnlyHint: false,
      isProactiveBackground: false,
      skillHash: "sha256:bbb222"
    });

    expect(matching.verdict).toBe("allow");
    expect(tampered.verdict).toBe("ask");
  });

  it("matches destination and skill bindings exactly, in both directions", () => {
    const destination = "https://mcp.linear.app/mcp#POST";
    const verdict = (
      rule: { readonly boundDestination?: string; readonly boundSkillHash?: string },
      action: { readonly destination?: string; readonly skillHash?: string }
    ): string =>
      evaluateApprovalRules(
        [
          {
            id: "r",
            kind: "allow_automatically",
            actionPattern: "mcp.*",
            lockedByOwner: false,
            ...rule
          }
        ],
        {
          actionKey: "mcp.linear.create",
          readOnlyHint: false,
          isProactiveBackground: false,
          ...action
        }
      ).verdict;
    const bound = { boundDestination: destination };
    expect(verdict(bound, { destination })).toBe("ask");
    expect(verdict({}, { destination })).toBe("ask");
    expect(verdict(bound, {})).toBe("ask");
    expect(verdict(bound, { destination: `${destination}x` })).toBe("ask");
    expect(verdict(bound, { destination, skillHash: "a" })).toBe("ask");
    expect(verdict({ ...bound, boundSkillHash: "a" }, { destination })).toBe("ask");
    expect(verdict({ boundSkillHash: "a" }, { destination, skillHash: "a" })).toBe("ask");
    expect(verdict({ ...bound, boundSkillHash: "a" }, { destination, skillHash: "a" })).toBe("allow");
  });

  it("never lets a rule or a read-only hint allow a sandbox command or a page button", () => {
    const allow = (actionPattern: string) => ({
      id: actionPattern,
      kind: "allow_automatically" as const,
      actionPattern,
      lockedByOwner: true
    });
    const verdict = (actionKey: string, readOnlyHint: boolean): string =>
      evaluateApprovalRules(
        ["*", "s*", "sandbox.*", "sandbox.exec", "page.*", "page.update_action"].map(allow),
        { actionKey, readOnlyHint, isProactiveBackground: false }
      ).verdict;
    for (const actionKey of ["sandbox.exec", " SANDBOX.Exec ", "sandbox.x", "page.update_action"]) {
      expect([verdict(actionKey, false), verdict(actionKey, true)]).toEqual(["ask", "ask"]);
    }
    expect([verdict("page.update", false), verdict("sandboxes", false)]).toEqual(["allow", "allow"]);
  });

  it("blocks always_allow and non-originating approvers in group chats", () => {
    expect(
      isApprovalActionAllowed("always_allow", {
        isGroupChat: true,
        isOriginatingUser: true
      })
    ).toBe(false);

    expect(
      isApprovalActionAllowed("allow_once", {
        isGroupChat: true,
        isOriginatingUser: false
      })
    ).toBe(false);

    expect(
      isApprovalActionAllowed("allow_once", {
        isGroupChat: true,
        isOriginatingUser: true
      })
    ).toBe(true);
  });
});
