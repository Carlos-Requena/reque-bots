import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ProviderRegistry } from "@requena-bots/providers";
import {
  MAX_TOOL_ROUNDS,
  RoutineArtifactSchema,
  type ChatStreamEvent,
  type CreateMcpServerRequest,
  type PendingApprovalRecord,
  type ProviderStreamChunk,
  type ProviderTurnRequest
} from "@requena-bots/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DurableControlPlane, type McpTransportRequest } from "./index.js";
import { MIGRATIONS } from "./sqlite-store.js";

const COMPOSIO: CreateMcpServerRequest = {
  id: "composio",
  name: "Composio",
  transport: "streamable_http",
  endpointUrl: "https://connect.composio.dev/mcp",
  networkPolicy: "allowlist",
  allowedHosts: ["connect.composio.dev"],
  tools: [
    { name: "COMPOSIO_SEARCH_TOOLS", readOnlyHint: true },
    { name: "COMPOSIO_MULTI_EXECUTE_TOOL", destructiveHint: true }
  ]
};
const LINEAR: CreateMcpServerRequest = {
  id: "linear",
  name: "Linear",
  transport: "streamable_http",
  endpointUrl: "https://mcp.linear.app/mcp",
  networkPolicy: "allowlist",
  allowedHosts: ["mcp.linear.app"],
  tools: [
    { name: "list_issues", readOnlyHint: true },
    { name: "create_issue", destructiveHint: false }
  ]
};
const ROUTINE = {
  kind: "routine_create",
  name: "Correo de la noche",
  instructions: "Lee el correo de hoy y resume lo urgente.",
  schedule: { time: "20:00", repeat: "daily", timeZone: "Europe/Madrid" },
  reads: ["gmail"]
};
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

let directory = "";
let clock: Date;
let opened: DurableControlPlane[] = [];
let turns: ProviderTurnRequest[] = [];
let toolCalls: McpTransportRequest[] = [];
let replies: string[] = [];

const ask = (action: object): string => `\`\`\`requena-action\n${JSON.stringify(action)}\n\`\`\``;
const execute = (...slugs: readonly string[]): string =>
  ask({
    kind: "mcp",
    serverId: "composio",
    toolName: "COMPOSIO_MULTI_EXECUTE_TOOL",
    arguments: { tools: slugs.map((slug) => ({ tool_slug: slug, arguments: {} })) }
  });
const linear = (toolName: string): string =>
  ask({ kind: "mcp", serverId: "linear", toolName, arguments: {} });

function open(): DurableControlPlane {
  const providers = new ProviderRegistry();
  for (const provider of ["codex", "claude", "antigravity"] as const) {
    providers.register({
      provider,
      async checkHealth() {
        return { provider, available: true, binaryOrSdk: "fake", detail: "fake" };
      },
      async *runTurn(request): AsyncGenerator<ProviderStreamChunk> {
        turns.push(request);
        yield { type: "text_delta", text: replies.shift() ?? "Hecho." };
        yield { type: "completed", estimatedInputTokens: 1, estimatedOutputTokens: 1 };
      }
    });
  }
  const controlPlane = new DurableControlPlane({
    databasePath: join(directory, "state.sqlite"),
    providers,
    now: () => clock,
    egressResolver: async () => ["93.184.216.34"],
    egressTransport: async () =>
      new Response("<p>Milk 1.00</p>", { headers: { "content-type": "text/html" } }),
    mcpTransport: {
      async callTool(request) {
        toolCalls.push(request);
        return { content: [{ type: "text", text: "Ana: la reunión es a las 9" }] };
      }
    }
  });
  opened.push(controlPlane);
  return controlPlane;
}

async function collect(stream: AsyncIterable<ChatStreamEvent>): Promise<readonly ChatStreamEvent[]> {
  const events: ChatStreamEvent[] = [];
  for await (const event of stream) {
    events.push(event);
  }
  return events;
}

const send = (controlPlane: DurableControlPlane, id: string) =>
  collect(controlPlane.sendMessage(id, { content: "Míralo cada día a las 20:00", acceptToolEvents: true }));

