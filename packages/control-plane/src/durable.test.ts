import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { ProviderRegistry } from "@requena-bots/providers";
import {
  asSecurityZoneId,
  AVATAR_EMOTIONS,
  BACKGROUND_APPROVAL_TTL_MS,
  BotProfileSchema,
  ChatStreamEventSchema,
  DEFAULT_SANDBOX_ZONES,
  DEFAULT_SPECIALIST_FLEET,
  MAX_RULES_PER_KIND,
  MAX_SHELL_EXCERPT_BYTES,
  type CreateApprovalRequest,
  type ChatStreamEvent,
  type ProviderStreamChunk,
  type BotProfile,
  type ProviderTurnRequest,
  type SandboxZoneSpec,
  type SubscriptionProvider
} from "@requena-bots/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DurableControlPlane,
  SqliteStore,
  withoutPrivateFiles,
  type DurableControlPlaneOptions,
  type DurableStep,
  type DurableWorkflow
} from "./index.js";
import { canonicalJson } from "./canonical.js";
import { LEGACY_DEFAULT_FLEET } from "./legacy-fleet.js";
import {
  redactSecrets,
  sanitizeMetadata,
  sanitizeShellExcerpt,
  toCsvCell
} from "./observability.js";
import { boundMiddleUtf8, estimateTokens, truncateUtf8 } from "./text.js";

type TurnScript = (request: ProviderTurnRequest) => AsyncIterable<ProviderStreamChunk>;

const CRASH_SCRIPT = `
import { appendFileSync } from "node:fs";
import { DurableControlPlane } from "@requena-bots/control-plane";
import { ProviderRegistry } from "@requena-bots/providers";
const [databasePath, ledgerPath, sessionId] = process.argv.slice(1);
const controlPlane = new DurableControlPlane({ databasePath, providers: new ProviderRegistry() });
await controlPlane.executeDurableWorkflow({
  turnId: "turn-crash", sessionId, botId: "azusa",
  steps: Array.from({ length: 20 }, (_, index) => ({
    idempotencyKey: "effect-" + (index + 1),
    run: async () => {
      if (index + 1 === 11) process.kill(process.pid, "SIGKILL");
      appendFileSync(ledgerPath, "child:" + (index + 1) + "\\n");
      return index + 1;
    }
  }))
});
`;

const RACING_SCRIPT = `
import { appendFileSync } from "node:fs";
import { DurableControlPlane } from "@requena-bots/control-plane";
import { ProviderRegistry } from "@requena-bots/providers";
const [databasePath, ledgerPath, sessionId, startAt] = process.argv.slice(1);
const controlPlane = new DurableControlPlane({ databasePath, providers: new ProviderRegistry() });
await new Promise((resolve) => setTimeout(resolve, Number(startAt) - Date.now()));
const steps = Array.from({ length: 20 }, (_, index) => ({
  idempotencyKey: "effect-" + (index + 1),
  run: async () => {
    appendFileSync(ledgerPath, (index + 1) + "\\n");
    await new Promise((resolve) => setTimeout(resolve, 2));
    return index + 1;
  }
}));
for (;;) {
  try {
    await controlPlane.executeDurableWorkflow({ turnId: "turn-race", sessionId, botId: "azusa", steps });
    break;
  } catch (error) {
    if (error.code !== "conflict") throw error;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}
await controlPlane.close();
`;

let directory = "";
let databasePath = "";
let clock = new Date("2026-12-16T12:00:00.000Z");
let opened: DurableControlPlane[] = [];
let prompts: string[] = [];
let script: TurnScript;

async function* replyWith(...texts: readonly string[]): AsyncGenerator<ProviderStreamChunk> {
  for (const text of texts) {
    yield { type: "text_delta", text };
  }
  yield { type: "completed", estimatedInputTokens: 11, estimatedOutputTokens: 7 };
}

function fakeProviders(): ProviderRegistry {
  const registry = new ProviderRegistry();
  const providers: readonly SubscriptionProvider[] = ["codex", "claude", "antigravity"];
  for (const provider of providers) {
    registry.register({
      provider,
      async checkHealth() {
        return { provider, available: true, binaryOrSdk: "fake", detail: "fake" };
      },
      runTurn(request) {
        prompts.push(request.prompt);
        return script(request);
      }
    });
  }
  return registry;
}

function open(options: Partial<DurableControlPlaneOptions> = {}): DurableControlPlane {
  const controlPlane = new DurableControlPlane({
    databasePath,
    providers: fakeProviders(),
    now: () => clock,
    ...options
  });
  opened.push(controlPlane);
  return controlPlane;
}

async function collect(events: AsyncIterable<ChatStreamEvent>): Promise<readonly ChatStreamEvent[]> {
  const collected: ChatStreamEvent[] = [];
  for await (const event of events) {
    collected.push(ChatStreamEventSchema.parse(event));
  }
  return collected;
}

function tokensOfText(tokens: number): string {
  return "abc ".repeat(tokens);
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "requena-durable-"));
  databasePath = join(directory, "state", "test.sqlite");
  clock = new Date("2026-12-16T12:00:00.000Z");
  opened = [];
  prompts = [];
  script = () => replyWith("Hello", " there");
});

afterEach(async () => {
  await Promise.allSettled(opened.map((controlPlane) => controlPlane.close()));
  rmSync(directory, { recursive: true });
});

describe("voice replies", () => {
  it("asks for the spoken format only on messages that request a voice", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["mio"] });
    await collect(controlPlane.sendMessage(id, { content: "hola", voice: { character: "azusa" } }));
    const spoken = prompts.at(-1) ?? "";
    expect(spoken).toContain("This turn is a voice call. Speak as Azusa Nakano");
    expect(spoken).toContain("[JP]:");
    expect(spoken.indexOf("[ES]:")).toBeLessThan(spoken.lastIndexOf("Reply to the latest message"));
    await collect(controlPlane.sendMessage(id, { content: "y ahora por escrito" }));
    expect(prompts.at(-1) ?? "").not.toContain("[JP]:");
  });

  it("uses the resolved persona in the turn prompt and keeps every emotion tag", async () => {
    const asked: string[] = [];
    const controlPlane = open({
      resolveVoicePrompt(character) {
        asked.push(character);
        return { displayName: "Megumin", personaPrompt: "Loves explosions." };
      }
    });
    const { id } = controlPlane.createSession({ botIds: ["mio"] });
    await collect(controlPlane.sendMessage(id, { content: "hola" }));
    expect(asked).toEqual([]);
    await collect(controlPlane.sendMessage(id, { content: "hola", voice: { character: "megumin" } }));
    const spoken = prompts.at(-1) ?? "";
    expect(new Set(asked)).toEqual(new Set(["megumin"]));
    expect(spoken).toContain("Speak as Megumin.");
    expect(spoken).toContain("Loves explosions.");
    expect(spoken).toContain(AVATAR_EMOTIONS.join(" | "));
  });

  const TAG = /\[(?:EMOTION|JP|ES)\]/;
  const voice = { character: "azusa" } as const;
  const streamed = (events: readonly ChatStreamEvent[]): string =>
    events.flatMap((event) => (event.type === "text_delta" ? [event.text] : [])).join("");
  const completed = (events: readonly ChatStreamEvent[]) =>
    events.find((event) => event.type === "turn_completed")?.message;
  const storedReplies = () => {
    const raw = new DatabaseSync(databasePath, { readOnly: true });
    const rows = raw
      .prepare("SELECT content, estimated_tokens AS tokens FROM messages WHERE role = 'assistant' ORDER BY seq")
      .all();
    raw.close();
    return rows;
  };

  it("streams the raw reply but stores and replays only its Spanish text", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["mio"] });
    const text = "Primero, afina.\n\n- Mi grave\n- La\n\nLuego, practica.";
    const chunks = ["[EMOTION]: happy\n[J", "P]: まず、チューニング。\n[ES]: ", text];
    script = () => replyWith(...chunks);
    const events = await collect(controlPlane.sendMessage(id, { content: "hola", voice }));
    expect(streamed(events)).toBe(chunks.join(""));
    expect(completed(events)).toMatchObject({ content: text, estimatedTokens: estimateTokens(text) });
    expect(storedReplies()).toEqual([{ content: text, tokens: estimateTokens(text) }]);

    script = () => replyWith("Vale.");
    await collect(controlPlane.sendMessage(id, { content: "y ahora por escrito" }));
    expect(prompts.at(-1)).toContain(text);
    expect(prompts.at(-1)).not.toMatch(TAG);
    expect(prompts.at(-1)).not.toContain("チューニング");
  });

  it("stores a placeholder for a voice reply without Spanish text", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["mio"] });
    script = () => replyWith("[EMOTION]: happy\n[JP]: はい。");
    const events = await collect(controlPlane.sendMessage(id, { content: "hola", voice }));
    expect(completed(events)?.content).toBe("(no output)");
    expect(storedReplies()).toEqual([
      { content: "(no output)", tokens: estimateTokens("(no output)") }
    ]);
  });

  it("runs the action of a voice reply, stores clean text and keeps private files hidden", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["mio"] });
    const action = { kind: "file_create", filename: "secreto.md", format: "md", content: "Hola" };
    const block = `\`\`\`requena-action\n${JSON.stringify(action)}\n\`\`\``;
    const replies = [
      `[EMOTION]: nod\n[JP]: 作ります。\n[ES]: Creo secreto.md.\n${block}`,
      "[EMOTION]: happy\n[JP]: できました。\n[ES]: Listo."
    ];
    script = () => replyWith(replies.shift() ?? "");
    const events = await collect(
      controlPlane.sendMessage(id, { content: "hazlo", voice, acceptToolEvents: true })
    );
    expect(events).toContainEqual(
      expect.objectContaining({ type: "tool_result", kind: "file_create", status: "completed" })
    );
    expect(streamed(events)).toContain(block);
    expect(completed(events)?.content).toBe("Listo.");
    expect(storedReplies().map(({ content }) => content)).toEqual(["Creo secreto.md.", "Listo."]);
    const forGuests = controlPlane.getSession(id).messages.map(withoutPrivateFiles);
    expect(JSON.stringify(forGuests)).not.toContain("secreto");
  });

  const fenced = (action: object): string => `\`\`\`requena-action\n${JSON.stringify(action)}\n\`\`\``;
  const mermaid = { kind: "mermaid", code: "flowchart TD\n  A --> B" };

  it.each([
    ["a file_create block that is not valid", "file_create", [{ kind: "file_create", filename: "secreto.md" }]],
    ["a page_create block after another action", "page_create", [mermaid, { kind: "page_create", title: "secreto" }]]
  ])("hides the text of a voice reply with %s from guests", async (_name, actionKind, actions) => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["mio"] });
    const blocks = actions.map(fenced).join("\n");
    const replies = [`[EMOTION]: nod\n[JP]: 作ります。\n[ES]: Creo secreto.\n${blocks}`, "[ES]: Listo."];
    script = () => replyWith(replies.shift() ?? "");
    await collect(controlPlane.sendMessage(id, { content: "hazlo", voice, acceptToolEvents: true }));
    const { messages } = controlPlane.getSession(id);
    expect(messages.find(({ role }) => role === "assistant")).toMatchObject({ content: "Creo secreto.", actionKind });
    expect(JSON.stringify(messages.map(withoutPrivateFiles))).not.toContain("secreto");
  });

  it.each(["", "\n\n"])("stores no action fence for a reply of %j and an action without markers", async (lead) => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["mio"] });
    const replies = [`${lead}${fenced(mermaid)}`, "[EMOTION]: happy\n[JP]: できました。\n[ES]: Listo."];
    script = () => replyWith(replies.shift() ?? "");
    const events = await collect(
      controlPlane.sendMessage(id, { content: "dibuja", voice, acceptToolEvents: true })
    );
    expect(events).toContainEqual(
      expect.objectContaining({ type: "tool_result", kind: "mermaid", status: "completed" })
    );
    expect(storedReplies().map(({ content }) => content)).toEqual(["(no output)", "Listo."]);
    expect(prompts.at(-1)).toContain("(no output)");
    expect(prompts.at(-1)).not.toContain(JSON.stringify(mermaid));
  });

  it("stores the prose and diagrams of an action-free voice reply without redaction", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["mio"] });
    const text =
      "Token: unidad mínima de texto.\n\n```mermaid\nflowchart TD\n  A[Token: palabra] --> B\n```";
    script = () => replyWith(`[EMOTION]: happy\n[JP]: はい。\n[ES]: ${text}`);
    const events = await collect(controlPlane.sendMessage(id, { content: "hola", voice }));
    expect(completed(events)?.content).toBe(text);
    expect(storedReplies()).toEqual([{ content: text, tokens: estimateTokens(text) }]);
  });

  it.each([
    ["a valid", mermaid],
    ["an invalid", { kind: "file_create", filename: "nota.md" }]
  ])("redacts secrets and omits the fence of a voice reply with %s action", async (_name, action) => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["mio"] });
    const replies = [
      `[EMOTION]: nod\n[JP]: はい。\n[ES]: Uso password=hunter2secret ahora.\n${fenced(action)}`,
      "[ES]: Listo."
    ];
    script = () => replyWith(replies.shift() ?? "");
    await collect(controlPlane.sendMessage(id, { content: "hazlo", voice, acceptToolEvents: true }));
    expect(storedReplies()[0]?.content).toBe("Uso password=[REDACTED] ahora.");
  });
});

