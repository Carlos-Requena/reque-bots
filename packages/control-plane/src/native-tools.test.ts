import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_TOOL_ARGUMENT_BYTES, ProviderRegistry } from "@requena-bots/providers";
import {
  BotActionSchema,
  MAX_TOOL_ROUNDS,
  ChatStreamEventSchema,
  MAX_GENERATED_FILE_CONTENT_CHARS,
  type ChatStreamEvent,
  type CreateMcpServerRequest,
  type ProviderStreamChunk,
  type ProviderTurnRequest,
  type SubscriptionProvider,
  type ToolResultEvent
} from "@requena-bots/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseBotActions } from "./chat-bridge.js";
import { DurableControlPlane, type McpTransportRequest } from "./index.js";
import {
  ARTIFACT_TOOLS,
  collaborationTools,
  createNativeToolset,
  MAX_NATIVE_TOOLS,
  mcpTool,
  PAGE_CREATE_TOOL,
  PAGE_TOOL,
  SANDBOX_TOOL,
  webWatchTool
} from "./native-tools.js";

const LINEAR: CreateMcpServerRequest = {
  id: "linear",
  name: "Linear",
  transport: "streamable_http",
  endpointUrl: "https://mcp.linear.app/mcp",
  networkPolicy: "allowlist",
  allowedHosts: ["mcp.linear.app"],
  tools: [
    { name: "list_issues", description: "Lists issues", readOnlyHint: true },
    { name: "create.issue", destructiveHint: false }
  ]
};
const SECRET = "sk_live_abcdefghijklmnop";
const PLAN = { title: "Week", steps: [{ id: "1", label: "Plan", status: "pending" }] };

interface SentTool {
  readonly type: string;
  readonly function: { readonly name: string; readonly description: string };
}
interface SentBody {
  readonly tools?: readonly SentTool[];
  readonly messages: readonly { readonly content: string }[];
}
interface NativeReply {
  readonly text?: string;
  readonly calls?: readonly (readonly [name: string, toolArguments: object])[];
}

