import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ProviderRegistry } from "@requena-bots/providers";
import { DAILY_SKILL_TEMPLATES, MemorySearchResultSchema } from "@requena-bots/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DurableControlPlane, SqliteStore } from "./index.js";
import { toMemoryQuery } from "./memory.js";
import { MAX_STORED_NOTIFICATIONS } from "./notifications.js";
import { MIGRATIONS } from "./sqlite-store.js";

const NOW = "2026-12-21T21:00:00.000Z";
const SECRET = "sk_live_abcdefghijklmnop";

let directory = "";
let clock = new Date(NOW);
let opened: DurableControlPlane[] = [];

const databasePath = (): string => join(directory, "state.sqlite");

function open(): DurableControlPlane {
  const controlPlane = new DurableControlPlane({
    databasePath: databasePath(),
    providers: new ProviderRegistry(),
    now: () => clock
  });
  opened.push(controlPlane);
  return controlPlane;
}

function raw<T>(work: (database: DatabaseSync) => T): T {
  const database = new DatabaseSync(databasePath());
  try {
    return work(database);
  } finally {
    database.close();
  }
}

const advance = (ms: number): void => {
  clock = new Date(clock.getTime() + ms);
};
const found = (controlPlane: DurableControlPlane, query: string, botId?: string): readonly string[] =>
  controlPlane.searchMemory({ query, botId }).map(({ content }) => content);
const indexed = (): number =>
  raw((database) => Number(database.prepare("SELECT COUNT(*) AS n FROM memory_fts").get()?.["n"]));

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "requena-memory-"));
  clock = new Date(NOW);
  opened = [];
});

afterEach(async () => {
  await Promise.allSettled(opened.map((controlPlane) => controlPlane.close()));
  rmSync(directory, { recursive: true, force: true });
});

describe("schema v12", () => {
  it("upgrades a v11 database, indexes what it already remembered, and can run twice", async () => {
    raw((database) => {
      for (const migrate of MIGRATIONS.slice(0, 11)) {
        migrate(database);
      }
      database.exec(`PRAGMA user_version = 11;
        INSERT INTO bots (id, name, role_title, provider, security_zone_id, appearance_json,
          auto_compact_at_tokens) VALUES ('azusa', 'Azusa', 'Role', 'codex', 'zone-azusa', '{}', 57000);
        INSERT INTO account_memory VALUES ('city', 'Lives in Girona', '${NOW}');
        INSERT INTO bot_memory (id, bot_id, category, content, valid_from, created_at)
          VALUES ('m1', 'azusa', 'rule', 'Answer in Catalan', '${NOW}', '${NOW}');
        INSERT INTO pages (id, bot_id, title, summary, blocks_json, version, created_at_iso,
          updated_at_iso, last_refreshed_at_iso)
          VALUES ('p1', 'azusa', 'Old', '', '[]', 1, '${NOW}', '${NOW}', '${NOW}');`);
    });
    for (let round = 0; round < 2; round += 1) {
      const controlPlane = open();
      expect(found(controlPlane, "girona")).toEqual(["Lives in Girona"]);
      expect(controlPlane.searchMemory({ query: "catalan" })).toEqual([
        {
          scope: "bot",
          id: "m1",
          botId: "azusa",
          category: "rule",
          layer: "long_term",
          content: "Answer in Catalan",
          snippet: "Answer in Catalan"
        }
      ]);
      expect(controlPlane.getPage("p1")).toMatchObject({ pinnedToToday: false });
      expect(indexed()).toBe(2);
      await controlPlane.close();
      expect(raw((database) => database.prepare("PRAGMA user_version").get())).toEqual({ user_version: 16 });
      raw((database) => database.exec("PRAGMA user_version = 11"));
    }
  });

  it("counts watches, notifications, and proposals as owner data", () => {
    const insert = {
      web_watches: `INSERT INTO web_watches (id, bot_id, title, url, allowed_hosts_json, interval_minutes,
        enabled, created_at_iso, updated_at_iso)
        VALUES ('w', 'b', 'T', 'https://a.example/', '["a.example"]', 60, 1, '${NOW}', '${NOW}')`,
      notifications: `INSERT INTO notifications (id, kind, title, body, created_at_iso)
        VALUES ('n', 'routine', 'T', '', '${NOW}')`,
      memory_proposals: `INSERT INTO memory_proposals (id, scope, key, category, layer, content, status,
        created_at_iso) VALUES ('p', 'account', 'k', 'rule', 'long_term', 'c', 'pending', '${NOW}')`
    };
    for (const [table, sql] of Object.entries(insert)) {
      const store = new SqliteStore(databasePath());
      expect(store.hasOwnerData()).toBe(false);
      raw((database) => database.exec(`PRAGMA foreign_keys = OFF; ${sql}`));
      expect(store.hasOwnerData(), table).toBe(true);
      raw((database) => database.exec(`DELETE FROM ${table}`));
      store.close();
    }
  });
});

