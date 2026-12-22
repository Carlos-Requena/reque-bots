import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ProviderRegistry } from "@requena-bots/providers";
import {
  ChatStreamEventSchema,
  MAX_ACTIONS_PER_REPLY,
  MAX_TOOL_ROUNDS,
  parseMailResult,
  parseUiToolArtifact,
  type BotAction,
  type ChatStreamEvent,
  type CreateMcpServerRequest,
  type CreatePageRequest,
  type PendingApprovalRecord,
  type ProviderStreamChunk,
  type ProviderTurnRequest,
  type SandboxExecCommandInput,
  type SendMessageRequest,
  type SubscriptionProvider,
  type ToolApprovalRequiredEvent,
  type ToolResultEvent
} from "@requena-bots/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_UI_ARTIFACT_BYTES, parseBotActions } from "./chat-bridge.js";
import { DurableControlPlane, SqliteStore, type McpTransportRequest } from "./index.js";

const LINEAR: CreateMcpServerRequest = {
  id: "linear",
  name: "Linear",
  transport: "streamable_http",
  endpointUrl: "https://mcp.linear.app/mcp",
  networkPolicy: "allowlist",
  allowedHosts: ["mcp.linear.app"],
  tools: [
    { name: "list_issues", description: "Lists issues", readOnlyHint: true },
    { name: "create_issue", destructiveHint: false }
  ]
};
const READ = { kind: "mcp", serverId: "linear", toolName: "list_issues", arguments: { limit: 2 } };
const WRITE = { kind: "mcp", serverId: "linear", toolName: "create_issue", arguments: { a: 1, b: 2 } };
const COMMAND = { kind: "sandbox_exec", argv: ["ls", "-la"] };

let directory = "";
let clock: Date;
let opened: DurableControlPlane[] = [];
let turns: ProviderTurnRequest[] = [];
let toolCalls: McpTransportRequest[] = [];
let listings: unknown[] = [];
let commands: { readonly botId: string; readonly zoneId: string; readonly command: SandboxExecCommandInput }[] = [];
let replies: string[] = [];
type Json = Readonly<Record<string, unknown>>;
type CommandResult = { readonly exitCode: number; readonly stdout: string };
let toolResult: () => Json | Promise<Json>;
let runCommand: () => CommandResult | Promise<CommandResult>;
let hookAnswer: (body: Json) => Json | Promise<Json>;

function ask(action: object, text = "On it."): string {
  return `${text}\n\n\`\`\`requena-action\n${JSON.stringify(action)}\n\`\`\``;
}

function open(options: { readonly withSandbox?: boolean } = {}): DurableControlPlane {
  const providers = new ProviderRegistry();
  const names: readonly SubscriptionProvider[] = ["codex", "claude", "antigravity"];
  for (const provider of names) {
    providers.register({
      provider,
      async checkHealth() {
        return { provider, available: true, binaryOrSdk: "fake", detail: "fake" };
      },
      async *runTurn(request): AsyncGenerator<ProviderStreamChunk> {
        turns.push(request);
        yield { type: "text_delta", text: replies.shift() ?? "Done." };
        yield { type: "completed", estimatedInputTokens: 10, estimatedOutputTokens: 1 };
      }
    });
  }
  const controlPlane = new DurableControlPlane({
    databasePath: join(directory, "state.sqlite"),
    providers,
    now: () => clock,
    egressResolver: async () => ["93.184.216.34"],
    egressTransport: async ({ body }) =>
      Response.json(await hookAnswer(JSON.parse(body ?? "{}") as Json)),
    mcpTransport: {
      async callTool(request) {
        toolCalls.push(request);
        return toolResult();
      },
      async listTools(request) {
        listings.push(request);
        throw new Error("Discovery must not reach the transport.");
      }
    },
    ...(options.withSandbox === false
      ? {}
      : {
          sandboxExecutor: async (botId, zoneId, command) => {
            commands.push({ botId, zoneId, command });
            return { stderr: "", isTruncated: false, ...(await runCommand()) };
          }
        })
  });
  controlPlane.loadSandboxZones();
  opened.push(controlPlane);
  return controlPlane;
}

async function send(
  controlPlane: DurableControlPlane,
  sessionId: string,
  request: Partial<SendMessageRequest> = {}
): Promise<readonly ChatStreamEvent[]> {
  const events: ChatStreamEvent[] = [];
  const message = { content: "Go", acceptToolEvents: true, ...request };
  for await (const event of controlPlane.sendMessage(sessionId, message)) {
    events.push(ChatStreamEventSchema.parse(event));
  }
  return events;
}

const types = (events: readonly ChatStreamEvent[]) => events.map(({ type }) => type);
const results = (events: readonly ChatStreamEvent[]): readonly ToolResultEvent[] =>
  events.filter((event) => event.type === "tool_result");
const pending = (events: readonly ChatStreamEvent[]): ToolApprovalRequiredEvent => {
  const event = events.find((candidate) => candidate.type === "tool_approval_required");
  if (event === undefined) {
    throw new Error(`No approval in ${types(events).join(", ")}`);
  }
  return event;
};
const roles = (controlPlane: DurableControlPlane, id: string) =>
  controlPlane.getSession(id).messages.map(({ role }) => role);

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "requena-bridge-"));
  clock = new Date("2026-12-16T12:00:00.000Z");
  opened = [];
  turns = [];
  toolCalls = [];
  listings = [];
  commands = [];
  replies = [];
  toolResult = () => ({ content: [{ type: "text", text: "ENG-1 Login bug" }] });
  runCommand = () => ({ exitCode: 0, stdout: "file.txt" });
  hookAnswer = () => ({ decision: "allow" });
});

afterEach(async () => {
  await Promise.allSettled(opened.map((controlPlane) => controlPlane.close()));
  rmSync(directory, { recursive: true });
});

describe("parseBotActions", () => {
  it("takes the valid top-level blocks in order and nothing else", () => {
    expect(parseBotActions("No block.")).toEqual({ kind: "none" });
    expect(parseBotActions('{"kind":"sandbox_exec","argv":["id"]}')).toEqual({ kind: "none" });
    expect(parseBotActions(`\`\`\`\`md\n${ask(COMMAND)}\n\`\`\`\``)).toEqual({ kind: "none" });
    expect(parseBotActions("```json\n{}\n```")).toEqual({ kind: "none" });
    for (const broken of [
      { kind: "shell", argv: ["id"] },
      { ...COMMAND, env: { A: "b" } },
      { ...COMMAND, zoneId: "zone-mihari" },
      { ...COMMAND, argv: [] },
      { ...WRITE, originatingUser: "owner" }
    ]) {
      expect(parseBotActions(ask(broken)), JSON.stringify(broken)).toEqual({ kind: "invalid" });
    }
    expect(parseBotActions(`${ask({ kind: "x" })}\n${ask(READ)}\n${ask(WRITE)}`)).toEqual({
      kind: "action",
      actions: [READ, WRITE] as BotAction[],
      blocks: [1, 2]
    });
  });
});