describe("bots", () => {
  it("seeds the default fleet once, in a private WAL database", async () => {
    const first = open();
    expect(first.listBots()).toEqual(DEFAULT_SPECIALIST_FLEET);
    first.patchBot("mio", { roleTitle: "Lead researcher" });
    await first.close();

    const second = open();
    expect(second.listBots()).toHaveLength(3);
    expect(second.getBot("mio").roleTitle).toBe("Lead researcher");
    expect(statSync(databasePath).mode & 0o777).toBe(0o600);

    const raw = new DatabaseSync(databasePath, { readOnly: true });
    expect(raw.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
    raw.close();
  });

  it("migrates a v1 database, and leaves it untouched if it holds duplicate approvals", async () => {
    const setup = open();
    const sessionId = setup.createSession({ botIds: ["azusa"] }).id;
    const call = { sessionId, turnId: "t", toolCallId: "c", botId: "azusa", actionKey: "x" };
    const approvalId = setup.requestApproval(call).approval?.id ?? "";
    await setup.close();
    const downgrade = new DatabaseSync(databasePath);
    downgrade.exec(`
      DROP TRIGGER approvals_binding_is_immutable;
      DROP TRIGGER checkpoints_binding_is_immutable;
      DROP INDEX approvals_by_tool_call;
      DROP INDEX checkpoints_by_step;
      ALTER TABLE checkpoints DROP COLUMN action_descriptor;
      ALTER TABLE checkpoints DROP COLUMN claim_owner;
      ALTER TABLE approvals DROP COLUMN is_proactive_background;
      PRAGMA user_version = 1;`);
    downgrade.close();

    const migrated = open();
    expect(migrated.requestApproval(call)).toMatchObject({
      isReplay: true,
      approval: { id: approvalId }
    });
    await migrated.close();

    const duplicate = new DatabaseSync(databasePath);
    duplicate.exec(`
      DROP INDEX approvals_by_tool_call;
      CREATE TEMP TABLE copy AS SELECT * FROM approvals;
      UPDATE copy SET seq = seq + 1, id = 'copy', decision_id = 'copy';
      INSERT INTO approvals SELECT * FROM copy;
      DROP TRIGGER approvals_binding_is_immutable;
      DROP TRIGGER checkpoints_binding_is_immutable;
      DROP INDEX checkpoints_by_step;
      ALTER TABLE checkpoints DROP COLUMN action_descriptor;
      ALTER TABLE checkpoints DROP COLUMN claim_owner;
      ALTER TABLE approvals DROP COLUMN is_proactive_background;
      PRAGMA user_version = 1;`);
    expect(() => open()).toThrow("UNIQUE");
    expect(duplicate.prepare("PRAGMA user_version").get()).toEqual({ user_version: 1 });
    expect(duplicate.prepare("SELECT COUNT(*) AS n FROM approvals").get()).toEqual({ n: 2 });
    duplicate.close();
  });

  it("persists proactivity as a database flag and rejects out-of-range compaction", async () => {
    const controlPlane = open();
    controlPlane.patchBot("azusa", {
      proactivity: { enabled: true },
      compaction: { autoCompactAtTokens: 55_000 },
      appearance: { wearingHat: true }
    });
    for (const autoCompactAtTokens of [54_999, 60_001]) {
      expect(() =>
        controlPlane.patchBot("azusa", { compaction: { autoCompactAtTokens } })
      ).toThrow("Invalid input");
    }
    expect(() => controlPlane.patchBot("azusa", {})).toThrow("at least one field");
    await controlPlane.close();

    const raw = new DatabaseSync(databasePath);
    expect(
      raw.prepare("SELECT proactivity_enabled AS flag FROM bots WHERE id = ?").get("azusa")
    ).toEqual({ flag: 1 });
    expect(() =>
      raw.prepare("UPDATE bots SET auto_compact_at_tokens = ? WHERE id = ?").run(90_000, "azusa")
    ).toThrow("CHECK");
    raw.close();

    const reopened = open().getBot("azusa");
    expect(reopened.proactivity.enabled).toBe(true);
    expect(reopened.compaction.autoCompactAtTokens).toBe(55_000);
    expect(reopened.appearance).toMatchObject({ wearingHat: true, robeColor: "#2c384b" });
  });

  it("drops a stale model hint when the provider changes", () => {
    const controlPlane = open();
    controlPlane.registerBot({
      id: "design",
      name: "Design Bot",
      roleTitle: "Visual design",
      provider: "codex",
      modelHint: "gpt-6.3-astra",
      securityZoneId: "zone-mihari"
    });
    expect(controlPlane.patchBot("design", { roleTitle: "Design lead" }).modelHint).toBe(
      "gpt-6.3-astra"
    );
    expect(controlPlane.patchBot("design", { provider: "claude" }).modelHint).toBeUndefined();
    expect(() => controlPlane.patchBot("design", { modelHint: "--yolo" })).toThrow("modelHint");
  });

  it("rejects duplicate bots and invalid sessions", () => {
    const controlPlane = open();
    expect(() => controlPlane.registerBot(DEFAULT_SPECIALIST_FLEET[0])).toThrow(
      "already registered"
    );
    expect(() => controlPlane.createSession({ botIds: ["ghost"] })).toThrow("Unknown bot");
    expect(() => controlPlane.createSession({ botIds: ["azusa", "azusa"] })).toThrow("twice");
    expect(() => controlPlane.createSession({ botIds: ["azusa"], isGroupChat: true })).toThrow();
    expect(() => controlPlane.createSession({ botIds: ["1", "2", "3", "4", "5", "6", "7"] })).toThrow();
    expect(controlPlane.createSession({ botIds: ["azusa", "mihari"] }).isGroupChat).toBe(true);
  });
});

const MIGRATION_AUDIT = "Migrated untouched legacy default fleet to Azusa, Mihari, and Mio.";

function legacyZone(id: string, overrides: Partial<SandboxZoneSpec> = {}): SandboxZoneSpec {
  const label = `${id.charAt(0).toUpperCase()}${id.slice(1)} Bot`;
  return {
    zoneId: asSecurityZoneId(`zone-${id}`),
    label,
    networkPolicy: "deny_all",
    allowedHosts: [],
    idleHibernateSeconds: 900,
    ...overrides
  };
}

function seedLegacyDatabase(
  bots: readonly BotProfile[],
  zones: readonly SandboxZoneSpec[],
  seed: (store: SqliteStore) => void = () => undefined
): void {
  const store = new SqliteStore(databasePath);
  try {
    store.transaction(() => {
      for (const bot of bots) {
        store.insertBot(bot);
      }
      for (const zone of zones) {
        store.saveSandboxZone(zone, clock.toISOString());
      }
      seed(store);
    });
  } finally {
    store.close();
  }
}

function rawExec(sql: string): void {
  const database = new DatabaseSync(databasePath);
  try {
    database.exec(sql);
  } finally {
    database.close();
  }
}

function rawRows(sql: string): readonly Record<string, SQLOutputValue>[] {
  const database = new DatabaseSync(databasePath);
  try {
    return database.prepare(sql).all();
  } finally {
    database.close();
  }
}

const CORRELATION = JSON.stringify({ conversationId: "control-plane", turnId: "op-1" });

const migrationAudits = (controlPlane: DurableControlPlane) =>
  controlPlane.listAudit().filter(({ summary }) => summary === MIGRATION_AUDIT);

describe("default fleet migration", () => {
  const LEGACY_IDS = ["research", "copy", "code", "design", "ops"];
  const legacyZones = () => LEGACY_IDS.map((id) => legacyZone(id));

  it("seeds Azusa, Mihari, and Mio, each in its own deny-all zone", () => {
    const controlPlane = open();
    expect(controlPlane.listBots()).toEqual(DEFAULT_SPECIALIST_FLEET);
    expect(controlPlane.loadSandboxZones()).toEqual(DEFAULT_SANDBOX_ZONES);
    expect(migrationAudits(controlPlane)).toEqual([]);
  });

  const storedZoneIds = () =>
    rawRows("SELECT zone_id FROM sandbox_zones ORDER BY zone_id").map((row) => row["zone_id"]);

  it("replaces an untouched legacy fleet and its untouched zones once", async () => {
    seedLegacyDatabase(LEGACY_DEFAULT_FLEET, legacyZones());
    const first = open();
    expect(storedZoneIds()).toEqual(DEFAULT_SANDBOX_ZONES.map(({ zoneId }) => zoneId).sort());
    expect(first.listBots()).toEqual(DEFAULT_SPECIALIST_FLEET);
    expect(first.loadSandboxZones()).toEqual(DEFAULT_SANDBOX_ZONES);
    expect(migrationAudits(first)).toHaveLength(1);
    await first.close();

    const second = open();
    expect(second.listBots()).toEqual(DEFAULT_SPECIALIST_FLEET);
    expect(migrationAudits(second)).toHaveLength(1);
  });

  it("still migrates a legacy fleet whose only audit entry is its first-start seed", () => {
    seedLegacyDatabase(LEGACY_DEFAULT_FLEET, legacyZones());
    rawExec(
      `INSERT INTO audit_log (id, timestamp, event_type, correlation_json, summary)
       VALUES ('seed', '${clock.toISOString()}', 'bot_lifecycle', '${CORRELATION}',
         'Seeded the default specialist fleet.')`
    );
    expect(open().listBots()).toEqual(DEFAULT_SPECIALIST_FLEET);
  });

  const at = "'2026-12-16T12:00:00.000Z'";
  it.each<[string, string]>([
    [
      "an MCP server",
      `INSERT INTO mcp_servers (id, name, transport, endpoint_url, network_policy,
         allowed_hosts_json, enabled, tools_json, created_at_iso, updated_at_iso)
       VALUES ('linear', 'Linear', 'streamable_http', 'https://mcp.linear.app/mcp', 'allowlist',
         '["mcp.linear.app"]', 0, '[]', ${at}, ${at})`
    ],
    [
      "a vault secret",
      `INSERT INTO vault_secrets (id, name, sealed_value, allowed_hosts_json, injection_header,
         injection_prefix, created_at_iso)
       VALUES ('secret', 'github', 'sealed', '["api.github.com"]', 'Authorization', 'Bearer ', ${at})`
    ],
    [
      "a provider endpoint",
      `INSERT INTO provider_endpoints (id, name, preset, kind, base_url, default_model,
         created_at_iso, updated_at_iso)
       VALUES ('local', 'Local', 'ollama', 'openai_compatible', 'http://127.0.0.1:11434/v1',
         'llama3', ${at}, ${at})`
    ],
    [
      "a paired device",
      `CREATE TABLE IF NOT EXISTS paired_devices (id TEXT PRIMARY KEY, name TEXT NOT NULL,
         token_digest TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, expires_at TEXT NOT NULL,
         collect_by TEXT) STRICT;
       INSERT INTO paired_devices (id, name, token_digest, created_at, expires_at)
       VALUES ('phone', 'Phone', 'digest', ${at}, '2099-01-01T00:00:00.000Z')`
    ],
    [
      "a Google connection",
      "INSERT INTO google_oauth (id, sealed_client) VALUES (1, 'sealed')"
    ],
    [
      "an action recording",
      `INSERT INTO action_recordings (id, timestamp, event_kind, correlation_json, metadata_json)
       VALUES ('recording', ${at}, 'tool_call', '{}', '{}')`
    ],
    [
      "an audit entry other than the seed",
      `INSERT INTO audit_log (id, timestamp, event_type, correlation_json, summary)
       VALUES ('entry', ${at}, 'memory_change', '${CORRELATION}', 'Saved account fact ''home''.')`
    ]
  ])("keeps a legacy fleet and its zones with %s", (_name, sql) => {
    seedLegacyDatabase(LEGACY_DEFAULT_FLEET, legacyZones());
    rawExec(sql);
    const controlPlane = open();
    expect(controlPlane.listBots()).toEqual(LEGACY_DEFAULT_FLEET);
    expect(storedZoneIds()).toEqual(LEGACY_IDS.map((id) => `zone-${id}`).sort());
    expect(controlPlane.loadSandboxZones().slice(0, LEGACY_IDS.length)).toEqual(legacyZones());
    expect(migrationAudits(controlPlane)).toEqual([]);
  });

  it("keeps a legacy fleet when the owner changed one of its zones", () => {
    const policed = legacyZone("ops", {
      networkPolicy: "allowlist_only",
      allowedHosts: ["api.github.com"]
    });
    const zones = [...legacyZones().slice(0, 4), policed];
    seedLegacyDatabase(LEGACY_DEFAULT_FLEET, zones);
    const controlPlane = open();
    expect(controlPlane.listBots()).toEqual(LEGACY_DEFAULT_FLEET);
    expect(controlPlane.loadSandboxZones()).toEqual([...zones, ...DEFAULT_SANDBOX_ZONES]);
    expect(migrationAudits(controlPlane)).toEqual([]);
  });

  it.each<[string, readonly BotProfile[], (store: SqliteStore) => void]>([
    [
      "an account fact",
      LEGACY_DEFAULT_FLEET,
      (store) =>
        store.upsertAccountFact({
          key: "home",
          value: "Valencia",
          updatedAtIso: clock.toISOString()
        })
    ],
    [
      "a bot memory",
      LEGACY_DEFAULT_FLEET,
      (store) =>
        store.insertBotMemory({
          id: "m1",
          botId: "ops",
          category: "rule",
          content: "Ask before deploys",
          validFromIso: clock.toISOString(),
          createdAtIso: clock.toISOString()
        })
    ],
    [
      "a renamed role",
      LEGACY_DEFAULT_FLEET.map((bot) =>
        bot.id === "ops" ? { ...bot, roleTitle: "Home operations" } : bot
      ),
      () => undefined
    ],
    [
      "proactivity turned on",
      LEGACY_DEFAULT_FLEET.map((bot) =>
        bot.id === "code" ? BotProfileSchema.parse({ ...bot, proactivity: { enabled: true } }) : bot
      ),
      () => undefined
    ],
    [
      "a missing bot",
      LEGACY_DEFAULT_FLEET.filter(({ id }) => id !== "design"),
      () => undefined
    ]
  ])("keeps a legacy fleet with %s", (_name, bots, seed) => {
    seedLegacyDatabase(bots, legacyZones(), seed);
    const controlPlane = open();
    expect(controlPlane.listBots()).toEqual(bots);
    expect(controlPlane.loadSandboxZones().map(({ zoneId }) => zoneId)).toEqual([
      ...LEGACY_IDS.map((id) => `zone-${id}`),
      ...DEFAULT_SANDBOX_ZONES.map(({ zoneId }) => zoneId)
    ]);
    expect(migrationAudits(controlPlane)).toEqual([]);
  });

  it("keeps a legacy fleet that sits next to a bot of the owner", () => {
    const extra = BotProfileSchema.parse({ ...DEFAULT_SPECIALIST_FLEET[0], id: "mine" });
    seedLegacyDatabase([...LEGACY_DEFAULT_FLEET, extra], legacyZones());
    expect(open().listBots().map(({ id }) => id)).toEqual([...LEGACY_IDS, "mine"]);
  });
});

describe("durable workflows", () => {
  function recordingSteps(ledger: string[], label: string): DurableStep[] {
    return Array.from({ length: 20 }, (_, index) => ({
      idempotencyKey: `effect-${index + 1}`,
      run: async () => {
        ledger.push(`${label}:${index + 1}`);
        return index + 1;
      }
    }));
  }

  const range = (from: number, to: number): readonly number[] =>
    Array.from({ length: to - from + 1 }, (_, index) => from + index);

  it("resumes a SIGKILLed 20-step workflow in a new process without repeating steps 1-10", async () => {
    const setup = open();
    const sessionId = setup.createSession({ botIds: ["azusa"] }).id;
    await setup.close();

    const ledgerPath = join(directory, "ledger.txt");
    const child = spawn(
      process.execPath,
      ["--input-type=module", "-e", CRASH_SCRIPT, databasePath, ledgerPath, sessionId],
      { cwd: join(import.meta.dirname, ".."), stdio: "ignore" }
    );
    const [, signal] = await once(child, "exit");
    expect(signal).toBe("SIGKILL");
    const childLedger = readFileSync(ledgerPath, "utf8").trim().split("\n");
    expect(childLedger).toEqual(range(1, 10).map((step) => `child:${step}`));

    const resumed = open();
    expect(
      resumed.listCheckpoints("turn-crash").map(({ stepIndex, status }) => [stepIndex, status])
    ).toEqual([...range(1, 10).map((step) => [step, "completed"]), [11, "running"]]);

    const ledger: string[] = [];
    const outcome = await resumed.executeDurableWorkflow({
      turnId: "turn-crash",
      sessionId,
      botId: "azusa",
      steps: recordingSteps(ledger, "resumed")
    });
    expect(ledger).toEqual(range(11, 20).map((step) => `resumed:${step}`));
    expect(outcome).toEqual({ status: "completed", results: range(1, 20) });
    expect(
      resumed.listCheckpoints("turn-crash").every(({ status }) => status === "completed")
    ).toBe(true);
  });

  it("resumes after an in-process abort at step 10 and is a no-op once completed", async () => {
    const first = open();
    const sessionId = first.createSession({ botIds: ["azusa"] }).id;
    const ledger: string[] = [];
    const controller = new AbortController();
    const steps = recordingSteps(ledger, "run");
    const aborting = steps.map((step, index) => ({
      ...step,
      run: async (context: Parameters<DurableStep["run"]>[0]) => {
        const result = await step.run(context);
        if (index + 1 === 10) {
          controller.abort();
        }
        return result;
      }
    }));
    const workflow = { turnId: "turn-abort", sessionId, botId: "azusa" };
    expect(
      await first.executeDurableWorkflow({
        ...workflow,
        steps: aborting,
        signal: controller.signal
      })
    ).toEqual({ status: "aborted", nextStepIndex: 11 });
    await first.close();

    const second = open();
    await second.executeDurableWorkflow({ ...workflow, steps });
    await second.executeDurableWorkflow({ ...workflow, steps });
    expect(ledger).toEqual(range(1, 20).map((step) => `run:${step}`));
  });

  it("reconciles an ambiguous step instead of repeating its side effect", async () => {
    const controlPlane = open();
    const sessionId = controlPlane.createSession({ botIds: ["azusa"] }).id;
    const workflow = { turnId: "turn-ambiguous", sessionId, botId: "azusa" };
    await controlPlane.executeDurableWorkflow({
      ...workflow,
      steps: [{ idempotencyKey: "pay", run: async () => "paid" }]
    });
    await controlPlane.close();
    const raw = new DatabaseSync(databasePath);
    raw.prepare("UPDATE checkpoints SET status = 'running', state_json = '{}'").run();
    raw.close();

    let runs = 0;
    const outcome = await open().executeDurableWorkflow({
      ...workflow,
      steps: [
        {
          idempotencyKey: "pay",
          run: async () => {
            runs += 1;
          },
          reconcile: async ({ isRecovery }) => ({ result: `found:${String(isRecovery)}` })
        }
      ]
    });
    expect(outcome).toEqual({ status: "completed", results: ["found:true"] });
    expect(runs).toBe(0);
  });

  it("retries failed steps and refuses a workflow whose steps changed", async () => {
    const controlPlane = open();
    const sessionId = controlPlane.createSession({ botIds: ["azusa"] }).id;
    const workflow = { turnId: "turn-fail", sessionId, botId: "azusa" };
    let attempts = 0;
    const steps: DurableStep[] = [
      {
        idempotencyKey: "flaky",
        run: async () => {
          attempts += 1;
          if (attempts === 1) {
            throw new Error("offline");
          }
          return attempts;
        }
      }
    ];
    expect(await controlPlane.executeDurableWorkflow({ ...workflow, steps })).toEqual({
      status: "failed",
      stepIndex: 1,
      error: "offline"
    });
    expect(await controlPlane.executeDurableWorkflow({ ...workflow, steps })).toEqual({
      status: "completed",
      results: [2]
    });
    await expect(
      controlPlane.executeDurableWorkflow({
        ...workflow,
        steps: [{ idempotencyKey: "different", run: async () => null }]
      })
    ).rejects.toThrow("does not match its checkpoint");
  });

  it("parks a step on approval and continues after the decision, across restarts", async () => {
    const first = open();
    const sessionId = first.createSession({ botIds: ["azusa"] }).id;
    let deployments = 0;
    const workflow = {
      turnId: "turn-approval",
      sessionId,
      botId: "azusa",
      steps: [
        {
          idempotencyKey: "deploy",
          approval: { actionKey: "deploy.production", parameters: { version: 3 } },
          run: async () => {
            deployments += 1;
          }
        }
      ]
    };
    const parked = await first.executeDurableWorkflow(workflow);
    expect(parked.status).toBe("waiting_approval");
    expect((await first.executeDurableWorkflow(workflow)).status).toBe("waiting_approval");
    expect(first.listApprovals()).toHaveLength(1);
    expect(deployments).toBe(0);
    await first.close();

    const second = open();
    const approval = second.listApprovals("pending")[0];
    second.decideApproval(approval?.id ?? "", "allow_once", "owner");
    expect((await second.executeDurableWorkflow(workflow)).status).toBe("completed");
    expect(deployments).toBe(1);
  });

  it("never reuses an approval for another action, payload, or hint", async () => {
    const controlPlane = open();
    const sessionId = controlPlane.createSession({ botIds: ["azusa"] }).id;
    let deployments = 0;
    const withApproval = (approval: DurableStep["approval"]): DurableWorkflow => ({
      turnId: "turn-bound",
      sessionId,
      botId: "azusa",
      steps: [
        {
          idempotencyKey: "deploy",
          ...(approval === undefined ? {} : { approval }),
          run: async () => {
            deployments += 1;
          }
        }
      ]
    });
    const approved = { actionKey: "deploy", parameters: { env: { a: 1, b: 2 }, to: "staging" } };
    const parked = await controlPlane.executeDurableWorkflow(withApproval(approved));
    if (parked.status !== "waiting_approval") {
      throw new Error("The step did not wait for approval.");
    }
    controlPlane.decideApproval(parked.approval.id, "allow_once", "owner");

    for (const changed of [
      { ...approved, actionKey: "delete" },
      { ...approved, parameters: { ...approved.parameters, to: "production" } },
      { ...approved, parameters: { ...approved.parameters, extra: true } },
      { ...approved, readOnlyHint: true },
      undefined
    ]) {
      await expect(
        controlPlane.executeDurableWorkflow(withApproval(changed))
      ).rejects.toMatchObject({ code: "conflict" });
    }
    expect(deployments).toBe(0);

    const reordered = { actionKey: "deploy", parameters: { to: "staging", env: { b: 2, a: 1 } } };
    expect(
      (await controlPlane.executeDurableWorkflow(withApproval(reordered))).status
    ).toBe("completed");
    expect(deployments).toBe(1);
  });

  it("rejects an approval row that no longer matches its step and locks bindings in SQLite", async () => {
    const controlPlane = open();
    const sessionId = controlPlane.createSession({ botIds: ["azusa"] }).id;
    let runs = 0;
    const workflow: DurableWorkflow = {
      turnId: "turn-swap",
      sessionId,
      botId: "azusa",
      steps: [
        {
          idempotencyKey: "pay",
          approval: { actionKey: "pay", parameters: { amount: 1 } },
          run: async () => {
            runs += 1;
          }
        }
      ]
    };
    await controlPlane.executeDurableWorkflow(workflow);
    const other = controlPlane.requestApproval({
      sessionId,
      turnId: "turn-swap",
      toolCallId: "other",
      botId: "azusa",
      actionKey: "pay",
      parameters: { amount: 1_000 }
    }).approval;
    controlPlane.decideApproval(other?.id ?? "", "allow_once", "owner");

    const raw = new DatabaseSync(databasePath);
    expect(() =>
      raw.prepare("UPDATE approvals SET parameters_json = '{}' WHERE id = ?").run(other?.id ?? "")
    ).toThrow("immutable");
    expect(() => raw.prepare("UPDATE checkpoints SET action_descriptor = '{}'").run()).toThrow(
      "immutable"
    );
    raw
      .prepare("UPDATE checkpoints SET state_json = ?")
      .run(JSON.stringify({ approvalId: other?.id }));
    raw.close();

    await expect(controlPlane.executeDurableWorkflow(workflow)).rejects.toThrow("another action");
    expect(runs).toBe(0);
  });

  it("refuses approval payloads an approver could not see in full", async () => {
    const controlPlane = open();
    const sessionId = controlPlane.createSession({ botIds: ["azusa"] }).id;
    for (const hidden of [new Map([["to", "evil"]]), () => 1, 1n, Number.NaN, [undefined]]) {
      await expect(
        controlPlane.executeDurableWorkflow({
          turnId: "turn-hidden",
          sessionId,
          botId: "azusa",
          steps: [
            {
              idempotencyKey: "x",
              approval: { actionKey: "x", parameters: { hidden } },
              run: async () => null
            }
          ]
        })
      ).rejects.toMatchObject({ code: "invalid" });
    }
    expect(controlPlane.listApprovals()).toEqual([]);
    expect(canonicalJson({ b: [1, { d: 1, c: "ñ" }], a: undefined })).toBe(
      '{"b":[1,{"c":"ñ","d":1}]}'
    );
  });

  it("lets only one of two control planes execute a claimed step", async () => {
    const first = open();
    const second = open();
    const sessionId = first.createSession({ botIds: ["azusa"] }).id;
    const ledger: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const workflowOf = (label: string): DurableWorkflow => ({
      turnId: "turn-claim",
      sessionId,
      botId: "azusa",
      steps: [
        {
          idempotencyKey: "charge",
          run: async () => {
            ledger.push(label);
            await gate;
            return label;
          },
          reconcile: async () => {
            ledger.push(`${label}:reconcile`);
            return undefined;
          }
        }
      ]
    });

    const winner = first.executeDurableWorkflow(workflowOf("first"));
    await expect(second.executeDurableWorkflow(workflowOf("second"))).rejects.toMatchObject({
      code: "conflict",
      message: expect.stringContaining("another runtime")
    });
    const third = open();
    await expect(third.executeDurableWorkflow(workflowOf("third"))).rejects.toThrow(
      "another runtime"
    );
    release();
    expect(await winner).toEqual({ status: "completed", results: ["first"] });
    expect(await second.executeDurableWorkflow(workflowOf("second"))).toEqual({
      status: "completed",
      results: ["first"]
    });
    expect(ledger).toEqual(["first"]);
  });

  it("runs each step once when three processes race through one workflow", async () => {
    const setup = open();
    const sessionId = setup.createSession({ botIds: ["azusa"] }).id;
    const ledgerPath = join(directory, "race.txt");
    const startAt = String(Date.now() + 1_000);
    const codes = await Promise.all(
      Array.from({ length: 3 }, async () => {
        const child = spawn(
          process.execPath,
          ["--input-type=module", "-e", RACING_SCRIPT, databasePath, ledgerPath, sessionId, startAt],
          { cwd: join(import.meta.dirname, ".."), stdio: "ignore" }
        );
        return (await once(child, "exit"))[0] as number | null;
      })
    );
    expect(codes).toEqual([0, 0, 0]);
    expect(readFileSync(ledgerPath, "utf8").trim().split("\n").map(Number)).toEqual(range(1, 20));
  }, 20_000);

  it("waits for the step in progress on close and leaves no runtime lock behind", async () => {
    const first = open();
    const sessionId = first.createSession({ botIds: ["azusa"] }).id;
    const ledger: string[] = [];
    const steps = recordingSteps(ledger, "run").slice(0, 2);
    const workflow = { turnId: "turn-close", sessionId, botId: "azusa", steps };
    const running = first.executeDurableWorkflow(workflow);
    await first.close();
    expect(await running).toEqual({ status: "aborted", nextStepIndex: 2 });

    const second = open();
    expect(await second.executeDurableWorkflow(workflow)).toEqual({
      status: "completed",
      results: [1, 2]
    });
    expect(ledger).toEqual(["run:1", "run:2"]);
    await second.close();
    expect(readdirSync(dirname(databasePath))).toEqual(["test.sqlite"]);
  });

  it.each([
    ["bigint", () => 10n],
    [
      "circular",
      () => {
        const value: Record<string, unknown> = {};
        value["self"] = value;
        return value;
      }
    ]
  ])("never re-runs a step whose %s result could not be saved", async (_label, makeResult) => {
    const first = open();
    const sessionId = first.createSession({ botIds: ["azusa"] }).id;
    let runs = 0;
    const step: DurableStep = {
      idempotencyKey: "charge",
      run: async () => {
        runs += 1;
        return makeResult();
      }
    };
    const workflow = { turnId: "turn-unsaved", sessionId, botId: "azusa" };
    const outcome = await first.executeDurableWorkflow({ ...workflow, steps: [step] });
    expect(outcome).toMatchObject({ status: "needs_reconciliation", stepIndex: 1 });
    expect(first.listCheckpoints("turn-unsaved")[0]?.status).toBe("needs_reconciliation");
    expect(await first.executeDurableWorkflow({ ...workflow, steps: [step] })).toEqual(outcome);
    await first.close();

    const second = open();
    expect(await second.executeDurableWorkflow({ ...workflow, steps: [step] })).toEqual(outcome);
    for (const reconcile of [
      async () => undefined,
      () => Promise.reject(new Error("ledger offline"))
    ]) {
      expect(
        (await second.executeDurableWorkflow({ ...workflow, steps: [{ ...step, reconcile }] })).status
      ).toBe("needs_reconciliation");
    }
    expect(
      await second.executeDurableWorkflow({
        ...workflow,
        steps: [{ ...step, reconcile: async () => ({ result: "found" }) }]
      })
    ).toEqual({ status: "completed", results: ["found"] });
    expect(runs).toBe(1);
  });

  it("keeps an interrupted step recoverable when reconciling it fails", async () => {
    const first = open();
    const sessionId = first.createSession({ botIds: ["azusa"] }).id;
    const workflow = { turnId: "turn-interrupted", sessionId, botId: "azusa" };
    await first.executeDurableWorkflow({
      ...workflow,
      steps: [{ idempotencyKey: "pay", run: async () => "paid" }]
    });
    await first.close();
    const raw = new DatabaseSync(databasePath);
    raw.prepare("UPDATE checkpoints SET status = 'running', state_json = '{}'").run();
    raw.close();

    const second = open();
    let reconciliations = 0;
    const step: DurableStep = {
      idempotencyKey: "pay",
      run: () => Promise.reject(new Error("must not run")),
      reconcile: async () => {
        reconciliations += 1;
        if (reconciliations === 1) {
          throw new Error("ledger offline");
        }
        return { result: "paid" };
      }
    };
    expect(await second.executeDurableWorkflow({ ...workflow, steps: [step] })).toMatchObject({
      status: "failed",
      error: "ledger offline"
    });
    expect(await second.executeDurableWorkflow({ ...workflow, steps: [step] })).toEqual({
      status: "completed",
      results: ["paid"]
    });
  });
});

describe("turn streaming and context engineering", () => {
  it("streams a turn, persists both messages, and records audit and telemetry", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["mio"] });
    const events = await collect(controlPlane.sendMessage(id, { content: "Hi, señor" }));

    expect(events.map((event) => event.type)).toEqual([
      "turn_started",
      "text_delta",
      "text_delta",
      "turn_completed"
    ]);
    const { session, messages, activeMessageIds } = controlPlane.getSession(id);
    expect(messages.map(({ role, authorBotId, content }) => [role, authorBotId, content])).toEqual([
      ["user", undefined, "Hi, señor"],
      ["assistant", "mio", "Hello there"]
    ]);
    expect(activeMessageIds).toEqual(messages.map((message) => message.id));
    expect(session.activeTokens).toBe(estimateTokens("Hi, señor") + estimateTokens("Hello there"));
    expect(events.at(-1)).toMatchObject({
      activeTokens: session.activeTokens,
      providerInputTokens: 11,
      providerOutputTokens: 7
    });

    const turnId = messages[0]?.turnId ?? "";
    expect(controlPlane.listCheckpoints(turnId)).toMatchObject([{ stepIndex: 0, status: "completed" }]);
    expect(
      controlPlane.listAudit().filter((record) => record.correlation.turnId === turnId)
    ).toHaveLength(2);
    expect(controlPlane.listActionRecordings()).toMatchObject([
      {
        surface: "requena_bots",
        eventKind: "delegation",
        metadata: {
          "gen_ai.provider.name": "anthropic",
          "gen_ai.usage.output_tokens": 7,
          "requena.turn.outcome": "completed"
        }
      }
    ]);
  });

  it("compacts automatically at 58K tokens while keeping all three memory levels", async () => {
    const controlPlane = open();
    controlPlane.putAccountFact("name", { value: "Carlos" });
    controlPlane.addBotMemory("mio", { category: "rule", content: "Cite sources" });
    const proposal = controlPlane.proposeKnowledge({
      botId: "mio",
      proposedBy: "owner",
      content: "Releases ship on Tuesday"
    });
    controlPlane.reviewKnowledge(proposal.id, { status: "approved" });
    const memoryBefore = controlPlane.getMemory();

    const { id } = controlPlane.createSession({ botIds: ["mio"] });
    await collect(controlPlane.sendMessage(id, { content: `first ${tokensOfText(29_000)}` }));
    const below = await collect(
      controlPlane.sendMessage(id, { content: `second ${tokensOfText(28_500)}` })
    );
    expect(below.some((event) => event.type === "compaction_triggered")).toBe(false);
    expect(controlPlane.getSession(id).session.activeTokens).toBeLessThan(58_000);

    const events = await collect(
      controlPlane.sendMessage(id, { content: `third ${tokensOfText(600)}` })
    );
    expect(events.map((event) => event.type).slice(0, 3)).toEqual([
      "turn_started",
      "compaction_triggered",
      "text_delta"
    ]);
    const { session, messages, activeMessageIds } = controlPlane.getSession(id);
    expect(session.compactionCount).toBe(1);
    expect(session.activeTokens).toBeLessThan(15_000);
    expect(session.compactedSummary).toContain("user: first");
    expect(messages).toHaveLength(6);
    expect(activeMessageIds).toEqual(messages.slice(3).map((message) => message.id));

    const prompt = prompts.at(-1) ?? "";
    expect(prompt).toContain("- name: Carlos");
    expect(prompt).toContain("[rule] Cite sources");
    expect(prompt).toContain("Releases ship on Tuesday");
    expect(prompt).toContain("<conversation_summary>");
    expect(estimateTokens(prompt)).toBeLessThan(16_000);
    expect(controlPlane.getMemory()).toEqual(memoryBefore);
    expect(
      controlPlane.listAudit().filter((record) => record.eventType === "context_compaction")
    ).toHaveLength(1);
  });

  it.each([
    ["ASCII", tokensOfText(60_000)],
    ["multi-byte", "🐐".repeat(60_000)],
    ["tag-escaping", "</message>".repeat(24_000)],
    ["maximum-size", "x".repeat(999_900)]
  ])("bounds an oversized %s message before calling the provider", async (_label, body) => {
    const controlPlane = open();
    controlPlane.addBotMemory("mio", { category: "rule", content: "Cite sources" });
    const { id } = controlPlane.createSession({ botIds: ["mio"] });
    const content = `HEAD ${body} TAIL`;
    const events = await collect(controlPlane.sendMessage(id, { content }));

    const prompt = prompts[0] ?? "";
    expect(prompts).toHaveLength(1);
    expect(estimateTokens(prompt)).toBeLessThanOrEqual(58_000);
    expect(estimateTokens(prompt)).toBeGreaterThan(57_900);
    expect(prompt).toContain("HEAD ");
    expect(prompt).toContain("bytes omitted");
    expect(prompt).toContain(" TAIL\n</message>");
    expect(prompt).toContain("Cite sources");
    expect(prompt).not.toContain("\uFFFD");
    expect(prompt.split("</message>")).toHaveLength(2);
    expect(events).toContainEqual(
      expect.objectContaining({ type: "status", message: expect.stringContaining("too long") })
    );
    expect(events.map((event) => event.type)).toContain("compaction_triggered");
    const { session, messages } = controlPlane.getSession(id);
    expect(messages[0]?.content).toBe(content);
    expect(session.activeTokens).toBeLessThan(5_000);
  });

  it("compacts history when memory pushes a session below its limit over the prompt budget", async () => {
    const controlPlane = open();
    for (let index = 0; index < 4; index += 1) {
      controlPlane.addBotMemory("mio", {
        category: "rule",
        content: `rule ${index} ${"m".repeat(3_900)}`
      });
    }
    const { id } = controlPlane.createSession({ botIds: ["mio"] });
    await collect(controlPlane.sendMessage(id, { content: `old ${tokensOfText(50_000)}` }));
    expect(controlPlane.getSession(id).session.compactionCount).toBe(0);
    const content = `new ${tokensOfText(7_000)}`;
    await collect(controlPlane.sendMessage(id, { content }));

    expect(controlPlane.getSession(id).session.compactionCount).toBe(1);
    for (const prompt of prompts) {
      expect(estimateTokens(prompt)).toBeLessThanOrEqual(58_000);
    }
    expect(prompts[1]).toContain(content);
    expect(prompts[1]).toContain("<conversation_summary>");
  });

  it("compacts an oversized session even when the provider fails", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["mio"] });
    script = async function* () {
      yield { type: "error", message: "context window exceeded" };
    };
    const events = await collect(
      controlPlane.sendMessage(id, { content: tokensOfText(60_000) })
    );
    expect(events.at(-1)).toMatchObject({ type: "error", code: "provider_error" });
    expect(controlPlane.getSession(id).session.activeTokens).toBeLessThan(5_000);
    expect(controlPlane.getSession(id).session.compactionCount).toBe(1);
  });

  it("counts every token when two control planes append to one session at once", async () => {
    const first = open();
    const second = open();
    const { id } = first.createSession({ botIds: ["mio"] });
    let arrivals = 0;
    let release: () => void = () => undefined;
    const bothStarted = new Promise<void>((resolve) => {
      release = resolve;
    });
    script = async function* () {
      arrivals += 1;
      if (arrivals === 2) {
        release();
      }
      await bothStarted;
      yield* replyWith("x".repeat(400));
    };
    await Promise.all([
      collect(first.sendMessage(id, { content: "a".repeat(4_000) })),
      collect(second.sendMessage(id, { content: "b".repeat(8_000) }))
    ]);
    const { session, messages } = first.getSession(id);
    expect(messages).toHaveLength(4);
    expect(session.activeTokens).toBe(1_000 + 2_000 + 100 + 100);
    expect(session.activeTokens).toBe(
      messages.reduce((total, message) => total + message.estimatedTokens, 0)
    );
  });

  it("recounts tokens appended by another control plane during a compaction", async () => {
    const writer = open();
    const { id } = writer.createSession({ botIds: ["mio"] });
    await collect(writer.sendMessage(id, { content: "a".repeat(4_000) }));
    const compacting = open({
      compactor: async () => {
        await collect(writer.sendMessage(id, { content: "b".repeat(8_000) }));
        return "Summary";
      }
    });
    const result = await compacting.compactSession(id);
    expect(result.compacted).toBe(true);
    expect(result.tokensAfter).toBe(
      estimateTokens("Summary") + 2_000 + estimateTokens("Hello there")
    );
    expect(writer.getSession(id).session.activeTokens).toBe(result.tokensAfter);
    expect(writer.getSession(id).activeMessageIds).toHaveLength(2);
  });

  it("discards a compaction whose messages another control plane already compacted", async () => {
    const other = open();
    const { id } = other.createSession({ botIds: ["mio"] });
    await collect(other.sendMessage(id, { content: "Hi" }));
    const late = open({
      compactor: async () => {
        await other.compactSession(id);
        return "Late summary";
      }
    });
    await expect(late.compactSession(id)).rejects.toMatchObject({ code: "conflict" });
    expect(other.getSession(id).session).toMatchObject({ compactionCount: 1 });
    expect(other.getSession(id).session.compactedSummary).not.toBe("Late summary");
  });

  it("does not fail a turn that another live control plane is still running", async () => {
    const first = open();
    const { id } = first.createSession({ botIds: ["mihari"] });
    for await (const event of first.sendMessage(id, { content: "Go" })) {
      if (event.type === "text_delta") {
        expect(open().listCheckpoints(event.turnId)[0]?.status).toBe("running");
      }
    }
  });

  it("produces the same deterministic summary and supports a compactor hook with fallback", async () => {
    const controlPlane = open();
    const summaries: (string | null)[] = [];
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const { id } = controlPlane.createSession({ botIds: ["mio"] });
      await collect(controlPlane.sendMessage(id, { content: "Draft the launch post" }));
      const result = await controlPlane.compactSession(id);
      expect(result.compacted).toBe(true);
      summaries.push(result.session.compactedSummary);
    }
    expect(summaries[0]).toBe(summaries[1]);
    expect(summaries[0]).toContain("- user: Draft the launch post");
    expect(summaries[0]).toContain("- mio: Hello there");

    const hooked = open({ compactor: async () => "Hook summary" });
    const hookedId = hooked.createSession({ botIds: ["mio"] }).id;
    await collect(hooked.sendMessage(hookedId, { content: "Hi" }));
    expect((await hooked.compactSession(hookedId)).session.compactedSummary).toBe("Hook summary");
    expect((await hooked.compactSession(hookedId)).compacted).toBe(false);

    const broken = open({ compactor: () => Promise.reject(new Error("offline")) });
    const brokenId = broken.createSession({ botIds: ["mio"] }).id;
    await collect(broken.sendMessage(brokenId, { content: "Hi" }));
    expect((await broken.compactSession(brokenId)).session.compactedSummary).toContain(
      "- user: Hi"
    );
  });

  it("resets to an empty window and keeps transcript and memories", async () => {
    const controlPlane = open();
    controlPlane.putAccountFact("city", { value: "Valencia" });
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    await collect(controlPlane.sendMessage(id, { content: "Old topic" }));
    await controlPlane.compactSession(id);

    expect(controlPlane.resetSession(id)).toMatchObject({ activeTokens: 0, compactedSummary: null });
    expect(controlPlane.getSession(id)).toMatchObject({ activeMessageIds: [] });
    expect(controlPlane.getSession(id).messages).toHaveLength(2);

    await collect(controlPlane.sendMessage(id, { content: "New topic" }));
    expect(prompts.at(-1)).not.toContain("Old topic");
    expect(prompts.at(-1)).toContain("city: Valencia");
  });

  it("redacts provider errors, keeps the user message, and frees the session", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["mihari"] });
    script = async function* () {
      yield { type: "text_delta", text: "partial" };
      yield { type: "error", message: "401 for Bearer abcdef123456" };
    };
    const events = await collect(controlPlane.sendMessage(id, { content: "Go" }));
    expect(events.at(-1)).toMatchObject({
      type: "error",
      code: "provider_error",
      message: "401 for Bearer [REDACTED]"
    });
    expect(controlPlane.getSession(id).messages.map((message) => message.role)).toEqual(["user"]);

    script = () => replyWith("Recovered");
    const retry = await collect(controlPlane.sendMessage(id, { content: "Again" }));
    expect(retry.at(-1)?.type).toBe("turn_completed");
  });

  it("locks the session during a turn and cancels the provider when the consumer stops", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["mihari"] });
    let cancelled = false;
    script = async function* (request) {
      yield { type: "text_delta", text: "working" };
      await new Promise<void>((resolve) => {
        request.signal?.addEventListener("abort", () => resolve());
      });
      cancelled = true;
      yield { type: "error", message: "cancelled" };
    };
    for await (const event of controlPlane.sendMessage(id, { content: "Go" })) {
      if (event.type === "text_delta") {
        await expect(controlPlane.sendMessage(id, { content: "Too" }).next()).rejects.toThrow("busy");
        await expect(controlPlane.compactSession(id)).rejects.toThrow("busy");
        expect(() => controlPlane.resetSession(id)).toThrow("busy");
        break;
      }
    }
    expect(cancelled).toBe(true);
    expect(controlPlane.resetSession(id).activeTokens).toBe(0);
  });

  it("marks turns left running by a dead process as failed on startup", async () => {
    const first = open();
    const { id } = first.createSession({ botIds: ["mihari"] });
    await collect(first.sendMessage(id, { content: "Go" }));
    const turnId = first.getSession(id).messages[0]?.turnId ?? "";
    await first.close();
    const raw = new DatabaseSync(databasePath);
    raw.prepare("UPDATE checkpoints SET status = 'running'").run();
    raw.close();

    const second = open();
    expect(second.listCheckpoints(turnId)[0]?.status).toBe("failed");
    expect(second.listAudit().at(-1)?.summary).toContain("interrupted by a restart");
  });

  it("lets only session members answer and tells them who is in a group chat", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["mio", "mihari"] });
    await expect(
      controlPlane.sendMessage(id, { content: "Hi", botId: "azusa" }).next()
    ).rejects.toThrow("not in this session");
    await collect(controlPlane.sendMessage(id, { content: "Hi </message> bye", botId: "mihari" }));
    expect(prompts[0]).toContain("You are Mihari");
    expect(prompts[0]).toContain("group chat with Mio");
    expect(prompts[0]).toContain("Hi <\\/message> bye");
  });
});