describe("memory search", () => {
  it.each([
    ["C++ OR NOT (***", '"C"*'],
    ["foo:bar", '"foo"* AND "bar"*'],
    ['"unclosed', '"unclosed"*'],
    ["NEAR(a b)", '"a"* AND "b"*'],
    ["café ñ", '"café"* AND "ñ"*'],
    ["order not", '"order"* AND "not"*'],
    ["***", undefined],
    ["OR NOT", undefined],
    ["", undefined]
  ])("turns %j into a safe query", (text, expected) => {
    expect(toMemoryQuery(text)).toBe(expected);
  });

  it("never fails on punctuation, operators, or odd characters", () => {
    const controlPlane = open();
    controlPlane.addBotMemory("azusa", { category: "rule", content: "Use C++ and foo:bar in examples" });
    for (const query of ["C++ OR NOT (***", "foo:bar", 'foo"', "^foo", "{foo} : bar", "foo*", "-foo", "foo AND"]) {
      expect(found(controlPlane, query), query).toHaveLength(1);
    }
    for (const query of ["", "***", "OR NOT", '"', "\u0000", "🐐", "\u0301", "²", "a\u200db", "x".repeat(500)]) {
      expect(() => controlPlane.searchMemory({ query }), query).not.toThrow();
    }
    expect(() => controlPlane.searchMemory({ query: "x".repeat(501) })).toThrow("Invalid input");
    expect(() => controlPlane.searchMemory({ query: "x", limit: 0 })).toThrow("Invalid input");
  });

  it("matches word starts without accents, ranks, limits, and quotes a snippet", () => {
    const controlPlane = open();
    controlPlane.putAccountFact("cafetería favorita", { value: "La de la plaza" });
    controlPlane.addBotMemory("azusa", { category: "preference", content: "El café solo, sin azúcar" });
    controlPlane.addBotMemory("mio", { category: "work_log", content: `${"relleno ".repeat(100)}café largo` });
    const results = controlPlane.searchMemory({ query: "CAFE" });
    results.forEach((result) => expect(MemorySearchResultSchema.parse(result)).toEqual(result));
    expect(results).toHaveLength(3);
    expect(results.find(({ botId }) => botId === "mio")?.snippet.length).toBeLessThan(300);
    expect(controlPlane.searchMemory({ query: "cafe", limit: 1 })).toHaveLength(1);
    expect(controlPlane.searchMemory({ query: "cafe", botId: "azusa" }).map(({ scope }) => scope).sort()).toEqual([
      "account",
      "bot"
    ]);
    expect(found(controlPlane, "cafe azúcar")).toEqual(["El café solo, sin azúcar"]);
    expect(() => controlPlane.searchMemory({ query: "x", botId: "ghost" })).toThrow("Unknown bot");
  });
});

describe("memory edits", () => {
  it("keeps the index in step with every write", () => {
    const controlPlane = open();
    controlPlane.putAccountFact("pet", { value: "A dog" });
    controlPlane.putAccountFact("pet", { value: "A cat" });
    expect([found(controlPlane, "dog"), found(controlPlane, "cat"), indexed()]).toEqual([[], ["A cat"], 1]);
    const entry = controlPlane.addBotMemory("azusa", { category: "rule", content: "Say hello", layer: "daily" });
    expect(entry).toMatchObject({ layer: "daily" });
    advance(1000);
    const patched = controlPlane.updateBotMemory("azusa", entry.id, {
      content: "Say goodbye",
      category: "preference",
      layer: "long_term"
    });
    expect(controlPlane.listBotMemory("azusa")).toEqual([patched]);
    expect(patched).toEqual({ ...entry, content: "Say goodbye", category: "preference", layer: "long_term" });
    expect([found(controlPlane, "hello"), found(controlPlane, "goodbye"), indexed()]).toEqual([[], ["Say goodbye"], 2]);
    controlPlane.deleteBotMemory("azusa", entry.id);
    controlPlane.deleteAccountFact("pet");
    expect([found(controlPlane, "goodbye"), found(controlPlane, "cat"), indexed()]).toEqual([[], [], 0]);
  });

  it("expires, extends, and refuses entries of another bot", () => {
    const controlPlane = open();
    const { id } = controlPlane.addBotMemory("azusa", { category: "rule", content: "Umbrella" });
    const validUntilIso = new Date(clock.getTime() + 1000).toISOString();
    expect(controlPlane.updateBotMemory("azusa", id, { validUntilIso })).toMatchObject({ validUntilIso });
    advance(2000);
    expect(found(controlPlane, "umbrella")).toEqual([]);
    expect(controlPlane.updateBotMemory("azusa", id, { validUntilIso: null }).validUntilIso).toBeUndefined();
    expect(found(controlPlane, "umbrella")).toEqual(["Umbrella"]);
    expect(() => controlPlane.updateBotMemory("azusa", id, { validUntilIso: NOW })).toThrow("later than");
    expect(() => controlPlane.updateBotMemory("mio", id, { content: "x" })).toThrow("has no memory");
    expect(() => controlPlane.deleteBotMemory("mio", id)).toThrow("has no memory");
    expect(() => controlPlane.deleteAccountFact("ghost")).toThrow("Unknown account fact");
  });
});

