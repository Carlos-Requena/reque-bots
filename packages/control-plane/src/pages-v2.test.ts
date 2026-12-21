import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderRegistry } from "@requena-bots/providers";
import {
  ChatStreamEventSchema,
  isInertPageText,
  PageArtifactSchema,
  PageRecordSchema,
  TodaySnapshotSchema,
  type ChatStreamEvent,
  type CreateMcpServerRequest,
  type CreatePageRequest,
  type NotificationKind,
  type PageDataBinding,
  type SubscriptionProvider,
  type ToolResultEvent
} from "@requena-bots/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { toInertPageText } from "./inert-text.js";
import { DurableControlPlane, type McpTransportRequest } from "./index.js";
import { SqliteStore } from "./sqlite-store.js";
import { buildTodaySnapshot, describeToday } from "./today.js";

const SECRET = "sk_live_abcdefghijklmnop";
const LINEAR: CreateMcpServerRequest = {
  id: "linear",
  name: "Linear",
  transport: "streamable_http",
  endpointUrl: "https://mcp.linear.app/mcp",
  networkPolicy: "allowlist",
  allowedHosts: ["mcp.linear.app"],
  tools: [
    { name: "list_issues", readOnlyHint: true },
    { name: "create_issue", destructiveHint: false },
    { name: "delete_issue" }
  ]
};
const BLOCKS: NonNullable<CreatePageRequest["blocks"]> = [
  { id: "live", kind: "markdown", markdown: "Nothing yet." },
  {
    id: "todo",
    kind: "checklist",
    title: "Errands",
    items: [
      { id: "1", text: "Milk", done: false },
      { id: "2", text: "Bread", done: true }
    ]
  }
];

let directory = "";
let clock = new Date("2026-12-21T08:00:00.000Z");
let opened: DurableControlPlane[] = [];
let replies: string[] = [];
let toolCalls: McpTransportRequest[] = [];
let answer: (request: McpTransportRequest) => Promise<Record<string, unknown>>;
let hookAnswer: (event: Record<string, unknown>) => object;

function open(): DurableControlPlane {
  const providers = new ProviderRegistry();
  const names: readonly SubscriptionProvider[] = ["codex", "claude", "antigravity"];
  for (const provider of names) {
    providers.register({
      provider,
      async checkHealth() {
        return { provider, available: true, binaryOrSdk: "fake", detail: "fake" };
      },
      async *runTurn() {
        yield { type: "text_delta", text: replies.shift() ?? "Done." };
        yield { type: "completed", estimatedInputTokens: 1, estimatedOutputTokens: 1 };
      }
    });
  }
  const controlPlane = new DurableControlPlane({
    databasePath: join(directory, "state.sqlite"),
    providers,
    now: () => clock,
    egressResolver: async () => ["93.184.216.34"],
    egressTransport: async ({ url, body }) =>
      url.startsWith("https://hooks.example/")
        ? Response.json(hookAnswer((JSON.parse(body ?? "{}") as { event: Record<string, unknown> }).event))
        : new Response("<h1>Offers at www.shop.example</h1><p>Milk <1</p>", {
            headers: { "content-type": "text/html" }
          }),
    mcpTransport: {
      async callTool(request) {
        toolCalls.push(request);
        return answer(request);
      }
    }
  });
  opened.push(controlPlane);
  return controlPlane;
}

const ask = (action: object): string => `Here.\n\n\`\`\`requena-action\n${JSON.stringify(action)}\n\`\`\``;
const advance = (): void => {
  clock = new Date(clock.getTime() + 1000);
};

async function send(
  controlPlane: DurableControlPlane,
  options: { readonly allowActions?: boolean } = {}
): Promise<{ readonly sessionId: string; readonly results: readonly ToolResultEvent[] }> {
  const { id } = controlPlane.createSession({ botIds: ["azusa"] });
  const events: ChatStreamEvent[] = [];
  for await (const event of controlPlane.sendMessage(id, { content: "Go", acceptToolEvents: true }, options)) {
    events.push(ChatStreamEventSchema.parse(event));
  }
  return { sessionId: id, results: events.filter((event) => event.type === "tool_result") };
}

