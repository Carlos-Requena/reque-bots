import { describe, expect, it } from "vitest";
import {
  CreatePageRequestSchema,
  CreateRoutineTriggerRequestSchema,
  CreateSessionRequestSchema,
  CreateSkillRequestSchema,
  ChatStreamEventSchema,
  CreateRoutineRequestSchema,
  DaemonSseEventSchema,
  DaemonStreamEventSchema,
  MAX_CODE_SCRIPT_CHARS,
  RoutineRecordSchema,
  InvokeMcpToolRequestSchema,
  isInertPageText,
  PatchSkillRequestSchema
} from "./index.js";

const SKILL = {
  scope: "team",
  title: "Triage",
  whenToApply: "When an issue arrives.",
  inputsAndAccess: "The issue tracker.",
  stepsAndDecisionRules: "Label, then assign.",
  validation: "Every issue has one owner.",
  deliveryFormat: "A short list.",
  approvalActions: "Closing an issue."
};

describe("automation contracts", () => {
  it("requires all six declarative skill fields and matches scope to bot", () => {
    const accepts = (value: unknown): boolean => CreateSkillRequestSchema.safeParse(value).success;
    expect(accepts(SKILL)).toBe(true);
    for (const field of [
      "title",
      "whenToApply",
      "inputsAndAccess",
      "stepsAndDecisionRules",
      "validation",
      "deliveryFormat",
      "approvalActions"
    ]) {
      expect(accepts({ ...SKILL, [field]: "  " })).toBe(false);
      expect(accepts({ ...SKILL, [field]: undefined })).toBe(false);
      expect(accepts({ ...SKILL, [field]: "x".repeat(8_001) })).toBe(false);
    }
    expect(accepts({ ...SKILL, scope: "bot" })).toBe(false);
    expect(accepts({ ...SKILL, scope: "bot", botId: "ops" })).toBe(true);
    expect(accepts({ ...SKILL, scope: "private", botId: "ops" })).toBe(false);
    expect(accepts({ ...SKILL, contentHash: `sha256:${"0".repeat(64)}` })).toBe(false);
    for (const patch of [{}, { scope: "team" }, { contentHash: "x" }, { title: " " }]) {
      expect(PatchSkillRequestSchema.safeParse(patch).success).toBe(false);
    }
  });

  it("enforces the minimum intervals and the shape of each trigger", () => {
    const accepts = (value: unknown): boolean =>
      CreateRoutineTriggerRequestSchema.safeParse(value).success;
    const watch = {
      kind: "event",
      source: "watch",
      watchUrl: "https://example.com/status",
      intervalMinutes: 15
    };
    for (const [intervalMinutes, isValid] of [
      [4, false],
      [4.9, false],
      [5, true],
      [5.5, false],
      ["5", false],
      [43_200, true],
      [43_201, false]
    ] as const) {
      expect(accepts({ kind: "schedule", intervalMinutes })).toBe(isValid);
    }
    expect(accepts(watch)).toBe(true);
    expect(accepts({ ...watch, intervalMinutes: 14 })).toBe(false);
    expect(accepts({ ...watch, intervalMinutes: undefined })).toBe(false);
    expect(accepts({ ...watch, watchUrl: undefined })).toBe(false);
    expect(accepts({ kind: "event", source: "github", filter: "opened" })).toBe(true);
    expect(accepts({ ...watch, source: "mail" })).toBe(false);
    expect(accepts({ kind: "webhook", secret: "mine" })).toBe(false);
  });

  it("accepts only inert page text", () => {
    for (const text of [
      "## Launch\n\n- **42** replies, latency < 5 ms\n- Data: ready [details](#metrics)",
      "Ratio 3:1, and 2 > 1"
    ]) {
      expect(isInertPageText(text)).toBe(true);
    }
    for (const text of [
      "<script>alert(1)</script>",
      "<img src=x onerror=alert(1)>",
      "<!-- hidden -->",
      "![pixel](https://evil.example/p.png)",
      "![pixel][ref]",
      "[x](https://evil.example)",
      "[x](//evil.example)",
      "[x](/\\evil.example)",
      "[x]: //evil.example",
      "www.evil.example",
      "[x](javascript:alert(1))",
      "[x](JaVaScRiPt&colon;alert(1))",
      "[x](java&#115;cript&#58;alert(1))",
      "[x](java&#x09;script&#x3a;alert(1))",
      "[x](java\tscript:alert(1))",
      "[x](vb\nscript:msgbox(1))",
      "[x](javascript :alert(1))",
      "[x](data :text/html,hi)",
      "[x](ht\ttps://evil.example)",
      "[x](javascript\\:alert(1))",
      "[x](data:text/html;base64,PHNjcmlwdD4=)",
      "[x](https&#58;&#47;&#47;evil.example)"
    ]) {
      expect(isInertPageText(text), text).toBe(false);
    }
  });

  it("rejects duplicate block ids, ragged tables, and unsafe text in every block field", () => {
    const accepts = (...blocks: readonly unknown[]): boolean =>
      CreatePageRequestSchema.safeParse({ botId: "ops", title: "Launch", blocks }).success;
    const metric = { id: "m", kind: "metric", label: "Users", value: "42" };
    expect(accepts(metric, { ...metric, id: "n" })).toBe(true);
    expect(accepts(metric, metric)).toBe(false);
    expect(accepts({ ...metric, html: "<b>" })).toBe(false);
    expect(accepts({ ...metric, delta: "<b>1</b>" })).toBe(false);
    expect(accepts({ id: "x", kind: "script", code: "alert(1)" })).toBe(false);
    const table = { id: "t", kind: "table", columns: ["A", "B"], rows: [["1", ""]] };
    expect(accepts(table)).toBe(true);
    expect(accepts({ ...table, rows: [["1"]] })).toBe(false);
    expect(accepts({ ...table, rows: [["1", "https://evil.example"]] })).toBe(false);
    expect(
      accepts({ id: "b", kind: "action_button", label: "Go", action: { kind: "open_url", url: "/" } })
    ).toBe(false);
  });

  it("bounds sessions to 1 or 2-6 unique bots and knows the handoff event", () => {
    const bots = (count: number) => Array.from({ length: count }, (_, index) => `bot-${index}`);
    const issue = (botIds: readonly string[]) =>
      CreateSessionRequestSchema.safeParse({ botIds }).error?.issues[0]?.message;
    for (const count of [1, 2, 6]) {
      expect(issue(bots(count))).toBeUndefined();
    }
    expect(issue([])).toContain("at least one bot");
    expect(issue(bots(7))).toContain("at most 6 bots");
    expect(issue(["a", "a"])).toContain("twice");
    const handoff = {
      type: "bot_handoff",
      sessionId: "s",
      turnId: "t",
      fromBotId: "a",
      toBotId: "b",
      depth: 4
    };
    expect(DaemonSseEventSchema.safeParse(handoff).success).toBe(true);
    expect(DaemonSseEventSchema.safeParse({ ...handoff, depth: 5 }).success).toBe(false);
  });

  it("takes a skillId or the skill content for a tool call, never both", () => {
    const call = { sessionId: "s", turnId: "t", toolCallId: "c", botId: "b", toolName: "x" };
    const accepts = (extra: object): boolean =>
      InvokeMcpToolRequestSchema.safeParse({ ...call, ...extra }).success;
    expect(accepts({ skillId: "skill" })).toBe(true);
    expect(accepts({ skillContent: "x" })).toBe(true);
    expect(accepts({ skillId: "skill", skillContent: "x" })).toBe(false);
  });

  it("ties code mode to a script, whose digest clients may leave out", () => {
    const base = { botId: "ops", name: "Digest", instructions: "Count." };
    const codeScript = { language: "node", source: "  console.log(1)  " };
    expect(CreateRoutineRequestSchema.parse(base)).toMatchObject({ executionMode: "llm" });
    expect(
      CreateRoutineRequestSchema.parse({ ...base, executionMode: "code", codeScript })
    ).toMatchObject({ codeScript: { source: "console.log(1)", synthesizeOutput: false } });
    expect(CreateRoutineRequestSchema.safeParse({ ...base, executionMode: "code" }).success).toBe(
      false
    );
    for (const invalid of [
      { ...codeScript, language: "ruby" },
      { ...codeScript, source: "  " },
      { ...codeScript, source: "x".repeat(MAX_CODE_SCRIPT_CHARS + 1) },
      { ...codeScript, source: "a\0b" },
      { ...codeScript, scriptHash: "md5:1" },
      { ...codeScript, env: {} }
    ]) {
      expect(
        CreateRoutineRequestSchema.safeParse({ ...base, codeScript: invalid }).success
      ).toBe(false);
    }
    const record = {
      ...base,
      id: "r",
      enabled: true,
      triggers: [],
      createdAtIso: "2026-12-16T12:00:00Z",
      updatedAtIso: "2026-12-16T12:00:00Z"
    };
    expect(RoutineRecordSchema.parse(record).executionMode).toBe("llm");
    expect(RoutineRecordSchema.safeParse({ ...record, executionMode: "code" }).success).toBe(false);
    expect(RoutineRecordSchema.safeParse({ ...record, codeScript }).success).toBe(false);
  });

  it("accepts tool events in every stream schema", () => {
    const at = "2026-12-16T12:00:00.000Z";
    const target = {
      sessionId: "s",
      turnId: "t",
      toolCallId: "c",
      kind: "mcp",
      serverId: "linear",
      toolName: "list"
    };
    const message = {
      id: "m",
      sessionId: "s",
      turnId: "t",
      role: "tool",
      content: "x",
      estimatedTokens: 1,
      createdAtIso: at
    };
    const result = { ...target, type: "tool_result", status: "blocked", message };
    for (const schema of [ChatStreamEventSchema, DaemonStreamEventSchema, DaemonSseEventSchema]) {
      expect(schema.parse(result)).toEqual(result);
      expect(schema.safeParse({ ...result, arguments: {} }).success).toBe(false);
      expect(
        schema.safeParse({ ...target, type: "tool_approval_required", toolClass: "write" }).success
      ).toBe(false);
    }
  });
});
