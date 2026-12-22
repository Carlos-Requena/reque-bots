import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ProviderRegistry } from "@requena-bots/providers";
import {
  CameoArtifactSchema,
  ChatStreamEventSchema,
  type CameoArtifact,
  type ChatStreamEvent,
  type CreateMcpServerRequest,
  type MessageRecord,
  type ProviderStreamChunk,
  type ProviderTurnRequest,
  type SubscriptionProvider,
  type ToolResultEvent
} from "@requena-bots/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_UI_ARTIFACT_BYTES } from "./chat-bridge.js";
import { serializeCameo } from "./collaboration.js";
import { DurableControlPlane, type McpTransportRequest } from "./index.js";

const SECRET = "sk_live_abcdefghijklmnop";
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
const READ = { kind: "mcp", serverId: "linear", toolName: "list_issues", arguments: {} };
const FILE = { kind: "file_create", filename: "table.csv", format: "csv", content: "a,b\n1,2" };
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48]);

const consult = (question = "How much?", targetBotId = "mihari"): object => ({
  kind: "ask_bot",
  targetBotId,
  question
});
const delegate = (task = "Sum the expenses.", fields: object = {}): object => ({
  kind: "delegate_to_bot",
  targetBotId: "mihari",
  task,
  ...fields
});
const act = (action: object, text = "On it."): string =>
  `${text}\n\n\`\`\`requena-action\n${JSON.stringify(action)}\n\`\`\``;

type Script = (request: ProviderTurnRequest) => string | Promise<string>;

let directory = "";
let opened: DurableControlPlane[] = [];
let turns: ProviderTurnRequest[] = [];
let toolCalls: McpTransportRequest[] = [];
let commands: unknown[] = [];
let scripts: Record<string, (string | Script)[]> = {};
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
        turns.push(request);
        const next = scripts[request.bot.id]?.shift() ?? "Done.";
        const text = typeof next === "string" ? next : await next(request);
        yield { type: "text_delta", text };
        yield { type: "completed", estimatedInputTokens: 10, estimatedOutputTokens: 1 };
      }
    });
  }
  const controlPlane = new DurableControlPlane({
    databasePath: join(directory, "state.sqlite"),
    providers,
    egressResolver: async () => ["93.184.216.34"],
    egressTransport: async ({ body }) => {
      const { event } = JSON.parse(body ?? "{}") as { event: Record<string, unknown> };
      return Response.json(hookAnswer(event));
    },
    mcpTransport: {
      async callTool(request) {
        toolCalls.push(request);
        return { content: [{ type: "text", text: "ENG-1 Login bug" }] };
      }
    },
    resolveWorkingDirectory: () => directory,
    sandboxExecutor: async (...command) => {
      commands.push(command);
      return { exitCode: 0, stdout: "", stderr: "", isTruncated: false };
    }
  });
  controlPlane.loadSandboxZones();
  opened.push(controlPlane);
  return controlPlane;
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
const results = (events: readonly ChatStreamEvent[]): readonly ToolResultEvent[] =>
  events.filter((event) => event.type === "tool_result");
const cameoOf = (message: Pick<MessageRecord, "content"> | undefined): CameoArtifact =>
  CameoArtifactSchema.parse(
    JSON.parse(message?.content.slice(message.content.indexOf("\n\n") + 2) ?? "")
  );
const promptsOf = (botId: string): readonly string[] =>
  turns.filter(({ bot }) => bot.id === botId).map(({ prompt }) => prompt);

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "requena-collaboration-"));
  opened = [];
  turns = [];
  toolCalls = [];
  commands = [];
  scripts = {};
  hookAnswer = () => ({ decision: "allow" });
});

afterEach(async () => {
  await Promise.allSettled(opened.map((controlPlane) => controlPlane.close()));
  rmSync(directory, { recursive: true, force: true });
});

