import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderRegistry } from "@requena-bots/providers";
import {
  BotMemoryEntrySchema,
  DailySkillTemplateViewSchema,
  DistillMemoryResultSchema,
  MemoryProposalRecordSchema,
  MemorySearchResultSchema,
  NotificationRecordSchema,
  PageRecordSchema,
  SkillRecordSchema,
  TodaySnapshotSchema,
  WebWatchCheckResultSchema,
  WebWatchRecordSchema
} from "@requena-bots/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDaemonServer, type DaemonServer, type DaemonServerOptions } from "./index.js";

const TOKEN = "correct-horse-battery-staple";
const ROUTES: readonly (readonly [string, string])[] = [
  ["GET", "/api/today"],
  ["GET", "/api/notifications"],
  ["POST", "/api/notifications/x/read"],
  ["POST", "/api/notifications/read-all"],
  ["GET", "/api/watches"],
  ["POST", "/api/watches"],
  ["PATCH", "/api/watches/x"],
  ["DELETE", "/api/watches/x"],
  ["POST", "/api/watches/x/check"],
  ["GET", "/api/memory/search?q=x"],
  ["PATCH", "/api/memory/bots/azusa/x"],
  ["DELETE", "/api/memory/bots/azusa/x"],
  ["DELETE", "/api/memory/account/city"],
  ["GET", "/api/memory/proposals"],
  ["POST", "/api/memory/proposals"],
  ["POST", "/api/memory/proposals/x/accept"],
  ["POST", "/api/memory/proposals/x/dismiss"],
  ["POST", "/api/memory/distill"],
  ["GET", "/api/skills/templates"],
  ["POST", "/api/skills/templates/evening-checkin/install"],
  ["POST", "/api/pages/x/checklist"],
  ["POST", "/api/pages/x/refresh"]
];

let directory = "";
let daemons: DaemonServer[] = [];
let body = "";
let fetched: string[] = [];

async function start(options: Partial<DaemonServerOptions> = {}): Promise<string> {
  const daemon = createDaemonServer({
    databasePath: join(directory, `${daemons.length}.sqlite`),
    providers: new ProviderRegistry(),
    bearerToken: TOKEN,
    egressResolver: async (host) => [host === "inside.example" ? "10.0.0.1" : "93.184.216.34"],
    egressTransport: async ({ url }) => {
      fetched.push(url);
      return new Response(body, { headers: { "content-type": "text/html" } });
    },
    ...options,
    config: { port: 0 }
  });
  daemons.push(daemon);
  return (await daemon.listen()).url;
}

async function call(
  url: string,
  method: string,
  payload?: unknown,
  bearer: string | undefined = TOKEN
): Promise<{ readonly status: number; readonly body: Record<string, unknown> }> {
  const response = await fetch(url, {
    method,
    headers: {
      ...(bearer === "" ? {} : { Authorization: `Bearer ${bearer}` }),
      ...(payload === undefined ? {} : { "Content-Type": "application/json" })
    },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) })
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "requena-daily-"));
  daemons = [];
  body = "<p>Milk 1.00</p>";
  fetched = [];
});

afterEach(async () => {
  await Promise.allSettled(daemons.map((daemon) => daemon.close()));
  rmSync(directory, { recursive: true, force: true });
});

describe("governed access", () => {
  it("answers 401 on every daily route without a valid token, and on a daemon that has none", async () => {
    const [guarded, tokenless] = [await start(), await start({ bearerToken: undefined })];
    const put = await call(`${tokenless}/api/memory/account/city`, "PUT", { value: "Girona" }, "");
    expect(put.status).toBe(200);
    for (const [method, path] of ROUTES) {
      for (const [url, bearer] of [[guarded, ""], [guarded, "wrong"], [tokenless, ""], [tokenless, TOKEN]] as const) {
        expect((await call(url + path, method, undefined, bearer)).status, `${method} ${path}`).toBe(401);
      }
    }
    expect((await call(`${tokenless}/api/memory`, "GET", undefined, "")).body).toMatchObject({
      account: [{ key: "city" }]
    });
    expect(fetched).toEqual([]);
  });
});