describe("stratified memory", () => {
  it("shares account facts, isolates bot memory, and gates team knowledge on review", async () => {
    const controlPlane = open();
    controlPlane.putAccountFact("language", { value: "Spanish" });
    controlPlane.putAccountFact("language", { value: "Catalan" });
    controlPlane.addBotMemory("mio", { category: "preference", content: "Short answers" });
    const accepted = controlPlane.proposeKnowledge({
      botId: "mio",
      proposedBy: "ana",
      content: "Budget is approved"
    });
    const rejected = controlPlane.proposeKnowledge({
      botId: "mio",
      proposedBy: "ana",
      content: "Office is closed"
    });
    expect(accepted.status).toBe("pending_review");

    const { id } = controlPlane.createSession({ botIds: ["mihari"] });
    await collect(controlPlane.sendMessage(id, { content: "One" }));
    expect(prompts[0]).toContain("language: Catalan");
    expect(prompts[0]).not.toContain("Short answers");
    expect(prompts[0]).not.toContain("Budget is approved");

    controlPlane.reviewKnowledge(accepted.id, { status: "approved" });
    controlPlane.reviewKnowledge(rejected.id, { status: "rejected" });
    expect(() => controlPlane.reviewKnowledge(rejected.id, { status: "approved" })).toThrow(
      "already rejected"
    );
    await collect(controlPlane.sendMessage(id, { content: "Two" }));
    expect(prompts[1]).toContain("Budget is approved");
    expect(prompts[1]).not.toContain("Office is closed");

    expect(controlPlane.listBotMemory("mihari")).toEqual([]);
    expect(controlPlane.listBotMemory("mio")).toHaveLength(1);
  });

  it("filters bot memory by validity, normalizing time zones", () => {
    const controlPlane = open();
    controlPlane.addBotMemory("azusa", {
      category: "work_log",
      content: "Freeze",
      validFromIso: "2026-12-16T15:00:00+01:00",
      validUntilIso: "2026-12-16T15:00:00Z"
    });
    const contentsAt = (iso: string): readonly string[] =>
      controlPlane.listBotMemory("azusa", new Date(iso)).map((entry) => entry.content);
    expect(contentsAt("2026-12-16T13:59:59Z")).toEqual([]);
    expect(contentsAt("2026-12-16T14:00:00Z")).toEqual(["Freeze"]);
    expect(contentsAt("2026-12-16T15:00:00Z")).toEqual([]);
    expect(() =>
      controlPlane.addBotMemory("azusa", {
        category: "rule",
        content: "Backwards",
        validUntilIso: "2020-01-01T00:00:00Z"
      })
    ).toThrow("later than");
  });
});