describe("ask_bot", () => {
  it("answers with the persona and memory of the other bot and stores one cameo", async () => {
    const controlPlane = open();
    controlPlane.addBotMemory("mihari", { category: "rule", content: "Always round to euros." });
    controlPlane.addBotMemory("azusa", { category: "rule", content: "Private to Azusa." });
    controlPlane.createSkill({
      scope: "bot",
      botId: "mihari",
      title: "Expense audit",
      whenToApply: "Money questions",
      inputsAndAccess: "None",
      stepsAndDecisionRules: "Add up",
      validation: "Check twice",
      deliveryFormat: "One line",
      approvalActions: "None"
    });
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    scripts = { azusa: [act(consult(`Total for ${SECRET}?`)), "It is 42."], mihari: [`42 euros, ${SECRET}`] };
    const events = await send(controlPlane, id);
    expect(events.map(({ type }) => type)).toEqual([
      "turn_started",
      "text_delta",
      "status",
      "tool_result",
      "text_delta",
      "turn_completed"
    ]);
    expect(events[2]).toMatchObject({ message: "Consulting Mihari..." });
    const [result] = results(events);
    expect(result).toMatchObject({
      kind: "ask_bot",
      serverId: "bots",
      toolName: "ask_bot",
      toolClass: "read",
      status: "completed"
    });
    expect(cameoOf(result?.message)).toEqual({
      kind: "cameo",
      mode: "ask",
      fromBotId: "azusa",
      targetBotId: "mihari",
      targetBotName: "Mihari",
      prompt: "Total for [REDACTED]?",
      reply: "42 euros, [REDACTED]",
      durationMs: expect.any(Number),
      fileIds: []
    });
    expect(events.at(-1)).toMatchObject({ providerInputTokens: 30, providerOutputTokens: 3 });

    const [prompt = ""] = promptsOf("mihari");
    expect(prompt).toContain("You are Mihari");
    expect(prompt).toContain("Always round to euros.");
    expect(prompt).toContain("Expense audit");
    expect(prompt).not.toMatch(/Private to Azusa|<available_actions>|abcdefghijklmnop/);
    expect(controlPlane.listAudit().map(({ summary }) => summary)).toContain(
      "Bot 'azusa' asked bot 'mihari', which created 0 file(s)."
    );

    await controlPlane.close();
    const stored = open().getSession(id).messages;
    expect(stored.map(({ role }) => role)).toEqual(["user", "assistant", "tool", "assistant"]);
    expect(stored[2]?.actionKind).toBe("ask_bot");
    expect(cameoOf(stored[2]).reply).toContain("42 euros");
    expect(JSON.stringify(stored)).not.toContain("abcdefghijklmnop");
  });

  it("never runs an action that the asked bot writes in its answer", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    scripts = { azusa: [act(consult()), "Ok."], mihari: [act(READ)] };
    expect(results(await send(controlPlane, id))).toHaveLength(1);
    expect(toolCalls).toEqual([]);
    expect(promptsOf("mihari")).toHaveLength(1);
  });

  it("offers the other bots by id, name, and role", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    await send(controlPlane, id);
    const [prompt = ""] = promptsOf("azusa");
    expect(prompt).toContain("mihari = Mihari (Tech, data, expenses & automations)");
    expect(prompt).toContain("mio = Mio (Documents, research, study & writing)");
    expect(prompt).not.toContain("azusa = Azusa");
  });

  it("refuses itself, an unknown bot, and a failing one, and keeps the turn going", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    scripts = {
      azusa: [act(consult("Me?", "azusa")), act(consult("Who?", "ghost")), act(consult()), "Fine."],
      mihari: [
        () => {
          throw new Error(`upstream /Users/owner ${SECRET}`);
        }
      ]
    };
    const events = await send(controlPlane, id);
    expect(results(events).map(({ status }) => status)).toEqual(["blocked", "blocked", "blocked"]);
    const texts = results(events).map(({ message }) => message.content);
    expect(texts[0]).toContain("cannot ask or delegate to itself");
    expect(texts[1]).toContain("There is no bot 'ghost'. Available bots: mihari, mio.");
    expect(texts[2]).toContain("Mihari could not answer right now.");
    expect(JSON.stringify(events)).not.toMatch(/Users\/owner|abcdefghijklmnop/);
    expect(events.at(-1)).toMatchObject({ type: "turn_completed", message: { content: "Fine." } });
  });
});

