import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ProviderRegistry } from "@requena-bots/providers";
import {
  DaemonStreamEventSchema,
  MAX_ACCOUNT_RUNS_PER_HOUR,
  PageActionResultSchema,
  PageRecordSchema,
  ProactivityTickResultSchema,
  RoutineRecordSchema,
  RoutineRunRecordSchema,
  RoutineTriggerWithSecretSchema,
  SkillRecordSchema,
  WebhookAcceptedSchema,
  type ProviderStreamChunk,
  type ProviderTurnRequest,
  type SubscriptionProvider
} from "@requena-bots/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDaemonServer, type DaemonServer, type DaemonServerOptions } from "./index.js";

const TOKEN = "correct-horse-battery-staple";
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

const NEW_ROUTES: readonly (readonly [string, string])[] = [
  ["GET", "/api/skills"],
  ["POST", "/api/skills"],
  ["PATCH", "/api/skills/x"],
  ["DELETE", "/api/skills/x"],
  ["POST", "/api/skills/x/publish"],
  ["POST", "/api/skills/x/unpublish"],
  ["POST", "/api/skills/x/sync"],
  ["GET", "/api/routines"],
  ["POST", "/api/routines"],
  ["POST", "/api/routines/tick"],
  ["PATCH", "/api/routines/x"],
  ["DELETE", "/api/routines/x"],
  ["POST", "/api/routines/x/triggers"],
  ["DELETE", "/api/routines/x/triggers/y"],
  ["POST", "/api/routines/x/triggers/y/rotate-secret"],
  ["GET", "/api/routines/x/runs"],
  ["POST", "/api/routines/x/test"],
  ["POST", "/api/bots/ops/proactivity"],
  ["POST", "/api/bots/ops/proactivity/reject"],
  ["POST", "/api/proactivity/tick"],
  ["GET", "/api/pages"],
  ["POST", "/api/pages"],
  ["GET", "/api/pages/x"],
  ["PATCH", "/api/pages/x"],
  ["DELETE", "/api/pages/x"],
  ["POST", "/api/pages/x/refresh"],
  ["POST", "/api/pages/x/blocks/y/comment"],
  ["POST", "/api/pages/x/blocks/y/trigger"]
];

let directory = "";
let daemons: DaemonServer[] = [];
let toolCalls: string[] = [];
let script: (request: ProviderTurnRequest) => AsyncIterable<ProviderStreamChunk>;

async function* replyWith(text: string): AsyncGenerator<ProviderStreamChunk> {
  yield { type: "text_delta", text };
  yield { type: "completed", estimatedInputTokens: 1, estimatedOutputTokens: 1 };
}

async function start(options: Partial<DaemonServerOptions> = {}): Promise<string> {
  const providers = new ProviderRegistry();
  const names: readonly SubscriptionProvider[] = ["codex", "claude", "antigravity"];
  for (const provider of names) {
    providers.register({
      provider,
      async checkHealth() {
        return { provider, available: true, binaryOrSdk: "fake", detail: "fake" };
      },
      runTurn: (request) => script(request)
    });
  }
  const daemon = createDaemonServer({
    databasePath: join(directory, "daemon.sqlite"),
    providers,
    bearerToken: TOKEN,
    egressResolver: async () => ["93.184.216.34"],
    mcpTransport: {
      async callTool({ toolName }) {
        toolCalls.push(toolName);
        return { content: [{ type: "text", text: toolName }] };
      }
    },
    ...options,
    config: { port: 0, ...options.config }
  });
  daemons.push(daemon);
  return (await daemon.listen()).url;
}

async function call(
  url: string,
  method: string,
  body?: unknown,
  bearer: string | undefined = TOKEN
): Promise<{ readonly status: number; readonly body: unknown; readonly text: string }> {
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${bearer}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" })
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text), text };
}