function bind(controlPlane: DurableControlPlane, dataBinding: PageDataBinding, extra: Partial<CreatePageRequest> = {}) {
  return controlPlane.createPage({ botId: "azusa", title: "Home", blocks: BLOCKS, dataBinding, ...extra });
}

const markdownOf = (page: { readonly blocks: readonly object[] }): string => {
  const block = page.blocks.find((candidate) => "markdown" in candidate) as { markdown: string } | undefined;
  return block?.markdown ?? "";
};

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "requena-pages-"));
  clock = new Date("2026-12-21T08:00:00.000Z");
  opened = [];
  replies = [];
  toolCalls = [];
  answer = async () => ({ content: [{ type: "text", text: "ENG-1 Login bug" }] });
  hookAnswer = () => ({ decision: "allow" });
});

afterEach(async () => {
  await Promise.allSettled(opened.map((controlPlane) => controlPlane.close()));
  rmSync(directory, { recursive: true, force: true });
});

describe("toInertPageText", () => {
  it("keeps plain text and defuses markup, links, and secrets readably", () => {
    expect(toInertPageText("# Title\n\n- a < b, 10:30", 100)).toBe("# Title\n\n- a < b, 10:30");
    expect(toInertPageText('<a href="https://x.example/p">Go</a> to https://x.example/p?q=1 now', 100)).toBe(
      "Go  to (link) now"
    );
    expect(toInertPageText("![pic](data:image/png;base64,AA)", 100)).toBe("[pic](data -image/png;base64,AA)");
    expect(toInertPageText(`key ${SECRET}`, 100)).toBe("key [REDACTED]");
    expect(toInertPageText("sk_live_\u0000abcdefghijklmnop", 100)).toBe("[REDACTED]");
    expect(toInertPageText(" \n", 100)).toBe("(no text)");
    expect(toInertPageText("x".repeat(200), 100)).toHaveLength(100);
  });

  it("always gives inert text, whatever it is fed", () => {
    const pieces = [
      "<", ">", "script", "img ", "!", "[", "]", "(", ")", "https:", "http", ":", "//", "/", "\\", "www", ".", "javascript",
      "data:", "text/html", ",", "&#60;", "&#x3c;", "&colon;", "&sol;", "&amp;", "&", "#58;", "\n", "\t", "\u0000", " ", "file:", "x", "\u{1F410}"
    ];
    let seed = 7;
    const next = (limit: number): number => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % limit;
    };
    for (let round = 0; round < 20_000; round += 1) {
      const text = Array.from({ length: 1 + next(12) }, () => pieces[next(pieces.length)] ?? "").join("");
      const inert = toInertPageText(text, 40);
      expect(isInertPageText(inert) && inert.trim().length > 0 && inert.length <= 40, JSON.stringify([text, inert])).toBe(true);
    }
  });
});