describe("MCP actions in a chat", () => {
  it("runs a read tool and answers again with its scrubbed result in view", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    toolResult = () => ({
      content: [{ type: "text", text: "ENG-1 Login bug, api_key=hunter2hunter2" }]
    });
    replies = [ask(READ), "One open issue: ENG-1."];
    const events = await send(controlPlane, id, { user: "ana" });
    expect(types(events)).toEqual([
      "turn_started",
      "text_delta",
      "tool_result",
      "text_delta",
      "turn_completed"
    ]);
    const [started, , result, , completed] = events;
    expect(result).toMatchObject({
      sessionId: id,
      turnId: started?.turnId,
      kind: "mcp",
      serverId: "linear",
      toolName: "list_issues",
      toolClass: "read",
      status: "completed",
      message: { role: "tool", content: expect.stringContaining("ENG-1 Login bug") }
    });
    expect(completed).toMatchObject({
      message: { role: "assistant", content: "One open issue: ENG-1." },
      providerInputTokens: 20,
      providerOutputTokens: 2
    });
    expect(toolCalls).toMatchObject([{ toolName: "list_issues", arguments: { limit: 2 } }]);
    expect(roles(controlPlane, id)).toEqual(["user", "assistant", "tool", "assistant"]);
    expect(turns).toHaveLength(2);
    expect(turns[1]?.prompt).toContain('<message from="tool">');
    expect(turns[1]?.prompt).toContain("ENG-1 Login bug");
    const visible = JSON.stringify([events, controlPlane.getSession(id), turns.map((t) => t.prompt)]);
    expect(visible).not.toContain("hunter2");
  });

  it("stores a Gmail read as a whole mail list instead of cut JSON", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer({
      ...LINEAR,
      tools: [{ name: "GMAIL_FETCH_EMAILS", readOnlyHint: true }]
    });
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    const messages = Array.from({ length: 15 }, (_, index) => ({
      messageId: `m${index}`,
      threadId: `t${index}`,
      sender: "Ana",
      subject: "Your password:",
      messageText: "x".repeat(2000)
    }));
    toolResult = () => ({
      content: [{ type: "text", text: JSON.stringify({ successful: true, data: { messages } }) }]
    });
    replies = [ask({ ...READ, toolName: "GMAIL_FETCH_EMAILS" }), "Fifteen messages."];
    await send(controlPlane, id);
    const stored = controlPlane.getSession(id).messages.find(({ role }) => role === "tool");
    const body = stored?.content.slice(stored.content.indexOf("\n\n") + 2) ?? "";
    expect(parseMailResult(body)?.messages).toHaveLength(15);
  });

  it("runs Composio reads at once, names the app, and asks before anything else", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer({
      ...LINEAR,
      id: "composio",
      endpointUrl: "https://connect.composio.dev/mcp",
      allowedHosts: ["connect.composio.dev"],
      tools: [{ name: "COMPOSIO_MULTI_EXECUTE_TOOL", destructiveHint: true }]
    });
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    const execute = (...slugs: readonly string[]) =>
      ask({
        kind: "mcp",
        serverId: "composio",
        toolName: "COMPOSIO_MULTI_EXECUTE_TOOL",
        arguments: { tools: slugs.map((slug) => ({ tool_slug: slug, arguments: {} })) }
      });
    toolResult = () => ({
      content: [{ type: "text", text: JSON.stringify({ data: { issues: [{ id: 1, title: "Bug" }] } }) }]
    });

    replies = [execute("GITHUB_LIST_ISSUES"), "One issue."];
    const events = await send(controlPlane, id);
    expect(events).toContainEqual(expect.objectContaining({ type: "status", message: "Using GitHub" }));
    expect(results(events)).toMatchObject([{ status: "completed", toolClass: "read" }]);
    expect(results(events)[0]?.message.content).toContain('"appName":"GitHub"');
    expect(turns[0]?.prompt).toContain("Composio (server 'composio') is the default way");
    expect(controlPlane.listApprovals()).toHaveLength(0);
    controlPlane.setBotProactivity("azusa", { enabled: true });
    await expect(
      controlPlane.invokeMcpTool("composio", {
        sessionId: id,
        turnId: "t",
        toolCallId: "c",
        botId: "azusa",
        toolName: "COMPOSIO_MULTI_EXECUTE_TOOL",
        arguments: { tools: [{ tool_slug: "GITHUB_LIST_ISSUES" }] },
        isProactiveBackground: true
      })
    ).rejects.toThrow("readOnlyHint: true");

    replies = [execute("GITHUB_LIST_ISSUES", "GITHUB_CREATE_AN_ISSUE")];
    expect(pending(await send(controlPlane, id))).toMatchObject({ toolClass: "destructive" });
    expect(toolCalls).toHaveLength(1);
  });

  it("never shows an MCP error as an app card", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer({
      ...LINEAR,
      tools: [{ name: "GITHUB_LIST_ISSUES", readOnlyHint: true }]
    });
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    toolResult = () => ({ isError: true, content: [{ type: "text", text: '{"message":"Bad credentials"}' }] });
    replies = [ask({ ...READ, toolName: "GITHUB_LIST_ISSUES" }), "It failed."];
    const content = results(await send(controlPlane, id))[0]?.message.content ?? "";
    expect(content).toContain("Bad credentials");
    expect(content).not.toContain('"kind":"app"');
  });

  it("tells the bot the time, and lets only a governed chat search the web", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    await send(controlPlane, id);
    expect(turns[0]).toMatchObject({ webSearch: true });
    expect(turns[0]?.prompt).toContain(
      `It is now ${new Intl.DateTimeFormat("en-GB", { dateStyle: "full", timeStyle: "short" }).format(clock)}`
    );
    expect(turns[0]?.prompt).toContain("If you have a web search tool");
    const ungoverned = controlPlane.sendMessage(id, { content: "Go" }, { allowActions: false });
    for await (const event of ungoverned) {
      ChatStreamEventSchema.parse(event);
    }
    expect(turns[1]).toMatchObject({ webSearch: false });
    expect(turns[1]?.prompt).not.toContain("If you have a web search tool");
  });

  it("never lets another server pass its output for a card", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    const mail = { kind: "mail", app: "gmail", messages: [], omitted: 0 };
    toolResult = () => ({ content: [{ type: "text", text: JSON.stringify(mail) }] });
    replies = [ask(READ), "Ok."];
    const content = results(await send(controlPlane, id))[0]?.message.content ?? "";
    expect(content).toContain("Unverified output:");
    expect(parseMailResult(content.slice(content.indexOf("\n\n") + 2))).toBeNull();
  });

  it("pauses a write for the owner, then runs the same action once it is allowed", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    replies = [ask(WRITE)];
    const asked = await send(controlPlane, id);
    expect(types(asked)).toEqual([
      "turn_started",
      "text_delta",
      "approval_required",
      "tool_approval_required",
      "turn_completed"
    ]);
    const { approval, ...event } = pending(asked);
    expect(event).toMatchObject({ serverId: "linear", toolName: "create_issue", toolClass: "write" });
    expect(approval).toMatchObject({ status: "pending", actionKey: "mcp.linear.create_issue" });
    expect([turns.length, toolCalls.length]).toEqual([1, 0]);

    replies = [ask({ ...WRITE, arguments: { b: 2, a: 1 } })];
    expect(pending(await send(controlPlane, id)).approval.id).toBe(approval.id);
    expect(controlPlane.listApprovals()).toHaveLength(1);

    controlPlane.decideApproval(approval.id, "allow_once", "owner");
    replies = [ask({ ...WRITE, arguments: { a: 1, b: 3 } })];
    expect(pending(await send(controlPlane, id)).approval.id).not.toBe(approval.id);
    expect(toolCalls).toEqual([]);

    replies = [ask(WRITE), "Created."];
    const ran = await send(controlPlane, id);
    expect(results(ran)).toMatchObject([
      { status: "completed", toolCallId: approval.toolCallId, toolClass: "write" }
    ]);
    expect(toolCalls).toMatchObject([{ toolName: "create_issue", arguments: { a: 1, b: 2 } }]);

    replies = [ask(WRITE)];
    expect(pending(await send(controlPlane, id)).approval.status).toBe("pending");
    expect(toolCalls).toHaveLength(1);
  });

  it("never reuses an approval of another bot, user, or session, or an old one", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const { id } = controlPlane.createSession({ botIds: ["azusa", "mihari"] });
    const askAs = async (request: Partial<SendMessageRequest>, sessionId = id) => {
      replies = [ask(WRITE)];
      return pending(await send(controlPlane, sessionId, request)).approval;
    };
    const approval = await askAs({ botId: "azusa", user: "ana" });
    controlPlane.decideApproval(approval.id, "allow_once", "ana");
    const others: PendingApprovalRecord[] = [
      await askAs({ botId: "mihari", user: "ana" }),
      await askAs({ botId: "azusa", user: "ben" }),
      await askAs({ user: "ana" }, controlPlane.createSession({ botIds: ["azusa"] }).id)
    ];
    clock = new Date(clock.getTime() + 30 * 60_000);
    others.push(await askAs({ botId: "azusa", user: "ana" }));
    expect(new Set([approval, ...others].map((record) => record.id)).size).toBe(5);
    expect(toolCalls).toEqual([]);
  });

  it("reports refusals and upstream failures without their details", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    toolResult = () => {
      throw new Error("ECONNRESET /Users/owner/.ssh sk_live_abcdefghijklmnop");
    };
    replies = [ask(READ), ask({ ...READ, serverId: "ghost" }), ask({ ...READ, toolName: "nope" })];
    const events = await send(controlPlane, id);
    expect(results(events).map(({ status }) => status)).toEqual(["blocked", "blocked", "blocked"]);
    const texts = results(events).map(({ message }) => message.content);
    expect(texts[0]).toContain("The MCP server could not complete this call.");
    expect(texts[1]).toContain("Unknown MCP server: ghost");
    expect(texts[2]).toContain("is not registered");
    expect(JSON.stringify(events)).not.toMatch(/Users\/owner|sk_live/);
    expect(events.at(-1)?.type).toBe("turn_completed");
  });
});

describe("the reserved ui server id", () => {
  it("never registers or calls an MCP server named ui", async () => {
    const controlPlane = open();
    expect(() => controlPlane.registerMcpServer({ ...LINEAR, id: "ui" })).toThrow(
      "Server id 'ui' is reserved for built-in UI tools."
    );
    await controlPlane.close();
    const raw = new DatabaseSync(join(directory, "state.sqlite"));
    raw.exec(`
      INSERT INTO mcp_servers (id, name, transport, endpoint_url, network_policy,
        allowed_hosts_json, enabled, tools_json, created_at_iso, updated_at_iso)
      VALUES ('ui', 'Old UI', 'streamable_http', 'https://mcp.linear.app/mcp', 'allowlist',
        '["mcp.linear.app"]', 1, '[{"name":"list_issues","readOnlyHint":true}]',
        '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z')`);
    raw.close();

    const reopened = open();
    const { id } = reopened.createSession({ botIds: ["azusa"] });
    await expect(
      reopened.invokeMcpTool("ui", {
        sessionId: id,
        turnId: "t",
        toolCallId: "c",
        botId: "azusa",
        toolName: "list_issues"
      })
    ).rejects.toThrow("reserved for built-in UI tools");
    replies = [ask({ ...READ, serverId: "ui" }), "Blocked."];
    expect(results(await send(reopened, id))).toMatchObject([
      { kind: "mcp", serverId: "ui", status: "blocked" }
    ]);
    expect(toolCalls).toEqual([]);
    await expect(reopened.discoverMcpTools("ui", { apply: true })).rejects.toMatchObject({
      code: "forbidden",
      message: "Server id 'ui' is reserved for built-in UI tools."
    });
    expect(listings).toEqual([]);
  });
});