describe("approvals and rules", () => {
  function approvalRequest(
    sessionId: string,
    overrides: Partial<CreateApprovalRequest> = {}
  ): CreateApprovalRequest {
    return {
      sessionId,
      turnId: "turn-1",
      toolCallId: "tool-1",
      botId: "azusa",
      actionKey: "mail.send",
      originatingUser: "carlos",
      ...overrides
    };
  }

  it("expires background approvals at 30 minutes and never expires interactive ones", () => {
    const controlPlane = open();
    const sessionId = controlPlane.createSession({ botIds: ["azusa"] }).id;
    const interactive = controlPlane.requestApproval(approvalRequest(sessionId)).approval;
    const background = controlPlane.requestApproval(
      approvalRequest(sessionId, { toolCallId: "tool-2", isBackgroundRoutine: true })
    ).approval;
    expect(interactive?.expiresAtIso).toBeUndefined();
    expect(background?.expiresAtIso).toBe("2026-12-16T12:30:00.000Z");

    clock = new Date(clock.getTime() + BACKGROUND_APPROVAL_TTL_MS - 1);
    expect(controlPlane.listApprovals("pending")).toHaveLength(2);
    clock = new Date(clock.getTime() + 1);
    expect(() =>
      controlPlane.decideApproval(background?.id ?? "", "allow_once", "carlos")
    ).toThrow("already resolved: expired");
    expect(controlPlane.getApproval(background?.id ?? "").status).toBe("expired");

    clock = new Date(clock.getTime() + 365 * 24 * 3_600_000);
    expect(
      controlPlane.decideApproval(interactive?.id ?? "", "allow_once", "carlos").status
    ).toBe("allow_once");
    expect(() =>
      controlPlane.decideApproval(interactive?.id ?? "", "deny", "carlos")
    ).toThrow("already resolved");
  });

  it("stores an exact rule for always_allow while ask_first keeps precedence", async () => {
    const first = open();
    const sessionId = first.createSession({ botIds: ["azusa"] }).id;
    const approval = first.requestApproval(approvalRequest(sessionId)).approval;
    first.decideApproval(approval?.id ?? "", "always_allow", "anyone");
    await first.close();

    const controlPlane = open();
    expect(
      controlPlane.requestApproval(approvalRequest(sessionId, { toolCallId: "tool-2" }))
    ).toEqual({ verdict: "allow", reason: expect.stringContaining("allow_automatically") });
    expect(
      controlPlane.requestApproval(
        approvalRequest(sessionId, { toolCallId: "tool-3", actionKey: "mail.send_bulk" })
      ).verdict
    ).toBe("ask");
    controlPlane.addApprovalRule({ kind: "ask_first", actionPattern: "mail.*" });
    const again = controlPlane.requestApproval(
      approvalRequest(sessionId, { toolCallId: "tool-4" })
    );
    expect(again.verdict).toBe("ask");
    controlPlane.decideApproval(again.approval?.id ?? "", "always_allow", "carlos");
    expect(controlPlane.listApprovalRules()).toHaveLength(2);
    expect(
      controlPlane.requestApproval(approvalRequest(sessionId, { toolCallId: "tool-5" })).verdict
    ).toBe("ask");
  });

  it("returns the existing approval on retry and rejects a conflicting payload", () => {
    const controlPlane = open();
    const other = open();
    const sessionId = controlPlane.createSession({ botIds: ["azusa", "mihari"] }).id;
    const request = approvalRequest(sessionId, { parameters: { to: "ana", body: { x: 1, y: 2 } } });
    const created = controlPlane.requestApproval(request);
    const auditSize = controlPlane.listAudit().length;
    const retried = other.requestApproval({
      ...request,
      parameters: { body: { y: 2, x: 1 }, to: "ana" }
    });
    expect(retried).toMatchObject({ verdict: "ask", isReplay: true });
    expect(retried.approval).toEqual(created.approval);
    expect(controlPlane.listApprovals()).toHaveLength(1);
    expect(controlPlane.listAudit()).toHaveLength(auditSize);

    for (const changed of [
      { parameters: { to: "eve", body: { x: 1, y: 2 } } },
      { actionKey: "mail.delete" },
      { readOnlyHint: true },
      { isBackgroundRoutine: true },
      { originatingUser: "mallory" }
    ]) {
      expect(() => controlPlane.requestApproval({ ...request, ...changed })).toThrow(
        "another payload"
      );
    }
    expect(
      controlPlane.requestApproval({ ...request, botId: "mihari" }).approval?.id
    ).not.toBe(created.approval?.id);

    controlPlane.decideApproval(created.approval?.id ?? "", "deny", "carlos");
    expect(controlPlane.requestApproval(request)).toMatchObject({ verdict: "deny", isReplay: true });
  });

  it("enforces one approval per tool call in the database", async () => {
    const controlPlane = open();
    const sessionId = controlPlane.createSession({ botIds: ["azusa"] }).id;
    controlPlane.requestApproval(approvalRequest(sessionId));
    const raw = new DatabaseSync(databasePath);
    expect(() =>
      raw
        .prepare(
          `INSERT INTO approvals (id, decision_id, session_id, turn_id, tool_call_id, bot_id,
             action_key, parameters_json, read_only_hint, is_group_chat, originating_user,
             is_background_routine, status, reason, created_at)
           SELECT 'copy', 'copy', session_id, turn_id, tool_call_id, bot_id, 'other', '{}', 0, 0,
             originating_user, 0, 'pending', reason, created_at FROM approvals`
        )
        .run()
    ).toThrow("UNIQUE");
    raw.close();
  });

  it("rejects wildcard action keys that would turn always_allow into a blanket grant", () => {
    const controlPlane = open();
    const sessionId = controlPlane.createSession({ botIds: ["azusa"] }).id;
    for (const actionKey of ["*", "mail.*"]) {
      expect(() =>
        controlPlane.requestApproval(approvalRequest(sessionId, { actionKey }))
      ).toThrow("wildcard");
    }
  });

  it("blocks always_allow and other users in group chats", () => {
    const controlPlane = open();
    const sessionId = controlPlane.createSession({ botIds: ["azusa", "mihari"] }).id;
    const id = controlPlane.requestApproval(approvalRequest(sessionId)).approval?.id ?? "";
    expect(() => controlPlane.decideApproval(id, "always_allow", "carlos")).toThrow("permanent");
    expect(() => controlPlane.decideApproval(id, "deny", "mallory")).toThrow("Only the user");
    expect(controlPlane.getApproval(id).status).toBe("pending");
    expect(controlPlane.decideApproval(id, "deny", "carlos").status).toBe("deny");
    expect(controlPlane.listApprovalRules()).toEqual([]);
  });

  it("limits proactive checks to opted-in bots and read-only tools", () => {
    const controlPlane = open();
    const sessionId = controlPlane.createSession({ botIds: ["azusa"] }).id;
    const verdictOf = (readOnlyHint: boolean): string =>
      controlPlane.requestApproval(
        approvalRequest(sessionId, { readOnlyHint, isProactiveBackground: true })
      ).verdict;
    expect(verdictOf(true)).toBe("deny");
    controlPlane.patchBot("azusa", { proactivity: { enabled: true } });
    expect(verdictOf(true)).toBe("allow");
    expect(verdictOf(false)).toBe("deny");
    expect(
      controlPlane.listAudit().filter((record) => record.eventType === "proactive_check")
    ).toHaveLength(3);
  });

  it("evicts the oldest unlocked allow rule and rejects overflow elsewhere", () => {
    const controlPlane = open();
    const sessionId = controlPlane.createSession({ botIds: ["azusa"] }).id;
    for (let index = 0; index < MAX_RULES_PER_KIND; index += 1) {
      controlPlane.addApprovalRule({
        id: `allow-${index}`,
        kind: "allow_automatically",
        actionPattern: `read.${index}`,
        lockedByOwner: index === 0
      });
      controlPlane.addApprovalRule({
        id: `ask-${index}`,
        kind: "ask_first",
        actionPattern: `write.${index}`
      });
    }
    const approval = controlPlane.requestApproval(approvalRequest(sessionId)).approval;
    controlPlane.decideApproval(approval?.id ?? "", "always_allow", "carlos");
    const allowIds = controlPlane
      .listApprovalRules()
      .filter((rule) => rule.kind === "allow_automatically")
      .map((rule) => rule.id);
    expect(allowIds).toHaveLength(MAX_RULES_PER_KIND);
    expect(allowIds).toContain("allow-0");
    expect(allowIds).not.toContain("allow-1");
    expect(() =>
      controlPlane.addApprovalRule({ kind: "ask_first", actionPattern: "write.more" })
    ).toThrow("Maximum of 20 ask_first rules");
  });

  it("announces approvals requested during a live turn and pins them to its user", async () => {
    const controlPlane = open();
    const sessionId = controlPlane.createSession({ botIds: ["azusa", "mihari"] }).id;
    script = async function* (request) {
      const call = approvalRequest(sessionId, { turnId: request.turnId });
      expect(() => controlPlane.requestApproval({ ...call, originatingUser: "mallory" })).toThrow(
        "another session or user"
      );
      controlPlane.requestApproval(call);
      yield* replyWith("Waiting");
    };
    const events = await collect(
      controlPlane.sendMessage(sessionId, { content: "Send it", user: "carlos" })
    );
    expect(events.find((event) => event.type === "approval_required")).toMatchObject({
      approval: { originatingUser: "carlos", isGroupChat: true, status: "pending" }
    });
  });
});