function pendingApproval(events: readonly ChatStreamEvent[]): PendingApprovalRecord {
  const event = events.find((candidate) => candidate.type === "tool_approval_required");
  if (event === undefined) {
    throw new Error(`No approval in ${events.map(({ type }) => type).join(", ")}`);
  }
  return event.approval;
}

function toolTexts(controlPlane: DurableControlPlane, sessionId: string): readonly string[] {
  return controlPlane
    .getSession(sessionId)
    .messages.filter(({ role }) => role === "tool")
    .map(({ content }) => content);
}

function createRoutine(controlPlane: DurableControlPlane, reads?: string[]): string {
  return controlPlane.createRoutine({
    botId: "azusa",
    name: "Correo",
    instructions: "Resume el correo.",
    ...(reads === undefined ? {} : { reads })
  }).id;
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "requena-clock-"));
  clock = new Date("2026-12-22T09:00:00.000Z");
  opened = [];
  turns = [];
  toolCalls = [];
  replies = [];
});

afterEach(async () => {
  await Promise.allSettled(opened.map((controlPlane) => controlPlane.close()));
  rmSync(directory, { recursive: true });
});

describe("clock triggers", () => {
  const nextRun = (controlPlane: DurableControlPlane, id: string): string | undefined => {
    const [trigger] = controlPlane.getRoutine(id).triggers;
    return trigger?.kind === "clock" ? trigger.nextRunAtIso : "none";
  };

  it("runs at its local time every day, and once if the Mac slept through several", async () => {
    const controlPlane = open();
    const id = createRoutine(controlPlane);
    controlPlane.addRoutineTrigger(id, { ...ROUTINE.schedule, kind: "clock", repeat: "daily" });
    expect(nextRun(controlPlane, id)).toBe("2026-12-22T19:00:00.000Z");
    expect(controlPlane.getToday().nextRoutineAtIso).toBe("2026-12-22T19:00:00.000Z");
    clock = new Date("2026-12-22T18:59:59.000Z");
    expect(controlPlane.tickRoutines().started).toEqual([]);
    clock = new Date("2026-12-22T19:00:20.000Z");
    expect(controlPlane.tickRoutines().started).toMatchObject([{ routineId: id, origin: "schedule" }]);
    expect(controlPlane.tickRoutines().started).toEqual([]);
    expect(nextRun(controlPlane, id)).toBe("2026-12-23T19:00:00.000Z");
    clock = new Date(clock.getTime() + 3 * DAY_MS + 60 * MINUTE_MS);
    expect(controlPlane.tickRoutines().started).toHaveLength(1);
    expect(nextRun(controlPlane, id)).toBe("2026-12-26T19:00:00.000Z");
  });

  it("runs once on its date, refuses a past one, and survives a restart", async () => {
    const controlPlane = open();
    const id = createRoutine(controlPlane);
    const once = { kind: "clock", time: "20:00", repeat: "once", timeZone: "Europe/Madrid" } as const;
    expect(() => controlPlane.addRoutineTrigger(id, { ...once, date: "2026-12-21" })).toThrow("already over");
    controlPlane.addRoutineTrigger(id, { ...once, date: "2026-12-23" });
    await controlPlane.close();
    const reopened = open();
    clock = new Date("2026-12-23T19:00:00.000Z");
    expect(reopened.tickRoutines().started).toHaveLength(1);
    clock = new Date(clock.getTime() + 7 * DAY_MS);
    expect(reopened.tickRoutines().started).toEqual([]);
    expect(reopened.getRoutine(id).triggers).toMatchObject([{ repeat: "once", date: "2026-12-23" }]);
    expect(nextRun(reopened, id)).toBeUndefined();
  });

  it("does not run at once when a routine is turned back on after its time", () => {
    const controlPlane = open();
    const id = createRoutine(controlPlane);
    controlPlane.addRoutineTrigger(id, { ...ROUTINE.schedule, kind: "clock", repeat: "weekdays" });
    controlPlane.updateRoutine(id, { enabled: false });
    clock = new Date("2026-12-26T10:00:00.000Z");
    const { triggers } = controlPlane.updateRoutine(id, { enabled: true });
    expect(triggers).toMatchObject([{ nextRunAtIso: "2026-12-28T19:00:00.000Z" }]);
    expect(controlPlane.tickRoutines().started).toEqual([]);
  });

  it("uses the zone of the Mac if none is given", () => {
    const { trigger } = ((controlPlane) =>
      controlPlane.addRoutineTrigger(createRoutine(controlPlane), {
        kind: "clock",
        time: "07:30",
        repeat: "daily"
      }))(open());
    expect(trigger).toMatchObject({ timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  });

  it("keeps the triggers and their webhook secrets of a v12 database", () => {
    const at = "2026-12-16T00:00:00.000Z";
    const database = new DatabaseSync(join(directory, "state.sqlite"));
    for (const migrate of MIGRATIONS.slice(0, 12)) {
      migrate(database);
    }
    database.exec(`
      PRAGMA user_version = 12;
      INSERT INTO bots (id, name, role_title, provider, security_zone_id, appearance_json,
        auto_compact_at_tokens) VALUES ('azusa', 'Azusa', 'Role', 'claude', 'zone-azusa', '{}', 57000);
      INSERT INTO routines (id, bot_id, name, instructions, enabled, created_at_iso, updated_at_iso)
        VALUES ('r1', 'azusa', 'Old', 'Check.', 1, '${at}', '${at}');
      INSERT INTO routine_triggers (id, routine_id, kind, enabled, interval_minutes, next_run_at_iso,
        created_at_iso) VALUES ('t1', 'r1', 'schedule', 1, 60, '${at}', '${at}');
      INSERT INTO routine_triggers (id, routine_id, kind, enabled, sealed_secret, created_at_iso)
        VALUES ('t2', 'r1', 'webhook', 0, 'sealed', '${at}');`);
    database.close();
    const controlPlane = open();
    controlPlane.addRoutineTrigger("r1", { ...ROUTINE.schedule, kind: "clock", repeat: "daily" });
    const routine = controlPlane.getRoutine("r1");
    expect(routine).not.toHaveProperty("reads");
    expect(routine.triggers).toMatchObject([
      { id: "t1", kind: "schedule", intervalMinutes: 60, nextRunAtIso: at },
      { id: "t2", kind: "webhook", enabled: false },
      { kind: "clock", time: "20:00" }
    ]);
    const raw = new DatabaseSync(join(directory, "state.sqlite"));
    expect(raw.prepare("SELECT sealed_secret FROM routine_triggers WHERE id = 't2'").get()).toEqual({
      sealed_secret: "sealed"
    });
    raw.close();
  });
});

describe("a database of an earlier v13 build", () => {
  it("gets the columns of proposals that it lacks", async () => {
    const first = open();
    await first.close();
    const database = new DatabaseSync(join(directory, "state.sqlite"));
    database.exec(`
      DROP TABLE proposed_actions;
      DROP TABLE shared_messages;
      CREATE TABLE proposed_actions (approval_id TEXT PRIMARY KEY REFERENCES approvals(id),
        routine_name TEXT NOT NULL, action_json TEXT NOT NULL) STRICT;
      PRAGMA user_version = 13;`);
    database.close();
    const controlPlane = open();
    expect(controlPlane.listApprovals("pending")).toEqual([]);
    const raw = new DatabaseSync(join(directory, "state.sqlite"));
    expect(raw.prepare("SELECT name FROM pragma_table_info('proposed_actions')").all()).toMatchObject([
      { name: "approval_id" },
      { name: "routine_name" },
      { name: "action_json" },
      { name: "state" },
      { name: "claim_owner" }
    ]);
    raw.close();
  });
});

describe("the routine_create action", () => {
  it("shows exactly what it will create, and creates it only once the owner allows it", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(COMPOSIO);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    replies = [ask(ROUTINE), "Queda lista."];
    const approval = pendingApproval(await send(controlPlane, id));
    expect(turns[0]?.prompt).toContain('"kind":"routine_create"');
    expect(approval).toMatchObject({ actionKey: "routine.create", isBackgroundRoutine: false });
    expect(approval.parameters).toEqual({
      name: ROUTINE.name,
      instructions: ROUTINE.instructions,
      schedule: ROUTINE.schedule,
      reads: ["gmail"]
    });
    expect(controlPlane.listRoutines()).toEqual([]);
    expect(() => controlPlane.decideApproval(approval.id, "always_allow", "owner")).toThrow("allow_once only");

    const resumed = await collect(controlPlane.resumeApproval(id, approval.id, { action: "allow_once" }));
    expect(resumed.at(-1)).toMatchObject({ type: "turn_completed", message: { content: "Queda lista." } });
    const [routine] = controlPlane.listRoutines("azusa");
    expect(routine).toMatchObject({
      name: ROUTINE.name,
      instructions: ROUTINE.instructions,
      reads: ["gmail"],
      enabled: true,
      triggers: [{ ...ROUTINE.schedule, kind: "clock", enabled: true, nextRunAtIso: "2026-12-22T19:00:00.000Z" }]
    });
    const [text = ""] = toolTexts(controlPlane, id);
    expect(RoutineArtifactSchema.parse(JSON.parse(text.slice(text.indexOf("\n\n"))))).toMatchObject({
      routineId: routine?.id,
      nextRunAtIso: "2026-12-22T19:00:00.000Z"
    });
    replies = [ask(ROUTINE)];
    expect(pendingApproval(await send(controlPlane, id)).id).not.toBe(approval.id);
    expect(controlPlane.listRoutines()).toHaveLength(1);
  });

  it("creates what the card shows even if the Mac changes its time zone before the answer", async () => {
    const { time, repeat } = ROUTINE.schedule;
    vi.stubEnv("TZ", "Europe/Madrid");
    try {
      const controlPlane = open();
      controlPlane.registerMcpServer(COMPOSIO);
      const { id } = controlPlane.createSession({ botIds: ["azusa"] });
      replies = [ask({ ...ROUTINE, schedule: { time, repeat } })];
      const approval = pendingApproval(await send(controlPlane, id));
      expect(approval.parameters).toMatchObject({ schedule: ROUTINE.schedule });
      await controlPlane.close();
      vi.stubEnv("TZ", "Asia/Kathmandu");
      const reopened = open();
      await collect(reopened.resumeApproval(id, approval.id, { action: "allow_once" }));
      expect(reopened.listRoutines()).toMatchObject([{ triggers: [ROUTINE.schedule] }]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("creates nothing when denied, and no rule can allow it", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(COMPOSIO);
    controlPlane.addApprovalRule({ id: "all", kind: "allow_automatically", actionPattern: "*" });
    expect(() =>
      controlPlane.addApprovalRule({ id: "r", kind: "allow_automatically", actionPattern: "routine.*" })
    ).toThrow("allow_once only");
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    replies = [ask(ROUTINE)];
    const approval = pendingApproval(await send(controlPlane, id));
    controlPlane.decideApproval(approval.id, "deny", "owner");
    expect(controlPlane.listRoutines()).toEqual([]);
  });

  it.each([
    ["an app that is not connected", { reads: ["linear"] }, "cannot read linear"],
    [
      "a day that is over",
      { schedule: { time: "08:00", repeat: "once", date: "2026-12-22", timeZone: "Europe/Madrid" } },
      "already over"
    ]
  ])("refuses %s before it asks the owner", async (_name, change, reason) => {
    const controlPlane = open();
    controlPlane.registerMcpServer(COMPOSIO);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    replies = [ask({ ...ROUTINE, ...change }), "No puedo."];
    await send(controlPlane, id);
    expect(toolTexts(controlPlane, id)[0]).toContain(reason);
    expect(controlPlane.listApprovals()).toEqual([]);
  });
});

describe("a routine turn", () => {
  it("reads the mail at 20:00 and leaves its summary in Today and in the chat", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(COMPOSIO);
    const chat = controlPlane.createSession({ botIds: ["azusa"] }).id;
    replies = [ask(ROUTINE), "Queda lista."];
    const approval = pendingApproval(await send(controlPlane, chat));
    await collect(controlPlane.resumeApproval(chat, approval.id, { action: "allow_once" }));

    turns = [];
    clock = new Date("2026-12-22T19:00:30.000Z");
    replies = [execute("GMAIL_FETCH_EMAILS"), "Ana adelanta la reunión a las 9."];
    const [run] = controlPlane.tickRoutines().started;
    await vi.waitFor(() =>
      expect(controlPlane.listRoutineRuns(run?.routineId ?? "")).toMatchObject([{ status: "succeeded" }])
    );
    expect(toolCalls).toMatchObject([{ toolName: "COMPOSIO_MULTI_EXECUTE_TOOL" }]);
    expect(turns[0]?.prompt).toContain("Read Gmail through Composio");
    expect(turns[0]?.prompt).not.toContain("Notion");
    expect(turns.map(({ webSearch }) => webSearch)).toEqual([false, false]);
    expect(turns[1]?.prompt).toContain("Ana: la reunión es a las 9");
    expect(controlPlane.listNotifications()).toMatchObject([
      { kind: "routine", title: `Routine: ${ROUTINE.name}`, body: "Ana adelanta la reunión a las 9.", sessionId: chat }
    ]);
    expect(controlPlane.getSession(chat).messages.at(-1)).toMatchObject({
      role: "assistant",
      authorBotId: "azusa",
      content: `**${ROUTINE.name}**\n\nAna adelanta la reunión a las 9.`
    });
    expect(controlPlane.listApprovals("pending")).toEqual([]);
  });

  it.each([
    ["an app tool that sends", execute("GMAIL_SEND_EMAIL")],
    ["a send hidden behind a read", execute("GMAIL_FETCH_EMAILS", "GMAIL_SEND_EMAIL")],
    ["a new page", ask({ kind: "page_create", title: "x", blocks: [] })],
    ["a new file", ask({ kind: "file_create", filename: "a.md", format: "md", content: "x" })],
    ["another bot", ask({ kind: "ask_bot", targetBotId: "mio", question: "x" })],
    ["another routine", ask(ROUTINE)]
  ])("refuses %s without opening an approval", async (_name, reply) => {
    const controlPlane = open();
    controlPlane.registerMcpServer({
      ...COMPOSIO,
      tools: [{ name: "COMPOSIO_MULTI_EXECUTE_TOOL", readOnlyHint: true }]
    });
    controlPlane.registerMcpServer(LINEAR);
    replies = [reply, "Te propongo contestar a Ana."];
    const run = await controlPlane.testRoutine(createRoutine(controlPlane));
    expect(run.status).toBe("succeeded");
    expect(toolTexts(controlPlane, run.sessionId)).toMatchObject([expect.stringContaining("cannot do this on its own")]);
    expect(toolCalls).toEqual([]);
    expect(controlPlane.listApprovals()).toEqual([]);
    expect(controlPlane.listPages()).toEqual([]);
    expect(controlPlane.listRoutines()).toHaveLength(1);
    expect(controlPlane.listNotifications()).toMatchObject([{ body: "Te propongo contestar a Ana." }]);
  });

  it("asks before a write even if a standing rule of its skill allows it in a chat", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const skill = controlPlane.createSkill({
      title: "Triage",
      whenToApply: "x",
      inputsAndAccess: "x",
      stepsAndDecisionRules: "x",
      validation: "x",
      deliveryFormat: "x",
      approvalActions: "x",
      scope: "team"
    });
    controlPlane.addApprovalRule({
      id: "standing",
      kind: "allow_automatically",
      actionPattern: "mcp.linear.create_issue",
      boundSkillHash: skill.contentHash,
      boundDestination: "https://mcp.linear.app/mcp#POST"
    });
    replies = [
      ask({ kind: "mcp", serverId: "linear", toolName: "create_issue", arguments: {}, skillId: skill.id }),
      "Nada."
    ];
    await controlPlane.testRoutine(createRoutine(controlPlane));
    expect(toolCalls).toEqual([]);
    expect(controlPlane.listApprovals("pending")).toMatchObject([
      { reason: "A routine always asks before it changes something." }
    ]);
  });

  it("reads only what the owner allowed, until the owner widens it", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(COMPOSIO);
    controlPlane.registerMcpServer(LINEAR);
    const watch = controlPlane.createWebWatch({
      botId: "azusa",
      title: "Prices",
      url: "https://shop.example/",
      intervalMinutes: 60
    });
    const id = createRoutine(controlPlane, ["gmail"]);
    const attempts = [
      linear("list_issues"),
      execute("GMAIL_FETCH_EMAILS", "NOTION_SEARCH_PAGES"),
      ask({ kind: "web_watch", watchId: watch.id })
    ];
    replies = [...attempts, "Nada."];
    const { sessionId } = await controlPlane.testRoutine(id);
    expect(turns[0]?.prompt).not.toContain("list_issues");
    expect(turns[0]?.prompt).not.toContain(watch.id);
    expect(toolTexts(controlPlane, sessionId)).toHaveLength(3);
    for (const text of toolTexts(controlPlane, sessionId)) {
      expect(text).toContain("read only: gmail.");
    }
    expect(toolCalls).toEqual([]);

    expect(controlPlane.updateRoutine(id, { reads: null })).not.toHaveProperty("reads");
    turns = [];
    replies = [...attempts, "Todo."];
    await controlPlane.testRoutine(id);
    expect(turns[0]?.prompt).toContain("list_issues");
    expect(turns[0]?.prompt).toContain(watch.id);
    expect(toolCalls).toHaveLength(2);
    expect(controlPlane.listWebWatches()[0]?.lastHash).toBeDefined();
  });

  it("delivers under the name and mode it started with, and scrubs the name", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createRoutine({
      botId: "azusa",
      name: "Correo password=hunter2hunter2",
      instructions: "Resume."
    });
    const running = controlPlane.testRoutine(id);
    controlPlane.updateRoutine(id, {
      name: "Otra",
      executionMode: "code",
      codeScript: { language: "sh", source: "true" }
    });
    expect((await running).status).toBe("succeeded");
    const chat = controlPlane.listSessions().find(({ sessionKind }) => sessionKind === "chat");
    const [message] = controlPlane.getSession(chat?.id ?? "").messages;
    expect(message?.content).toMatch(/^\*\*Correo password=\[REDACTED\]/);
    expect(message?.content).toContain("Hecho.");
    expect(controlPlane.listNotifications()).toMatchObject([{ sessionId: chat?.id }]);
  });

  it("leaves a read that an ask_first rule covers waiting in Today", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    controlPlane.addApprovalRule({ id: "ask", kind: "ask_first", actionPattern: "mcp.linear.*" });
    replies = [linear("list_issues"), "Necesito tu permiso."];
    const run = await controlPlane.testRoutine(createRoutine(controlPlane));
    expect(toolTexts(controlPlane, run.sessionId)).toMatchObject([expect.stringContaining("waits for the permission")]);
    expect(toolCalls).toEqual([]);
    expect(controlPlane.listApprovals("pending")).toMatchObject([{ isBackgroundRoutine: true }]);
  });

  it("fails instead of showing an action block as its summary", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    replies = Array.from({ length: MAX_TOOL_ROUNDS + 1 }, () => linear("list_issues"));
    const run = await controlPlane.testRoutine(createRoutine(controlPlane));
    expect(run).toMatchObject({ status: "failed", error: "The bot finished without a summary." });
    expect(controlPlane.listNotifications()).toEqual([]);
    expect(toolCalls).toHaveLength(MAX_TOOL_ROUNDS);
  });
});

