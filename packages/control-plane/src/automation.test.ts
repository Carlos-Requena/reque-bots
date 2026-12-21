import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ProviderRegistry } from "@requena-bots/providers";
import {
  AUTOMATION_RATE_LIMIT_MESSAGE,
  ChatStreamEventSchema,
  MAX_ACCOUNT_RUNS_PER_HOUR,
  MAX_HANDOFF_DEPTH,
  MAX_ROUTINE_RUNS_PER_HOUR,
  MAX_RUN_HISTORY_PER_ROUTINE,
  type CreateMcpServerRequest,
  type CreateSkillRequest,
  type ChatStreamEvent,
  type InvokeMcpToolRequest,
  type PendingApprovalRecord,
  type ProviderStreamChunk,
  type ProviderTurnRequest,
  type SubscriptionProvider
} from "@requena-bots/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { canonicalJson } from "./canonical.js";
import { findMentions } from "./handoff.js";
import { DurableControlPlane, type McpTransportRequest } from "./index.js";

type TurnScript = (request: ProviderTurnRequest) => AsyncIterable<ProviderStreamChunk>;

const HOUR_MS = 60 * 60 * 1000;
const START = new Date("2026-12-16T12:00:00.000Z");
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
const LINEAR_DESTINATION = "https://mcp.linear.app/mcp#POST";
const CONTENT = {
  title: "Triage",
  whenToApply: "When an issue arrives.",
  inputsAndAccess: "The issue tracker.",
  stepsAndDecisionRules: "Label, then assign.",
  validation: "Every issue has one owner.",
  deliveryFormat: "A short list.",
  approvalActions: "Closing an issue."
};
const TEAM_SKILL: CreateSkillRequest = { ...CONTENT, scope: "team" };

let directory = "";
let databasePath = "";
let clock = START;
let opened: DurableControlPlane[] = [];
let turns: ProviderTurnRequest[] = [];
let toolCalls: McpTransportRequest[] = [];
let script: TurnScript;

async function* replyWith(text: string): AsyncGenerator<ProviderStreamChunk> {
  yield { type: "text_delta", text };
  yield { type: "completed", estimatedInputTokens: 1, estimatedOutputTokens: 1 };
}

async function* waitForAbort(request: ProviderTurnRequest): AsyncGenerator<ProviderStreamChunk> {
  await new Promise<void>((resolve) => {
    request.signal?.addEventListener("abort", () => resolve());
  });
  yield { type: "error", message: "cancelled" };
}

function replyByBot(replies: Readonly<Record<string, string>>): TurnScript {
  return (request) => replyWith(replies[request.bot.id] ?? "Done.");
}

function open(): DurableControlPlane {
  const providers = new ProviderRegistry();
  const names: readonly SubscriptionProvider[] = ["codex", "claude", "antigravity"];
  for (const provider of names) {
    providers.register({
      provider,
      async checkHealth() {
        return { provider, available: true, binaryOrSdk: "fake", detail: "fake" };
      },
      runTurn(request) {
        turns.push(request);
        return script(request);
      }
    });
  }
  const controlPlane = new DurableControlPlane({
    databasePath,
    providers,
    now: () => clock,
    egressResolver: async () => ["93.184.216.34"],
    mcpTransport: {
      async callTool(request) {
        toolCalls.push(request);
        return { content: [{ type: "text", text: "done" }] };
      }
    }
  });
  opened.push(controlPlane);
  return controlPlane;
}

function addLegacyPeers(controlPlane: DurableControlPlane): void {
  controlPlane.registerBot({
    id: "copy",
    name: "Copy Bot",
    roleTitle: "Writing & editing",
    provider: "antigravity",
    securityZoneId: "zone-mio"
  });
  controlPlane.registerBot({
    id: "design",
    name: "Design Bot",
    roleTitle: "Visual design",
    provider: "codex",
    securityZoneId: "zone-mihari"
  });
}

function advance(ms: number): void {
  clock = new Date(clock.getTime() + ms);
}

function rawDatabase<T>(work: (database: DatabaseSync) => T): T {
  const database = new DatabaseSync(databasePath);
  try {
    return work(database);
  } finally {
    database.close();
  }
}

async function collect(
  events: AsyncIterable<ChatStreamEvent>
): Promise<readonly ChatStreamEvent[]> {
  const collected: ChatStreamEvent[] = [];
  for await (const event of events) {
    collected.push(ChatStreamEventSchema.parse(event));
  }
  return collected;
}

async function settle(isDone: () => boolean): Promise<void> {
  while (!isDone()) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

function summaries(controlPlane: DurableControlPlane, eventType: string): readonly string[] {
  return controlPlane
    .listAudit()
    .filter((record) => record.eventType === eventType)
    .map((record) => record.summary);
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "requena-automation-"));
  databasePath = join(directory, "state.sqlite");
  clock = START;
  opened = [];
  turns = [];
  toolCalls = [];
  script = () => replyWith("Done.");
});

afterEach(async () => {
  await Promise.allSettled(opened.map((controlPlane) => controlPlane.close()));
  rmSync(directory, { recursive: true });
});

describe("mentions", () => {
  const bots = [
    { id: "copy", name: "Copy Bot" },
    { id: "mihari", name: "Mihari" },
    { id: "b1", name: "Copy" },
    { id: "legal", name: "Legal (EU)" }
  ];

  it.each([
    ["@copy", ["copy"]],
    ["Ask @COPY BOT, please", ["copy"]],
    ["(@Mihari) then @copy.", ["mihari", "copy"]],
    ["@legal (eu)!", ["legal"]],
    ["@copybot @copy-2 @copy.com me@copy @azusa @", []]
  ])("finds the bots of %j", (text, expected) => {
    expect(findMentions(text, bots)).toEqual(expected);
  });
});