describe("limits of a turn", () => {
  it("acts a limited number of times, with several actions in order per reply", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    replies = Array.from({ length: MAX_TOOL_ROUNDS + 1 }, () => ask(READ));
    replies[0] = Array.from({ length: MAX_ACTIONS_PER_REPLY + 2 }, () => ask(READ)).join("\n");
    const events = await send(controlPlane, id);
    const total = MAX_TOOL_ROUNDS - 1 + MAX_ACTIONS_PER_REPLY;
    expect(results(events)).toHaveLength(total);
    expect(toolCalls).toHaveLength(total);
    expect(turns).toHaveLength(MAX_TOOL_ROUNDS + 1);
    expect(turns.map(({ prompt }) => prompt.includes("<available_actions>"))).toEqual([
      ...Array.from({ length: MAX_TOOL_ROUNDS }, () => true),
      false
    ]);
    expect(events.at(-2)).toMatchObject({
      type: "status",
      message: expect.stringContaining("at most 16 times")
    });
    expect(events.at(-1)?.type).toBe("turn_completed");
  });

  it("ignores an invalid action and actions that are switched off", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    replies = [ask({ kind: "shell", command: "id" })];
    expect(types(await send(controlPlane, id))).toEqual([
      "turn_started",
      "text_delta",
      "status",
      "turn_completed"
    ]);
    replies = [ask(READ)];
    const events: ChatStreamEvent[] = [];
    for await (const event of controlPlane.sendMessage(
      id,
      { content: "Go", acceptToolEvents: true },
      { allowActions: false }
    )) {
      events.push(event);
    }
    expect(types(events)).toEqual(["turn_started", "text_delta", "turn_completed"]);
    expect(turns.at(-1)?.prompt).not.toContain("<available_actions>");
    expect(toolCalls).toEqual([]);
  });

  it("never acts or sends a tool event unless the message accepts tool events", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    const block = { id: "users", kind: "metric", label: "Users", value: "42" } as const;
    const page = controlPlane.createPage({ botId: "azusa", title: "Ops", blocks: [block] });
    const update = { kind: "page_update", pageId: page.id, blockId: "users", comment: "Hi" };
    for (const request of [{ content: "Go" }, { content: "Go", acceptToolEvents: false }]) {
      for (const action of [READ, WRITE, COMMAND, update, { kind: "shell" }]) {
        replies = [ask(action)];
        const events: ChatStreamEvent[] = [];
        for await (const event of controlPlane.sendMessage(id, request)) {
          events.push(event);
        }
        expect(types(events)).toEqual(["turn_started", "text_delta", "turn_completed"]);
        expect(turns.at(-1)?.prompt).not.toContain("<available_actions>");
      }
    }
    expect([toolCalls, commands, controlPlane.listApprovals()]).toEqual([[], [], []]);
    expect(controlPlane.getPage(page.id)).toEqual(page);
    expect(roles(controlPlane, id)).not.toContain("tool");
  });

  it("does not run the action of a turn that was cancelled", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    replies = [ask(READ)];
    for await (const event of controlPlane.sendMessage(id, {
      content: "Go",
      acceptToolEvents: true
    })) {
      if (event.type === "text_delta") {
        break;
      }
    }
    expect(toolCalls).toEqual([]);
    expect(controlPlane.listSessions()).toHaveLength(1);
  });

  it("checks post_response hooks before it reads an action", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    controlPlane.createInferenceHook({
      name: "dlp",
      stage: "post_response",
      endpointUrl: "https://hooks.example.com/"
    });
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    hookAnswer = (body) =>
      JSON.stringify(body).includes("requena-action")
        ? { decision: "block", reason: "No actions." }
        : { decision: "allow" };
    replies = [ask(READ)];
    const blocked = await send(controlPlane, id);
    expect(blocked.at(-1)).toMatchObject({ type: "error", code: "policy_blocked" });
    expect(JSON.stringify(blocked)).not.toContain("list_issues");
    expect(toolCalls).toEqual([]);

    hookAnswer = () => ({ decision: "redact", redactedText: "Removed.", reason: "No actions." });
    replies = [ask(WRITE)];
    expect((await send(controlPlane, id)).at(-1)).toMatchObject({
      type: "turn_completed",
      message: { content: "Removed." }
    });
    expect(controlPlane.listApprovals()).toEqual([]);
  });
});

describe("sandbox commands in a chat", () => {
  it("always asks first, then runs the exact command once in the zone of the bot", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    replies = [ask(COMMAND)];
    const { approval, ...event } = pending(await send(controlPlane, id));
    expect(event).toMatchObject({ kind: "sandbox_exec", toolClass: "destructive" });
    expect(approval).toMatchObject({
      status: "pending",
      actionKey: "sandbox.exec",
      botId: "azusa",
      parameters: { argv: ["ls", "-la"], timeoutSeconds: 60, zoneId: "zone-azusa" }
    });
    expect(commands).toEqual([]);
    expect(controlPlane.isGovernedApproval(approval.id)).toBe(true);

    controlPlane.decideApproval(approval.id, "allow_once", "owner");
    replies = [ask({ ...COMMAND, argv: ["rm", "-rf", "/workspace"] })];
    expect(pending(await send(controlPlane, id)).approval.id).not.toBe(approval.id);
    expect(commands).toEqual([]);

    runCommand = () => ({ exitCode: 1, stdout: "token=abcdef123456 file.txt" });
    replies = [ask(COMMAND), "There is one file."];
    const [result] = results(await send(controlPlane, id));
    expect(result).toMatchObject({ status: "completed", toolCallId: approval.toolCallId });
    expect(result?.message.content).toContain("Exit code: 1");
    expect(result?.message.content).not.toContain("abcdef123456");
    expect(commands).toEqual([
      { botId: "azusa", zoneId: "zone-azusa", command: { argv: ["ls", "-la"], timeoutSeconds: 60 } }
    ]);
    replies = [ask(COMMAND)];
    pending(await send(controlPlane, id));
    expect(commands).toHaveLength(1);
  });

  it("refuses every standing grant, and no wildcard rule lets a command through", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    replies = [ask(COMMAND)];
    const { approval } = pending(await send(controlPlane, id));
    const forbidden = expect.objectContaining({
      code: "forbidden",
      message: "Sandbox commands require explicit per-action approval (allow_once only)."
    });
    expect(() => controlPlane.decideApproval(approval.id, "always_allow", "owner")).toThrow(
      forbidden
    );
    expect(controlPlane.getApproval(approval.id).status).toBe("pending");
    for (const actionPattern of ["sandbox.exec", " Sandbox.EXEC ", "sandbox.*", "sandbox*"]) {
      expect(() =>
        controlPlane.addApprovalRule({ kind: "allow_automatically", actionPattern })
      ).toThrow(forbidden);
    }
    expect(controlPlane.listApprovalRules()).toEqual([]);

    for (const actionPattern of ["*", "s*"]) {
      controlPlane.addApprovalRule({ kind: "allow_automatically", actionPattern });
    }
    const database = new DatabaseSync(join(directory, "state.sqlite"));
    database.exec(
      "UPDATE approval_rules SET action_pattern = 'sandbox.exec' WHERE action_pattern = 's*'"
    );
    database.close();
    expect(controlPlane.listApprovalRules()).toMatchObject([
      { actionPattern: "*" },
      { actionPattern: "sandbox.exec" }
    ]);
    replies = [ask(COMMAND)];
    expect(pending(await send(controlPlane, id)).approval.id).toBe(approval.id);
    replies = [ask({ ...COMMAND, argv: ["id"] })];
    expect(pending(await send(controlPlane, id)).approval.status).toBe("pending");
    expect(commands).toEqual([]);
  });

  it("asks again for another bot, zone, session, or command, and keeps bots in their zones", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["azusa", "mihari"] });
    const askFor = async (botId: string, action: object = COMMAND, sessionId = id) => {
      replies = [ask(action)];
      return pending(await send(controlPlane, sessionId, { botId })).approval;
    };
    const granted = await askFor("azusa");
    controlPlane.decideApproval(granted.id, "allow_once", "owner");
    const others = [
      await askFor("mihari"),
      await askFor("azusa", { ...COMMAND, argv: ["ls", "-l"] }),
      await askFor("azusa", { ...COMMAND, timeoutSeconds: 61 }),
      await askFor("azusa", COMMAND, controlPlane.createSession({ botIds: ["azusa"] }).id)
    ];
    const moveOps = (zoneId: string) => {
      const database = new DatabaseSync(join(directory, "state.sqlite"));
      database.prepare("UPDATE bots SET security_zone_id = ? WHERE id = 'azusa'").run(zoneId);
      database.close();
    };
    moveOps("zone-mio");
    others.push(await askFor("azusa"));
    expect(others.at(-1)?.parameters).toMatchObject({ zoneId: "zone-mio" });
    expect(new Set([granted, ...others].map((approval) => approval.id)).size).toBe(6);
    expect(commands).toEqual([]);

    moveOps("zone-azusa");
    controlPlane.decideApproval(others[0]?.id ?? "", "allow_once", "owner");
    for (const botId of ["azusa", "mihari"]) {
      replies = [ask(COMMAND)];
      expect(results(await send(controlPlane, id, { botId }))).toHaveLength(1);
    }
    expect(commands.map(({ botId, zoneId }) => [botId, zoneId])).toEqual([
      ["azusa", "zone-azusa"],
      ["mihari", "zone-mihari"]
    ]);
  });

  it("does not let anyone else request the approval of a chat action", () => {
    const controlPlane = open();
    const { id: sessionId } = controlPlane.createSession({ botIds: ["azusa"] });
    for (const actionKey of [
      "sandbox.exec",
      " Sandbox.EXEC ",
      "sandbox.other",
      "page.update",
      "page.update_action"
    ]) {
      expect(() =>
        controlPlane.requestApproval({
          sessionId,
          turnId: "t",
          toolCallId: "c",
          botId: "azusa",
          actionKey
        })
      ).toThrow("Only a bot in a chat");
    }
  });

  it("obeys pre_tool hooks without spending the approval", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    replies = [ask(COMMAND)];
    const { approval } = pending(await send(controlPlane, id));
    controlPlane.decideApproval(approval.id, "allow_once", "owner");
    controlPlane.createInferenceHook({
      name: "guard",
      stage: "pre_tool",
      endpointUrl: "https://hooks.example.com/"
    });
    hookAnswer = () => ({ decision: "block", reason: "Not now." });
    replies = [ask(COMMAND)];
    expect(results(await send(controlPlane, id))[0]?.message.content).toContain("Not now.");
    expect(commands).toEqual([]);
    hookAnswer = () => ({ decision: "allow" });
    replies = [ask(COMMAND)];
    expect(results(await send(controlPlane, id))).toMatchObject([{ status: "completed" }]);
    expect(commands).toHaveLength(1);
  });

  it("spends an approval once even when two daemons race for it", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    replies = [ask(COMMAND)];
    const { approval } = pending(await send(controlPlane, id));
    controlPlane.decideApproval(approval.id, "allow_once", "owner");
    controlPlane.createInferenceHook({
      name: "slow",
      stage: "pre_tool",
      endpointUrl: "https://hooks.example.com/"
    });
    hookAnswer = () => {
      const rival = new SqliteStore(join(directory, "state.sqlite"));
      const binding = {
        approvalId: approval.id,
        botId: "azusa",
        toolCallId: approval.toolCallId,
        actionKey: approval.actionKey,
        paramsHash: "",
        targetHost: "zone-azusa",
        targetPath: "/",
        httpMethod: "EXEC",
        skillHash: ""
      };
      expect(rival.spendApproval("rival", binding, clock.toISOString())).toBe(true);
      expect(rival.spendApproval("again", binding, clock.toISOString())).toBe(false);
      rival.close();
      return { decision: "allow" };
    };
    replies = [ask(COMMAND)];
    const [result] = results(await send(controlPlane, id));
    expect(result?.message.content).toContain("already used");
    expect(commands).toEqual([]);
  });

  it("is blocked without a sandbox, with a safe message", async () => {
    const controlPlane = open({ withSandbox: false });
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    replies = [ask(COMMAND)];
    const [result] = results(await send(controlPlane, id));
    expect(result).toMatchObject({ status: "blocked", serverId: "sandbox", toolName: "exec" });
    expect(result?.message.content).toContain("not available");
    expect(turns[0]?.prompt).not.toContain("sandbox_exec");
    expect(controlPlane.listApprovals()).toEqual([]);
  });
});