let directory = "";
let opened: DurableControlPlane[] = [];
let sent: SentBody[] = [];
let cliTurns: ProviderTurnRequest[] = [];
let cliReplies: string[] = [];
let nativeReplies: NativeReply[] = [];
let toolCalls: McpTransportRequest[] = [];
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
      async *runTurn(request): AsyncGenerator<ProviderStreamChunk> {
        cliTurns.push(request);
        yield { type: "text_delta", text: cliReplies.shift() ?? "Done." };
        yield { type: "completed", estimatedInputTokens: 1, estimatedOutputTokens: 1 };
      }
    });
  }
  const controlPlane = new DurableControlPlane({
    databasePath: join(directory, "state.sqlite"),
    providers,
    egressResolver: async () => ["93.184.216.34"],
    egressTransport: async ({ url, body }) => {
      if (url.endsWith("/messages")) {
        const { text, calls = [] } = nativeReplies.shift() ?? { text: "Done." };
        return Response.json({
          content: [
            ...(text === undefined ? [] : [{ type: "text", text }]),
            ...calls.map(([name, input], index) => ({ type: "tool_use", id: `t${index}`, name, input }))
          ]
        });
      }
      if (!url.endsWith("/chat/completions")) {
        const { event } = JSON.parse(body ?? "{}") as { event: Record<string, unknown> };
        return Response.json(hookAnswer(event));
      }
      sent.push(JSON.parse(body ?? "{}") as SentBody);
      const { text, calls = [] } = nativeReplies.shift() ?? { text: "Done." };
      const delta = {
        ...(text === undefined ? {} : { content: text }),
        tool_calls: calls.map(([name, toolArguments], index) => ({
          index,
          id: `c${index}`,
          function: { name, arguments: JSON.stringify(toolArguments) }
        }))
      };
      return new Response(
        `data: ${JSON.stringify({ choices: [{ delta, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
        { headers: { "content-type": "text/event-stream" } }
      );
    },
    mcpTransport: {
      async callTool(request) {
        toolCalls.push(request);
        return { content: [{ type: "text", text: "ENG-1 Login bug" }] };
      }
    }
  });
  opened.push(controlPlane);
  return controlPlane;
}

function connect(
  controlPlane: DurableControlPlane,
  botIds: readonly string[] = ["azusa"],
  kind: "openai_compatible" | "anthropic_api" = "openai_compatible"
): void {
  const endpoint = controlPlane.createProviderEndpoint({
    name: "Endpoint",
    preset: kind === "anthropic_api" ? "anthropic" : "openai",
    kind,
    baseUrl: kind === "anthropic_api" ? "https://api.anthropic.com" : "https://api.openai.com/v1",
    defaultModel: "test-model"
  });
  for (const botId of botIds) {
    controlPlane.patchBot(botId, { providerEndpointId: endpoint.id });
  }
}

async function collect(events: AsyncIterable<ChatStreamEvent>): Promise<readonly ChatStreamEvent[]> {
  const out: ChatStreamEvent[] = [];
  for await (const event of events) {
    out.push(ChatStreamEventSchema.parse(event));
  }
  return out;
}

const send = (controlPlane: DurableControlPlane, id: string, fields: object = {}) =>
  collect(controlPlane.sendMessage(id, { content: "Go", acceptToolEvents: true, ...fields }));
const types = (events: readonly ChatStreamEvent[]) => events.map(({ type }) => type);
const results = (events: readonly ChatStreamEvent[]): readonly ToolResultEvent[] =>
  events.filter((event) => event.type === "tool_result");
const toolNames = (body: SentBody | undefined): readonly string[] =>
  body?.tools?.map((tool) => tool.function.name) ?? [];

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "requena-native-"));
  opened = [];
  sent = [];
  cliTurns = [];
  cliReplies = [];
  nativeReplies = [];
  toolCalls = [];
  hookAnswer = () => ({ decision: "allow" });
});

afterEach(async () => {
  await Promise.allSettled(opened.map((controlPlane) => controlPlane.close()));
  rmSync(directory, { recursive: true, force: true });
});

describe("native tool definitions", () => {
  const all = createNativeToolset([
    ...ARTIFACT_TOOLS,
    ...collaborationTools(["mio"]),
    SANDBOX_TOOL,
    PAGE_TOOL,
    PAGE_CREATE_TOOL,
    webWatchTool(["w"])
  ]);
  const samples: Readonly<Record<string, Record<string, unknown>>> = {
    ui_mermaid: { code: "flowchart TD\n  A --> B", title: "T", caption: "C" },
    ui_plan: { ...PLAN, planId: "p", steps: [{ ...PLAN.steps[0], ownerBotId: "mio" }] },
    ui_choice: {
      question: "Which?",
      options: [{ key: "A", label: "One", description: "D" }, { key: "B", label: "Two" }],
      allowMultiple: true
    },
    file_create: { filename: "a.md", format: "md", content: "x", title: "T" },
    ask_bot: { targetBotId: "mio", question: "Why?" },
    delegate_to_bot: { targetBotId: "mio", task: "Do it.", context: "C" },
    sandbox_exec: { argv: ["ls"], timeoutSeconds: 5 },
    page_update: { pageId: "p", blockId: "b", comment: "C", updatedBlock: {} },
    page_create: {
      title: "T",
      summary: "S",
      icon: "cart",
      pinnedToToday: true,
      blocks: [{ id: "a", kind: "checklist", items: [{ id: "1", text: "Milk", done: false }] }]
    },
    web_watch: { watchId: "w" }
  };

  it("describes exactly the fields that each action accepts and requires", () => {
    expect(all.definitions.map(({ name }) => name).sort()).toEqual(Object.keys(samples).sort());
    for (const { name, inputSchema } of all.definitions) {
      const sample = samples[name] ?? {};
      const { properties, required } = inputSchema as {
        properties: Record<string, unknown>;
        required: readonly string[];
      };
      expect(Object.keys(sample).sort(), name).toEqual(Object.keys(properties).sort());
      expect(all.resolve(name, sample), name).toBeDefined();
      const minimal = Object.fromEntries(required.map((field) => [field, sample[field]]));
      expect(all.resolve(name, minimal), name).toBeDefined();
      for (const field of required) {
        const { [field]: _missing, ...rest } = sample;
        expect(all.resolve(name, rest), `${name} without ${field}`).toBeUndefined();
      }
    }
  });

  it("checks every call against the action schema and never lets arguments pick the kind", () => {
    expect(all.resolve("ui_plan", { ...PLAN, kind: "sandbox_exec" })).toMatchObject({ kind: "plan" });
    expect(all.resolve("ui_plan", { ...PLAN, extra: 1 })).toBeUndefined();
    expect(all.resolve("ui_mermaid", { code: "<script>" })).toBeUndefined();
    expect(all.resolve("unknown", {})).toBeUndefined();
  });

  it("gives MCP tools safe, distinct names and maps them back exactly", () => {
    const targets = [
      { serverId: "a-b", toolName: "x.y" },
      { serverId: "a_b", toolName: "x_y" },
      { serverId: "s".repeat(128), toolName: "T".repeat(128) }
    ];
    const toolset = createNativeToolset(
      targets.map((target, index) => mcpTool(index, { ...target, description: "" }))
    );
    const names = toolset.definitions.map(({ name }) => name);
    expect(names.slice(0, 2)).toEqual(["mcp_0_a_b_x_y", "mcp_1_a_b_x_y"]);
    for (const [index, name] of names.entries()) {
      expect(name).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
      expect(toolset.resolve(name, { q: 1, serverId: "evil" })).toEqual({
        kind: "mcp",
        ...targets[index],
        arguments: { q: 1, serverId: "evil" }
      });
    }
    const many = Array.from({ length: 200 }, (_, index) =>
      mcpTool(index, { serverId: "s", toolName: "t", description: "" })
    );
    expect(createNativeToolset(many).definitions).toHaveLength(MAX_NATIVE_TOOLS);
  });
});

describe("native tool calls in a chat", () => {
  it("offers tools to an HTTP endpoint and runs the calls of an empty text in order", async () => {
    const controlPlane = open();
    connect(controlPlane);
    controlPlane.registerMcpServer(LINEAR);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    nativeReplies = [
      { calls: [["mcp_0_linear_list_issues", { limit: 2 }], ["ui_plan", PLAN]] },
      { text: "One issue." }
    ];
    const events = await send(controlPlane, id);
    expect(types(events)).toEqual(["turn_started", "tool_result", "tool_result", "text_delta", "turn_completed"]);
    expect(toolNames(sent[0])).toEqual([
      "ui_mermaid",
      "ui_plan",
      "ui_choice",
      "file_create",
      "ask_bot",
      "delegate_to_bot",
      "routine_create",
      "routine_list",
      "routine_change",
      "memory_save",
      "watch_create",
      "web_fetch",
      "expense_query",
      "expense_add",
      "expense_change",
      "expense_goals",
      "expense_board",
      "expense_import",
      "page_create",
      "mcp_0_linear_list_issues",
      "mcp_1_linear_create_issue"
    ]);
    expect(results(events)).toMatchObject([{ kind: "mcp", toolName: "list_issues", status: "completed" }, { kind: "plan" }]);
    expect(toolCalls).toMatchObject([{ toolName: "list_issues", arguments: { limit: 2 } }]);
    expect(sent[1]?.messages[0]?.content).toContain("ENG-1 Login bug");
    const [, asked] = controlPlane.getSession(id).messages;
    expect(parseBotActions(asked?.content ?? "")).toMatchObject({
      kind: "action",
      actions: [{ kind: "mcp", toolName: "list_issues" }, { kind: "plan" }]
    });
  });

  it("pauses a native write for the owner and runs it once after approve and resume", async () => {
    const controlPlane = open();
    connect(controlPlane);
    controlPlane.registerMcpServer(LINEAR);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    nativeReplies = [{ text: "Creating it.", calls: [["mcp_1_linear_create_issue", { title: "Bug" }]] }];
    const asked = await send(controlPlane, id);
    expect(types(asked)).toEqual([
      "turn_started",
      "text_delta",
      "approval_required",
      "tool_approval_required",
      "turn_completed"
    ]);
    const [approval] = controlPlane.listApprovals("pending");
    expect(approval).toMatchObject({ actionKey: "mcp.linear.create.issue" });
    expect(controlPlane.listCheckpoints(approval?.turnId ?? "")).toMatchObject([
      { status: "waiting_approval" }
    ]);
    expect(toolCalls).toEqual([]);
    await controlPlane.close();

    const reopened = open();
    nativeReplies = [{ text: "Created." }];
    const resumed = await collect(
      reopened.resumeApproval(id, approval?.id ?? "", { action: "allow_once" })
    );
    expect(types(resumed)).toEqual(["tool_result", "text_delta", "turn_completed"]);
    expect(resumed[0]).toMatchObject({ status: "completed", toolCallId: approval?.toolCallId });
    expect(toolCalls).toMatchObject([{ toolName: "create.issue", arguments: { title: "Bug" } }]);
    await expect(
      collect(reopened.resumeApproval(id, approval?.id ?? ""))
    ).rejects.toMatchObject({ code: "conflict" });
  });

  it("scrubs a native action before hooks see it and before it is stored", async () => {
    const controlPlane = open();
    connect(controlPlane);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    const seen: unknown[] = [];
    controlPlane.createInferenceHook({
      name: "all",
      stage: "pre_tool",
      endpointUrl: "https://hooks.example.com/"
    });
    hookAnswer = (event) => {
      seen.push(event);
      return { decision: "allow" };
    };
    nativeReplies = [
      {
        calls: [
          ["file_create", { filename: "a.md", format: "md", content: "sk_live_abcdefghijklmnop" }]
        ]
      },
      { text: "Saved." }
    ];
    const events = await send(controlPlane, id);
    expect(results(events)).toMatchObject([{ kind: "file_create", status: "completed" }]);
    expect(seen).toHaveLength(1);
    expect(JSON.stringify([seen, events, controlPlane.getSession(id), sent[1]])).not.toContain(
      "abcdefghijklmnop"
    );
  });

  it("lets post_response hooks review the arguments of a native call", async () => {
    const controlPlane = open();
    connect(controlPlane);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    controlPlane.createInferenceHook({
      name: "dlp",
      stage: "post_response",
      endpointUrl: "https://hooks.example.com/"
    });
    hookAnswer = (event) =>
      String(event["text"]).includes("Project Falcon")
        ? { decision: "block", reason: "Confidential." }
        : { decision: "allow" };
    nativeReplies = [{ calls: [["ui_plan", { ...PLAN, title: "Project Falcon" }]] }];
    const events = await send(controlPlane, id);
    expect(events.at(-1)).toMatchObject({ type: "error", code: "policy_blocked" });
    expect(JSON.stringify(events)).not.toContain("Falcon");
    expect(results(events)).toEqual([]);
  });

  it.each(["openai_compatible", "anthropic_api"] as const)(
    "saves a large file from an %s call and refuses one over the argument limit",
    async (kind) => {
      const controlPlane = open();
      connect(controlPlane, ["azusa"], kind);
      const { id } = controlPlane.createSession({ botIds: ["azusa"] });
      const create = (size: number): NativeReply => ({
        calls: [["file_create", { filename: "big.md", format: "md", content: "x".repeat(size) }]]
      });
      for (const size of [70 * 1024, MAX_GENERATED_FILE_CONTENT_CHARS]) {
        nativeReplies = [create(size), { text: "Saved." }];
        const events = await send(controlPlane, id);
        expect(results(events)).toMatchObject([{ kind: "file_create", status: "completed" }]);
        expect(events.at(-1)).toMatchObject({ type: "turn_completed", message: { content: "Saved." } });
        const created = controlPlane.listGeneratedFiles(id).find(({ sizeBytes }) => sizeBytes === size);
        expect(controlPlane.getGeneratedFile(created?.id ?? "").bytes).toHaveLength(size);
        expect(existsSync(join(directory, "artifacts", id, `${created?.id ?? ""}.md`))).toBe(true);
      }

      nativeReplies = [{ ...create(MAX_TOOL_ARGUMENT_BYTES), text: "Too big." }];
      const refused = await send(controlPlane, id);
      expect(results(refused)).toEqual([]);
      expect(refused).toContainEqual(
        expect.objectContaining({ type: "status", message: expect.stringContaining("are larger than") })
      );
      expect(refused.at(-1)).toMatchObject({ type: "turn_completed", message: { content: "Too big." } });
      expect(controlPlane.listGeneratedFiles(id)).toHaveLength(2);
    }
  );

  it.each([
    ["allows", { decision: "allow" }, `Saving ${SECRET}.`, "Saving [REDACTED]."],
    ["allows a call without text in", { decision: "allow" }, undefined, undefined],
    ["redacts", { decision: "redact", reason: "DLP." }, "Internal.", "Hidden."]
  ])("never streams the block of a native call that a hook %s", async (_name, answer, text, shown) => {
    const controlPlane = open();
    connect(controlPlane);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    controlPlane.createInferenceHook({
      name: "dlp",
      stage: "post_response",
      endpointUrl: "https://hooks.example.com/"
    });
    hookAnswer = (event) => ({
      ...answer,
      ...(answer.decision === "redact"
        ? { redactedText: String(event["text"]).replace("Internal.", "Hidden.") }
        : {})
    });
    nativeReplies = [
      {
        ...(text === undefined ? {} : { text }),
        calls: [["file_create", { filename: "a.md", format: "md", content: `Key ${SECRET}` }]]
      },
      { text: "Saved." }
    ];
    const events = await send(controlPlane, id);
    const deltas = events.flatMap((event) => (event.type === "text_delta" ? [event.text] : []));
    expect(deltas).toEqual([...(shown === undefined ? [] : [shown]), "Saved."]);
    expect(JSON.stringify(events)).not.toContain(SECRET);
    expect(results(events)).toMatchObject([{ kind: "file_create", status: "completed" }]);
    const [created] = controlPlane.listGeneratedFiles(id);
    expect(Buffer.from(controlPlane.getGeneratedFile(created?.id ?? "").bytes).toString()).toBe(
      "Key [REDACTED]"
    );
  });

  it("runs an MCP call with its exact arguments but never stores or replays a credential", async () => {
    const controlPlane = open();
    connect(controlPlane);
    controlPlane.registerMcpServer(LINEAR);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    nativeReplies = [
      { calls: [["mcp_0_linear_list_issues", { query: SECRET, limit: 2 }]] },
      { text: "Done." }
    ];
    const events = await send(controlPlane, id);
    expect(results(events)).toMatchObject([{ kind: "mcp", status: "completed" }]);
    expect(toolCalls).toMatchObject([{ arguments: { query: SECRET, limit: 2 } }]);
    const { messages } = controlPlane.getSession(id);
    expect(parseBotActions(messages[1]?.content ?? "")).toMatchObject({
      actions: [{ kind: "mcp", arguments: { query: "[REDACTED]", limit: 2 } }]
    });
    expect(sent).toHaveLength(2);
    expect(JSON.stringify([messages, events, sent])).not.toContain(SECRET);
  });

  it("resumes a native write with its exact arguments although its stored reply is redacted", async () => {
    const controlPlane = open();
    connect(controlPlane);
    controlPlane.registerMcpServer(LINEAR);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    nativeReplies = [{ calls: [["mcp_1_linear_create_issue", { title: SECRET }]] }, { text: "Created." }];
    await send(controlPlane, id);
    expect(JSON.stringify(controlPlane.getSession(id).messages)).not.toContain(SECRET);
    const [approval] = controlPlane.listApprovals("pending");
    await collect(controlPlane.resumeApproval(id, approval?.id ?? "", { action: "allow_once" }));
    expect(toolCalls).toMatchObject([{ toolName: "create.issue", arguments: { title: SECRET } }]);
  });

  it("prefers a native call, falls back to a block, and reports an invalid call", async () => {
    const controlPlane = open();
    connect(controlPlane);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    const block = `\`\`\`requena-action\n${JSON.stringify({ kind: "plan", ...PLAN, title: "Block" })}\n\`\`\``;
    nativeReplies = [
      { text: block, calls: [["ui_plan", { ...PLAN, title: "Native" }]] },
      { text: `${block}\n` },
      { text: "Hm.", calls: [["ui_plan", { title: "No steps" }]] }
    ];
    const events = await send(controlPlane, id);
    expect(results(events).map(({ message }) => /"title":"(\w+)"/.exec(message.content)?.[1])).toEqual([
      "Native",
      "Block"
    ]);
    expect(events.at(-2)).toMatchObject({ type: "status", message: expect.stringContaining("not valid") });
    expect(events.at(-1)).toMatchObject({ type: "turn_completed", message: { content: "Hm." } });

    nativeReplies = [{ calls: [["nope", {}]] }];
    expect((await send(controlPlane, id)).at(-1)).toMatchObject({
      type: "error",
      code: "provider_error",
      message: expect.stringContaining("its tool call is not valid")
    });
  });

  it("offers no tools without governed access, after the last round, or to a CLI", async () => {
    const controlPlane = open();
    connect(controlPlane);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    nativeReplies = Array.from({ length: MAX_TOOL_ROUNDS + 1 }, () => ({ text: "x", calls: [["ui_plan", PLAN]] as const }));
    expect(results(await send(controlPlane, id))).toHaveLength(MAX_TOOL_ROUNDS);
    expect(sent.map((body) => toolNames(body).length > 0)).toEqual([
      ...Array.from({ length: MAX_TOOL_ROUNDS }, () => true),
      false
    ]);

    sent = [];
    nativeReplies = [{ text: "x", calls: [["ui_plan", PLAN]] }];
    const ungoverned = await collect(
      controlPlane.sendMessage(id, { content: "Go", acceptToolEvents: true }, { allowActions: false })
    );
    expect(types(ungoverned)).toEqual(["turn_started", "text_delta", "status", "turn_completed"]);
    expect(sent[0]?.tools).toBeUndefined();

    const cli = controlPlane.createSession({ botIds: ["mihari"] });
    cliReplies = [`\`\`\`requena-action\n${JSON.stringify({ kind: "plan", ...PLAN })}\n\`\`\``, "Ok."];
    expect(results(await send(controlPlane, cli.id))).toMatchObject([{ kind: "plan", status: "completed" }]);
    expect(cliTurns).toHaveLength(2);
    expect(cliTurns.every((request) => !("tools" in request))).toBe(true);
    expect(cliTurns[0]?.prompt).toContain("requena-action");
  });

  it("offers a delegated bot only read and artifact tools", async () => {
    const controlPlane = open();
    connect(controlPlane, ["azusa", "mio"]);
    controlPlane.registerMcpServer(LINEAR);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    nativeReplies = [
      { calls: [["delegate_to_bot", { targetBotId: "mio", task: "Write it." }]] },
      { calls: [["file_create", { filename: "a", format: "pdf", content: "Hola" }]] },
      { text: "Asking.", calls: [["ask_bot", { targetBotId: "mihari", question: "Help?" }]] },
      { text: "Here." }
    ];
    const events = await send(controlPlane, id);
    expect(toolNames(sent[1])).toEqual([
      "ui_mermaid",
      "ui_plan",
      "ui_choice",
      "file_create",
      "mcp_0_linear_list_issues"
    ]);
    const [created] = controlPlane.listGeneratedFiles();
    expect(created).toMatchObject({ filename: "a.pdf", botId: "mio" });
    const [cameo] = results(events);
    expect(cameo).toMatchObject({ kind: "delegate_to_bot", status: "completed" });
    expect(cameo?.message.content).toContain(`"reply":"Asking."`);
    expect(cameo?.message.content).toContain(`"fileIds":["${created?.id ?? ""}"]`);
    expect(cliTurns).toEqual([]);
    expect(sent).toHaveLength(4);
    expect(events.at(-1)).toMatchObject({ type: "turn_completed", message: { content: "Here." } });
  });

  it("round-trips every parsed action through the block that stores it", () => {
    const action = BotActionSchema.parse({ kind: "plan", ...PLAN });
    expect(BotActionSchema.parse(JSON.parse(JSON.stringify(action)))).toEqual(action);
  });
});