describe("daily routes", () => {
  it("creates, checks, patches, and deletes a watch, and reports its change", async () => {
    const url = await start();
    const created = await call(`${url}/api/watches`, "POST", { botId: "mio", title: "Prices", url: "https://shop.example/" });
    expect(created.status).toBe(201);
    const { id } = WebWatchRecordSchema.parse(created.body);
    const check = async () => WebWatchCheckResultSchema.parse((await call(`${url}/api/watches/${id}/check`, "POST")).body);
    expect((await check()).changed).toBe(false);
    body = "<p>Milk 0.80</p>";
    const { changed, diff, notificationId } = await check();
    expect([changed, diff]).toEqual([true, "- Milk 1.00\n+ Milk 0.80"]);

    const listed = await call(`${url}/api/notifications?unread=true`, "GET");
    expect(listed.body).toMatchObject({ unread: 1, notifications: [{ id: notificationId, kind: "web_watch" }] });
    const read = await call(`${url}/api/notifications/${notificationId ?? ""}/read`, "POST");
    expect(NotificationRecordSchema.parse(read.body).read).toBe(true);
    expect((await call(`${url}/api/notifications?unread=true`, "GET")).body).toEqual({ notifications: [], unread: 0 });
    expect((await call(`${url}/api/notifications/read-all`, "POST")).body).toEqual({ updated: 0 });
    expect((await call(`${url}/api/notifications/ghost/read`, "POST")).status).toBe(404);

    expect((await call(`${url}/api/watches/${id}`, "PATCH", { intervalMinutes: 5 })).body).toMatchObject({ intervalMinutes: 5 });
    expect((await call(`${url}/api/watches/${id}`, "PATCH", { intervalMinutes: 1 })).status).toBe(400);
    expect((await call(`${url}/api/watches?botId=azusa`, "GET")).body).toEqual({ watches: [] });
    expect((await call(`${url}/api/watches/${id}`, "DELETE")).body).toEqual({ deleted: true });
    expect((await call(`${url}/api/watches/${id}/check`, "POST")).status).toBe(404);

    const inside = await call(`${url}/api/watches`, "POST", { botId: "mio", title: "In", url: "https://inside.example/" });
    fetched = [];
    expect((await call(`${url}/api/watches/${String(inside.body["id"])}/check`, "POST")).status).toBe(403);
    expect(fetched).toEqual([]);
    expect((await call(`${url}/api/watches`, "POST", { botId: "mio", title: "x", url: "http://shop.example/" })).status).toBe(400);
  });

  it("searches, edits, proposes, and distills memory", async () => {
    const url = await start();
    await call(`${url}/api/memory/account/city`, "PUT", { value: "Lives in Girona" });
    const added = await call(`${url}/api/memory/bots/azusa`, "POST", { category: "work_log", layer: "daily", content: "Shipped C++ build" });
    const { id } = BotMemoryEntrySchema.parse(added.body);
    const search = async (query: string) => {
      const { status, body: found } = await call(`${url}/api/memory/search?${query}`, "GET");
      expect(status).toBe(200);
      return MemorySearchResultSchema.array().parse(found["results"]);
    };
    expect(await search(`q=${encodeURIComponent("C++ build OR NOT (***")}`)).toMatchObject([{ id, layer: "daily" }]);
    expect(await search("q=girona&botId=azusa&limit=5")).toMatchObject([{ scope: "account", key: "city" }]);
    expect((await call(`${url}/api/memory/search`, "GET")).status).toBe(400);
    expect((await call(`${url}/api/memory/search?q=x&limit=abc`, "GET")).status).toBe(400);

    const patched = await call(`${url}/api/memory/bots/azusa/${id}`, "PATCH", { content: "Shipped the build" });
    expect(patched.body).toMatchObject({ id, content: "Shipped the build", layer: "daily" });
    expect((await call(`${url}/api/memory/bots/mio/${id}`, "PATCH", { content: "x" })).status).toBe(404);
    const distilled = await call(`${url}/api/memory/distill`, "POST");
    const { createdMemoryIds } = DistillMemoryResultSchema.parse(distilled.body);
    expect(createdMemoryIds).toHaveLength(1);
    expect((await call(`${url}/api/memory/bots/azusa/${createdMemoryIds[0] ?? ""}`, "DELETE")).body).toEqual({ deleted: true });

    const proposed = await call(`${url}/api/memory/proposals`, "POST", { scope: "account", key: "tea", content: "Green" });
    expect(proposed.status).toBe(201);
    const proposal = MemoryProposalRecordSchema.parse(proposed.body);
    expect((await call(`${url}/api/memory/proposals?status=pending`, "GET")).body).toEqual({ proposals: [proposal] });
    expect((await call(`${url}/api/memory/proposals?status=odd`, "GET")).status).toBe(400);
    expect((await call(`${url}/api/memory/proposals/${proposal.id}/accept`, "POST")).body).toMatchObject({ status: "accepted" });
    expect((await call(`${url}/api/memory/proposals/${proposal.id}/dismiss`, "POST")).status).toBe(409);
    expect((await call(`${url}/api/memory/account/tea`, "DELETE")).body).toEqual({ deleted: true });
    expect((await call(`${url}/api/memory/account/tea`, "DELETE")).status).toBe(404);
    expect((await call(`${url}/api/memory`, "GET")).body).toMatchObject({ account: [{ key: "city" }], bots: [] });
  });

  it("lists and installs the daily skills", async () => {
    const url = await start();
    const install = () => call(`${url}/api/skills/templates/evening-checkin/install`, "POST");
    const first = await install();
    const again = await install();
    expect([first.status, again.status]).toEqual([201, 200]);
    const skill = SkillRecordSchema.parse(first.body);
    expect(again.body).toEqual(first.body);
    const { templates } = (await call(`${url}/api/skills/templates`, "GET")).body;
    const views = DailySkillTemplateViewSchema.array().parse(templates);
    expect(views).toHaveLength(9);
    expect(views.filter(({ installedSkillId }) => installedSkillId !== undefined)).toMatchObject([
      { id: "evening-checkin", installedSkillId: skill.id }
    ]);
    expect((await call(`${url}/api/skills/templates/ghost/install`, "POST")).status).toBe(404);
  });

  it("ticks a checklist, refreshes a bound page, and shows both in the daily view", async () => {
    const url = await start();
    const created = await call(`${url}/api/pages`, "POST", {
      botId: "azusa",
      title: "Home",
      pinnedToToday: true,
      icon: "sun",
      dataBinding: { kind: "today_summary", targetBlockId: "live" },
      blocks: [
        { id: "live", kind: "markdown", markdown: "Nothing yet." },
        { id: "todo", kind: "checklist", items: [{ id: "1", text: "Milk", done: false }] }
      ]
    });
    const { id } = PageRecordSchema.parse(created.body);
    const toggled = await call(`${url}/api/pages/${id}/checklist`, "POST", { blockId: "todo", itemId: "1", done: true });
    expect(toggled.body).toMatchObject({ version: 2 });
    expect((await call(`${url}/api/pages/${id}/checklist`, "POST", { blockId: "todo", itemId: "9", done: true })).status).toBe(404);
    const refreshed = PageRecordSchema.parse((await call(`${url}/api/pages/${id}/refresh`, "POST")).body);
    expect(refreshed.version).toBe(3);
    expect(JSON.stringify(refreshed.blocks[0])).toContain("1 of 1 done");
    const today = TodaySnapshotSchema.parse((await call(`${url}/api/today`, "GET")).body);
    expect(today.pinnedPages).toEqual([refreshed]);
    expect(today.activeChecklists).toMatchObject([{ pageId: id, blockId: "todo", doneCount: 1, totalCount: 1 }]);
  });
});