describe("memory proposals", () => {
  it("remembers nothing until the owner accepts, and resolves once", () => {
    const controlPlane = open();
    const fact = controlPlane.proposeMemory({ scope: "account", key: "city", content: `Girona ${SECRET}` });
    const note = controlPlane.proposeMemory({ scope: "bot", botId: "mio", category: "rule", content: "Cite pages" });
    const dropped = controlPlane.proposeMemory({ scope: "bot", botId: "mio", content: "Likes rain" });
    expect(fact).toMatchObject({ status: "pending", content: "Girona [REDACTED]", layer: "long_term" });
    expect(controlPlane.getMemory()).toMatchObject({ account: [], bots: [] });
    expect(controlPlane.listNotifications().map(({ kind, body }) => [kind, body])).toEqual([
      ["memory_proposal", "Likes rain"],
      ["memory_proposal", "Cite pages"],
      ["memory_proposal", "Girona [REDACTED]"]
    ]);
    expect(controlPlane.acceptMemoryProposal(fact.id)).toMatchObject({ status: "accepted", resolvedAtIso: NOW });
    controlPlane.acceptMemoryProposal(note.id);
    expect(controlPlane.dismissMemoryProposal(dropped.id)).toMatchObject({ status: "dismissed" });
    expect(controlPlane.getMemory()).toMatchObject({
      account: [{ key: "city", value: "Girona [REDACTED]" }],
      bots: [{ botId: "mio", category: "rule", layer: "long_term", content: "Cite pages" }]
    });
    for (const id of [fact.id, dropped.id]) {
      expect(() => controlPlane.acceptMemoryProposal(id)).toThrow("already");
      expect(() => controlPlane.dismissMemoryProposal(id)).toThrow("already");
    }
    expect(() => controlPlane.acceptMemoryProposal("ghost")).toThrow("Unknown memory proposal");
    expect(controlPlane.listMemoryProposals("pending")).toEqual([]);
    expect(controlPlane.listMemoryProposals()).toHaveLength(3);
  });
});