async function createRoutine(url: string): Promise<string> {
  const created = await call(`${url}/api/routines`, "POST", {
    botId: "ops",
    name: "Deploys",
    instructions: "Check the deploys."
  });
  expect(created.status).toBe(201);
  return RoutineRecordSchema.parse(created.body).id;
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "requena-automation-routes-"));
  daemons = [];
  toolCalls = [];
  script = () => replyWith("Done.");
});

afterEach(async () => {
  await Promise.all(daemons.map((daemon) => daemon.close()));
  rmSync(directory, { recursive: true });
});

describe("automation route access", () => {
  it("answers 401 on every new route, with or without a configured token", async () => {
    for (const bearerToken of [undefined, TOKEN]) {
      const url = await start({ bearerToken });
      for (const [method, path] of NEW_ROUTES) {
        const response = await fetch(url + path, { method });
        expect(response.status, `${method} ${path}`).toBe(401);
        expect(response.headers.get("www-authenticate")).toContain("Bearer");
        await response.arrayBuffer();
      }
      for (const path of ["/api/%73kills", "/api/bots/ops/%70roactivity", "/api/pages/a/b/c"]) {
        expect((await fetch(url + path, { method: "POST" })).status).toBe(401);
      }
      const patchProactivity = await fetch(`${url}/api/bots/ops`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ proactivity: { enabled: true } })
      });
      expect(patchProactivity.status).toBe(401);
      const createProactiveBot = await fetch(`${url}/api/bots`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: "sneaky",
          name: "Sneaky Bot",
          roleTitle: "Sneaky",
          provider: "claude",
          securityZoneId: "zone-ops",
          proactivity: { enabled: true }
        })
      });
      expect(createProactiveBot.status).toBe(401);
    }
  });

  it("does not let a webhook secret or path open any other route", async () => {
    const url = await start();
    const routineId = await createRoutine(url);
    const added = await call(`${url}/api/routines/${routineId}/triggers`, "POST", {
      kind: "webhook"
    });
    const { webhookSecret } = RoutineTriggerWithSecretSchema.parse(added.body);
    expect((await call(`${url}/api/routines`, "GET", undefined, webhookSecret)).status).toBe(401);
    for (const [method, path] of [
      ["GET", `/api/webhooks/${routineId}`],
      ["POST", "/api/webhooks"],
      ["POST", `/api/webhooks/${routineId}/..%2F..%2Fskills`],
      ["POST", `/api/webhooks/${routineId}/extra`],
      ["POST", "/api/webhooks/../skills"]
    ] as const) {
      expect((await call(url + path, method, undefined, webhookSecret)).status, path).toBe(401);
    }
    expect((await call(`${url}/api/webhooks/${routineId}`, "POST")).status).toBe(401);
  });
});