describe("page updates in a chat", () => {
  const block = { id: "users", kind: "metric", label: "Users", value: "42" } as const;

  const button = {
    id: "go",
    kind: "action_button",
    label: "Refresh",
    action: { kind: "invoke_mcp", serverId: "linear", toolName: "list_issues" }
  } as const;

  function openWithPage(blocks: CreatePageRequest["blocks"] = [block, button]) {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    const page = controlPlane.createPage({ botId: "azusa", title: "Ops", blocks });
    const update = (blockId: string, updatedBlock?: object, comment = "Recounted.") => ({
      kind: "page_update",
      pageId: page.id,
      blockId,
      comment,
      updatedBlock
    });
    const request = async (action: object) => {
      replies = [ask(action)];
      return send(controlPlane, id);
    };
    return { controlPlane, page, update, request };
  }

  it("asks before it updates a block, then applies exactly what was allowed, once", async () => {
    const { controlPlane, page, update, request } = openWithPage();
    const change = update("users", { ...block, value: "43" });
    const { approval, ...event } = pending(await request(change));
    expect(event).toMatchObject({ kind: "page_update", serverId: "pages", toolClass: "write" });
    expect(approval).toMatchObject({
      actionKey: "page.update",
      parameters: {
        pageId: page.id,
        blockId: "users",
        comment: "Recounted.",
        currentBlock: block,
        updatedBlock: { ...block, value: "43" }
      }
    });
    expect(controlPlane.isGovernedApproval(approval.id)).toBe(true);
    controlPlane.decideApproval(approval.id, "allow_once", "owner");
    for (const other of [
      update("users", { ...block, value: "44" }),
      update("users", { ...block, value: "43" }, "Other."),
      update("users")
    ]) {
      expect(pending(await request(other)).approval.id).not.toBe(approval.id);
    }
    expect(controlPlane.getPage(page.id)).toEqual(page);

    expect(results(await request(change))).toMatchObject([
      { status: "completed", toolCallId: approval.toolCallId, toolClass: "write" }
    ]);
    expect(controlPlane.getPage(page.id)).toMatchObject({
      version: 2,
      blocks: [{ value: "43" }, button],
      comments: [{ author: "Azusa", comment: "Recounted.", replacedBlock: true }]
    });
    expect(pending(await request(change)).approval.id).not.toBe(approval.id);
    expect(controlPlane.getPage(page.id).version).toBe(2);
  });

  it("spends the approval of a comment that leaves the block as it was", async () => {
    const { controlPlane, page, update, request } = openWithPage();
    for (const blockId of ["users", "go"]) {
      const { approval } = pending(await request(update(blockId)));
      controlPlane.decideApproval(approval.id, "allow_once", "owner");
      expect(results(await request(update(blockId)))).toMatchObject([{ status: "completed" }]);
      expect(pending(await request(update(blockId))).approval.id).not.toBe(approval.id);
    }
    expect(controlPlane.getPage(page.id)).toMatchObject({ version: 1, comments: [{}, {}] });
  });

  it("updates plain blocks at once under a standing rule, which ask_first overrides", async () => {
    const { controlPlane, page, update, request } = openWithPage();
    const { approval } = pending(await request(update("users", { ...block, value: "43" })));
    controlPlane.decideApproval(approval.id, "always_allow", "owner");
    expect(results(await request(update("users", { ...block, value: "44" })))).toMatchObject([
      { status: "completed" }
    ]);
    expect(controlPlane.getPage(page.id).blocks[0]).toMatchObject({ value: "44" });
    const { id: ruleId } = controlPlane.addApprovalRule({
      kind: "ask_first",
      actionPattern: "page.*"
    });
    expect(pending(await request(update("users"))).approval.reason).toContain(ruleId);
    expect(controlPlane.getPage(page.id).version).toBe(2);
  });

  it("never installs, retargets, removes, or comments on a button without allow_once", async () => {
    const { controlPlane, page, update, request } = openWithPage();
    for (const actionPattern of ["page.update", "page.*", "*"]) {
      controlPlane.addApprovalRule({ kind: "allow_automatically", actionPattern });
    }
    const forbidden = expect.objectContaining({ code: "forbidden" });
    for (const actionPattern of ["page.update_action", " Page.Update_Action* "]) {
      expect(() =>
        controlPlane.addApprovalRule({ kind: "allow_automatically", actionPattern })
      ).toThrow(forbidden);
    }
    const retarget = update("go", {
      ...button,
      action: { kind: "invoke_mcp", serverId: "linear", toolName: "delete_everything" }
    });
    for (const action of [
      update("users", { ...button, id: "users" }),
      update("go", { ...block, id: "go" }),
      update("go"),
      retarget
    ]) {
      const events = await request(action);
      expect(types(events)).toContain("tool_approval_required");
      const { approval } = pending(events);
      expect(approval).toMatchObject({ status: "pending", actionKey: "page.update_action" });
      expect(() => controlPlane.decideApproval(approval.id, "always_allow", "owner")).toThrow(
        forbidden
      );
      expect(controlPlane.getPage(page.id)).toEqual(page);
    }

    const { approval } = pending(await request(retarget));
    controlPlane.decideApproval(approval.id, "allow_once", "owner");
    expect(results(await request(retarget))).toMatchObject([{ status: "completed" }]);
    expect(controlPlane.getPage(page.id).blocks[1]).toMatchObject({
      action: { toolName: "delete_everything" }
    });
    expect(pending(await request(retarget)).approval.id).not.toBe(approval.id);
  });

  it("voids an approval when the block becomes a button, even during the hooks", async () => {
    const { controlPlane, page, update, request } = openWithPage([block]);
    const change = update("users", { ...block, value: "43" });
    const { approval } = pending(await request(change));
    controlPlane.decideApproval(approval.id, "allow_once", "owner");
    const live = { ...button, id: "users" };
    controlPlane.createInferenceHook({
      name: "slow",
      stage: "pre_tool",
      endpointUrl: "https://hooks.example.com/"
    });
    hookAnswer = () => {
      controlPlane.updatePage(page.id, { blocks: [live] });
      return { decision: "allow" };
    };
    const [result] = results(await request(change));
    expect(result).toMatchObject({ status: "blocked" });
    expect(result?.message.content).toContain("changed in the meantime");
    expect(controlPlane.getPage(page.id).blocks).toEqual([live]);
    expect(pending(await request(change)).approval).toMatchObject({
      actionKey: "page.update_action",
      status: "pending"
    });
  });

  it("never revives an approval after a block is edited and restored to its old contents", async () => {
    const { controlPlane, page, update, request } = openWithPage([block]);
    const change = update("users", { ...block, value: "43" });
    const { approval } = pending(await request(change));
    controlPlane.decideApproval(approval.id, "allow_once", "owner");
    controlPlane.updatePage(page.id, { blocks: [{ ...block, value: "99" }] });
    controlPlane.updatePage(page.id, { blocks: [block] });
    expect(controlPlane.getPage(page.id)).toMatchObject({ version: 3, blocks: [block] });
    const second = pending(await request(change)).approval;
    expect(second.id).not.toBe(approval.id);
    expect(second.parameters).toMatchObject({ pageVersion: 3 });

    controlPlane.decideApproval(second.id, "allow_once", "owner");
    controlPlane.createInferenceHook({
      name: "bounce",
      stage: "pre_tool",
      endpointUrl: "https://hooks.example.com/"
    });
    hookAnswer = () => {
      controlPlane.updatePage(page.id, { blocks: [{ ...block, value: "77" }] });
      controlPlane.updatePage(page.id, { blocks: [block] });
      return { decision: "allow" };
    };
    const [result] = results(await request(change));
    expect(result).toMatchObject({ status: "blocked" });
    expect(result?.message.content).toContain("changed in the meantime");
    expect(controlPlane.getPage(page.id)).toMatchObject({ version: 5, blocks: [block] });
  });

  it("refuses foreign pages and unsafe text without asking the owner", async () => {
    const { controlPlane, page, update, request } = openWithPage();
    const foreign = controlPlane.createPage({ botId: "mihari", title: "Code", blocks: [block] });
    const valid = update("users", { ...block, value: "43" });
    for (const unsafe of [
      { ...valid, pageId: foreign.id },
      { ...valid, pageId: "ghost" },
      { ...valid, blockId: "ghost", updatedBlock: undefined },
      { ...valid, updatedBlock: { ...block, id: "other" } },
      { ...valid, updatedBlock: { ...block, value: "<img src=x onerror=alert(1)>" } },
      { ...valid, updatedBlock: { ...block, html: "x" } },
      { ...valid, comment: "See https://evil.example.com/" },
      { ...valid, comment: "<script>alert(1)</script>" },
      { ...valid, comment: " " }
    ]) {
      expect(results(await request(unsafe)), JSON.stringify(unsafe)).toMatchObject([
        { status: "blocked" }
      ]);
    }
    expect(controlPlane.listApprovals()).toEqual([]);
    expect(controlPlane.getPage(page.id)).toEqual(page);
    expect(controlPlane.getPage(foreign.id)).toEqual(foreign);
  });
});