describe("page options", () => {
  it("stores, patches, and clears the pin, the icon, and the binding", async () => {
    const first = open();
    const dataBinding = { kind: "today_summary", targetBlockId: "live" } as const;
    const page = bind(first, dataBinding, { pinnedToToday: true, icon: "sun" });
    expect(PageRecordSchema.parse(page)).toEqual(page);
    expect(first.updatePage(page.id, { title: "Day" })).toMatchObject({ pinnedToToday: true, icon: "sun", dataBinding });
    await first.close();
    const second = open();
    expect(second.getPage(page.id)).toMatchObject({ pinnedToToday: true, icon: "sun", dataBinding });
    second.updatePage(page.id, { pinnedToToday: false, icon: null, dataBinding: null });
    const cleared = second.getPage(page.id);
    expect([cleared.pinnedToToday, cleared.icon, cleared.dataBinding]).toEqual([false, undefined, undefined]);
  });

  it("toggles one checklist item and leaves the rest alone", () => {
    const controlPlane = open();
    const page = controlPlane.createPage({ botId: "azusa", title: "Home", blocks: BLOCKS });
    advance();
    const toggled = controlPlane.togglePageChecklistItem(page.id, { blockId: "todo", itemId: "1", done: true });
    expect(toggled).toMatchObject({
      version: 2,
      updatedAtIso: clock.toISOString(),
      blocks: [BLOCKS[0], { id: "todo", items: [{ id: "1", text: "Milk", done: true }, { id: "2", done: true }] }]
    });
    expect(controlPlane.getPage(page.id)).toEqual(toggled);
    const summary = controlPlane.listAudit().at(-1)?.summary;
    expect(summary).toContain("item '1'");
    expect(summary).not.toContain("Milk");
    const toggle = (blockId: string, itemId: string) => () =>
      controlPlane.togglePageChecklistItem(page.id, { blockId, itemId, done: true });
    expect(toggle("live", "1")).toThrow("not a checklist");
    expect(toggle("ghost", "1")).toThrow("no block");
    expect(toggle("todo", "ghost")).toThrow("no item");
    expect(controlPlane.getPage(page.id).version).toBe(2);
  });
});