describe("what a routine proposes", () => {
  async function propose(controlPlane: DurableControlPlane): Promise<PendingApprovalRecord> {
    controlPlane.registerMcpServer(COMPOSIO);
    replies = [execute("GMAIL_FETCH_EMAILS"), execute("GMAIL_SEND_EMAIL"), "He dejado una respuesta para Ana."];
    const run = await controlPlane.testRoutine(createRoutine(controlPlane, ["gmail"]));
    expect(run.status).toBe("succeeded");
    expect(toolTexts(controlPlane, run.sessionId)[1]).toContain("waits for the permission of the owner in Today");
    const [approval] = controlPlane.listApprovals("pending");
    if (approval === undefined) {
      throw new Error("Nothing was proposed.");
    }
    return approval;
  }
  const chatOf = (controlPlane: DurableControlPlane) => {
    const chat = controlPlane.listSessions().find(({ sessionKind }) => sessionKind === "chat");
    return controlPlane.getSession(chat?.id ?? "").messages;
  };

  it("waits a day in Today while the run goes on, and is done once when the owner allows it", async () => {
    const controlPlane = open();
    const approval = await propose(controlPlane);
    expect(toolCalls).toHaveLength(1);
    expect(approval).toMatchObject({ isBackgroundRoutine: true, expiresAtIso: "2026-12-23T09:00:00.000Z" });
    expect(chatOf(controlPlane).at(-1)?.content).toContain("He dejado una respuesta para Ana.");

    controlPlane.decideApproval(approval.id, "allow_once", "owner");
    await vi.waitFor(() => expect(controlPlane.listNotifications()[0]?.body).toBe("Done with your permission."));
    expect(toolCalls).toHaveLength(2);
    expect(JSON.stringify(toolCalls[1])).toContain("GMAIL_SEND_EMAIL");
    expect(chatOf(controlPlane).at(-1)).toMatchObject({ role: "tool", actionKind: "mcp" });
    expect(() => controlPlane.decideApproval(approval.id, "allow_once", "owner")).toThrow("already resolved");
    expect(toolCalls).toHaveLength(2);
  });

  it("does nothing when it is denied, expires, or the server changed", async () => {
    const controlPlane = open();
    const denied = await propose(controlPlane);
    controlPlane.decideApproval(denied.id, "deny", "owner");
    clock = new Date(clock.getTime() + MINUTE_MS);
    replies = [execute("GMAIL_SEND_EMAIL"), "Otra."];
    await controlPlane.testRoutine(controlPlane.listRoutines()[0]?.id ?? "");
    const [late] = controlPlane.listApprovals("pending");
    clock = new Date(clock.getTime() + DAY_MS);
    expect(() => controlPlane.decideApproval(late?.id ?? "", "allow_once", "owner")).toThrow();
    await controlPlane.close();
    expect(toolCalls).toHaveLength(1);
  });

  it("can be allowed after a restart", async () => {
    const first = open();
    const { id } = await propose(first);
    await first.close();
    const controlPlane = open();
    controlPlane.decideApproval(id, "allow_once", "owner");
    await vi.waitFor(() => expect(toolCalls).toHaveLength(2));
  });

  const proposals = () => {
    const database = new DatabaseSync(join(directory, "state.sqlite"));
    try {
      return database.prepare("SELECT state FROM proposed_actions").all();
    } finally {
      database.close();
    }
  };
  const crash = (state: "allowed" | "running", approvalId: string) => {
    const database = new DatabaseSync(join(directory, "state.sqlite"));
    database.prepare("UPDATE approvals SET status = 'allow_once', resolved_at = ? WHERE id = ?").run(clock.toISOString(), approvalId);
    database.prepare("UPDATE proposed_actions SET state = ?, claim_owner = 'dead'").run(state);
    database.close();
  };

  it("does what was allowed after a crash before it started, and never repeats what had started", async () => {
    const first = open();
    const { id } = await propose(first);
    expect(proposals()).toEqual([{ state: "waiting" }]);
    await first.close();
    crash("allowed", id);
    const second = open();
    await vi.waitFor(() => expect(second.listNotifications()[0]?.body).toBe("Done with your permission."));
    expect(toolCalls).toHaveLength(2);
    expect(proposals()).toEqual([]);

    replies = [execute("GMAIL_SEND_EMAIL"), "Otra."];
    await second.testRoutine(second.listRoutines()[0]?.id ?? "");
    const [again] = second.listApprovals("pending");
    await second.close();
    crash("running", again?.id ?? "");
    const third = open();
    open();
    expect(third.listNotifications()[0]?.body).toContain("the Mac stopped in the middle");
    expect(proposals()).toEqual([]);
    expect(toolCalls).toHaveLength(2);
  });

  it("forgets the action of a proposal that expired or was denied", async () => {
    const controlPlane = open();
    await propose(controlPlane);
    clock = new Date(clock.getTime() + DAY_MS);
    expect(controlPlane.listApprovals("pending")).toEqual([]);
    expect(proposals()).toEqual([]);
  });

  it("covers a page and a command too, but never another bot", async () => {
    const controlPlane = open();
    const page = controlPlane.createPage({
      botId: "azusa",
      title: "Resumen",
      blocks: [{ kind: "markdown", id: "a", markdown: "Antes" }]
    });
    const update = {
      kind: "page_update",
      pageId: page.id,
      blockId: "a",
      comment: "Al día",
      updatedBlock: { kind: "markdown", id: "a", markdown: "Después" }
    };
    replies = [ask(update), ask({ kind: "ask_bot", targetBotId: "mio", question: "x" }), "Listo."];
    await controlPlane.testRoutine(createRoutine(controlPlane));
    const pending = controlPlane.listApprovals("pending");
    expect(pending).toMatchObject([{ actionKey: "page.update", isBackgroundRoutine: true }]);
    expect(controlPlane.getPage(page.id).blocks).toMatchObject([{ markdown: "Antes" }]);
    controlPlane.decideApproval(pending[0]?.id ?? "", "allow_once", "owner");
    await vi.waitFor(() => expect(controlPlane.getPage(page.id).blocks).toMatchObject([{ markdown: "Después" }]));
  });
});