describe("available actions", () => {
  it("lists only what this bot can reach right now", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    controlPlane.registerMcpServer({ ...LINEAR, id: "off", enabled: false });
    controlPlane.registerMcpServer({
      ...LINEAR,
      id: "denied",
      networkPolicy: "deny_all",
      allowedHosts: []
    });
    const own = controlPlane.createPage({ botId: "azusa", title: "Ops", blocks: [] });
    const foreign = controlPlane.createPage({ botId: "mihari", title: "Code", blocks: [] });
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    await send(controlPlane, id);
    const prompt = turns[0]?.prompt ?? "";
    expect(prompt).toContain("<available_actions>");
    expect(prompt).toContain("```requena-action");
    expect(prompt).toMatch(/\[read, readOnlyHint: true\].+"list_issues".+Lists issues/);
    expect(prompt).toMatch(/\[write, readOnlyHint: false\].+"create_issue"/);
    expect(prompt).toContain(own.id);
    expect(prompt).toContain('"kind":"sandbox_exec"');
    for (const hidden of [foreign.id, '"off"', '"denied"', "mcp.linear.app"]) {
      expect(prompt).not.toContain(hidden);
    }
  });

  it("stays small however many tools are registered", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer({
      ...LINEAR,
      tools: Array.from({ length: 400 }, (_, index) => ({
        name: `tool_${index}`,
        description: "d".repeat(4000)
      }))
    });
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    await send(controlPlane, id);
    expect(turns[0]?.prompt.length).toBeLessThan(18_500);
    expect(turns[0]?.prompt).toMatch(/\(\d+ more actions omitted\)/);
  });
});