describe("page refresh from mcp_read", () => {
  const binding: PageDataBinding = {
    kind: "mcp_read",
    serverId: "linear",
    toolName: "list_issues",
    arguments: { limit: 2 },
    targetBlockId: "live"
  };

  it("runs the read tool as the bot of the page and stores inert text", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    answer = async () => ({
      content: [{ type: "text", text: `<b>ENG-1</b> https://linear.app/x\n![i](https://evil.example/p.png) token=${SECRET}` }]
    });
    const page = bind(controlPlane, binding);
    advance();
    const refreshed = await controlPlane.refreshPage(page.id);
    expect(refreshed).toMatchObject({ version: 2, lastRefreshedAtIso: clock.toISOString(), blocks: [{ id: "live" }, BLOCKS[1]] });
    const markdown = markdownOf(refreshed);
    expect(isInertPageText(markdown)).toBe(true);
    expect(markdown).toContain("ENG-1");
    expect(markdown).not.toMatch(/linear\.app|evil|abcdefghijklmnop/);
    expect(controlPlane.getPage(page.id)).toEqual(refreshed);
    expect(toolCalls).toMatchObject([{ toolName: "list_issues", arguments: { limit: 2 } }]);
    expect(controlPlane.getSession(toolCalls[0]?.conversationId ?? "").session).toMatchObject({
      sessionKind: "page",
      botIds: ["azusa"]
    });
  });

  it.each(["create_issue", "delete_issue", "ghost"])("refuses %s, even under a standing allow rule", async (toolName) => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const { skill } = controlPlane.installDailySkillTemplate("morning-triage");
    controlPlane.addApprovalRule({
      kind: "allow_automatically",
      actionPattern: `mcp.linear.${toolName}`,
      boundDestination: "https://mcp.linear.app/mcp#POST",
      boundSkillHash: skill.contentHash
    });
    const page = bind(controlPlane, { ...binding, toolName, skillId: skill.id });
    await expect(controlPlane.refreshPage(page.id)).rejects.toMatchObject({ code: "forbidden" });
    expect(toolCalls).toEqual([]);
    expect(controlPlane.listApprovals()).toEqual([]);
    expect(controlPlane.getPage(page.id)).toEqual(page);
  });

  it("waits for an ask_first rule once, and uses that approval on the next refresh", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    controlPlane.addApprovalRule({ kind: "ask_first", actionPattern: "mcp.linear.list_issues" });
    const page = bind(controlPlane, binding);
    for (let round = 0; round < 2; round += 1) {
      await expect(controlPlane.refreshPage(page.id)).rejects.toThrow("waits for approval");
    }
    const pending = controlPlane.listApprovals("pending");
    expect(pending).toHaveLength(1);
    controlPlane.decideApproval(pending[0]?.id ?? "", "allow_once", "owner");
    expect(markdownOf(await controlPlane.refreshPage(page.id))).toBe("ENG-1 Login bug");
    await expect(controlPlane.refreshPage(page.id)).rejects.toThrow("waits for approval");
    expect(toolCalls).toHaveLength(1);
  });

  it("opens a fresh approval instead of 409 conflict when an MCP endpoint changes within 30 minutes", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    controlPlane.addApprovalRule({ kind: "ask_first", actionPattern: "mcp.linear.list_issues" });
    const page = bind(controlPlane, binding);
    await expect(controlPlane.refreshPage(page.id)).rejects.toThrow("waits for approval");
    const [first] = controlPlane.listApprovals("pending");
    controlPlane.decideApproval(first?.id ?? "", "allow_once", "owner");
    controlPlane.patchMcpServer("linear", { endpointUrl: "https://mcp.linear.app/v2" });
    await expect(controlPlane.refreshPage(page.id)).rejects.toMatchObject({
      code: "forbidden",
      message: expect.stringContaining("waits for approval")
    });
    const nextPending = controlPlane.listApprovals("pending");
    expect(nextPending).toHaveLength(1);
    expect(nextPending[0]?.id).not.toBe(first?.id);
  });

  it("stores nothing if the page changes, the target is wrong, or the server fails", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const wrong = bind(controlPlane, { ...binding, targetBlockId: "todo" });
    await expect(controlPlane.refreshPage(wrong.id)).rejects.toThrow("not a markdown block");
    const missing = bind(controlPlane, { ...binding, targetBlockId: "ghost" });
    await expect(controlPlane.refreshPage(missing.id)).rejects.toMatchObject({ code: "not_found" });
    expect(toolCalls).toEqual([]);

    const page = bind(controlPlane, binding);
    answer = async () => {
      controlPlane.updatePage(page.id, { dataBinding: null });
      return { content: [{ type: "text", text: "late" }] };
    };
    await expect(controlPlane.refreshPage(page.id)).rejects.toMatchObject({ code: "conflict" });
    expect(markdownOf(controlPlane.getPage(page.id))).toBe("Nothing yet.");

    const failing = bind(controlPlane, binding);
    answer = async () => {
      throw new Error("down");
    };
    await expect(controlPlane.refreshPage(failing.id)).rejects.toMatchObject({ code: "upstream_failed" });
    expect(controlPlane.getPage(failing.id)).toEqual(failing);
  });

  it("keeps an edit of another block that lands during the refresh", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const page = bind(controlPlane, binding);
    answer = async () => {
      controlPlane.togglePageChecklistItem(page.id, { blockId: "todo", itemId: "1", done: true });
      return { content: [{ type: "text", text: "fresh" }] };
    };
    const refreshed = await controlPlane.refreshPage(page.id);
    expect(refreshed).toMatchObject({ version: 3, blocks: [{ markdown: "fresh" }, { items: [{ done: true }, {}] }] });
  });

  it("refuses to overwrite the target block when an owner edits it during refresh", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const page = bind(controlPlane, binding);
    answer = async () => {
      controlPlane.updatePage(page.id, {
        blocks: [{ id: "live", kind: "markdown", markdown: "Owner edit" }, ...page.blocks.slice(1)]
      });
      return { content: [{ type: "text", text: "Refresh result" }] };
    };
    await expect(controlPlane.refreshPage(page.id)).rejects.toMatchObject({ code: "conflict" });
    expect(markdownOf(controlPlane.getPage(page.id))).toBe("Owner edit");
  });
});