describe("routine management from the chat", () => {
  it("lists only the routines of the bot, and pauses, resumes and deletes them with permission", async () => {
    const controlPlane = open();
    const id = createRoutine(controlPlane);
    controlPlane.addRoutineTrigger(id, { kind: "clock", time: "20:00", repeat: "weekly", days: [1, 4], timeZone: "Europe/Madrid" });
    const foreign = controlPlane.createRoutine({ botId: "mio", name: "De Mio", instructions: "x" }).id;
    const chat = controlPlane.createSession({ botIds: ["azusa"] }).id;
    replies = [ask({ kind: "routine_list" }), "Tienes una."];
    await send(controlPlane, chat);
    const [listed = ""] = toolTexts(controlPlane, chat);
    expect(listed).toContain(id);
    expect(listed).toContain('"days":[1,4]');
    expect(listed).not.toContain(foreign);

    for (const [change, check] of [
      ["pause", () => expect(controlPlane.getRoutine(id).enabled).toBe(false)],
      ["resume", () => expect(controlPlane.getRoutine(id).enabled).toBe(true)],
      ["delete", () => expect(controlPlane.listRoutines("azusa")).toEqual([])]
    ] as const) {
      replies = [ask({ kind: "routine_change", routineId: id, change }), "Hecho."];
      const approval = pendingApproval(await send(controlPlane, chat));
      expect(approval).toMatchObject({ actionKey: `routine.${change}`, parameters: { name: "Correo", change } });
      await collect(controlPlane.resumeApproval(chat, approval.id, { action: "allow_once" }));
      check();
    }
    replies = [ask({ kind: "routine_change", routineId: foreign, change: "delete" }), "No puedo."];
    await send(controlPlane, chat);
    expect(toolTexts(controlPlane, chat).at(-1)).toContain("no routine with that id");
    expect(controlPlane.listRoutines("mio")).toHaveLength(1);
  });
});
