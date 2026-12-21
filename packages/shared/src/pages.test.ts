import { describe, expect, it } from "vitest";
import {
  BotActionSchema,
  CreateBotMemoryRequestSchema,
  CreateMemoryProposalRequestSchema,
  CreatePageRequestSchema,
  CreateWebWatchRequestSchema,
  DAILY_SKILL_TEMPLATES,
  PageBlockSchema,
  PageDataBindingSchema,
  PatchBotMemoryRequestSchema,
  PatchPageRequestSchema,
  PatchWebWatchRequestSchema,
  SkillContentSchema
} from "./index.js";

const HOSTILE = [
  "<script>alert(1)</script>",
  "<b>bold</b>",
  "![x](y)",
  "see https://evil.example",
  "www.evil.example",
  "javascript:alert(1)",
  "javascript&#00000058;alert(1)",
  "javascript&#x000003a;alert(1)",
  "&#60;img src=x&#62;"
];
const checklist = (item: object = {}, block: object = {}): object => ({
  id: "todo",
  kind: "checklist",
  title: "Shopping",
  items: [{ id: "1", text: "Milk", done: false, note: "2 l", ...item }],
  ...block
});
const chart = (point: object = {}, block: object = {}): object => ({
  id: "spend",
  kind: "chart",
  title: "Spend",
  chartType: "bar",
  unit: "EUR",
  series: [{ label: "Food", value: 12.5, tone: "accent", ...point }],
  ...block
});
const tabs = (tab: object = {}, block: object = {}): object => ({
  id: "sheet",
  kind: "tabs",
  title: "Sheet",
  tabs: [{ id: "a", label: "Concepts", summary: "S", rows: [{ label: "Q", value: "A" }], ...tab }],
  ...block
});
const button = (block: object = {}): object => ({
  id: "go",
  kind: "action_button",
  label: "Run",
  action: { kind: "run_routine", routineId: "r" },
  ...block
});
const accepts = (block: unknown): boolean => PageBlockSchema.safeParse(block).success;

describe("Pages v2 blocks", () => {
  it("accepts checklists, charts, and tabs", () => {
    for (const block of [checklist(), chart(), tabs(), checklist({}, { items: [] })]) {
      expect(PageBlockSchema.parse(block)).toEqual(block);
    }
    expect(accepts(tabs({ summary: undefined, rows: undefined }))).toBe(true);
    expect(accepts(chart({ value: -3 }, { chartType: "line" }))).toBe(true);
  });

  it("pairs a combo chart with a secondary series of the same length, and no other chart", () => {
    const secondarySeries = [{ label: "Food", value: 3 }];
    const combo = chart({}, { chartType: "combo", primaryLabel: "Sent", secondaryLabel: "Received", secondarySeries });
    expect(PageBlockSchema.parse(combo)).toEqual(combo);
    for (const block of [
      chart({}, { chartType: "combo" }),
      chart({}, { chartType: "combo", secondarySeries: [] }),
      chart({}, { chartType: "combo", secondarySeries: [...secondarySeries, ...secondarySeries] }),
      ...["bar", "line", "donut"].map((chartType) => chart({}, { chartType, secondarySeries }))
    ]) {
      expect(PageBlockSchema.safeParse(block).error?.issues.map(({ path }) => path), JSON.stringify(block)).toContainEqual([
        "secondarySeries"
      ]);
    }
  });

  it("lets an action button carry a description", () => {
    for (const block of [button(), button({ description: "Sends the weekly report." })]) {
      expect(PageBlockSchema.parse(block)).toEqual(block);
    }
    expect(accepts(button({ description: " " }))).toBe(false);
    expect(accepts(button({ description: "x".repeat(401) }))).toBe(false);
  });

  it.each(HOSTILE)("keeps %j out of every text field", (text) => {
    for (const block of [
      checklist({ text }),
      checklist({ note: text }),
      checklist({}, { title: text }),
      chart({ label: text }),
      chart({}, { title: text }),
      chart({}, { unit: text }),
      chart({}, { primaryLabel: text }),
      chart({}, { secondaryLabel: text }),
      chart({}, { chartType: "combo", secondarySeries: [{ label: text, value: 1 }] }),
      button({ description: text }),
      tabs({ label: text }),
      tabs({ summary: text }),
      tabs({ rows: [{ label: text, value: "A" }] }),
      tabs({ rows: [{ label: "Q", value: text }] }),
      tabs({}, { title: text })
    ]) {
      expect(accepts(block), JSON.stringify(block)).toBe(false);
    }
  });

  it("refuses repeated ids, numbers that are not finite, unknown fields, and oversized blocks", () => {
    const item = { id: "1", text: "Milk", done: false };
    const tab = { id: "a", label: "A" };
    const point = { label: "A", value: 1 };
    for (const block of [
      checklist({}, { items: [item, item] }),
      checklist({ done: "yes" }),
      checklist({ html: "x" }),
      checklist({}, { items: Array.from({ length: 201 }, (_, id) => ({ ...item, id: `${id}` })) }),
      tabs({}, { tabs: [tab, tab] }),
      tabs({}, { tabs: [] }),
      tabs({}, { tabs: Array.from({ length: 13 }, (_, id) => ({ ...tab, id: `${id}` })) }),
      tabs({ blocks: [] }),
      chart({ value: Number.NaN }),
      chart({ value: Number.POSITIVE_INFINITY }),
      chart({ value: "1" }),
      chart({}, { series: [] }),
      chart({}, { series: Array.from({ length: 61 }, () => point) }),
      chart({}, { chartType: "svg" }),
      chart({}, { svg: "x" })
    ]) {
      expect(accepts(block)).toBe(false);
    }
  });

  it("reads page options and lets a patch clear them", () => {
    const page = { botId: "azusa", title: "Home" };
    expect(CreatePageRequestSchema.parse(page)).toMatchObject({ pinnedToToday: false });
    expect(CreatePageRequestSchema.safeParse({ ...page, icon: "../x" }).success).toBe(false);
    expect(PatchPageRequestSchema.parse({ icon: null, dataBinding: null })).toEqual({
      icon: null,
      dataBinding: null
    });
    expect(PatchPageRequestSchema.safeParse({}).success).toBe(false);
    for (const [binding, isValid] of [
      [{ kind: "mcp_read", serverId: "linear", toolName: "list", targetBlockId: "a" }, true],
      [{ kind: "web_watch", watchId: "w", targetBlockId: "a" }, true],
      [{ kind: "today_summary", targetBlockId: "a" }, true],
      [{ kind: "web_watch", watchId: "w", url: "https://x.example", targetBlockId: "a" }, false],
      [{ kind: "mcp_write", serverId: "linear", toolName: "list", targetBlockId: "a" }, false]
    ] as const) {
      expect(PageDataBindingSchema.safeParse(binding).success, JSON.stringify(binding)).toBe(isValid);
    }
  });

  it("checks page_create and web_watch actions", () => {
    const create = { kind: "page_create", title: "Home", blocks: [checklist()] };
    expect(BotActionSchema.parse(create)).toEqual(create);
    for (const refused of [
      { ...create, title: "<b>x</b>" },
      { ...create, botId: "mio" },
      { ...create, blocks: [checklist(), checklist()] },
      { ...create, summary: "www.evil.example" },
      { kind: "web_watch", url: "https://example.com" },
      { kind: "web_watch", watchId: "w", url: "https://example.com" }
    ]) {
      expect(BotActionSchema.safeParse(refused).success).toBe(false);
    }
  });
});