describe("delegate_to_bot", () => {
  it("lets the other bot read and create files, and lists its files in the cameo", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    scripts = {
      azusa: [act(delegate("Export issues.", { context: "Only bugs." })), "Here is the table."],
      mihari: [`${act(READ)}\n${act(FILE)}`, act(READ), act(READ), act(READ), "Exported one issue."]
    };
    const events = await send(controlPlane, id);
    expect(events.find(({ type }) => type === "status")).toMatchObject({
      message: "Delegating to Mihari..."
    });
    expect(results(events)).toHaveLength(1);
    const cameo = cameoOf(results(events)[0]?.message);
    const [created] = controlPlane.listGeneratedFiles(id);
    const [asked] = controlPlane.getSession(id).messages.filter(({ role }) => role === "assistant");
    expect(created).toMatchObject({ botId: "mihari", filename: "table.csv", messageId: asked?.id });
    expect(cameo).toMatchObject({
      mode: "delegate",
      prompt: "Export issues.\n\nContext:\nOnly bugs.",
      reply: "Exported one issue.",
      fileIds: [created?.id]
    });
    expect(toolCalls).toHaveLength(4);
    const prompts = promptsOf("mihari");
    expect(prompts).toHaveLength(5);
    expect(prompts[0]).toContain("list_issues");
    expect(prompts[0]).not.toMatch(/create_issue|"ask_bot"|"delegate_to_bot"|"sandbox_exec"/);
    expect(prompts[1]).toContain("ENG-1 Login bug");
    expect(prompts[4]).not.toContain("<available_actions>");
    expect(controlPlane.getSession(id).messages).toHaveLength(4);
    expect(controlPlane.listApprovals()).toEqual([]);
  });

  it.each([
    ["another ask", consult("Help?", "mio")],
    ["another delegation", { kind: "delegate_to_bot", targetBotId: "mio", task: "Do it." }],
    ["a sandbox command", { kind: "sandbox_exec", argv: ["id"] }],
    ["an MCP write", { ...READ, toolName: "create_issue" }]
  ])("refuses %s without an approval or a paused turn", async (_name, action) => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    scripts = { azusa: [act(delegate()), "Proposal noted."], mihari: [act(action), "I propose it."] };
    const events = await send(controlPlane, id);
    expect(events.map(({ type }) => type)).not.toContain("approval_required");
    expect(events.at(-1)).toMatchObject({ type: "turn_completed", message: { content: "Proposal noted." } });
    expect(cameoOf(results(events)[0]?.message).reply).toBe("I propose it.");
    expect(promptsOf("mihari")[1]).toContain("Describe the change as a proposal");
    expect([toolCalls, commands, controlPlane.listApprovals()]).toEqual([[], [], []]);
    expect(promptsOf("mio")).toEqual([]);
  });

  it("refuses page updates even under a standing rule, and reads that an ask_first rule covers", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const block = { id: "users", kind: "metric", label: "Users", value: "42" } as const;
    const page = controlPlane.createPage({ botId: "mihari", title: "Ops", blocks: [block] });
    controlPlane.addApprovalRule({ kind: "allow_automatically", actionPattern: "page.update" });
    controlPlane.addApprovalRule({ kind: "ask_first", actionPattern: "mcp.linear.*" });
    const { id } = controlPlane.createSession({ botIds: ["azusa", "mihari"] });
    scripts = {
      azusa: [act(delegate()), "Ok."],
      mihari: [
        act({ kind: "page_update", pageId: page.id, blockId: "users", comment: "Hi" }),
        act(READ),
        "Blocked twice."
      ]
    };
    const events = await send(controlPlane, id);
    expect(cameoOf(results(events)[0]?.message).reply).toBe("Blocked twice.");
    expect(promptsOf("mihari")[2]?.match(/Result of \w+\.\w+ \(blocked\)/g)).toHaveLength(2);
    expect(controlPlane.getPage(page.id)).toEqual(page);
    expect([toolCalls, controlPlane.listApprovals()]).toEqual([[], []]);
  });

  it("ends the access of the helping bot with its task, while the turn goes on", async () => {
    const controlPlane = open();
    controlPlane.registerMcpServer(LINEAR);
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    const readAsMihari = ({ turnId }: ProviderTurnRequest) =>
      controlPlane
        .invokeMcpTool("linear", {
          sessionId: id,
          turnId,
          toolCallId: `probe_${toolCalls.length}`,
          botId: "mihari",
          toolName: "list_issues"
        })
        .then(({ status }) => status, String);
    scripts = { azusa: [act(delegate()), readAsMihari], mihari: [readAsMihari] };
    const events = await send(controlPlane, id);
    expect(cameoOf(results(events)[0]?.message).reply).toBe("completed");
    expect(events.at(-1)).toMatchObject({
      message: { content: expect.stringContaining("is not in this session") }
    });
  });

  it("stops the other bot and ends as aborted when the client leaves", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    let isAborted = false;
    const reached = new Promise<void>((resolve) => {
      scripts = {
        azusa: [act(delegate())],
        mihari: [
          ({ signal }) =>
            new Promise((finish) => {
              signal?.addEventListener("abort", () => {
                isAborted = true;
                finish(act(FILE));
              });
              resolve();
            })
        ]
      };
    });
    const stream = controlPlane.sendMessage(id, { content: "Go", acceptToolEvents: true });
    const { value: started } = await stream.next();
    await reached;
    await stream.return();
    expect(isAborted).toBe(true);
    expect(controlPlane.listGeneratedFiles()).toEqual([]);
    expect(controlPlane.getSession(id).messages.map(({ role }) => role)).toEqual(["user", "assistant"]);
    expect(controlPlane.listCheckpoints(started?.turnId ?? "")).toMatchObject([
      { status: "failed", stateJson: expect.stringContaining("cancelled") }
    ]);
  });

  it.each(["a provider error", "a hook block", "an abort"])(
    "deletes the files of a delegation that ends in %s",
    async (failure) => {
      const controlPlane = open();
      const { id } = controlPlane.createSession({ botIds: ["azusa"] });
      controlPlane.createInferenceHook({
        name: "dlp",
        stage: "post_response",
        endpointUrl: "https://hooks.example.com/"
      });
      hookAnswer = (event) =>
        event["text"] === "Leak" ? { decision: "block", reason: "No." } : { decision: "allow" };
      const savedFiles = (): readonly string[] => readdirSync(join(directory, "artifacts", id));
      const seen: unknown[] = [];
      let leave = (): void => undefined;
      scripts = {
        azusa: [act(delegate()), "Fine."],
        mihari: [
          act(FILE),
          act({ ...FILE, filename: "second.csv" }),
          ({ signal }) => {
            seen.push(controlPlane.listGeneratedFiles(id).length, savedFiles().length);
            if (failure === "a provider error") {
              throw new Error("down");
            }
            if (failure === "a hook block") {
              return "Leak";
            }
            return new Promise((finish) => {
              signal?.addEventListener("abort", () => finish("Late."));
              leave();
            });
          }
        ]
      };
      const stream = controlPlane.sendMessage(id, { content: "Go", acceptToolEvents: true });
      if (failure === "an abort") {
        const reached = new Promise<void>((resolve) => {
          leave = resolve;
        });
        await stream.next();
        await reached;
        await stream.return();
      } else {
        const events = await collect(stream);
        expect(results(events)).toMatchObject([{ kind: "delegate_to_bot", status: "blocked" }]);
        expect(events.at(-1)).toMatchObject({ type: "turn_completed", message: { content: "Fine." } });
      }
      expect(seen).toEqual([2, 2]);
      expect(controlPlane.listGeneratedFiles(id)).toEqual([]);
      expect(savedFiles()).toEqual([]);
    }
  );

  it("hides a cameo with files from ungoverned prompts and compaction summaries", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    scripts = {
      azusa: [act(delegate()), "Here.", act(consult()), "Ok."],
      mihari: [act(FILE), "Severance is 4242.", "Plain answer."]
    };
    await send(controlPlane, id);
    await send(controlPlane, id);
    const [created] = controlPlane.listGeneratedFiles(id);
    const [withFile, withoutFile] = controlPlane
      .getSession(id)
      .messages.filter(({ role }) => role === "tool");
    expect(cameoOf(withFile)).toMatchObject({ reply: "Severance is 4242.", fileIds: [created?.id] });
    expect(cameoOf(withoutFile).fileIds).toEqual([]);

    await collect(
      controlPlane.sendMessage(id, { content: "And?" }, { allowActions: false, allowAttachments: false })
    );
    const ungoverned = promptsOf("azusa").at(-1) ?? "";
    expect(ungoverned).toContain("[A bot created a private file here.]");
    expect(ungoverned).toContain("Plain answer.");
    expect(ungoverned).not.toMatch(/Severance|4242/);
    expect(ungoverned).not.toContain(created?.id);

    const other = controlPlane.createSession({ botIds: ["azusa"] });
    scripts = { azusa: [act(delegate()), "Here."], mihari: [act(FILE), "Severance is 4242."] };
    await send(controlPlane, other.id);
    const { session } = await controlPlane.compactSession(other.id);
    expect(session.compactedSummary).toContain("private file");
    expect(session.compactedSummary).not.toMatch(/Severance|4242|fileIds|file_/);
  });

  it("runs every hook stage for the helping bot and obeys a block", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    const seen: string[] = [];
    for (const stage of ["pre_model", "pre_tool", "post_response"] as const) {
      controlPlane.createInferenceHook({ name: stage, stage, endpointUrl: "https://hooks.example.com/" });
    }
    hookAnswer = (event) => {
      const isBrief = String(event["prompt"]).includes("You are Mihari");
      seen.push(isBrief ? "mihari" : String(event["stage"]));
      return isBrief ? { decision: "block", reason: "No delegation." } : { decision: "allow" };
    };
    scripts = { azusa: [act(delegate()), "Ok."] };
    const [result] = results(await send(controlPlane, id));
    expect(seen).toEqual(["pre_model", "post_response", "pre_tool", "mihari", "pre_model", "post_response"]);
    expect(result).toMatchObject({ status: "blocked" });
    expect(result?.message.content).toContain("No delegation.");
    expect(promptsOf("mihari")).toEqual([]);

    hookAnswer = (event) =>
      event["stage"] === "post_response" && event["text"] === "Internal: 42"
        ? { decision: "redact", redactedText: "Hidden", reason: "Internal." }
        : { decision: "allow" };
    scripts = { azusa: [act(delegate()), "Ok."], mihari: ["Internal: 42"] };
    expect(cameoOf(results(await send(controlPlane, id))[0]?.message).reply).toBe("Hidden");
  });

  it("passes attachments on only when the turn itself may see them", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    const attachments = [
      { name: "receipt.png", mimeType: "image/png", dataBase64: PNG.toString("base64") }
    ];
    scripts = { azusa: [act(consult()), "Ok."] };
    await send(controlPlane, id, { attachments });
    expect(promptsOf("mihari")[0]).toContain("receipt.png");
    expect(turns.find(({ bot }) => bot.id === "mihari")?.attachments).toHaveLength(1);

    turns = [];
    scripts = { azusa: [act(consult()), "Ok."] };
    await collect(
      controlPlane.sendMessage(
        id,
        { content: "Go", acceptToolEvents: true },
        { allowAttachments: false }
      )
    );
    expect(promptsOf("mihari")).toHaveLength(1);
    expect(promptsOf("mihari")[0]).not.toContain("receipt.png");
    expect(turns.find(({ bot }) => bot.id === "mihari")?.attachments).toBeUndefined();
  });
});