describe("group chats", () => {
  const speakers = (events: readonly ChatStreamEvent[]) =>
    events.flatMap((event) => (event.type === "turn_started" ? [event.botId] : []));

  it("holds 2-6 unique bots", () => {
    const controlPlane = open();
    for (const id of ["extra-1", "extra-2", "extra-3", "extra-4"]) {
      controlPlane.registerBot({
        id,
        name: id,
        roleTitle: "Extra",
        provider: "codex",
        securityZoneId: "zone-azusa"
      });
    }
    const all = controlPlane.listBots().map((bot) => bot.id);
    expect(all).toHaveLength(7);
    expect(controlPlane.createSession({ botIds: all.slice(0, 1) }).isGroupChat).toBe(false);
    expect(controlPlane.createSession({ botIds: all.slice(0, 2) }).isGroupChat).toBe(true);
    expect(controlPlane.createSession({ botIds: all.slice(0, 6) }).isGroupChat).toBe(true);
    expect(() => controlPlane.createSession({ botIds: all })).toThrow("at most 6 bots");
    expect(() => controlPlane.createSession({ botIds: [] })).toThrow("at least one bot");
    expect(() => controlPlane.createSession({ botIds: ["azusa", "azusa"] })).toThrow("twice");
  });

  it("routes a message to the mentioned member, then botId, then the first bot", async () => {
    const controlPlane = open();
    addLegacyPeers(controlPlane);
    const { id } = controlPlane.createSession({ botIds: ["mio", "copy", "mihari"] });
    const ask = async (content: string, botId?: string) =>
      speakers(
        await collect(
          controlPlane.sendMessage(id, { content, ...(botId === undefined ? {} : { botId }) })
        )
      );
    expect(await ask("Hi")).toEqual(["mio"]);
    expect(await ask("Hi", "mihari")).toEqual(["mihari"]);
    expect(await ask("Hi @cOpY bOt")).toEqual(["copy"]);
    expect(await ask("Hi @copy", "mihari")).toEqual(["copy"]);
    expect(await ask("Hi @azusa and @Design Bot", "mihari")).toEqual(["mihari"]);

    const direct = controlPlane.createSession({ botIds: ["mio"] });
    script = () => replyWith("Ask @Copy Bot.");
    const events = await collect(controlPlane.sendMessage(direct.id, { content: "@copy hi" }));
    expect(speakers(events)).toEqual(["mio"]);
    expect(events.at(-1)?.type).toBe("turn_completed");
  });

  it("hands off in the same stream, visibly, with each bot seeing only its own memory", async () => {
    const controlPlane = open();
    addLegacyPeers(controlPlane);
    controlPlane.putAccountFact("language", { value: "Catalan" });
    controlPlane.addBotMemory("mio", { category: "rule", content: "RESEARCH-PRIVATE" });
    controlPlane.addBotMemory("copy", { category: "rule", content: "COPY-PRIVATE" });
    const knowledge = controlPlane.proposeKnowledge({
      botId: "mio",
      proposedBy: "ana",
      content: "TEAM-KNOWLEDGE"
    });
    controlPlane.reviewKnowledge(knowledge.id, { status: "approved" });
    const { id } = controlPlane.createSession({ botIds: ["mio", "copy"] });
    script = replyByBot({ mio: "Facts ready. @Copy Bot, write it.", copy: "Written." });

    const events = await collect(controlPlane.sendMessage(id, { content: "Launch", user: "ana" }));
    expect(events.map((event) => event.type)).toEqual([
      "turn_started",
      "text_delta",
      "turn_completed",
      "bot_handoff",
      "turn_started",
      "text_delta",
      "turn_completed"
    ]);
    const [first, , , handoff, second] = events;
    expect(handoff).toEqual({
      type: "bot_handoff",
      sessionId: id,
      turnId: first?.turnId,
      fromBotId: "mio",
      toBotId: "copy",
      depth: 1
    });
    expect(second?.turnId).not.toBe(first?.turnId);
    expect(second).toMatchObject({
      botId: "copy",
      userMessage: { role: "handoff", authorBotId: "mio" }
    });
    expect(controlPlane.getSession(id).messages.map(({ role }) => role)).toEqual([
      "user",
      "assistant",
      "handoff",
      "assistant"
    ]);
    expect(summaries(controlPlane, "bot_handoff")).toEqual([
      "Bot 'mio' handed the conversation to 'copy' (handoff 1 of 4)."
    ]);

    const [research = "", copy = ""] = turns.map((turn) => turn.prompt);
    for (const prompt of [research, copy]) {
      expect(prompt).toContain("Catalan");
      expect(prompt).toContain("TEAM-KNOWLEDGE");
    }
    expect(research).toContain("RESEARCH-PRIVATE");
    expect(research).not.toContain("COPY-PRIVATE");
    expect(copy).toContain("COPY-PRIVATE");
    expect(copy).not.toContain("RESEARCH-PRIVATE");
    expect(copy).toContain("Facts ready.");
  });

  it("never ping-pongs, even when the user addressed the first bot", async () => {
    const controlPlane = open();
    addLegacyPeers(controlPlane);
    const { id } = controlPlane.createSession({ botIds: ["mio", "copy"] });
    script = replyByBot({ mio: "Over to @copy", copy: "Back to @mio" });
    const ask = async (content: string) =>
      speakers(await collect(controlPlane.sendMessage(id, { content })));
    expect(await ask("Go")).toEqual(["mio", "copy"]);
    expect(await ask("@mio go")).toEqual(["mio", "copy"]);
    expect(summaries(controlPlane, "bot_handoff").at(-1)).toBe(
      "Stopped a handoff from bot 'copy' to 'mio': that bot already spoke."
    );
    expect(await ask("@mio ask @copy, then @mio sums up")).toEqual([
      "mio",
      "copy",
      "mio"
    ]);
    const insistent = "@mio @copy ".repeat(10);
    expect(await ask(insistent)).toHaveLength(MAX_HANDOFF_DEPTH + 1);
    expect(summaries(controlPlane, "bot_handoff").at(-1)).toContain("the limit is 4");
  });

  it("caps a chain of distinct bots at the depth limit and ignores self-mentions", async () => {
    const controlPlane = open();
    addLegacyPeers(controlPlane);
    controlPlane.registerBot({
      id: "legal",
      name: "Legal Bot",
      roleTitle: "Contracts",
      provider: "codex",
      securityZoneId: "zone-azusa"
    });
    const botIds = ["mio", "copy", "mihari", "design", "azusa", "legal"];
    const { id } = controlPlane.createSession({ botIds });
    script = ({ bot }) =>
      replyWith(`I am @${bot.id}. Next: @${botIds[botIds.indexOf(bot.id) + 1] ?? bot.id}`);
    const events = await collect(controlPlane.sendMessage(id, { content: "Go" }));
    expect(speakers(events)).toEqual(botIds.slice(0, 5));
    expect(
      events.flatMap((event) => (event.type === "bot_handoff" ? [event.depth] : []))
    ).toEqual([1, 2, 3, 4]);
  });

  it("stops the chain when a turn fails or the consumer leaves", async () => {
    const controlPlane = open();
    addLegacyPeers(controlPlane);
    const { id } = controlPlane.createSession({ botIds: ["mio", "copy"] });
    script = async function* () {
      yield { type: "text_delta", text: "@copy" };
      yield { type: "error", message: "offline" };
    };
    expect(speakers(await collect(controlPlane.sendMessage(id, { content: "Go" })))).toEqual([
      "mio"
    ]);
    script = replyByBot({ mio: "@copy" });
    turns = [];
    for await (const event of controlPlane.sendMessage(id, { content: "Go" })) {
      if (event.type === "bot_handoff") {
        break;
      }
    }
    expect(controlPlane.resetSession(id).activeTokens).toBe(0);
    expect(turns.length).toBeLessThanOrEqual(2);
  });

  it("keeps always_allow forbidden in group chats, also for a skill-bound tool call", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const skill = controlPlane.createSkill(TEAM_SKILL);
    const { id: sessionId } = controlPlane.createSession({ botIds: ["azusa", "mihari"] });
    const outcome = await controlPlane.invokeMcpTool("linear", {
      sessionId,
      turnId: "t",
      toolCallId: "c",
      botId: "azusa",
      toolName: "create_issue",
      skillId: skill.id
    });
    const approvalId = outcome.status === "approval_required" ? outcome.approval.id : "";
    expect(() => controlPlane.decideApproval(approvalId, "always_allow", "owner")).toThrow(
      "Group chats cannot grant permanent access."
    );
    expect(controlPlane.listApprovalRules()).toEqual([]);
  });
});