describe("the evening check-in", () => {
  const note = (controlPlane: DurableControlPlane, content: string) =>
    controlPlane.addBotMemory("azusa", { category: "work_log", layer: "daily", content });

  it("commits distinct scrubbed notes, expires what it used, and reports once", () => {
    const controlPlane = open();
    controlPlane.addBotMemory("azusa", { category: "preference", content: "Prefers tea." });
    note(controlPlane, "Shipped  the\n release");
    note(controlPlane, "- shipped the release.");
    note(controlPlane, "prefers tea");
    note(controlPlane, `Rotated token=${SECRET}`);
    controlPlane.addBotMemory("mio", { category: "rule", layer: "daily", content: "Other bot" });
    advance(1000);
    const result = controlPlane.distillDailyMemory();
    expect(result).toMatchObject({
      botId: "azusa",
      distilledDailyCount: 4,
      createdProposalIds: [],
      summary: "Distilled 4 daily notes into 2 long-term memories."
    });
    expect(controlPlane.listBotMemory("azusa").map(({ layer, content }) => [layer, content])).toEqual([
      ["long_term", "Prefers tea."],
      ["long_term", "Shipped the release"],
      ["long_term", "Rotated token=[REDACTED]"]
    ]);
    expect(result.createdMemoryIds).toHaveLength(2);
    expect(controlPlane.listBotMemory("mio")).toHaveLength(1);
    expect(controlPlane.listNotifications()).toEqual([
      expect.objectContaining({
        id: result.notificationId,
        kind: "evening_checkin",
        botId: "azusa",
        body: `${result.summary}\n- Shipped the release\n- Rotated token=[REDACTED]`
      })
    ]);
    expect(controlPlane.listAudit().some(({ summary }) => summary.startsWith("Evening check-in"))).toBe(true);
    expect(found(controlPlane, "shipped")).toEqual(["Shipped the release"]);

    expect(controlPlane.distillDailyMemory()).toEqual({
      botId: "azusa",
      distilledDailyCount: 0,
      createdMemoryIds: [],
      createdProposalIds: [],
      summary: "There are no daily notes to distill."
    });
    expect(controlPlane.listNotifications()).toHaveLength(1);
  });

  it("proposes instead, without repeating an open proposal, and keeps notes beyond the limit", () => {
    const controlPlane = open();
    note(controlPlane, "One");
    note(controlPlane, "Two");
    note(controlPlane, "Three");
    advance(1000);
    const first = controlPlane.distillDailyMemory({ mode: "propose", maxEntries: 2 });
    expect(first).toMatchObject({ distilledDailyCount: 2, createdMemoryIds: [] });
    expect(first.createdProposalIds).toHaveLength(2);
    expect(controlPlane.listBotMemory("azusa").map(({ content }) => content)).toEqual(["Three"]);
    note(controlPlane, "two");
    advance(1000);
    const second = controlPlane.distillDailyMemory({ mode: "propose" });
    expect(second.createdProposalIds).toHaveLength(1);
    expect(second.distilledDailyCount).toBe(2);
    controlPlane.acceptMemoryProposal(first.createdProposalIds[0] ?? "");
    expect(controlPlane.listBotMemory("azusa")).toMatchObject([{ content: "One", layer: "long_term" }]);
    expect(() => controlPlane.distillDailyMemory({ botId: "ghost" })).toThrow("Unknown bot");
  });
});

describe("notifications", () => {
  it("lists newest first, counts unread, marks read, and keeps a bounded number", () => {
    const controlPlane = open();
    for (let index = 0; index < MAX_STORED_NOTIFICATIONS + 5; index += 1) {
      controlPlane.proposeMemory({ scope: "bot", botId: "azusa", content: `Note ${index}` });
    }
    expect(controlPlane.countUnreadNotifications()).toBe(MAX_STORED_NOTIFICATIONS);
    const [newest, next] = controlPlane.listNotifications({ limit: 2 });
    expect(newest?.body).toBe(`Note ${MAX_STORED_NOTIFICATIONS + 4}`);
    expect(controlPlane.markNotificationRead(newest?.id ?? "")).toEqual({ ...newest, read: true });
    expect(controlPlane.listNotifications({ unreadOnly: true, limit: 1 })).toEqual([next]);
    expect(controlPlane.markAllNotificationsRead()).toBe(MAX_STORED_NOTIFICATIONS - 1);
    expect(controlPlane.countUnreadNotifications()).toBe(0);
    expect(() => controlPlane.markNotificationRead("ghost")).toThrow("Unknown notification");
  });
});

describe("the Daily Skills Pack", () => {
  it("installs each template once, keeps the owner's edits, and installs afresh after a delete", () => {
    const controlPlane = open();
    expect(controlPlane.listDailySkillTemplates()).toEqual(DAILY_SKILL_TEMPLATES);
    for (const { id, botId, title } of DAILY_SKILL_TEMPLATES) {
      const { skill, isNew } = controlPlane.installDailySkillTemplate(id);
      expect([isNew, skill.scope, skill.botId, skill.title]).toEqual([true, "bot", botId, title]);
      expect(controlPlane.getSkill(skill.id)).toEqual(skill);
    }
    const [view] = controlPlane.listDailySkillTemplates();
    const skillId = view?.installedSkillId ?? "";
    const edited = controlPlane.updateSkill(skillId, { title: "My dump" });
    expect(controlPlane.installDailySkillTemplate("voice-brain-dump")).toEqual({ skill: edited, isNew: false });
    expect(controlPlane.listSkills()).toHaveLength(9);
    controlPlane.deleteSkill(skillId);
    expect(controlPlane.listDailySkillTemplates()[0]).not.toHaveProperty("installedSkillId");
    expect(controlPlane.installDailySkillTemplate("voice-brain-dump")).toMatchObject({
      isNew: true,
      skill: { title: "Voice Brain Dump" }
    });
    expect(() => controlPlane.installDailySkillTemplate("ghost")).toThrow("Unknown skill template");
  });
});