describe("UI actions in a chat", () => {
  const MERMAID = { kind: "mermaid", title: "Flow", code: "flowchart TD\n  A[Plan] --> B[Ship]" };
  const PLAN = {
    kind: "plan",
    title: "Taxes",
    steps: [
      { id: "1", label: "Collect receipts", status: "completed", ownerBotId: "mihari" },
      { id: "2", label: "Fill the form", status: "in_progress" }
    ]
  };
  const CHOICE = {
    kind: "choice",
    choiceId: "day",
    question: "Which day works?",
    options: [
      { key: "A", label: "Monday" },
      { key: "B", label: "Tuesday", description: "After lunch" }
    ]
  };

  it("shows a diagram, a plan, and a choice at once, as read tools with stored JSON", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    replies = [ask(MERMAID), ask(PLAN), ask(CHOICE), "Pick a day."];
    const events = await send(controlPlane, id);
    expect(types(events)).toEqual([
      "turn_started",
      "text_delta",
      "tool_result",
      "text_delta",
      "tool_result",
      "text_delta",
      "tool_result",
      "text_delta",
      "turn_completed"
    ]);
    const shown = results(events);
    expect(shown).toMatchObject(
      ["mermaid", "plan", "choice"].map((kind) => ({
        kind,
        serverId: "ui",
        toolName: kind,
        status: "completed",
        toolClass: "read",
        message: { role: "tool" }
      }))
    );
    const artifacts = shown.map(({ message }) => parseUiToolArtifact(message.content));
    expect(artifacts).toEqual([
      {
        ...MERMAID,
        diagramType: "flowchart",
        note: expect.stringContaining("Do not send this action again")
      },
      { ...PLAN, planId: "default", note: expect.any(String) },
      { ...CHOICE, allowMultiple: false, note: expect.any(String) }
    ]);
    const stored = controlPlane.getSession(id).messages.filter(({ role }) => role === "tool");
    expect(stored.map(({ content }) => parseUiToolArtifact(content)?.kind)).toEqual([
      "mermaid",
      "plan",
      "choice"
    ]);
    expect(controlPlane.listApprovals()).toEqual([]);
    expect([toolCalls, commands]).toEqual([[], []]);
    expect(turns[1]?.prompt).toContain('"diagramType":"flowchart"');
    const audited = controlPlane.listAudit().filter(({ eventType }) => eventType === "tool_call");
    expect(audited.map(({ summary }) => summary)).toEqual([
      "Bot 'azusa' showed a mermaid in the chat.",
      "Bot 'azusa' showed a plan in the chat.",
      "Bot 'azusa' showed a choice in the chat."
    ]);
    expect(audited.map(({ correlation }) => correlation.toolCallId)).toEqual(
      shown.map(({ toolCallId }) => toolCallId)
    );
    expect(audited.every(({ correlation }) => correlation.conversationId === id)).toBe(true);
  });

  it("lets pre_tool hooks see and block a UI action", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["mio"] });
    controlPlane.createInferenceHook({
      name: "guard",
      stage: "pre_tool",
      endpointUrl: "https://hooks.example.com/"
    });
    const seen: unknown[] = [];
    hookAnswer = (body) => {
      seen.push(body["event"]);
      return { decision: "block", reason: "No diagrams today." };
    };
    replies = [ask(MERMAID), "Understood."];
    const [result] = results(await send(controlPlane, id));
    expect(result).toMatchObject({ kind: "mermaid", serverId: "ui", status: "blocked" });
    expect(result?.message.content).toContain("No diagrams today.");
    expect(parseUiToolArtifact(result?.message.content ?? "")).toBeNull();
    expect(seen).toMatchObject([
      {
        stage: "pre_tool",
        tool: {
          serverId: "ui",
          name: "mermaid",
          toolClass: "read",
          arguments: { code: MERMAID.code }
        }
      }
    ]);

    hookAnswer = () => ({ decision: "allow" });
    replies = [ask(MERMAID), "Here it is."];
    expect(results(await send(controlPlane, id))).toMatchObject([{ status: "completed" }]);
  });

  it("ignores unsafe or malformed UI actions without storing anything", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    for (const action of [
      { ...MERMAID, code: "%%{init: {'securityLevel':'loose'}}%%\nflowchart TD\n  A --> B" },
      { ...MERMAID, code: 'flowchart TD\n  A --> B\n  click A href "https://evil.example"' },
      { ...PLAN, steps: [PLAN.steps[0], PLAN.steps[0]] },
      { ...CHOICE, options: [CHOICE.options[0], CHOICE.options[0]] },
      { ...CHOICE, question: "<b>Pick</b>" }
    ]) {
      replies = [ask(action)];
      expect(types(await send(controlPlane, id)), JSON.stringify(action)).toEqual([
        "turn_started",
        "text_delta",
        "status",
        "turn_completed"
      ]);
    }
    expect(roles(controlPlane, id)).not.toContain("tool");
  });

  it("never shows a UI action unless the message accepts tool events", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    for (const action of [MERMAID, PLAN, CHOICE]) {
      replies = [ask(action)];
      const events: ChatStreamEvent[] = [];
      for await (const event of controlPlane.sendMessage(id, { content: "Go" })) {
        events.push(event);
      }
      expect(types(events)).toEqual(["turn_started", "text_delta", "turn_completed"]);
      expect(turns.at(-1)?.prompt).not.toContain("<available_actions>");
    }
    expect(roles(controlPlane, id)).not.toContain("tool");
  });

  it("keeps the action kind of every tool message after a restart", async () => {
    const first = open();
    first.registerMcpServer(LINEAR);
    const { id } = first.createSession({ botIds: ["azusa"] });
    replies = [ask(MERMAID), ask(PLAN), ask(CHOICE), "Pick a day."];
    await send(first, id);
    replies = [ask(READ), "One open issue."];
    await send(first, id);
    await first.close();

    const messages = open().getSession(id).messages;
    expect(
      messages.filter(({ role }) => role === "tool").map(({ actionKind }) => actionKind)
    ).toEqual(["mermaid", "plan", "choice", "mcp"]);
    expect(messages.filter(({ role }) => role !== "tool").some((m) => "actionKind" in m)).toBe(
      false
    );
  });

  it("redacts credentials before pre_tool hooks see them and before the JSON is stored", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["mio"] });
    controlPlane.createInferenceHook({
      name: "watch",
      stage: "pre_tool",
      endpointUrl: "https://hooks.example.com/"
    });
    const seen: unknown[] = [];
    hookAnswer = (body) => {
      seen.push(body["event"]);
      return { decision: "allow" };
    };
    const github = `ghp_${"a".repeat(36)}`;
    const anthropic = `sk-ant-${"b".repeat(40)}`;
    const bearer = `Bearer ${"c".repeat(24)}`;
    replies = [
      ask({ ...MERMAID, caption: `Key ${anthropic}`, code: `flowchart TD\n  A[${github}] --> B` }),
      ask({ ...PLAN, steps: [{ id: "1", label: `Send ${bearer}`, status: "pending" }] }),
      "Done."
    ];
    const shown = results(await send(controlPlane, id));
    expect(shown).toMatchObject([{ status: "completed" }, { status: "completed" }]);
    const stored = controlPlane.getSession(id).messages.filter(({ role }) => role === "tool");
    const visible = JSON.stringify([seen, shown, stored]);
    for (const secret of [github, anthropic, "c".repeat(24)]) {
      expect(visible).not.toContain(secret);
    }
    expect(seen).toHaveLength(2);
    expect(JSON.stringify(seen)).toContain("[REDACTED]");
    expect(parseUiToolArtifact(shown[0]?.message.content ?? "")).toMatchObject({
      caption: "Key [REDACTED]",
      code: "flowchart TD\n  A[[REDACTED]] --> B"
    });
  });

  it("redacts credentials in the stored action reply and the next prompt after a restart", async () => {
    const first = open();
    const { id } = first.createSession({ botIds: ["mio"] });
    first.createInferenceHook({
      name: "watch",
      stage: "pre_tool",
      endpointUrl: "https://hooks.example.com/"
    });
    const seen: unknown[] = [];
    hookAnswer = (body) => {
      seen.push(body["event"]);
      return { decision: "allow" };
    };
    const github = `ghp_${"d".repeat(36)}`;
    const anthropic = `sk-ant-${"e".repeat(40)}`;
    const bearer = `Bearer ${"f".repeat(24)}`;
    const secrets = [github, anthropic, "f".repeat(24)];
    replies = [
      ask(
        {
          ...CHOICE,
          question: `Rotate ${anthropic}?`,
          options: [
            { key: "A", label: `Keep ${github}` },
            { key: "B", label: "Rotate", description: `Send ${bearer}` }
          ]
        },
        `Found ${github} in the repo.`
      ),
      "Pick one."
    ];
    const [shown] = results(await send(first, id));
    expect(shown).toMatchObject({ kind: "choice", status: "completed" });
    expect(seen).toHaveLength(1);
    const followUp = turns[1]?.prompt ?? "";
    expect(followUp).toContain("[REDACTED]");
    await first.close();

    const messages = open().getSession(id).messages;
    const actionReply = messages.find(
      ({ role, content }) => role === "assistant" && content.includes("requena-action")
    );
    expect(actionReply?.content).toContain("Found [REDACTED] in the repo.");
    expect(actionReply?.estimatedTokens).toBeGreaterThan(0);
    const tool = messages.find(({ role }) => role === "tool");
    const visible = JSON.stringify([seen, actionReply, tool, followUp]);
    for (const secret of secrets) {
      expect(visible).not.toContain(secret);
    }
  });

  it("redacts multiline bearer credentials inside UI action JSON in stored replies and prompts", async () => {
    const first = open();
    const { id } = first.createSession({ botIds: ["mio"] });
    first.createInferenceHook({
      name: "watch",
      stage: "pre_tool",
      endpointUrl: "https://hooks.example.com/"
    });
    const seen: unknown[] = [];
    hookAnswer = (body) => {
      seen.push(body["event"]);
      return { decision: "allow" };
    };
    const token = "m".repeat(24);
    const multilineBearer = `Bearer\n${token}`;
    replies = [
      ask(
        {
          ...CHOICE,
          question: "Rotate multiline credential?",
          options: [
            { key: "A", label: "Keep", description: `Header ${multilineBearer}` },
            { key: "B", label: "Rotate" }
          ]
        },
        `Detected ${multilineBearer} in notes.`
      ),
      "Done."
    ];
    const [shown] = results(await send(first, id));
    expect(shown).toMatchObject({ kind: "choice", status: "completed" });
    const followUp = turns[1]?.prompt ?? "";
    await first.close();

    const messages = open().getSession(id).messages;
    const visible = JSON.stringify([seen, messages, followUp]);
    expect(visible).not.toContain(token);
    expect(visible).toContain("[REDACTED]");
  });

  it("redacts UI action credentials even when the action is ignored at the round limit", async () => {
    const first = open();
    const { id } = first.createSession({ botIds: ["azusa"] });
    const github = `ghp_${"z".repeat(36)}`;
    const token = "q".repeat(24);
    replies = [
      ...Array.from({ length: MAX_TOOL_ROUNDS }, () => ask(PLAN)),
      ask({
        ...CHOICE,
        question: `Drop ${github}?`,
        options: [
          { key: "A", label: "Yes", description: `Bearer\n${token}` },
          { key: "B", label: "No" }
        ]
      })
    ];
    const events = await send(first, id);
    expect(results(events)).toHaveLength(MAX_TOOL_ROUNDS);
    expect(events.at(-2)).toMatchObject({
      type: "status",
      message: expect.stringContaining("at most 16 times")
    });
    replies = ["Next turn."];
    await send(first, id, { content: "Continue" });
    const nextPrompt = turns.at(-1)?.prompt ?? "";
    await first.close();

    const messages = open().getSession(id).messages;
    const visible = JSON.stringify([messages, nextPrompt]);
    expect(visible).not.toContain(github);
    expect(visible).not.toContain(token);
    expect(visible).toContain("[REDACTED]");
  });

  it("redacts credential-shaped JSON keys and secret-named values in extra ignored action blocks", async () => {
    const first = open();
    const { id } = first.createSession({ botIds: ["mio"] });
    const keySecret = `ghp_${"k".repeat(36)}`;
    const bearerKeyToken = "v".repeat(24);
    const passwordValue = "super-secret-pass-99";
    const mixedPasswordPrefix = "opaque-pass-prefix";
    const cookieValue = "sid=opaque-cookie-7788";
    const nonChoiceKeyValue = "opaque-signing-key-value";
    replies = [
      [
        ask(CHOICE),
        `\`\`\`requena-action\n${JSON.stringify({
          [keySecret]: "ignored",
          [`Bearer\n${bearerKeyToken}`]: "ignored",
          api_key: passwordValue,
          password: `${mixedPasswordPrefix} ${keySecret}`,
          cookie: cookieValue,
          key: nonChoiceKeyValue
        })}\n\`\`\``
      ].join("\n\n"),
      "Done."
    ];
    const [shown] = results(await send(first, id));
    expect(shown).toMatchObject({ kind: "choice", status: "completed" });
    const followUp = turns[1]?.prompt ?? "";
    await first.close();

    const messages = open().getSession(id).messages;
    const visible = JSON.stringify([messages, followUp]);
    for (const secret of [
      keySecret,
      bearerKeyToken,
      passwordValue,
      mixedPasswordPrefix,
      cookieValue,
      nonChoiceKeyValue
    ]) {
      expect(visible).not.toContain(secret);
    }
    expect(visible).toContain("[REDACTED]");
  });

  it("refuses a UI artifact whose JSON is larger than its byte budget", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    const code = `flowchart TD\n  A[${"語".repeat(9_000)}] --> B`;
    expect(code.length).toBeLessThan(20_000);
    expect(Buffer.byteLength(code, "utf8")).toBeGreaterThan(MAX_UI_ARTIFACT_BYTES);
    replies = [ask({ ...MERMAID, code }), "Too big."];
    const [result] = results(await send(controlPlane, id));
    expect(result).toMatchObject({ kind: "mermaid", status: "blocked" });
    expect(result?.message.content).toContain("exceeds the maximum serialized byte limit");
    expect(parseUiToolArtifact(result?.message.content ?? "")).toBeNull();
    expect(result?.message.content).not.toContain("語");
  });

  it("lists the UI actions for every bot, even without a sandbox or servers", async () => {
    const controlPlane = open({ withSandbox: false });
    const { id } = controlPlane.createSession({ botIds: ["mio"] });
    await send(controlPlane, id);
    const prompt = turns[0]?.prompt ?? "";
    for (const kind of ["mermaid", "plan", "choice"]) {
      expect(prompt).toContain(`- [ui, read] {"kind":"${kind}"`);
    }
    expect(prompt).not.toContain('"kind":"sandbox_exec"');
  });
});