describe("page refresh from inside", () => {
  it("shows a watch of the same bot without its links", async () => {
    const controlPlane = open();
    const own = controlPlane.createWebWatch({ botId: "azusa", title: "Offers", url: "https://shop.example/" });
    const other = controlPlane.createWebWatch({ botId: "mio", title: "Other", url: "https://shop.example/" });
    await controlPlane.checkWebWatch(own.id);
    const page = bind(controlPlane, { kind: "web_watch", watchId: own.id, targetBlockId: "live" });
    const markdown = markdownOf(await controlPlane.refreshPage(page.id));
    expect(isInertPageText(markdown)).toBe(true);
    expect(markdown).toContain("Watch: Offers");
    expect(markdown).toContain("Milk <1");
    expect(markdown).not.toContain("shop.example");
    const foreign = bind(controlPlane, { kind: "web_watch", watchId: other.id, targetBlockId: "live" });
    await expect(controlPlane.refreshPage(foreign.id)).rejects.toMatchObject({ code: "forbidden" });
  });

  it("writes the summary of the day", async () => {
    const controlPlane = open();
    const page = bind(controlPlane, { kind: "today_summary", targetBlockId: "live" }, { pinnedToToday: true });
    controlPlane.createWebWatch({ botId: "azusa", title: "Offers", url: "https://shop.example/" });
    const markdown = markdownOf(await controlPlane.refreshPage(page.id));
    expect(isInertPageText(markdown)).toBe(true);
    expect(markdown).toContain("Pending approvals: 0");
    expect(markdown).toContain("Pinned pages: 1");
    expect(markdown).toContain("Open checklist items: 1");
    expect(markdown).toContain("Errands: 1 of 2 done");
    expect(markdown).toContain("Active watches: 1");
  });
});

describe("the daily view", () => {
  it("puts pinned pages first and leaves out finished lists of other pages", () => {
    const controlPlane = open();
    const list = (title: string, done: boolean, pinnedToToday = false) => {
      advance();
      return controlPlane.createPage({
        botId: "azusa",
        title,
        pinnedToToday,
        blocks: [{ id: "l", kind: "checklist", items: [{ id: "1", text: "x", done }] }]
      });
    };
    list("Pinned done", true, true);
    list("Old open", false);
    list("Finished", true);
    list("New open", false);
    const watch = controlPlane.createWebWatch({ botId: "mio", title: "On", url: "https://shop.example/" });
    controlPlane.createWebWatch({ botId: "mio", title: "Off", url: "https://shop.example/", enabled: false });
    controlPlane.proposeMemory({ scope: "bot", botId: "azusa", content: "Likes tea" });
    const today = controlPlane.getToday();
    expect(today.activeChecklists.map(({ pageTitle, doneCount, totalCount }) => [pageTitle, doneCount, totalCount])).toEqual([
      ["Pinned done", 1, 1],
      ["New open", 0, 1],
      ["Old open", 0, 1]
    ]);
    expect(today.pinnedPages.map(({ title }) => title)).toEqual(["Pinned done"]);
    expect(today.activeWatches).toEqual([watch]);
    expect(today).toMatchObject({ unreadNotifications: 1, pendingApprovals: [], recentNotifications: [{ kind: "memory_proposal" }] });
  });
});