describe("serializeCameo", () => {
  const cameo = (prompt: string, reply: string): CameoArtifact => ({
    kind: "cameo",
    mode: "delegate",
    fromBotId: "azusa",
    targetBotId: "mio",
    targetBotName: "Mio",
    prompt,
    reply,
    durationMs: 5,
    fileIds: ["file_1"]
  });

  it.each([
    ["ASCII", "x"],
    ["multi-byte text", "🐐"],
    ["text that JSON escapes", '"\\\n\u0001']
  ])("cuts long %s to valid JSON within the limit", (_name, unit) => {
    const text = serializeCameo(cameo(unit.repeat(10_000), unit.repeat(40_000)), MAX_UI_ARTIFACT_BYTES);
    const bytes = Buffer.byteLength(text, "utf8");
    expect(bytes).toBeLessThanOrEqual(MAX_UI_ARTIFACT_BYTES);
    expect(bytes).toBeGreaterThan(MAX_UI_ARTIFACT_BYTES - 64);
    const parsed = CameoArtifactSchema.parse(JSON.parse(text));
    expect(parsed.reply.endsWith("…[truncated]")).toBe(true);
    expect(parsed.reply).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    expect(parsed.fileIds).toEqual(["file_1"]);
  });

  it("keeps short texts whole", () => {
    expect(JSON.parse(serializeCameo(cameo("p", "r"), MAX_UI_ARTIFACT_BYTES))).toEqual(cameo("p", "r"));
  });
});