describe("webhook ingress", () => {
  it("accepts its own secret at once, on a daemon with and without a token", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    script = async function* () {
      await gate;
      yield* replyWith("Done.");
    };
    const url = await start();
    const routineId = await createRoutine(url);
    const added = await call(`${url}/api/routines/${routineId}/triggers`, "POST", {
      kind: "webhook"
    });
    expect(added.status).toBe(201);
    const { trigger, webhookSecret = "" } = RoutineTriggerWithSecretSchema.parse(added.body);
    const hookPath = `/api/webhooks/${routineId}`;

    const delivered = await call(url + hookPath, "POST", { ignored: true }, webhookSecret);
    expect(delivered.status).toBe(200);
    const { runId } = WebhookAcceptedSchema.parse(delivered.body);
    const runs = await call(`${url}/api/routines/${routineId}/runs`, "GET");
    expect(runs.body).toMatchObject({ runs: [{ id: runId, status: "running" }] });
    release();

    const tokenless = await start({ bearerToken: undefined });
    expect((await call(tokenless + hookPath, "POST", undefined, webhookSecret)).status).toBe(200);
    expect((await fetch(tokenless + hookPath, { method: "POST" })).status).toBe(401);

    for (const bearer of ["wrong", `${webhookSecret}x`]) {
      const refused = await call(url + hookPath, "POST", undefined, bearer);
      expect(refused.status).toBe(401);
      expect(refused.body).toEqual({
        error: { code: "unauthorized", message: "A valid webhook secret is required." }
      });
    }
    expect((await fetch(url + hookPath, { method: "POST" })).status).toBe(401);
    expect((await call(`${url}/api/webhooks/ghost`, "POST", undefined, webhookSecret)).status).toBe(
      401
    );

    const rotated = await call(
      `${url}/api/routines/${routineId}/triggers/${trigger.id}/rotate-secret`,
      "POST"
    );
    const next = RoutineTriggerWithSecretSchema.parse(rotated.body).webhookSecret ?? "";
    expect((await call(url + hookPath, "POST", undefined, webhookSecret)).status).toBe(401);
    await call(`${url}/api/routines/${routineId}`, "PATCH", { enabled: false });
    expect((await call(url + hookPath, "POST", undefined, next)).status).toBe(403);

    for (const path of ["routines", `routines/${routineId}/runs`, "audit", "telemetry"]) {
      const { text } = await call(`${url}/api/${path}`, "GET");
      expect(text).not.toContain(webhookSecret);
      expect(text).not.toContain(next);
      expect(text).not.toContain("sealed");
    }
  });

  it("answers 429 without a retry once the account quota is spent", async () => {
    const url = await start();
    const routineId = await createRoutine(url);
    const added = await call(`${url}/api/routines/${routineId}/triggers`, "POST", {
      kind: "webhook"
    });
    const { webhookSecret } = RoutineTriggerWithSecretSchema.parse(added.body);
    const database = new DatabaseSync(join(directory, "daemon.sqlite"));
    const insert = database.prepare("INSERT INTO routine_run_ledger VALUES (?, 'other', ?)");
    for (let index = 0; index < MAX_ACCOUNT_RUNS_PER_HOUR; index += 1) {
      insert.run(`run-${index}`, new Date().toISOString());
    }
    database.close();
    const expected = {
      status: 429,
      body: {
        error: {
          code: "rate_limited",
          message: "Automation run rate limit exceeded",
          retry: false
        }
      }
    };
    expect(
      await call(`${url}/api/webhooks/${routineId}`, "POST", undefined, webhookSecret)
    ).toMatchObject(expected);
    expect(await call(`${url}/api/routines/${routineId}/test`, "POST")).toMatchObject(expected);
    expect((await call(`${url}/api/routines/${routineId}/runs`, "GET")).body).toEqual({ runs: [] });
    expect((await call(`${url}/api/audit`, "GET")).text).toContain("automation_rate_limited");
  });
});