describe("daily analytics", () => {
  let store: SqliteStore | undefined;
  const openStore = (): SqliteStore => (store = new SqliteStore(join(directory, "state.sqlite")));
  afterEach(() => {
    store?.close();
    store = undefined;
  });

  it("counts every checklist item, groups notifications by kind, and forwards what it is given", async () => {
    const controlPlane = open();
    for (let index = 0; index < 13; index += 1) {
      controlPlane.createPage({ botId: "azusa", title: `List ${index}`, blocks: BLOCKS });
    }
    controlPlane.createPage({
      botId: "azusa",
      title: "Finished",
      blocks: [{ id: "todo", kind: "checklist", items: [{ id: "1", text: "Milk", done: true }] }]
    });
    controlPlane.registerMcpServer(LINEAR);
    await controlPlane.invokeMcpTool("linear", {
      botId: "azusa",
      sessionId: controlPlane.createSession({ botIds: ["azusa"] }).id,
      turnId: "turn",
      toolCallId: "call",
      toolName: "delete_issue",
      arguments: {}
    });
    const notification = (kind: NotificationKind, index: number) => ({
      id: `n${index}`,
      kind,
      title: "T",
      body: "",
      read: false,
      createdAtIso: clock.toISOString()
    });
    const input = {
      generatedAtIso: clock.toISOString(),
      unreadNotifications: 4,
      pendingApprovals: controlPlane.listApprovals("pending"),
      pages: controlPlane.listPages(),
      recentNotifications: (["web_watch", "routine", "routine", "memory_proposal"] as const).map(notification),
      watches: []
    };
    const plain = TodaySnapshotSchema.parse(buildTodaySnapshot(input));
    expect(plain.activeChecklists).toHaveLength(12);
    expect(plain).toMatchObject({ doneChecklistCount: 14, openChecklistCount: 13 });
    expect(describeToday(plain)).toContain("- Open checklist items: 13\n");
    const { openChecklistCount: _, ...withoutCount } = plain;
    expect(describeToday(withoutCount)).toContain("- Open checklist items: 12\n");
    expect(plain.notificationBreakdown).toEqual([
      { kind: "routine", count: 2 },
      { kind: "approval", count: 1 },
      { kind: "memory_proposal", count: 1 },
      { kind: "web_watch", count: 1 }
    ]);
    for (const field of ["activitySeries", "activeRoutineCount", "nextRoutineAtIso"]) {
      expect(plain).not.toHaveProperty(field);
    }
    const analytics = {
      activitySeries: [{ label: "2026-12-21", sent: 2, received: 0 }],
      activeRoutineCount: 0,
      nextRoutineAtIso: "2026-12-21T09:00:00.000Z"
    };
    expect(TodaySnapshotSchema.parse(buildTodaySnapshot({ ...input, ...analytics }))).toEqual({ ...plain, ...analytics });
  });

  it("reports zero counts for an empty day", () => {
    const today = open().getToday();
    expect(today).toMatchObject({ doneChecklistCount: 0, openChecklistCount: 0, notificationBreakdown: [] });
  });

  it("counts the messages of each day by role", () => {
    const sessionId = open().createSession({ botIds: ["azusa"] }).id;
    const messages = openStore();
    expect(messages.listDailyMessageCounts("2026-12-01T00:00:00.000Z")).toEqual([]);
    for (const [index, [createdAtIso, role]] of (
      [
        ["2026-12-20T00:00:00.000Z", "user"],
        ["2026-12-18T23:59:59.999Z", "user"],
        ["2026-12-18T10:00:00.000Z", "assistant"],
        ["2026-12-18T10:00:01.000Z", "assistant"],
        ["2026-12-19T10:00:00.000Z", "system"],
        ["2026-12-20T10:00:00.000Z", "tool"],
        ["2026-12-17T23:59:59.999Z", "user"]
      ] as const
    ).entries()) {
      messages.appendMessage({
        id: `m${index}`,
        sessionId,
        turnId: "turn",
        role,
        content: "Hi",
        estimatedTokens: 1,
        createdAtIso
      });
    }
    expect(messages.listDailyMessageCounts("2026-12-18T00:00:00.000Z")).toEqual([
      { day: "2026-12-18", sent: 2, received: 1 },
      { day: "2026-12-20", sent: 0, received: 1 }
    ]);
  });

  it("compares the instants of messages and buckets them by UTC day, whatever their offset", () => {
    const sessionId = open().createSession({ botIds: ["azusa"] }).id;
    const messages = openStore();
    for (const [index, createdAtIso] of [
      "2026-12-20T23:44:59.999Z",
      "2026-12-21T00:30:00+01:00",
      "2026-12-20T23:45:00.000Z",
      "2026-12-20T23:45:00Z",
      "2026-12-21T00:45:00+01:00",
      "2026-12-20T18:45:00-05:00",
      "2026-12-20T19:00:00-05:00"
    ].entries()) {
      messages.appendMessage({
        id: `m${index}`,
        sessionId,
        turnId: "turn",
        role: "user",
        content: "Hi",
        estimatedTokens: 1,
        createdAtIso
      });
    }
    for (const cutoff of ["2026-12-20T23:45:00.000Z", "2026-12-20T23:45:00Z", "2026-12-21T00:45:00+01:00"]) {
      expect(messages.listDailyMessageCounts(cutoff)).toEqual([
        { day: "2026-12-20", sent: 0, received: 4 },
        { day: "2026-12-21", sent: 0, received: 1 }
      ]);
    }
    expect(messages.listDailyMessageCounts("2026-12-21T00:30:00+01:00")).toEqual([
      { day: "2026-12-20", sent: 0, received: 6 },
      { day: "2026-12-21", sent: 0, received: 1 }
    ]);
    expect(messages.listDailyMessageCounts("2026-12-20T23:45:00.001Z")).toEqual([
      { day: "2026-12-21", sent: 0, received: 1 }
    ]);
    expect(() => messages.listDailyMessageCounts("yesterday")).toThrow("not a valid date");
  });

  it("summarizes enabled routines and their earliest enabled schedule", () => {
    const controlPlane = open();
    const routines = openStore();
    expect(routines.getRoutineSummary()).toEqual({ activeCount: 0 });
    const create = (enabled: boolean): string =>
      controlPlane.createRoutine({ botId: "azusa", name: "R", instructions: "Check.", enabled }).id;
    const active = create(true);
    controlPlane.addRoutineTrigger(create(false), { kind: "schedule", intervalMinutes: 5 });
    controlPlane.addRoutineTrigger(active, { kind: "schedule", intervalMinutes: 10, enabled: false });
    controlPlane.addRoutineTrigger(active, {
      kind: "event",
      source: "watch",
      watchUrl: "https://shop.example/",
      intervalMinutes: 15
    });
    expect(routines.getRoutineSummary()).toEqual({ activeCount: 1 });
    controlPlane.addRoutineTrigger(active, { kind: "schedule", intervalMinutes: 60 });
    controlPlane.addRoutineTrigger(create(true), { kind: "schedule", intervalMinutes: 30 });
    expect(routines.getRoutineSummary()).toEqual({ activeCount: 2, nextRunAtIso: "2026-12-21T08:30:00.000Z" });
  });
});