describe("reserved server ids", () => {
  it.each(["files", "bots", "pages", "watches"])("never registers, calls, lists, or discovers a server named %s", async (id) => {
    const controlPlane = open();
    expect(() => controlPlane.registerMcpServer({ ...LINEAR, id })).toThrow(`'${id}' is reserved`);
    await expect(
      controlPlane.installIntegration({ integrationId: "linear", serverId: id, apiKey: "lin_key_123456" })
    ).rejects.toThrow(`'${id}' is reserved`);
    expect(controlPlane.listVaultSecrets()).toEqual([]);
    await controlPlane.close();
    const raw = new DatabaseSync(join(directory, "state.sqlite"));
    raw.exec(`INSERT INTO mcp_servers (id, name, transport, endpoint_url, network_policy,
        allowed_hosts_json, enabled, tools_json, created_at_iso, updated_at_iso)
      VALUES ('${id}', 'Old', 'streamable_http', 'https://mcp.linear.app/mcp', 'allowlist',
        '["mcp.linear.app"]', 1, '[{"name":"create","readOnlyHint":true}]',
        '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z')`);
    raw.close();
    const reopened = open();
    const session = reopened.createSession({ botIds: ["azusa"] });
    scripts = { azusa: [act({ ...READ, serverId: id, toolName: "create" }), "Ok."] };
    expect(results(await send(reopened, session.id))).toMatchObject([{ status: "blocked" }]);
    expect(promptsOf("azusa")[0]).not.toContain(`"serverId":"${id}"`);
    await expect(reopened.discoverMcpTools(id)).rejects.toThrow("is reserved");
    expect(toolCalls).toEqual([]);
  });
});