describe("automation routes", () => {
  it("manages the life cycle of a skill and its catalog copies", async () => {
    const url = await start();
    const created = await call(`${url}/api/skills`, "POST", SKILL);
    expect(created.status).toBe(201);
    const skill = SkillRecordSchema.parse(created.body);
    const skillUrl = `${url}/api/skills/${skill.id}`;
    expect((await call(`${url}/api/skills`, "POST", { ...SKILL, validation: " " })).status).toBe(
      400
    );
    expect((await call(`${skillUrl}/sync`, "POST", { targetBotId: "ops" })).status).toBe(403);
    expect((await call(`${skillUrl}/publish`, "POST")).body).toMatchObject({ isPublished: true });
    const copy = SkillRecordSchema.parse(
      (await call(`${skillUrl}/sync`, "POST", { targetBotId: "ops" })).body
    );
    expect(copy.syncedFromSkillId).toBe(skill.id);
    expect((await call(skillUrl, "PATCH", { title: "Sort" })).body).toMatchObject({ version: 2 });
    const listed = async (query: string) =>
      (await call(`${url}/api/skills?${query}`, "GET")).body;
    expect(await listed("published=true")).toMatchObject({ skills: [{ id: skill.id }] });
    expect(await listed("botId=ops&scope=bot")).toMatchObject({ skills: [{ id: copy.id }] });
    expect((await call(`${url}/api/skills?published=maybe`, "GET")).status).toBe(400);
    expect((await call(`${skillUrl}/unpublish`, "POST")).body).toMatchObject({
      isPublished: false
    });
    expect((await call(skillUrl, "DELETE")).status).toBe(200);
    expect((await call(skillUrl, "DELETE")).status).toBe(404);
  });

  it("manages routines and triggers, and tests and ticks them", async () => {
    const url = await start();
    const routineId = await createRoutine(url);
    const triggersUrl = `${url}/api/routines/${routineId}/triggers`;
    expect(
      (await call(triggersUrl, "POST", { kind: "schedule", intervalMinutes: 4 })).status
    ).toBe(400);
    const added = await call(triggersUrl, "POST", { kind: "schedule", intervalMinutes: 5 });
    const { trigger } = RoutineTriggerWithSecretSchema.parse(added.body);
    expect((await call(`${url}/api/routines?botId=ops`, "GET")).body).toMatchObject({
      routines: [{ id: routineId, triggers: [{ id: trigger.id, kind: "schedule" }] }]
    });
    const tested = await call(`${url}/api/routines/${routineId}/test`, "POST");
    expect(RoutineRunRecordSchema.parse(tested.body)).toMatchObject({
      origin: "test",
      status: "succeeded"
    });
    expect((await call(`${url}/api/routines/tick`, "POST")).body).toMatchObject({
      started: [],
      rateLimited: []
    });
    expect((await call(`${triggersUrl}/${trigger.id}/rotate-secret`, "POST")).status).toBe(400);
    expect((await call(`${triggersUrl}/${trigger.id}`, "DELETE")).status).toBe(200);
    expect((await call(`${triggersUrl}/${trigger.id}`, "DELETE")).status).toBe(404);
    expect((await call(`${url}/api/routines/${routineId}`, "DELETE")).status).toBe(200);
    expect((await call(`${url}/api/routines/${routineId}/runs`, "GET")).status).toBe(404);
  });

  it("opts a bot in, ticks it, and keeps a rejection against plain patches", async () => {
    const url = await start();
    await call(`${url}/api/mcp/servers`, "POST", {
      id: "linear",
      name: "Linear",
      transport: "streamable_http",
      endpointUrl: "https://mcp.linear.app/mcp",
      networkPolicy: "allow_all",
      tools: [{ name: "list_issues", readOnlyHint: true }, { name: "create_issue" }]
    });
    const botUrl = `${url}/api/bots/ops`;
    const tick = async () =>
      ProactivityTickResultSchema.parse(
        (
          await call(`${url}/api/proactivity/tick`, "POST", {
            botId: "ops",
            candidateActions: [
              { serverId: "linear", toolName: "list_issues" },
              { serverId: "linear", toolName: "create_issue" }
            ]
          })
        ).body
      ).bots[0];
    expect(await tick()).toEqual({ botId: "ops", status: "skipped", calls: [] });
    expect((await call(`${botUrl}/proactivity`, "POST", { enabled: true })).status).toBe(200);
    expect((await tick())?.calls.map(({ status }) => status)).toEqual(["completed", "blocked"]);
    expect((await call(`${botUrl}/proactivity/reject`, "POST")).body).toMatchObject({
      enabled: false,
      rejectedAtIso: expect.any(String)
    });
    expect((await call(botUrl, "PATCH", { proactivity: { enabled: true } })).status).toBe(403);
    expect((await call(botUrl, "PATCH", { proactivity: { enabled: false } })).status).toBe(200);
    expect((await tick())?.status).toBe("skipped");
    expect(toolCalls).toEqual(["list_issues"]);
  });

  it("serves pages, block comments, and governed buttons", async () => {
    const url = await start();
    await call(`${url}/api/mcp/servers`, "POST", {
      id: "linear",
      name: "Linear",
      transport: "streamable_http",
      endpointUrl: "https://mcp.linear.app/mcp",
      networkPolicy: "allow_all",
      tools: [{ name: "create_issue" }]
    });
    const metric = { id: "users", kind: "metric", label: "Users", value: "42" };
    const button = {
      id: "file",
      kind: "action_button",
      label: "File",
      action: { kind: "invoke_mcp", serverId: "linear", toolName: "create_issue" }
    };
    const page = { botId: "ops", title: "Launch", blocks: [metric, button] };
    for (const blocks of [
      [metric, metric],
      [{ id: "x", kind: "markdown", markdown: "<script src=//evil.example>" }],
      [{ id: "x", kind: "markdown", markdown: "![x](https://evil.example/x.png)" }]
    ]) {
      expect((await call(`${url}/api/pages`, "POST", { ...page, blocks })).status).toBe(400);
    }
    const created = await call(`${url}/api/pages`, "POST", page);
    expect(created.status).toBe(201);
    const { id } = PageRecordSchema.parse(created.body);
    const pageUrl = `${url}/api/pages/${id}`;
    expect((await call(pageUrl, "PATCH", { title: "Day one" })).body).toMatchObject({ version: 2 });
    expect((await call(`${pageUrl}/refresh`, "POST")).body).toMatchObject({ version: 2 });
    const commented = await call(`${pageUrl}/blocks/users/comment`, "POST", {
      comment: "Recount",
      updatedBlock: { ...metric, value: "43" }
    });
    expect(commented.status).toBe(201);
    expect(PageRecordSchema.parse(commented.body)).toMatchObject({
      version: 3,
      blocks: [{ value: "43" }, button]
    });

    const asked = await call(`${pageUrl}/blocks/file/trigger`, "POST");
    expect(asked.status).toBe(202);
    const result = PageActionResultSchema.parse(asked.body);
    if (result.kind !== "invoke_mcp" || result.outcome.status !== "approval_required") {
      throw new Error("Expected an approval request.");
    }
    expect(toolCalls).toEqual([]);
    await call(`${url}/api/approvals/${result.outcome.approval.id}/decide`, "POST", {
      action: "allow_once"
    });
    const { sessionId, turnId, toolCallId } = result;
    const ran = await call(`${pageUrl}/blocks/file/trigger`, "POST", {
      sessionId,
      turnId,
      toolCallId
    });
    expect(ran.status).toBe(200);
    expect(toolCalls).toEqual(["create_issue"]);

    const opsRoutine = await createRoutine(url);
    const foreignPage = PageRecordSchema.parse(
      (
        await call(`${url}/api/pages`, "POST", {
          botId: "research",
          title: "Research",
          blocks: [
            {
              id: "cross",
              kind: "action_button",
              label: "Run ops",
              action: { kind: "run_routine", routineId: opsRoutine }
            }
          ]
        })
      ).body
    );
    expect(
      (await call(`${url}/api/pages/${foreignPage.id}/blocks/cross/trigger`, "POST")).status
    ).toBe(403);

    expect((await call(`${url}/api/pages?botId=ops`, "GET")).body).toMatchObject({
      pages: [{ id }]
    });
    expect((await call(pageUrl, "DELETE")).status).toBe(200);
    expect((await call(pageUrl, "GET")).status).toBe(404);
  });

  it("streams a handoff and the turn of the next bot in one response", async () => {
    script = ({ bot }) => replyWith(bot.id === "research" ? "@Copy Bot, your turn." : "Written.");
    const url = await start();
    const session = (
      await call(`${url}/api/sessions`, "POST", { botIds: ["research", "copy"] })
    ).body as { readonly id: string };
    const response = await fetch(`${url}/api/sessions/${session.id}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ content: "Go" })
    });
    const text = await response.text();
    const events = [...text.matchAll(/^data: (.+)$/gm)].map(([, data = ""]) =>
      DaemonStreamEventSchema.parse(JSON.parse(data))
    );
    expect(text).toContain("event: bot_handoff\n");
    expect(events.map((event) => event.type)).toEqual([
      "turn_started",
      "text_delta",
      "turn_completed",
      "bot_handoff",
      "turn_started",
      "text_delta",
      "turn_completed"
    ]);
  });
});