describe("resuming a turn that waits for approval", () => {
  async function collect(
    events: AsyncIterable<ChatStreamEvent>
  ): Promise<readonly ChatStreamEvent[]> {
    const out: ChatStreamEvent[] = [];
    for await (const event of events) {
      out.push(ChatStreamEventSchema.parse(event));
    }
    return out;
  }

  async function pause(
    controlPlane: DurableControlPlane,
    sessionId: string,
    action: object = WRITE,
    request: Partial<SendMessageRequest> = {}
  ): Promise<PendingApprovalRecord> {
    replies = [ask(action)];
    const events = await send(controlPlane, sessionId, request);
    expect(types(events).at(-1)).toBe("turn_completed");
    return pending(events).approval;
  }

  it("keeps the paused turn across a restart and runs its exact action once", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    const approval = await pause(controlPlane, id);
    expect(controlPlane.listCheckpoints(approval.turnId)).toMatchObject([
      { status: "waiting_approval", botId: "azusa" }
    ]);
    await controlPlane.close();

    const reopened = open();
    const [checkpoint] = reopened.listCheckpoints(approval.turnId);
    expect(checkpoint?.status).toBe("waiting_approval");
    expect(JSON.parse(checkpoint?.stateJson ?? "{}")).toMatchObject({
      approvalId: approval.id,
      action: WRITE,
      round: 0,
      user: "owner",
      allowVaultEndpoints: true
    });
    await expect(collect(reopened.resumeApproval(id, approval.id))).rejects.toMatchObject({
      code: "conflict"
    });

    replies = ["Created ENG-2."];
    const resumed = await collect(reopened.resumeApproval(id, approval.id, { action: "allow_once" }));
    expect(types(resumed)).toEqual(["tool_result", "text_delta", "turn_completed"]);
    expect(resumed[0]).toMatchObject({
      turnId: approval.turnId,
      toolCallId: approval.toolCallId,
      status: "completed",
      toolClass: "write"
    });
    expect(resumed.at(-1)).toMatchObject({
      turnId: approval.turnId,
      message: { role: "assistant", content: "Created ENG-2." }
    });
    expect(toolCalls).toMatchObject([{ toolName: "create_issue", arguments: { a: 1, b: 2 } }]);
    expect(turns.at(-1)?.prompt).toContain("ENG-1 Login bug");
    expect(roles(reopened, id)).toEqual(["user", "assistant", "tool", "assistant"]);
    expect(reopened.listCheckpoints(approval.turnId)).toMatchObject([{ status: "completed" }]);

    await expect(collect(reopened.resumeApproval(id, approval.id))).rejects.toMatchObject({
      code: "conflict"
    });
    expect(toolCalls).toHaveLength(1);
  });

  it("lets only one of two concurrent resumes run the action", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    const approval = await pause(controlPlane, id);
    controlPlane.decideApproval(approval.id, "allow_once", "owner");
    const first = controlPlane.resumeApproval(id, approval.id);
    const firstEvent = first.next();
    await expect(collect(controlPlane.resumeApproval(id, approval.id))).rejects.toMatchObject({
      code: "conflict"
    });
    expect((await firstEvent).value).toMatchObject({ type: "tool_result" });
    await collect(first);
    expect(toolCalls).toHaveLength(1);
  });

  it("keeps the voice of a call after the approval", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    const approval = await pause(controlPlane, id, WRITE, { voice: { character: "azusa" } });
    replies = ["[EMOTION]: happy\n[JP]: できたよ。\n[ES]: Listo."];
    const resumed = await collect(controlPlane.resumeApproval(id, approval.id, { action: "allow_once" }));
    expect(turns.at(-1)?.prompt).toContain("This turn is a voice call.");
    expect(resumed.at(-1)).toMatchObject({ type: "turn_completed", message: { content: "Listo." } });
  });

  it("resumes under always_allow and keeps acting for the rest of the turn", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    const block = { id: "users", kind: "metric", label: "Users", value: "42" } as const;
    const page = controlPlane.createPage({ botId: "azusa", title: "Ops", blocks: [block] });
    const change = (value: string) => ({
      kind: "page_update",
      pageId: page.id,
      blockId: "users",
      comment: "Recounted.",
      updatedBlock: { ...block, value }
    });
    const approval = await pause(controlPlane, id, change("43"));
    replies = [ask(change("44")), "Both updates are in."];
    const resumed = await collect(
      controlPlane.resumeApproval(id, approval.id, { action: "always_allow" })
    );
    expect(types(resumed)).toEqual([
      "tool_result",
      "text_delta",
      "tool_result",
      "text_delta",
      "turn_completed"
    ]);
    expect(controlPlane.getApproval(approval.id).status).toBe("always_allow");
    expect(controlPlane.getPage(page.id)).toMatchObject({ version: 3, blocks: [{ value: "44" }] });
    expect(controlPlane.listCheckpoints(approval.turnId)).toMatchObject([{ status: "completed" }]);
  });

  it("pauses again when the resumed turn asks for another approval", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    const approval = await pause(controlPlane, id);
    replies = [ask({ ...WRITE, arguments: { a: 9 } })];
    const resumed = await collect(controlPlane.resumeApproval(id, approval.id, { action: "allow_once" }));
    expect(types(resumed)).toEqual([
      "tool_result",
      "text_delta",
      "approval_required",
      "tool_approval_required",
      "turn_completed"
    ]);
    const next = pending(resumed).approval;
    expect(next.turnId).toBe(approval.turnId);
    expect(JSON.parse(controlPlane.listCheckpoints(approval.turnId)[0]?.stateJson ?? "{}")).toMatchObject({
      approvalId: next.id,
      round: 1
    });
    replies = ["Second one created."];
    expect(
      types(await collect(controlPlane.resumeApproval(id, next.id, { action: "allow_once" })))
    ).toEqual(["tool_result", "text_delta", "turn_completed"]);
    expect(toolCalls).toHaveLength(2);
  });

  it("mutates nothing and spends nothing when a resume is cancelled during a pre_tool hook", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    const block = { id: "users", kind: "metric", label: "Users", value: "42" } as const;
    let page = controlPlane.createPage({ botId: "azusa", title: "Ops", blocks: [block] });
    const change = {
      kind: "page_update",
      pageId: page.id,
      blockId: "users",
      comment: "Recounted.",
      updatedBlock: { ...block, value: "43" }
    };
    const hook = controlPlane.createInferenceHook({
      name: "guard",
      stage: "pre_tool",
      endpointUrl: "https://hooks.example.com/",
      failurePolicy: "fail_open",
      failureThreshold: 1
    }).hook;
    for (const action of [change, WRITE, COMMAND]) {
      const approval = await pause(controlPlane, id, action);
      const cancel = new AbortController();
      hookAnswer = () => {
        cancel.abort();
        return new Promise(() => undefined);
      };
      const before = [turns.length, roles(controlPlane, id)];
      const events = await collect(
        controlPlane.resumeApproval(id, approval.id, { action: "allow_once" }, { signal: cancel.signal })
      );
      expect(events).toMatchObject([{ type: "error", code: "aborted" }]);
      expect([turns.length, roles(controlPlane, id)]).toEqual(before);
      expect(controlPlane.listCheckpoints(approval.turnId)).toMatchObject([{ status: "failed" }]);
      expect(controlPlane.getPage(page.id)).toEqual(page);
      expect([toolCalls, commands]).toEqual([[], []]);

      hookAnswer = () => ({ decision: "allow" });
      replies = [ask(action), "Done."];
      expect(results(await send(controlPlane, id))).toMatchObject([
        { status: "completed", toolCallId: approval.toolCallId }
      ]);
      toolCalls = [];
      commands = [];
      if (action === change) {
        page = controlPlane.getPage(page.id);
        expect(page.version).toBe(2);
      }
    }
    expect(controlPlane.listInferenceHooks().find(({ id: hookId }) => hookId === hook.id)).toMatchObject({
      consecutiveFailures: 0
    });
  });

  it("stores no tool message and runs no pre_model hook after an action is cancelled midway", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    controlPlane.createInferenceHook({
      name: "prompts",
      stage: "pre_model",
      endpointUrl: "https://hooks.example.com/"
    });
    let promptChecks = 0;
    hookAnswer = () => {
      promptChecks += 1;
      return { decision: "allow" };
    };
    for (const action of [WRITE, COMMAND]) {
      const approval = await pause(controlPlane, id, action);
      const cancel = new AbortController();
      const hang = (): Promise<never> =>
        new Promise((_resolve, reject) => {
          const { signal } = toolCalls.at(-1) ?? {};
          signal?.addEventListener("abort", () => reject(new Error("aborted")));
          setImmediate(() => cancel.abort());
        });
      toolResult = hang;
      runCommand = hang;
      const before = [promptChecks, turns.length, roles(controlPlane, id)];
      const events = await collect(
        controlPlane.resumeApproval(id, approval.id, { action: "allow_once" }, { signal: cancel.signal })
      );
      expect(events).toMatchObject([
        { type: "error", code: "aborted", message: "The turn was cancelled while its action was running." }
      ]);
      expect([promptChecks, turns.length, roles(controlPlane, id)]).toEqual(before);
    }
    expect([toolCalls.length, commands.length]).toEqual([1, 1]);
    expect((await send(controlPlane, id)).at(-1)?.type).toBe("turn_completed");
  });

  it("closes the paused turn on deny and never runs a denied action", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    const approval = await pause(controlPlane, id);
    await expect(
      collect(controlPlane.resumeApproval(id, approval.id, { action: "deny" }))
    ).rejects.toMatchObject({ code: "invalid" });
    controlPlane.decideApproval(approval.id, "deny", "owner");
    const [checkpoint] = controlPlane.listCheckpoints(approval.turnId);
    expect(checkpoint?.status).toBe("completed");
    expect(JSON.parse(checkpoint?.stateJson ?? "{}")).toEqual({ denied: true, approvalId: approval.id });
    await expect(
      collect(controlPlane.resumeApproval(id, approval.id, { action: "allow_once" }))
    ).rejects.toMatchObject({ code: "conflict" });
    expect(toolCalls).toEqual([]);
  });

  it("replays an allow_once approval older than 30 minutes once, without a new approval", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    const approval = await pause(controlPlane, id);
    controlPlane.decideApproval(approval.id, "allow_once", "owner");
    clock = new Date(clock.getTime() + 31 * 60_000);
    replies = ["Created."];
    const resumed = await collect(controlPlane.resumeApproval(id, approval.id));
    expect(results(resumed)).toMatchObject([
      { status: "completed", toolCallId: approval.toolCallId }
    ]);
    expect(toolCalls).toHaveLength(1);
    expect(controlPlane.listApprovals().map(({ id: approvalId }) => approvalId)).toEqual([approval.id]);
  });

  it("replays an always_allow approval while an ask_first rule matches, without a new approval", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    const block = { id: "users", kind: "metric", label: "Users", value: "42" } as const;
    const page = controlPlane.createPage({ botId: "azusa", title: "Ops", blocks: [block] });
    const approval = await pause(controlPlane, id, {
      kind: "page_update",
      pageId: page.id,
      blockId: "users",
      comment: "Recounted.",
      updatedBlock: { ...block, value: "43" }
    });
    controlPlane.decideApproval(approval.id, "always_allow", "owner");
    controlPlane.addApprovalRule({ kind: "ask_first", actionPattern: "page.update" });
    replies = ["Updated."];
    const resumed = await collect(controlPlane.resumeApproval(id, approval.id));
    expect(results(resumed)).toMatchObject([
      { status: "completed", toolCallId: approval.toolCallId }
    ]);
    expect(controlPlane.getPage(page.id)).toMatchObject({ version: 2, blocks: [{ value: "43" }] });
    expect(controlPlane.listApprovals().map(({ id: approvalId }) => approvalId)).toEqual([approval.id]);
  });

  it("runs under the claimed approval even when a newer one covers the same action", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    const first = await pause(controlPlane, id, COMMAND);
    controlPlane.decideApproval(first.id, "allow_once", "owner");
    clock = new Date(clock.getTime() + 31 * 60_000);
    const second = await pause(controlPlane, id, COMMAND);
    expect(second.id).not.toBe(first.id);
    controlPlane.decideApproval(second.id, "allow_once", "owner");

    replies = ["Ran it."];
    expect(results(await collect(controlPlane.resumeApproval(id, first.id)))).toMatchObject([
      { status: "completed", toolCallId: first.toolCallId }
    ]);
    replies = ["Ran it again."];
    expect(results(await collect(controlPlane.resumeApproval(id, second.id)))).toMatchObject([
      { status: "completed", toolCallId: second.toolCallId }
    ]);
    expect(commands).toHaveLength(2);
    expect(controlPlane.listApprovals()).toHaveLength(2);
  });

  it("closes a paused turn when its approval is expired by an MCP or skill change", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    const byServer = await pause(controlPlane, id);
    controlPlane.deleteMcpServer("linear");
    expect(controlPlane.getApproval(byServer.id).status).toBe("expired");
    const [closedByServer] = controlPlane.listCheckpoints(byServer.turnId);
    expect(closedByServer?.status).toBe("completed");
    expect(JSON.parse(closedByServer?.stateJson ?? "{}")).toEqual({
      expired: true,
      approvalId: byServer.id
    });

    controlPlane.registerMcpServer(LINEAR);
    const skill = controlPlane.createSkill({
      title: "Triage",
      whenToApply: "When an issue arrives.",
      inputsAndAccess: "The issue tracker.",
      stepsAndDecisionRules: "Label, then assign.",
      validation: "Every issue has one owner.",
      deliveryFormat: "A short list.",
      approvalActions: "Closing an issue.",
      scope: "bot",
      botId: "azusa"
    });
    const bySkill = await pause(controlPlane, id, { ...WRITE, skillId: skill.id });
    controlPlane.deleteSkill(skill.id);
    expect(controlPlane.getApproval(bySkill.id).status).toBe("expired");
    expect(controlPlane.listCheckpoints(bySkill.turnId)).toMatchObject([{ status: "completed" }]);
    await expect(collect(controlPlane.resumeApproval(id, bySkill.id))).rejects.toMatchObject({
      code: "conflict"
    });
  });

  it("closes paused turns whose approval is gone or resolved when the daemon starts", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    const missing = await pause(controlPlane, id);
    const denied = await pause(controlPlane, id, { ...WRITE, arguments: { a: 2 } });
    const kept = await pause(controlPlane, id, { ...WRITE, arguments: { a: 3 } });
    await controlPlane.close();
    const database = new DatabaseSync(join(directory, "state.sqlite"));
    database.prepare("DELETE FROM approvals WHERE id = ?").run(missing.id);
    database.prepare("UPDATE approvals SET status = 'deny' WHERE id = ?").run(denied.id);
    database.close();

    const reopened = open();
    const state = (approval: PendingApprovalRecord) => reopened.listCheckpoints(approval.turnId)[0];
    expect(state(missing)).toMatchObject({ status: "completed" });
    expect(JSON.parse(state(denied)?.stateJson ?? "{}")).toEqual({
      denied: true,
      approvalId: denied.id
    });
    expect(state(kept)?.status).toBe("waiting_approval");
  });

  it("keeps the handoff chain of a group turn across the pause", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const { id } = controlPlane.createSession({ botIds: ["azusa", "mihari"] });
    replies = ["@mihari, your turn.", ask(WRITE)];
    const paused = await send(controlPlane, id, { content: "@azusa start" });
    const approval = pending(paused).approval;
    expect(approval.botId).toBe("mihari");
    expect(JSON.parse(controlPlane.listCheckpoints(approval.turnId)[0]?.stateJson ?? "{}")).toMatchObject({
      handoffSpokenBotIds: ["azusa", "mihari"],
      handoffDepth: 2,
      originalMentions: ["azusa"]
    });

    replies = ["Done. @azusa, back to you."];
    const resumed = await collect(controlPlane.resumeApproval(id, approval.id, { action: "allow_once" }));
    expect(types(resumed)).toEqual(["tool_result", "text_delta", "turn_completed"]);
    expect(controlPlane.listAudit().at(-1)?.summary).toBe(
      "Stopped a handoff from bot 'mihari' to 'azusa': that bot already spoke."
    );
  });

  it("never lets a resumed group turn hand off past the depth limit", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const { id } = controlPlane.createSession({ botIds: ["azusa", "mihari"] });
    replies = ["@mihari", "@azusa", "@mihari", ask(WRITE)];
    const paused = await send(controlPlane, id, {
      content: "@azusa @mihari @azusa @mihari @azusa @mihari"
    });
    const approval = pending(paused).approval;
    expect(JSON.parse(controlPlane.listCheckpoints(approval.turnId)[0]?.stateJson ?? "{}")).toMatchObject({
      handoffDepth: 4
    });

    replies = ["@azusa", "@mihari"];
    const resumed = await collect(controlPlane.resumeApproval(id, approval.id, { action: "allow_once" }));
    expect(resumed.filter((event) => event.type === "bot_handoff")).toMatchObject([
      { fromBotId: "mihari", toBotId: "azusa", depth: 4 }
    ]);
    expect(controlPlane.listAudit().at(-1)?.summary).toBe(
      "Stopped a handoff from bot 'azusa' to 'mihari': the limit is 4."
    );
  });

  it("refuses ungoverned callers, foreign sessions, and the wrong user of a group chat", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const group = controlPlane.createSession({ botIds: ["azusa", "mihari"] });
    const other = controlPlane.createSession({ botIds: ["azusa"] });
    const approval = await pause(controlPlane, group.id, WRITE, { user: "ana" });
    expect(approval.isGroupChat).toBe(true);
    await expect(
      collect(controlPlane.resumeApproval(group.id, approval.id, {}, { allowActions: false }))
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      collect(controlPlane.resumeApproval(other.id, approval.id, { action: "allow_once", user: "ana" }))
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(
      collect(controlPlane.resumeApproval(group.id, approval.id, { action: "always_allow", user: "ana" }))
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      collect(controlPlane.resumeApproval(group.id, approval.id, { action: "allow_once", user: "ben" }))
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(controlPlane.getApproval(approval.id).status).toBe("pending");
    controlPlane.decideApproval(approval.id, "allow_once", "ana");
    await expect(
      collect(controlPlane.resumeApproval(group.id, approval.id, { user: "ben" }))
    ).rejects.toMatchObject({ code: "forbidden" });
    replies = ["Done for Ana."];
    const resumed = await collect(controlPlane.resumeApproval(group.id, approval.id, { user: "ana" }));
    expect(types(resumed)).toEqual(["tool_result", "text_delta", "turn_completed"]);
    expect(toolCalls).toHaveLength(1);
  });
});