describe("daily contracts", () => {
  it("bounds web watches", () => {
    const watch = { botId: "mio", title: "Prices", url: "https://shop.example/p" };
    expect(CreateWebWatchRequestSchema.parse(watch)).toMatchObject({ intervalMinutes: 60, enabled: true });
    for (const change of [
      { url: "http://shop.example/p" },
      { url: "https://user:pass@shop.example/p" },
      { url: "https://shop.example/\u0000p" },
      { url: "https://shop.example/a b" },
      { url: "file:///etc/passwd" },
      { intervalMinutes: 4 },
      { intervalMinutes: 10_081 },
      { intervalMinutes: 5.5 },
      { allowedHosts: [] }
    ]) {
      expect(CreateWebWatchRequestSchema.safeParse({ ...watch, ...change }).success).toBe(false);
    }
    expect(PatchWebWatchRequestSchema.safeParse({}).success).toBe(false);
    expect(PatchWebWatchRequestSchema.safeParse({ botId: "azusa" }).success).toBe(false);
  });

  it("keeps memory layers optional and proposals well scoped", () => {
    const entry = { category: "rule", content: "Be brief" };
    expect(CreateBotMemoryRequestSchema.parse(entry)).toEqual(entry);
    expect(CreateBotMemoryRequestSchema.safeParse({ ...entry, layer: "weekly" }).success).toBe(false);
    expect(PatchBotMemoryRequestSchema.safeParse({}).success).toBe(false);
    const accepted = (proposal: object): boolean =>
      CreateMemoryProposalRequestSchema.safeParse({ content: "x", ...proposal }).success;
    expect(accepted({ scope: "account", key: "city" })).toBe(true);
    expect(accepted({ scope: "bot", botId: "azusa" })).toBe(true);
    expect(accepted({ scope: "account" })).toBe(false);
    expect(accepted({ scope: "account", key: "city", botId: "azusa" })).toBe(false);
    expect(accepted({ scope: "bot" })).toBe(false);
  });

  it("ships the nine daily skills", () => {
    expect(DAILY_SKILL_TEMPLATES.map(({ id, botId }) => [id, botId])).toEqual([
      ["voice-brain-dump", "azusa"],
      ["morning-triage", "azusa"],
      ["pre-meeting-briefing", "mio"],
      ["deadline-radar", "mihari"],
      ["light-finance", "mihari"],
      ["read-later-queue", "mio"],
      ["evening-checkin", "azusa"],
      ["living-checklists", "azusa"],
      ["study-mode", "mio"]
    ]);
    for (const { id: _id, botId: _botId, summary: _summary, ...content } of DAILY_SKILL_TEMPLATES) {
      expect(SkillContentSchema.parse(content)).toEqual(content);
    }
  });
});