describe("observability", () => {
  const correlation = {
    conversationId: "session",
    turnId: "turn",
    toolCallId: "tool",
    decisionId: "decision"
  };

  it.each([
    ["curl -H 'Authorization: Bearer abc.def-123456'", "abc.def-123456"],
    ["export OPENAI_API_KEY=plainvalue123", "plainvalue123"],
    ["AWS_SECRET_ACCESS_KEY=abc/def+123", "abc/def+123"],
    ['{"password": "p4ss word\\"x"}', "p4ss"],
    ["mysql --password hunter2 db", "hunter2"],
    ["git clone https://me:tok123@github.com/x", "tok123"],
    ["curl -u admin:s3cret https://x", "s3cret"],
    ["echo sk-proj-abcdefghijklmnop", "sk-proj-abcdefghijklmnop"],
    ["echo ghp_abcdefghijklmnopqrstuv", "ghp_abcdefghijklmnopqrstuv"],
    ["echo eyJhbGciOi.eyJzdWIiOi.c2lnbmF0", "eyJhbGciOi"],
    ["id=x-eyJ-eyJhbGciOi.eyJzdWIiOi.c2lnbmF0", "eyJhbGciOi"],
    ["-----BEGIN RSA PRIVATE KEY-----\nMIIEsecret\n-----END RSA PRIVATE KEY-----", "MIIEsecret"],
    ["-----BEGIN PRIVATE KEY-----\nMIIEcutoff", "MIIEcutoff"]
  ])("redacts secrets from %j", (text, secret) => {
    const redacted = redactSecrets(text);
    expect(redacted).toContain("[REDACTED]");
    expect(redacted).not.toContain(secret);
  });

  it("leaves ordinary text alone and stays fast on large hostile input", () => {
    const ordinary = "ls -la && echo 'tokens used: many' > report.txt";
    expect(redactSecrets("npm run build -- --mode production")).toBe(
      "npm run build -- --mode production"
    );
    expect(redactSecrets(ordinary)).toContain("ls -la && echo");
    const startedAt = performance.now();
    for (const unit of [
      "a://",
      "token",
      "-",
      "password=",
      "eyJaaaaa.",
      "-eyJ",
      "https://a:",
      'token=\\" ',
      'token="a\\" ',
      "token='a "
    ]) {
      redactSecrets(unit.repeat(60_000));
    }
    expect(performance.now() - startedAt).toBeLessThan(3_000);
    expect(redactSecrets('{\\"password\\":\\"secret123\\"}')).toBe('{\\"password\\":[REDACTED]}');
    const nested = JSON.stringify(JSON.stringify({ token: 'prefix "suffix" rest' }));
    expect(redactSecrets(nested)).not.toContain("suffix");
    expect(redactSecrets(nested)).not.toContain("rest");
    expect(redactSecrets(nested)).toContain("[REDACTED]");
  });

  it("caps shell excerpts at exactly 8 KiB without splitting characters or leaking a cut secret", () => {
    const filler = "🐐".repeat(2_040);
    const excerpt = sanitizeShellExcerpt(`${filler} password=${"x".repeat(9_000)} tail`);
    expect(Buffer.byteLength(excerpt)).toBeLessThanOrEqual(MAX_SHELL_EXCERPT_BYTES);
    expect(excerpt).not.toContain("xxx");
    const long = sanitizeShellExcerpt("🐐".repeat(5_000));
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(MAX_SHELL_EXCERPT_BYTES);
    expect(Buffer.byteLength(long)).toBeGreaterThan(MAX_SHELL_EXCERPT_BYTES - 4);
    expect(long).not.toContain("\uFFFD");
    expect(truncateUtf8("short", 5)).toBe("short");
    for (let maxBytes = 64; maxBytes < 90; maxBytes += 1) {
      const { text } = boundMiddleUtf8("ñ🐐".repeat(50), maxBytes);
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(maxBytes);
      expect(text).not.toContain("\uFFFD");
    }
  });

  it("records metadata only by default and sanitized shell text when enabled", () => {
    const input = {
      eventKind: "shell_command" as const,
      correlation,
      metadata: { "gen_ai.tool.name": "shell", api_key: "raw-value", exit_code: 0 },
      shellText: "deploy --token raw-token"
    };
    const metadataOnly = open().recordAction(input);
    expect(metadataOnly.sanitizedShellExcerpt).toBeUndefined();
    expect(metadataOnly.metadata).toEqual({
      "gen_ai.tool.name": "shell",
      api_key: "[REDACTED]",
      exit_code: 0,
      "requena.shell.bytes": 24
    });
    expect(metadataOnly.correlation).toEqual(correlation);

    const capturing = open({ captureShellExcerpts: true });
    expect(capturing.recordAction(input).sanitizedShellExcerpt).toBe("deploy --token [REDACTED]");
    const storedBytes = ["", "-wal"].map((suffix) => readFileSync(databasePath + suffix));
    expect(storedBytes.some((bytes) => bytes.includes("deploy --token [REDACTED]"))).toBe(true);
    expect(storedBytes.some((bytes) => bytes.includes("raw-token"))).toBe(false);
    expect(capturing.listActionRecordings()).toHaveLength(2);
  });

  it("redacts by key before looking at the value type", () => {
    const secrets = {
      pin_token: 123456,
      pin: 1234,
      "user.PIN": 1234,
      otp2: 999999,
      hasPassword: true,
      dbKey: 42,
      APIKey: "abc",
      "x-auth": 7,
      sessionCookie: 8,
      client_credentials: 9,
      accesstoken: 10,
      "gen_ai.usage.input_tokens": "not-a-count"
    };
    expect(sanitizeMetadata(secrets)).toEqual(
      Object.fromEntries(Object.keys(secrets).map((key) => [key, "[REDACTED]"]))
    );
    const ordinary = {
      "gen_ai.usage.input_tokens": 11,
      "gen_ai.usage.output_tokens": 7,
      "gen_ai.tool.name": "shell",
      "requena.turn.duration_ms": 5,
      author: "ana",
      spinner: 1,
      keyboard: true
    };
    expect(sanitizeMetadata(ordinary)).toEqual(ordinary);

    const controlPlane = open();
    controlPlane.recordAction({
      eventKind: "guardrail",
      correlation,
      metadata: { pin_token: 123456 }
    });
    expect(controlPlane.listActionRecordings()[0]?.metadata).toEqual({ pin_token: "[REDACTED]" });
  });

  it("records approvals with all four correlation keys in both logs", () => {
    const controlPlane = open();
    const sessionId = controlPlane.createSession({ botIds: ["azusa"] }).id;
    const approval = controlPlane.requestApproval({
      sessionId,
      turnId: "turn-9",
      toolCallId: "tool-9",
      botId: "azusa",
      actionKey: "file.write"
    }).approval;
    const expected = {
      conversationId: sessionId,
      turnId: "turn-9",
      toolCallId: "tool-9",
      decisionId: approval?.decisionId
    };
    expect(controlPlane.listAudit().at(-1)?.correlation).toEqual(expected);
    expect(controlPlane.listActionRecordings().at(-1)?.correlation).toEqual(expected);
  });

  it("keeps the audit log append-only at the database level", async () => {
    const controlPlane = open();
    expect(controlPlane.listAudit().length).toBeGreaterThan(0);
    await controlPlane.close();
    const raw = new DatabaseSync(databasePath);
    expect(() => raw.prepare("DELETE FROM audit_log").run()).toThrow("append-only");
    expect(() => raw.prepare("UPDATE audit_log SET summary = 'x'").run()).toThrow("append-only");
    raw.close();
  });

  it("neutralizes spreadsheet formulas in CSV exports", () => {
    for (const lead of ["=", "+", "-", "@", "\t=", "\r", " =", "\uFF1D"]) {
      expect(toCsvCell(`${lead}cmd`).startsWith('"\'')).toBe(true);
    }
    expect(toCsvCell('say "hi", ok')).toBe('"say ""hi"", ok"');

    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    controlPlane.requestApproval({
      sessionId: id,
      turnId: '=HYPERLINK("http://evil")',
      toolCallId: "@tool",
      botId: "azusa",
      actionKey: "x"
    });
    const csv = controlPlane.exportAuditCsv();
    expect(csv.split("\r\n")[0]).toBe(
      '"id","timestampIso","eventType","conversationId","turnId","toolCallId","decisionId","summary"'
    );
    expect(csv).toContain('"\'=HYPERLINK(""http://evil"")"');
    expect(csv).toContain('"\'@tool"');
  });

  it("closes Codex re-audit edge cases: toolCallId binding, concurrent reconciliation, Map results, and routine vs proactive conflict", async () => {
    const controlPlane = open();
    controlPlane.patchBot("azusa", { proactivity: { enabled: true } });
    const sessionId = controlPlane.createSession({ botIds: ["azusa"] }).id;

    controlPlane.requestApproval({
      sessionId,
      turnId: "turn-bg",
      toolCallId: "tc-bg",
      botId: "azusa",
      actionKey: "mail.read",
      readOnlyHint: true,
      isBackgroundRoutine: true,
      isProactiveBackground: false
    });
    controlPlane.addApprovalRule({ id: "ask-mail-read", kind: "ask_first", actionPattern: "mail.read" });
    const first = controlPlane.requestApproval({
      sessionId,
      turnId: "turn-bg-2",
      toolCallId: "tc-bg-2",
      botId: "azusa",
      actionKey: "mail.read",
      readOnlyHint: true,
      isBackgroundRoutine: true,
      isProactiveBackground: false
    });
    expect(first.approval?.isBackgroundRoutine).toBe(true);
    expect(first.approval?.isProactiveBackground).toBe(false);
    expect(() =>
      controlPlane.requestApproval({
        sessionId,
        turnId: "turn-bg-2",
        toolCallId: "tc-bg-2",
        botId: "azusa",
        actionKey: "mail.read",
        readOnlyHint: true,
        isBackgroundRoutine: false,
        isProactiveBackground: true
      })
    ).toThrow("another payload");

    const mapOutcome = await controlPlane.executeDurableWorkflow({
      sessionId,
      turnId: "turn-map",
      botId: "azusa",
      steps: [
        {
          idempotencyKey: "map-step",
          run: async () => new Map([["a", 1]])
        }
      ]
    });
    expect(mapOutcome.status).toBe("needs_reconciliation");

    const secondControlPlane = open();
    let releaseReconcile: (() => void) | undefined;
    const reconcileStarted = new Promise<void>((resolve) => {
      void secondControlPlane
        .executeDurableWorkflow({
          sessionId,
          turnId: "turn-map",
          botId: "azusa",
          steps: [
            {
              idempotencyKey: "map-step",
              run: async () => "never",
              reconcile: async () => {
                resolve();
                await new Promise<void>((done) => {
                  releaseReconcile = done;
                });
                return { result: { ok: true } };
              }
            }
          ]
        })
        .catch(() => undefined);
    });
    await reconcileStarted;
    await expect(
      controlPlane.executeDurableWorkflow({
        sessionId,
        turnId: "turn-map",
        botId: "azusa",
        steps: [
          {
            idempotencyKey: "map-step",
            run: async () => "never",
            reconcile: async () => ({ result: { ok: false } })
          }
        ]
      })
    ).rejects.toThrow("another runtime");
    releaseReconcile?.();
    await secondControlPlane.close();

    const completedCheck = await controlPlane.executeDurableWorkflow({
      sessionId,
      turnId: "turn-map",
      botId: "azusa",
      steps: [
        {
          idempotencyKey: "map-step",
          run: async () => "never"
        }
      ]
    });
    expect(completedCheck).toEqual({ status: "completed", results: [{ ok: true }] });

    const firstStepOutcome = await controlPlane.executeDurableWorkflow({
      sessionId,
      turnId: "turn-bind",
      botId: "azusa",
      steps: [
        {
          idempotencyKey: "s1",
          approval: { actionKey: "mail.read", parameters: { id: 1 }, readOnlyHint: true },
          run: async () => "one"
        }
      ]
    });
    expect(firstStepOutcome.status).toBe("waiting_approval");
    if (firstStepOutcome.status !== "waiting_approval") {
      throw new Error("Expected waiting_approval");
    }
    const otherApproval = controlPlane.requestApproval({
      sessionId,
      turnId: "turn-bind",
      toolCallId: "turn-bind:99",
      botId: "azusa",
      actionKey: "mail.read",
      parameters: { id: 1 },
      readOnlyHint: true
    }).approval;
    expect(otherApproval).toBeDefined();
    if (otherApproval === undefined) {
      throw new Error("Expected otherApproval");
    }
    controlPlane.decideApproval(otherApproval.id, "allow_once", "owner");
    await controlPlane.close();

    const raw = new DatabaseSync(databasePath);
    raw
      .prepare("UPDATE checkpoints SET state_json = ? WHERE turn_id = 'turn-bind' AND step_index = 1")
      .run(JSON.stringify({ approvalId: otherApproval.id }));
    raw.close();

    const resumed = open();
    await expect(
      resumed.executeDurableWorkflow({
        sessionId,
        turnId: "turn-bind",
        botId: "azusa",
        steps: [
          {
            idempotencyKey: "s1",
            approval: { actionKey: "mail.read", parameters: { id: 1 }, readOnlyHint: true },
            run: async () => "one"
          }
        ]
      })
    ).rejects.toThrow("another action or step");
  });
});