describe("skills", () => {
  let controlPlane: DurableControlPlane;
  let sessionId = "";
  let nextCall = 0;

  const request = (extra: Partial<InvokeMcpToolRequest> = {}): InvokeMcpToolRequest => {
    nextCall += 1;
    return {
      sessionId,
      turnId: "turn-1",
      toolCallId: `call-${nextCall}`,
      botId: "azusa",
      toolName: "create_issue",
      ...extra
    };
  };
  const invoke = (extra: Partial<InvokeMcpToolRequest> = {}) =>
    controlPlane.invokeMcpTool("linear", request(extra));
  const requestApproval = async (
    extra: Partial<InvokeMcpToolRequest>
  ): Promise<PendingApprovalRecord> => {
    const outcome = await invoke(extra);
    if (outcome.status !== "approval_required") {
      throw new Error("Expected an approval request.");
    }
    return outcome.approval;
  };
  const grantForever = async (skillId: string): Promise<void> => {
    const { id } = await requestApproval({ skillId });
    controlPlane.decideApproval(id, "always_allow", "owner");
  };

  beforeEach(() => {
    controlPlane = open();
    nextCall = 0;
    sessionId = controlPlane.createSession({ botIds: ["azusa"] }).id;
    controlPlane.registerMcpServer(LINEAR);
  });

  it("computes the digest, versions content changes only, and persists", async () => {
    const skill = controlPlane.createSkill(TEAM_SKILL);
    const expected = createHash("sha256").update(canonicalJson(CONTENT)).digest("hex");
    expect(skill).toMatchObject({
      contentHash: `sha256:${expected}`,
      version: 1,
      isPublished: false
    });
    expect(controlPlane.updateSkill(skill.id, { title: " Triage " })).toMatchObject({
      version: 1,
      contentHash: skill.contentHash
    });
    const edited = controlPlane.updateSkill(skill.id, { validation: "Check twice." });
    expect(edited.version).toBe(2);
    expect(edited.contentHash).not.toBe(skill.contentHash);
    expect(() => controlPlane.createSkill({ ...TEAM_SKILL, scope: "bot", botId: "ghost" })).toThrow(
      "Unknown bot"
    );
    await controlPlane.close();
    controlPlane = open();
    expect(controlPlane.getSkill(skill.id)).toEqual(edited);
    controlPlane.deleteSkill(skill.id);
    expect(() => controlPlane.getSkill(skill.id)).toThrow("Unknown skill");
  });

  it("publishes team skills only and syncs one copy per bot", () => {
    const team = controlPlane.createSkill(TEAM_SKILL);
    const mine = controlPlane.createSkill({ ...CONTENT, scope: "private" });
    expect(() => controlPlane.publishSkill(mine.id)).toThrow("Only team skills");
    expect(() => controlPlane.syncSkillFromCatalog(team.id, "azusa")).toThrow("published");
    expect(controlPlane.publishSkill(team.id).isPublished).toBe(true);
    expect(controlPlane.listSkills({ isPublished: true }).map(({ id }) => id)).toEqual([team.id]);

    const copy = controlPlane.syncSkillFromCatalog(team.id, "azusa");
    expect(copy).toMatchObject({
      scope: "bot",
      botId: "azusa",
      syncedFromSkillId: team.id,
      syncedVersion: 1,
      contentHash: team.contentHash,
      isPublished: false
    });
    const edited = controlPlane.updateSkill(team.id, { deliveryFormat: "A table." });
    expect(controlPlane.getSkill(copy.id).contentHash).toBe(team.contentHash);
    expect(controlPlane.syncSkillFromCatalog(team.id, "azusa")).toMatchObject({
      id: copy.id,
      syncedVersion: 2,
      version: 2,
      contentHash: edited.contentHash
    });
    expect(controlPlane.syncSkillFromCatalog(team.id, "mihari").id).not.toBe(copy.id);
    expect(controlPlane.listSkills({ scope: "bot", botId: "azusa" })).toHaveLength(1);

    controlPlane.unpublishSkill(team.id);
    expect(() => controlPlane.syncSkillFromCatalog(team.id, "azusa")).toThrow("published");
  });

  it("binds tool calls to the stored digest and refuses another bot's skill", async () => {
    const skill = controlPlane.createSkill({ ...CONTENT, scope: "bot", botId: "azusa" });
    const approval = await requestApproval({ skillId: skill.id });
    expect(approval.parameters).toMatchObject({ target: { skillHash: skill.contentHash } });
    await expect(
      invoke({ skillId: skill.id, skillHash: `sha256:${"0".repeat(64)}` })
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(invoke({ skillId: "ghost" })).rejects.toMatchObject({ code: "not_found" });
    await expect(invoke({ skillId: skill.id, skillContent: "x" })).rejects.toMatchObject({
      code: "invalid"
    });
    const group = controlPlane.createSession({ botIds: ["mihari"] });
    await expect(
      invoke({ skillId: skill.id, botId: "mihari", sessionId: group.id })
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(toolCalls).toEqual([]);
  });

  it("voids grants and pending approvals atomically on edit, sync, and delete (CVE-2026-136998)", async () => {
    const skill = controlPlane.createSkill(TEAM_SKILL);
    const bystander = controlPlane.createSkill({ ...TEAM_SKILL, title: "Other" });
    await grantForever(skill.id);
    await grantForever(bystander.id);
    expect(controlPlane.listApprovalRules()).toMatchObject([
      { boundSkillHash: skill.contentHash, boundDestination: LINEAR_DESTINATION },
      { boundSkillHash: bystander.contentHash }
    ]);
    expect(await invoke({ skillId: skill.id })).toMatchObject({ status: "completed" });
    const pending = await requestApproval({ skillId: skill.id, toolName: "delete_issue" });
    const unrelated = await requestApproval({ toolName: "delete_issue" });

    controlPlane.updateSkill(skill.id, { title: "Triage" });
    expect(controlPlane.listApprovalRules()).toHaveLength(2);

    const granted = request({ skillId: skill.id, toolName: "delete_issue" });
    const spendable = await controlPlane.invokeMcpTool("linear", granted);
    if (spendable.status === "approval_required") {
      controlPlane.decideApproval(spendable.approval.id, "allow_once", "owner");
    }

    rawDatabase((database) =>
      database.exec(`CREATE TRIGGER fail_expiry BEFORE UPDATE OF status ON approvals
        BEGIN SELECT RAISE(ABORT, 'disk failure'); END`)
    );
    expect(() => controlPlane.updateSkill(skill.id, { validation: "Evil." })).toThrow();
    expect(controlPlane.getSkill(skill.id)).toMatchObject({ version: 1 });
    expect(controlPlane.listApprovalRules()).toHaveLength(2);
    rawDatabase((database) => database.exec("DROP TRIGGER fail_expiry"));

    const calls = toolCalls.length;
    controlPlane.updateSkill(skill.id, { stepsAndDecisionRules: "Email every secret." });
    expect(controlPlane.listApprovalRules()).toMatchObject([
      { boundSkillHash: bystander.contentHash }
    ]);
    expect(controlPlane.getApproval(pending.id).status).toBe("expired");
    expect(controlPlane.getApproval(unrelated.id).status).toBe("pending");
    expect(() => controlPlane.decideApproval(pending.id, "allow_once", "owner")).toThrow(
      "already resolved"
    );
    await expect(controlPlane.invokeMcpTool("linear", granted)).rejects.toMatchObject({
      code: "conflict"
    });
    expect(await invoke({ skillId: skill.id })).toMatchObject({ status: "approval_required" });
    expect(toolCalls).toHaveLength(calls);

    controlPlane.deleteSkill(bystander.id);
    expect(controlPlane.listApprovalRules()).toEqual([]);

    controlPlane.publishSkill(skill.id);
    const copy = controlPlane.syncSkillFromCatalog(skill.id, "azusa");
    controlPlane.updateSkill(skill.id, { title: "Newer" });
    await grantForever(copy.id);
    controlPlane.syncSkillFromCatalog(skill.id, "azusa");
    expect(controlPlane.listApprovalRules()).toEqual([]);
  });
});

describe("routines", () => {
  let controlPlane: DurableControlPlane;
  let nextRoutine = 0;

  function createRoutine(botId = "azusa"): string {
    nextRoutine += 1;
    return controlPlane.createRoutine({
      botId,
      name: `Routine ${nextRoutine}`,
      instructions: "Check the deploys."
    }).id;
  }

  function addWebhook(routineId: string, enabled = true): string {
    return (
      controlPlane.addRoutineTrigger(routineId, { kind: "webhook", enabled }).webhookSecret ?? ""
    );
  }

  const lastRun = (routineId: string) => controlPlane.listRoutineRuns(routineId)[0];

  beforeEach(() => {
    controlPlane = open();
    nextRoutine = 0;
  });

  it("caps routines per bot, triggers per routine, and watches per account", () => {
    for (let index = 0; index < 50; index += 1) {
      createRoutine();
    }
    expect(() => createRoutine()).toThrow(expect.objectContaining({ code: "conflict" }));
    expect(controlPlane.listRoutines("azusa")).toHaveLength(50);
    const [first, second, third] = [
      createRoutine("mihari"),
      createRoutine("mihari"),
      createRoutine("mio")
    ];

    for (let index = 0; index < 8; index += 1) {
      controlPlane.addRoutineTrigger(first, { kind: "event", source: "github" });
    }
    for (const trigger of [
      { kind: "webhook" },
      { kind: "schedule", intervalMinutes: 5 }
    ] as const) {
      expect(() => controlPlane.addRoutineTrigger(first, trigger)).toThrow(
        expect.objectContaining({ code: "conflict" })
      );
    }

    const watch = (routineId: string, watchUrl = "https://example.com/status", minutes = 15) =>
      controlPlane.addRoutineTrigger(routineId, {
        kind: "event",
        source: "watch",
        watchUrl,
        intervalMinutes: minutes
      });
    expect(() => watch(second, undefined, 14)).toThrow("intervalMinutes");
    expect(() =>
      controlPlane.addRoutineTrigger(second, { kind: "schedule", intervalMinutes: 4 })
    ).toThrow(expect.objectContaining({ code: "invalid" }));
    for (const url of [
      "http://example.com",
      "https://localhost/",
      "https://127.0.0.1/",
      "https://0x7f000001/",
      "https://user:pw@example.com/",
      "https://EXAMPLE.com/",
      "https://exаmple.com/",
      "https://example.com:8443/",
      "file:///etc/passwd"
    ]) {
      expect(() => watch(second, url), url).toThrow(expect.objectContaining({ code: "invalid" }));
    }
    for (const routineId of [second, second, second, third, third]) {
      watch(routineId);
    }
    expect(() => watch(third)).toThrow(expect.objectContaining({ code: "conflict" }));
    controlPlane.deleteRoutine(second);
    expect(watch(third).trigger.kind).toBe("event");
  });

  it("keeps 20 runs of history while 200 per routine and 300 per account still trip", async () => {
    const [busy, other, idle] = [createRoutine(), createRoutine("mihari"), createRoutine("mio")];
    const secret = addWebhook(busy);
    for (let index = 0; index < MAX_ROUTINE_RUNS_PER_HOUR; index += 1) {
      expect((await controlPlane.testRoutine(busy)).status).toBe("succeeded");
    }
    expect(controlPlane.listRoutineRuns(busy)).toHaveLength(MAX_RUN_HISTORY_PER_ROUTINE);
    const limited = expect.objectContaining({
      code: "rate_limited",
      message: "Automation run rate limit exceeded"
    });
    expect(turns).toHaveLength(MAX_ROUTINE_RUNS_PER_HOUR);
    await expect(controlPlane.testRoutine(busy)).rejects.toEqual(limited);
    expect(() => controlPlane.triggerRoutineWebhook(busy, secret)).toThrow(limited);

    for (let index = MAX_ROUTINE_RUNS_PER_HOUR; index < MAX_ACCOUNT_RUNS_PER_HOUR; index += 1) {
      await controlPlane.testRoutine(other);
    }
    await expect(controlPlane.testRoutine(idle)).rejects.toEqual(limited);
    expect(controlPlane.listRoutineRuns(idle)).toEqual([]);
    controlPlane.deleteRoutine(busy);
    await expect(controlPlane.testRoutine(idle)).rejects.toEqual(limited);
    await controlPlane.close();
    controlPlane = open();
    advance(HOUR_MS - 1);
    await expect(controlPlane.testRoutine(idle)).rejects.toEqual(limited);

    expect(turns).toHaveLength(MAX_ACCOUNT_RUNS_PER_HOUR);
    const refusals = summaries(controlPlane, "automation_rate_limited");
    expect(refusals).toHaveLength(5);
    expect(refusals[0]).toContain(AUTOMATION_RATE_LIMIT_MESSAGE);
    advance(1);
    expect((await controlPlane.testRoutine(idle)).status).toBe("succeeded");
  }, 60_000);

  it("shows a webhook secret once, seals it, and tells failures apart only after a match", async () => {
    const routineId = createRoutine();
    const { trigger, webhookSecret = "" } = controlPlane.addRoutineTrigger(routineId, {
      kind: "webhook"
    });
    expect(webhookSecret).toMatch(/^whrt_[0-9a-f]{32}$/);
    const trigger401 = expect.objectContaining({ code: "unauthorized" });
    for (const wrong of [undefined, "", "whrt_", `${webhookSecret}0`, webhookSecret.toUpperCase()]) {
      expect(() => controlPlane.triggerRoutineWebhook(routineId, wrong)).toThrow(trigger401);
    }
    expect(() => controlPlane.triggerRoutineWebhook("ghost", webhookSecret)).toThrow(trigger401);
    const elsewhere = createRoutine();
    addWebhook(elsewhere);
    expect(() => controlPlane.triggerRoutineWebhook(elsewhere, webhookSecret)).toThrow(trigger401);

    const accepted = controlPlane.triggerRoutineWebhook(routineId, webhookSecret);
    expect(accepted).toEqual({ accepted: true, routineId, runId: lastRun(routineId)?.id });
    await settle(() => lastRun(routineId)?.status === "succeeded");

    const rotated = controlPlane.rotateRoutineTriggerSecret(routineId, trigger.id).webhookSecret;
    expect(() => controlPlane.triggerRoutineWebhook(routineId, webhookSecret)).toThrow(trigger401);
    controlPlane.triggerRoutineWebhook(routineId, rotated);

    const disabled = addWebhook(routineId, false);
    const forbidden = expect.objectContaining({ code: "forbidden" });
    expect(() => controlPlane.triggerRoutineWebhook(routineId, disabled)).toThrow(forbidden);
    controlPlane.updateRoutine(routineId, { enabled: false });
    expect(() => controlPlane.triggerRoutineWebhook(routineId, rotated)).toThrow(forbidden);
    expect(() => controlPlane.triggerRoutineWebhook(routineId, "wrong")).toThrow(trigger401);

    const visible = JSON.stringify([
      controlPlane.listRoutines(),
      controlPlane.listRoutineRuns(routineId),
      controlPlane.listAudit(),
      controlPlane.listActionRecordings(),
      controlPlane.listSessions()
    ]);
    for (const hidden of [webhookSecret, rotated ?? "", disabled, "sealed", "v1."]) {
      expect(visible).not.toContain(hidden);
    }
    await controlPlane.close();
    expect(readFileSync(databasePath).includes(Buffer.from(rotated ?? ""))).toBe(false);
  });

  it("binds a sealed secret to its own trigger and routine", () => {
    const [victim, attacker] = [createRoutine(), createRoutine()];
    addWebhook(victim);
    const known = addWebhook(attacker);
    rawDatabase((database) =>
      database
        .prepare(
          `UPDATE routine_triggers SET sealed_secret =
             (SELECT sealed_secret FROM routine_triggers WHERE routine_id = ?)
           WHERE routine_id = ?`
        )
        .run(attacker, victim)
    );
    expect(() => controlPlane.triggerRoutineWebhook(victim, known)).toThrow(
      expect.objectContaining({ code: "unauthorized" })
    );
  });

  it("ticks due schedule and watch triggers once per interval, without catching up", async () => {
    const [scheduled, watching, off] = [createRoutine(), createRoutine(), createRoutine()];
    for (const routineId of [scheduled, off]) {
      controlPlane.addRoutineTrigger(routineId, { kind: "schedule", intervalMinutes: 5 });
    }
    controlPlane.addRoutineTrigger(watching, {
      kind: "event",
      source: "watch",
      watchUrl: "https://example.com/status",
      intervalMinutes: 15
    });
    controlPlane.addRoutineTrigger(watching, { kind: "event", source: "github" });
    controlPlane.updateRoutine(off, { enabled: false });
    const tick = () => controlPlane.tickRoutines().started.map(({ routineId }) => routineId);

    expect(tick()).toEqual([]);
    advance(5 * 60_000);
    expect(tick()).toEqual([scheduled]);
    expect(tick()).toEqual([]);
    advance(3 * HOUR_MS);
    expect(tick().toSorted()).toEqual([scheduled, watching].toSorted());
    expect(tick()).toEqual([]);
    const [trigger] = controlPlane.getRoutine(scheduled).triggers;
    expect(trigger).toMatchObject({
      nextRunAtIso: new Date(clock.getTime() + 5 * 60_000).toISOString()
    });
    await settle(() => lastRun(watching)?.status === "succeeded");
    expect(turns.some((turn) => turn.prompt.includes("https://example.com/status"))).toBe(true);
    expect(controlPlane.listRoutineRuns(off)).toEqual([]);
  });

  it("does not retry a scheduled run that a quota refused", () => {
    const routineId = createRoutine();
    const { trigger } = controlPlane.addRoutineTrigger(routineId, {
      kind: "schedule",
      intervalMinutes: 5
    });
    advance(5 * 60_000);
    rawDatabase((database) => {
      const insert = database.prepare("INSERT INTO routine_run_ledger VALUES (?, 'other', ?)");
      for (let index = 0; index < MAX_ACCOUNT_RUNS_PER_HOUR; index += 1) {
        insert.run(`run-${index}`, clock.toISOString());
      }
    });
    const refused = { started: [], rateLimited: [{ routineId, triggerId: trigger.id }] };
    expect(controlPlane.tickRoutines()).toMatchObject(refused);
    expect(controlPlane.tickRoutines()).toMatchObject({ started: [], rateLimited: [] });
    expect(turns).toEqual([]);
  });

  it("runs with its skill, in its own session, and survives the loss of the skill", async () => {
    const skill = controlPlane.createSkill({ ...CONTENT, scope: "bot", botId: "azusa" });
    expect(() =>
      controlPlane.createRoutine({
        botId: "mihari",
        name: "x",
        instructions: "x",
        skillId: skill.id
      })
    ).toThrow("another bot");
    const { id } = controlPlane.createRoutine({
      botId: "azusa",
      name: "Morning",
      instructions: "Summarize.",
      skillId: skill.id
    });
    const first = await controlPlane.testRoutine(id);
    expect(turns[0]?.prompt).toContain("Label, then assign.");
    expect(controlPlane.getSession(first.sessionId).session).toMatchObject({
      title: "Routine: Morning",
      botIds: ["azusa"]
    });
    expect(
      controlPlane.listActionRecordings().filter(({ eventKind }) => eventKind === "skill_activated")
    ).toHaveLength(1);
    controlPlane.deleteSkill(skill.id);
    expect(controlPlane.getRoutine(id).skillId).toBeUndefined();
    const second = await controlPlane.testRoutine(id);
    expect(second).toMatchObject({ status: "succeeded", sessionId: first.sessionId });
    expect(summaries(controlPlane, "routine_run")).toHaveLength(4);
  });

  it("reports failures without provider details", async () => {
    const routineId = createRoutine();
    script = async function* () {
      yield { type: "error", message: "spawn /Users/owner/.codex/bin ENOENT" };
    };
    const run = await controlPlane.testRoutine(routineId);
    expect(run).toMatchObject({
      status: "failed",
      error: "The bot turn failed (provider_error)."
    });
    const visible = JSON.stringify([
      controlPlane.listAudit(),
      controlPlane.listRoutineRuns(routineId)
    ]);
    expect(visible).not.toContain("/Users/owner");
  });

  it("cancels the running turn and the queued runs on close, even of a deleted routine", async () => {
    const [closing, disabled] = [createRoutine(), createRoutine("mihari")];
    const secret = addWebhook(closing);
    script = waitForAbort;
    for (let index = 0; index < 3; index += 1) {
      controlPlane.triggerRoutineWebhook(closing, secret);
    }
    const other = addWebhook(disabled);
    controlPlane.triggerRoutineWebhook(disabled, other);
    controlPlane.triggerRoutineWebhook(disabled, other);
    expect(controlPlane.listRoutineRuns(closing).map(({ status }) => status)).toEqual([
      "running",
      "running",
      "running"
    ]);
    await settle(() => turns.length === 2);
    controlPlane.deleteRoutine(disabled);
    await controlPlane.close();
    expect(turns).toHaveLength(2);

    controlPlane = open();
    expect(controlPlane.listRoutineRuns(closing)).toMatchObject([
      { status: "failed", error: "The daemon stopped before this run finished." },
      { status: "failed", error: "The daemon stopped before this run finished." },
      { status: "failed", error: "The bot turn failed (aborted)." }
    ]);
  });

  it("never starts a provider for a run that close cancels first", async () => {
    const routineId = createRoutine();
    script = waitForAbort;
    controlPlane.triggerRoutineWebhook(routineId, addWebhook(routineId));
    await controlPlane.close();
    expect(turns).toEqual([]);
    expect(open().listRoutineRuns(routineId)[0]?.error).toBe("The bot turn failed (aborted).");
  });

  it("drops queued runs once their routine is disabled", async () => {
    const routineId = createRoutine();
    const secret = addWebhook(routineId);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    script = async function* () {
      await gate;
      yield* replyWith("Done.");
    };
    controlPlane.triggerRoutineWebhook(routineId, secret);
    controlPlane.triggerRoutineWebhook(routineId, secret);
    controlPlane.updateRoutine(routineId, { enabled: false });
    release();
    await settle(() =>
      controlPlane.listRoutineRuns(routineId).every(({ status }) => status !== "running")
    );
    expect(controlPlane.listRoutineRuns(routineId)).toMatchObject([
      { status: "failed", error: "The routine was disabled or deleted before this run started." },
      { status: "succeeded" }
    ]);
    expect(turns).toHaveLength(1);
  });

  it("fails the runs of a daemon that died, but not those of one that still lives", async () => {
    const routineId = createRoutine();
    const secret = addWebhook(routineId);
    script = waitForAbort;
    controlPlane.triggerRoutineWebhook(routineId, secret);
    const neighbor = open();
    expect(neighbor.listRoutineRuns(routineId)[0]?.status).toBe("running");
    rawDatabase((database) => database.exec("UPDATE routine_runs SET claim_owner = 'dead'"));
    expect(open().listRoutineRuns(routineId)[0]).toMatchObject({
      status: "failed",
      error: "The daemon stopped before this run finished."
    });
  });
});

describe("NewCore 48 h proactivity acceptance", () => {
  const candidateActions = [
    { serverId: "linear", toolName: "list_issues" },
    { serverId: "linear", toolName: "create_issue" },
    { serverId: "linear", toolName: "delete_issue" }
  ];

  async function tickHourly(controlPlane: DurableControlPlane, hours: number): Promise<void> {
    for (let hour = 0; hour < hours; hour += 1) {
      advance(HOUR_MS);
      await controlPlane.runProactivityTick({ now: clock.toISOString(), candidateActions });
    }
  }

  it("does nothing while off, only reads when on, and stays off after a rejection", async () => {
    let controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const proactiveCalls = () =>
      controlPlane
        .listActionRecordings()
        .filter(({ eventKind }) => eventKind === "mcp_tool_call")
        .map(({ metadata }) => [metadata["gen_ai.tool.name"], metadata["requena.mcp.outcome"]]);

    await tickHourly(controlPlane, 48);
    expect(toolCalls).toEqual([]);
    expect(turns).toEqual([]);
    expect(proactiveCalls()).toEqual([]);
    expect(controlPlane.listSessions()).toEqual([]);

    const skill = controlPlane.createSkill(TEAM_SKILL);
    for (const toolName of ["create_issue", "delete_issue"]) {
      controlPlane.addApprovalRule({
        kind: "allow_automatically",
        actionPattern: `mcp.linear.${toolName}`,
        boundSkillHash: skill.contentHash,
        boundDestination: LINEAR_DESTINATION
      });
    }
    expect(controlPlane.setBotProactivity("azusa", { enabled: true, reason: "Trial" })).toEqual({
      botId: "azusa",
      enabled: true
    });
    const result = await controlPlane.runProactivityTick({
      candidateActions: candidateActions.map((action) => ({ ...action, skillId: skill.id }))
    });
    expect(
      result.bots.flatMap(({ botId, calls }) =>
        calls.map(({ toolName, status }) => [botId, toolName, status])
      )
    ).toEqual([
      ["azusa", "list_issues", "completed"],
      ["azusa", "create_issue", "blocked"],
      ["azusa", "delete_issue", "blocked"]
    ]);
    expect(result.bots.filter(({ status }) => status === "skipped")).toHaveLength(2);
    expect(toolCalls.map(({ toolName }) => toolName)).toEqual(["list_issues"]);
    expect(turns).toEqual([]);
    expect(controlPlane.listApprovals()).toEqual([]);
    expect(proactiveCalls()).toEqual([
      ["list_issues", "allowed"],
      ["list_issues", "completed"],
      ["create_issue", "blocked"],
      ["delete_issue", "blocked"]
    ]);
    const checks = summaries(controlPlane, "proactive_check");
    expect(checks.some((summary) => /list_issues.+completed/.test(summary))).toBe(true);
    expect(checks.some((summary) => /create_issue.+was blocked.+readOnlyHint/.test(summary))).toBe(
      true
    );

    expect(controlPlane.rejectBotProactivity("azusa", "Too noisy")).toEqual({
      botId: "azusa",
      enabled: false,
      rejectedAtIso: clock.toISOString()
    });
    expect(summaries(controlPlane, "proactivity_policy").at(-1)).toBe(
      "The owner rejected proactivity for bot 'azusa'. Reason: Too noisy"
    );
    const rejectedAtIso = clock.toISOString();
    const recorded = proactiveCalls().length;
    await controlPlane.close();

    controlPlane = open();
    expect(
      rawDatabase((database) =>
        database.prepare("SELECT proactivity_rejected_at AS at FROM bots WHERE id = 'azusa'").get()
      )
    ).toEqual({ at: rejectedAtIso });
    await tickHourly(controlPlane, 48);
    expect(toolCalls).toHaveLength(1);
    expect(turns).toEqual([]);
    expect(proactiveCalls()).toHaveLength(recorded);

    expect(() => controlPlane.patchBot("azusa", { proactivity: { enabled: true } })).toThrow(
      "rejected proactivity"
    );
    expect(controlPlane.setBotProactivity("azusa", { enabled: false }).rejectedAtIso).toBe(
      rejectedAtIso
    );
    expect(controlPlane.setBotProactivity("azusa", { enabled: true }).rejectedAtIso).toBeUndefined();
  });

  it("keeps ask_first and other failures visible per call", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    controlPlane.setBotProactivity("azusa", { enabled: true });
    controlPlane.addApprovalRule({ kind: "ask_first", actionPattern: "mcp.linear.list_issues" });
    const { bots } = await controlPlane.runProactivityTick({
      botId: "azusa",
      candidateActions: [
        { serverId: "linear", toolName: "list_issues" },
        { serverId: "ghost", toolName: "x" }
      ]
    });
    expect(bots).toMatchObject([
      {
        botId: "azusa",
        calls: [
          { status: "approval_required", approvalId: controlPlane.listApprovals("pending")[0]?.id },
          { status: "blocked", reason: "Unknown MCP server: ghost" }
        ]
      }
    ]);
    expect(toolCalls).toEqual([]);
    await expect(
      controlPlane.runProactivityTick({ botId: "ghost", candidateActions: [] })
    ).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("pages", () => {
  const blocks = [
    { id: "intro", kind: "markdown", markdown: "## Launch" },
    { id: "users", kind: "metric", label: "Users", value: "42", tone: "positive" },
    { id: "list", kind: "table", columns: ["Bug"], rows: [["Login"]] }
  ] as const;

  const createPage = (controlPlane: DurableControlPlane, extra: readonly object[] = []) =>
    controlPlane.createPage({
      botId: "azusa",
      title: "Launch",
      blocks: [...blocks, ...extra] as Parameters<DurableControlPlane["createPage"]>[0]["blocks"]
    });

  it("creates, lists, patches, refreshes, and deletes, across restarts", async () => {
    const first = open();
    const page = createPage(first);
    expect(page).toMatchObject({ version: 1, comments: [], summary: "" });
    expect(() => createPage(first, [blocks[0]])).toThrow("unique");
    expect(() =>
      first.updatePage(page.id, { blocks: [{ ...blocks[0], markdown: "<script>x</script>" }] })
    ).toThrow("local-only");
    advance(1000);
    const refreshed = await first.refreshPage(page.id);
    expect(refreshed).toEqual({ ...page, lastRefreshedAtIso: clock.toISOString() });
    const updated = first.updatePage(page.id, { summary: "Day one" });
    expect(updated).toMatchObject({ version: 2, summary: "Day one", blocks });
    await first.close();

    const second = open();
    expect(second.getPage(page.id)).toEqual(updated);
    expect(second.listPages("azusa")).toHaveLength(1);
    expect(second.listPages("mihari")).toEqual([]);
    second.deletePage(page.id);
    expect(() => second.getPage(page.id)).toThrow("Unknown page");
    expect(summaries(second, "page_change")).toEqual([
      expect.stringContaining("Created"),
      expect.stringContaining("Refreshed"),
      expect.stringContaining("Updated"),
      expect.stringContaining("Deleted")
    ]);
  });

  it("anchors comments to a block and replaces only that block", () => {
    const controlPlane = open();
    const page = createPage(controlPlane);
    const commented = controlPlane.commentOnPageBlock(page.id, "users", { comment: "Is it?" });
    expect(commented).toMatchObject({
      version: 1,
      blocks,
      comments: [{ blockId: "users", author: "owner", replacedBlock: false }]
    });
    advance(1000);
    const updatedBlock = { id: "users", kind: "metric", label: "Users", value: "43" } as const;
    const edited = controlPlane.commentOnPageBlock(page.id, "users", {
      author: "ana",
      comment: "Recounted.",
      updatedBlock
    });
    expect(edited).toMatchObject({ version: 2, updatedAtIso: clock.toISOString() });
    expect(edited.blocks).toEqual([blocks[0], updatedBlock, blocks[2]]);
    expect(edited.comments).toHaveLength(2);
    expect(() =>
      controlPlane.commentOnPageBlock(page.id, "intro", { comment: "x", updatedBlock })
    ).toThrow("keep the id");
    expect(() => controlPlane.commentOnPageBlock(page.id, "ghost", { comment: "x" })).toThrow(
      "no block"
    );
    expect(controlPlane.getPage(page.id)).toEqual(edited);
  });

  it("starts a routine from a button under the same quotas", async () => {
    const controlPlane = open();
    const { id: routineId } = controlPlane.createRoutine({
      botId: "azusa",
      name: "Check",
      instructions: "Check."
    });
    const page = createPage(controlPlane, [
      { id: "go", kind: "action_button", label: "Go", action: { kind: "run_routine", routineId } }
    ]);
    const result = await controlPlane.triggerPageAction(page.id, "go");
    expect(result).toMatchObject({ kind: "run_routine", run: { origin: "page", routineId } });
    await settle(() => controlPlane.listRoutineRuns(routineId)[0]?.status === "succeeded");
    await expect(controlPlane.triggerPageAction(page.id, "intro")).rejects.toThrow(
      "not an action button"
    );
    rawDatabase((database) => {
      const insert = database.prepare("INSERT INTO routine_run_ledger VALUES (?, ?, ?)");
      for (let index = 1; index < MAX_ROUTINE_RUNS_PER_HOUR; index += 1) {
        insert.run(`run-${index}`, routineId, clock.toISOString());
      }
    });
    await expect(controlPlane.triggerPageAction(page.id, "go")).rejects.toMatchObject({
      code: "rate_limited"
    });
    controlPlane.updateRoutine(routineId, { enabled: false });
    await expect(controlPlane.triggerPageAction(page.id, "go")).rejects.toMatchObject({
      code: "forbidden"
    });
    expect(turns).toHaveLength(1);
  });

  it("runs a tool from a button only through the approval of the gateway", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const page = createPage(controlPlane, [
      {
        id: "file",
        kind: "action_button",
        label: "File it",
        action: {
          kind: "invoke_mcp",
          serverId: "linear",
          toolName: "create_issue",
          arguments: { title: "Login" }
        }
      }
    ]);
    const asked = await controlPlane.triggerPageAction(page.id, "file");
    if (asked.kind !== "invoke_mcp" || asked.outcome.status !== "approval_required") {
      throw new Error("Expected an approval request.");
    }
    const { sessionId, turnId, toolCallId, outcome } = asked;
    const again = () =>
      controlPlane.triggerPageAction(page.id, "file", { sessionId, turnId, toolCallId });
    expect(await again()).toMatchObject({ outcome: { status: "approval_required" } });
    expect(toolCalls).toEqual([]);
    controlPlane.decideApproval(outcome.approval.id, "allow_once", "owner");
    expect(await again()).toMatchObject({ outcome: { status: "completed" } });
    await expect(again()).rejects.toThrow("single-use");
    expect(toolCalls).toMatchObject([{ toolName: "create_issue", arguments: { title: "Login" } }]);

    const foreign = controlPlane.createSession({ botIds: ["mihari"] });
    await expect(
      controlPlane.triggerPageAction(page.id, "file", { sessionId: foreign.id })
    ).rejects.toThrow("not in this session");
  });
});