describe("proactive findings", () => {
  it("become one notification until it is read, and nothing when a call finds nothing", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    controlPlane.setBotProactivity("azusa", { enabled: true });
    const tick = () =>
      controlPlane.runProactivityTick({
        botId: "azusa",
        candidateActions: [
          { serverId: "linear", toolName: "list_issues" },
          { serverId: "linear", toolName: "create_issue" }
        ]
      });
    for (const empty of [{}, { content: [] }, { content: [{ type: "text", text: " " }] }, { isError: true, content: [{ type: "text", text: "x" }] }]) {
      answer = async () => empty;
      await tick();
    }
    expect(controlPlane.listNotifications()).toEqual([]);
    answer = async () => ({ content: [{ type: "text", text: "ENG-1 is overdue" }] });
    await tick();
    await tick();
    const [notification, ...others] = controlPlane.listNotifications();
    expect(others).toEqual([]);
    expect(notification).toMatchObject({ kind: "proactive", botId: "azusa", body: "linear.list_issues: ENG-1 is overdue" });
    controlPlane.markNotificationRead(notification?.id ?? "");
    await tick();
    expect(controlPlane.listNotifications()).toHaveLength(2);
  });
});

describe("the page_create action", () => {
  const create = (fields: object = {}): object => ({
    kind: "page_create",
    title: "Groceries",
    summary: `For Friday, token=${SECRET}`,
    icon: "cart",
    pinnedToToday: true,
    blocks: [{ id: "todo", kind: "checklist", items: [{ id: "1", text: `Milk ${SECRET}`, done: false }] }],
    ...fields
  });

  it("creates a scrubbed page of the bot after its hooks, and stores a small artifact", async () => {
    const controlPlane = open();
    controlPlane.createInferenceHook({ name: "Guard", stage: "pre_tool", endpointUrl: "https://hooks.example/" });
    const events: Record<string, unknown>[] = [];
    hookAnswer = (event) => {
      events.push(event);
      expect(controlPlane.listPages()).toEqual([]);
      return { decision: "allow" };
    };
    replies = [ask(create()), "Your list is ready."];
    const { sessionId, results } = await send(controlPlane);
    const [page] = controlPlane.listPages("azusa");
    expect(page).toMatchObject({
      title: "Groceries",
      summary: "For Friday, token=[REDACTED]",
      icon: "cart",
      pinnedToToday: true,
      blocks: [{ items: [{ text: "Milk [REDACTED]" }] }]
    });
    expect(results).toMatchObject([
      { kind: "page_create", serverId: "pages", toolName: "create", toolClass: "read", status: "completed" }
    ]);
    const { message } = results[0] ?? {};
    expect(message?.actionKind).toBe("page_create");
    expect(PageArtifactSchema.parse(JSON.parse(message?.content.split("\n\n").slice(1).join("\n\n") ?? ""))).toEqual({
      kind: "page",
      pageId: page?.id,
      title: "Groceries",
      summary: "For Friday, token=[REDACTED]",
      icon: "cart",
      pinnedToToday: true,
      blockCount: 1
    });
    expect(events).toMatchObject([{ stage: "pre_tool", tool: { serverId: "pages", name: "create", toolClass: "read" } }]);
    expect(JSON.stringify([events, controlPlane.getSession(sessionId), controlPlane.listAudit()])).not.toContain(SECRET);
    expect(controlPlane.listAudit().some(({ eventType, summary }) => eventType === "tool_call" && summary.includes(page?.id ?? "?"))).toBe(true);
    expect(controlPlane.listApprovals()).toEqual([]);
  });

  it("creates nothing without governed access, with a button, when blocked, or for another bot", async () => {
    const controlPlane = open();
    replies = [ask(create())];
    expect((await send(controlPlane, { allowActions: false })).results).toEqual([]);

    const button = {
      id: "go",
      kind: "action_button",
      label: "Go",
      action: { kind: "invoke_mcp", serverId: "linear", toolName: "delete_issue" }
    };
    replies = [ask(create({ blocks: [button] })), "Ok."];
    expect((await send(controlPlane)).results).toMatchObject([
      { status: "blocked", message: { content: expect.stringContaining("cannot hold action buttons") } }
    ]);

    replies = [ask({ kind: "delegate_to_bot", targetBotId: "mio", task: "Make a page." }), ask(create()), "No.", "Ok."];
    await send(controlPlane);

    controlPlane.createInferenceHook({ name: "Guard", stage: "pre_tool", endpointUrl: "https://hooks.example/" });
    hookAnswer = () => ({ decision: "block", reason: "No pages" });
    replies = [ask(create()), "Ok."];
    expect((await send(controlPlane)).results).toMatchObject([{ status: "blocked" }]);
    expect(controlPlane.listPages()).toEqual([]);
  });

  it("creates nothing once the turn is cancelled during its hook", async () => {
    const controlPlane = open();
    controlPlane.createInferenceHook({ name: "Guard", stage: "pre_tool", endpointUrl: "https://hooks.example/" });
    const cancel = new AbortController();
    controlPlane.registerMcpServer(LINEAR);
    replies = [ask({ kind: "mcp", serverId: "linear", toolName: "create_issue", arguments: {} })];
    const { sessionId } = await send(controlPlane);
    const [approval] = controlPlane.listApprovals("pending");
    controlPlane.decideApproval(approval?.id ?? "", "allow_once", "owner");
    let hooked = 0;
    hookAnswer = () => {
      hooked += 1;
      if (hooked === 2) {
        cancel.abort();
      }
      return { decision: "allow" };
    };
    replies = [ask(create()), "Ok."];
    const events: ChatStreamEvent[] = [];
    for await (const event of controlPlane.resumeApproval(sessionId, approval?.id ?? "", {}, { signal: cancel.signal })) {
      events.push(event);
    }
    expect(hooked).toBe(2);
    expect(events.at(-1)).toMatchObject({ type: "error", code: "aborted" });
    expect(controlPlane.listPages()).toEqual([]);
  });
});
