import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ProviderRegistry } from "@requena-bots/providers";
import {
  ChatStreamEventSchema,
  GeneratedFileArtifactSchema,
  MAX_GENERATED_FILE_BYTES,
  type ChatStreamEvent,
  type GeneratedFileArtifact,
  type GeneratedFileFormat,
  type GeneratedFileRecord,
  type MessageRecord,
  type ProviderStreamChunk,
  type ProviderTurnRequest,
  type SubscriptionProvider,
  type ToolResultEvent
} from "@requena-bots/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  GeneratedFileStorage,
  prepareGeneratedFile,
  sanitizeGeneratedFilename,
  withoutPrivateFiles
} from "./generated-files.js";
import { DurableControlPlane, SqliteStore } from "./index.js";
import { renderPdf, toPdfText } from "./pdf-writer.js";
import { MIGRATIONS } from "./sqlite-store.js";

const SECRET = "sk_live_abcdefghijklmnop";
const NOW = "2026-12-21T12:00:00.000Z";

let directory = "";
let opened: DurableControlPlane[] = [];
let turns: ProviderTurnRequest[] = [];
let replies: string[] = [];
let hookAnswer: (event: Record<string, unknown>) => object | Promise<object>;

const databasePath = (): string => join(directory, "state.sqlite");
const latin1 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("latin1");
const mode = (path: string): number => statSync(path).mode & 0o777;
const file = (fields: object = {}): object => ({
  kind: "file_create",
  filename: "notes.md",
  format: "md",
  content: "# Notes",
  ...fields
});
const ask = (action: object, text = "Here."): string =>
  `${text}\n\n\`\`\`requena-action\n${JSON.stringify(action)}\n\`\`\``;

function open(path = databasePath()): DurableControlPlane {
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
        yield { type: "completed", estimatedInputTokens: 1, estimatedOutputTokens: 1 };
      }
    });
  }
  const controlPlane = new DurableControlPlane({
    databasePath: path,
    providers,
    now: () => new Date(NOW),
    egressResolver: async () => ["93.184.216.34"],
    egressTransport: async ({ body }) => {
      const { event } = JSON.parse(body ?? "{}") as { event: Record<string, unknown> };
      return Response.json(await hookAnswer(event));
    }
  });
  opened.push(controlPlane);
  return controlPlane;
}

async function send(
  controlPlane: DurableControlPlane,
  sessionId: string,
  options: { readonly allowActions?: boolean; readonly allowAttachments?: boolean } = {}
): Promise<readonly ChatStreamEvent[]> {
  const events: ChatStreamEvent[] = [];
  for await (const event of controlPlane.sendMessage(
    sessionId,
    { content: "Go", acceptToolEvents: true },
    options
  )) {
    events.push(ChatStreamEventSchema.parse(event));
  }
  return events;
}

const results = (events: readonly ChatStreamEvent[]): readonly ToolResultEvent[] =>
  events.filter((event) => event.type === "tool_result");
const artifactOf = (message: Pick<MessageRecord, "content"> | undefined): GeneratedFileArtifact =>
  GeneratedFileArtifactSchema.parse(JSON.parse(message?.content.split("\n\n").slice(1).join("\n\n") ?? ""));
const prepare = (fields: {
  readonly filename?: string;
  readonly title?: string;
  readonly format?: GeneratedFileFormat;
  readonly content: string;
}) => prepareGeneratedFile({ kind: "file_create", filename: "a", format: "md", ...fields });

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "requena-files-"));
  opened = [];
  turns = [];
  replies = [];
  hookAnswer = () => ({ decision: "allow" });
});

afterEach(async () => {
  await Promise.allSettled(opened.map((controlPlane) => controlPlane.close()));
  rmSync(directory, { recursive: true, force: true });
});

describe("renderPdf", () => {
  it("writes a PDF 1.4 whose cross-reference table points at every object", () => {
    const pdf = latin1(renderPdf("Gastos", "Hola"));
    expect(pdf.startsWith("%PDF-1.4\n")).toBe(true);
    expect(pdf.endsWith("%%EOF\n")).toBe(true);
    const start = Number(/startxref\n(\d+)\n/.exec(pdf)?.[1]);
    expect(pdf.slice(start, start + 5)).toBe("xref\n");
    const offsets = [...pdf.slice(start).matchAll(/^(\d{10}) 00000 n $/gm)].map((match) => Number(match[1]));
    expect(pdf).toContain(`/Size ${offsets.length + 1} `);
    offsets.forEach((offset, index) => {
      expect(pdf.slice(offset).startsWith(`${index + 1} 0 obj\n`)).toBe(true);
    });
    for (const [, declared, stream] of pdf.matchAll(/\/Length (\d+) >>\nstream\n([\s\S]*?)\nendstream/g)) {
      expect(stream).toHaveLength(Number(declared));
    }
    expect(renderPdf("Gastos", "Hola")).toEqual(renderPdf("Gastos", "Hola"));
  });

  it("wraps long lines and continues on more pages without losing a line", () => {
    const lines = Array.from({ length: 200 }, (_, index) => `Line ${index} ${"word ".repeat(40)}`);
    const pdf = latin1(renderPdf("Long", [...lines, "W".repeat(500)].join("\n")));
    const count = Number(/\/Count (\d+)/.exec(pdf)?.[1]);
    expect(count).toBeGreaterThan(5);
    expect(pdf.match(/\/Type \/Page /g)).toHaveLength(count);
    for (let index = 0; index < lines.length; index += 1) {
      expect(pdf).toContain(`(Line ${index} word`);
    }
    expect(pdf.match(/W/g)?.length).toBeGreaterThanOrEqual(500);
    const heights = [...pdf.matchAll(/1 0 0 1 56 ([\d.]+) Tm/g)].map((match) => Number(match[1]));
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(56);
  });

  it("stays inert and escapes everything that could look like PDF syntax", () => {
    const hostile =
      ") Tj ET endstream endobj << /OpenAction << /S /JavaScript /JS (app.alert(1)) >> /URI (x) >> \\";
    const pdf = latin1(renderPdf(hostile, hostile));
    expect(pdf).not.toMatch(/\/(?:OpenAction|JavaScript|JS|URI|AA|Launch|EmbeddedFile|Annots|AcroForm)\b/);
    expect(pdf).toContain("\\051 Tj ET endstream");
    expect(Buffer.from(pdf, "latin1").every((byte) => byte === 0x0a || (byte >= 0x20 && byte < 0x7f))).toBe(true);
  });

  it("keeps Latin-1 text and reduces the rest", () => {
    expect(toPdfText("¡Año “uno”—€5!\r\n\tcafe\u0301 ﬁn\u0007 日 🐐")).toBe('¡Año "uno"-EUR5!\n    café fin ? ?');
    expect(latin1(renderPdf("t", "ñ"))).toContain("(\\361)");
  });
});

describe("prepareGeneratedFile", () => {
  it.each([
    ["../../etc/passwd", "md", "etc_passwd.md"],
    ["C:\\temp\\x.csv", "csv", "C_temp_x.csv"],
    ["a\u0000b\nc.txt", "txt", "a b c.txt"],
    ["invoice\u202Efdp.exe", "pdf", "invoice fdp.exe.pdf"],
    ["report.pdf", "md", "report.md"],
    ["REPORT.MD", "md", "REPORT.md"],
    [".hidden", "json", "hidden.json"],
    ["///", "txt", "file.txt"],
    ["x".repeat(120), "json", `${"x".repeat(115)}.json`]
  ] as const)("turns the name %j into a plain %s name", (name, format, expected) => {
    expect(sanitizeGeneratedFilename(name, format)).toBe(expected);
  });

  it.each(["md", "csv", "txt", "json", "pdf"] as const)("redacts credentials in a %s file", (format) => {
    const content = format === "json" ? JSON.stringify({ note: SECRET }) : `key ${SECRET} end`;
    const prepared = prepare({ filename: SECRET, title: `T ${SECRET}`, format, content });
    expect(JSON.stringify({ ...prepared, bytes: latin1(prepared.bytes) })).not.toContain("abcdefghijklmnop");
    expect(prepared.filename.endsWith(`.${format}`)).toBe(true);
    expect(latin1(prepared.bytes)).toContain("[REDACTED]");
  });

  it("redacts JSON by value, keeps it valid, and leaves clean JSON untouched", () => {
    const clean = '{ "key": "name",\n  "n": 12345678901234567890 }';
    expect(prepare({ format: "json", content: clean }).content).toBe(clean);
    const dirty = `{"password":"hunter2","tokens":["aaaa",7],"nested":{"\\u0061pi_key":"zzz"},"pem":"-----BEGIN PRIVATE KEY-----\\nMIIabc\\n-----END PRIVATE KEY-----","esc":"\\u0073k_live_abcdefghijklmnop","ok":true}`;
    expect(JSON.parse(prepare({ format: "json", content: dirty }).content)).toEqual({
      password: "[REDACTED]",
      tokens: ["[REDACTED]", "[REDACTED]"],
      nested: { api_key: "[REDACTED]" },
      pem: "[REDACTED]",
      esc: "[REDACTED]",
      ok: true
    });
    expect(() => prepare({ format: "json", content: "{oops" })).toThrow("must be valid JSON");
  });

  it.each(["accessToken", "refreshToken", "dbPassword", "webhookSecret", "authorization"])(
    "redacts the value of the JSON key %s",
    (key) => {
      const { content } = prepare({ format: "json", content: JSON.stringify([{ [key]: "hunter2", a: 1 }]) });
      expect(JSON.parse(content)).toEqual([{ [key]: "[REDACTED]", a: 1 }]);
    }
  );

  it.each(["credentials", "auth", "secrets"])("redacts every leaf below the JSON key %s", (key) => {
    const nested = { user: "admin", list: [{ value: "hunter2" }, 7], deep: { on: true } };
    const { content } = prepare({ format: "json", content: JSON.stringify({ [key]: nested, name: "x" }) });
    expect(JSON.parse(content)).toEqual({
      [key]: {
        user: "[REDACTED]",
        list: [{ value: "[REDACTED]" }, "[REDACTED]"],
        deep: { on: "[REDACTED]" }
      },
      name: "x"
    });
  });

  it("refuses a file whose final bytes are too large", () => {
    expect(() => prepare({ format: "pdf", content: "\n".repeat(500_000) })).toThrow(
      `at most ${MAX_GENERATED_FILE_BYTES} bytes`
    );
  });
});

describe("GeneratedFileStorage", () => {
  const record = (id: string, sizeBytes: number, sessionId = "session_1"): GeneratedFileRecord => ({
    id,
    sessionId,
    turnId: "t",
    botId: "azusa",
    filename: "a.md",
    title: "a",
    format: "md",
    mimeType: "text/markdown",
    sizeBytes,
    createdAtIso: NOW
  });
  const store = (storage: GeneratedFileStorage, id: string, text = "hello") => {
    const entry = record(id, text.length);
    return { record: entry, storagePath: storage.write(entry, Buffer.from(text)) };
  };

  it("keeps files private and never overwrites one", () => {
    const storage = new GeneratedFileStorage(databasePath());
    const stored = store(storage, "file_1");
    const root = join(directory, "artifacts");
    expect(stored.storagePath).toBe("session_1/file_1.md");
    expect([mode(root), mode(join(root, "session_1"))]).toEqual([0o700, 0o700]);
    expect(mode(join(root, stored.storagePath))).toBe(0o600);
    expect(Buffer.from(storage.read(stored)).toString()).toBe("hello");
    expect(() => store(storage, "file_1", "other")).toThrow("EEXIST");
    const odd = record("file_2", 1, "../../escape");
    expect(storage.write(odd, Buffer.from("x"))).toMatch(/^[0-9a-f]{32}\/file_2\.md$/);
    expect(existsSync(join(directory, "..", "escape"))).toBe(false);
  });

  it("neither reads, removes, nor writes through any symbolic link, even an internal one", () => {
    const storage = new GeneratedFileStorage(databasePath());
    const root = join(directory, "artifacts");
    const [victim, linked] = [store(storage, "file_1"), store(storage, "file_2")];
    rmSync(join(root, linked.storagePath));
    symlinkSync(join(root, victim.storagePath), join(root, linked.storagePath));
    expect(() => storage.read(linked)).toThrow("symbolic link");
    expect(() => storage.remove(linked.storagePath)).toThrow("symbolic link");

    symlinkSync(join(root, "session_1"), join(root, "session_2"));
    const through = { ...victim, storagePath: "session_2/file_1.md" };
    expect(() => storage.read(through)).toThrow("symbolic link");
    expect(() => storage.remove(through.storagePath)).toThrow("symbolic link");
    expect(() => storage.write(record("file_3", 1, "session_2"), Buffer.from("x"))).toThrow("symbolic link");

    writeFileSync(join(directory, "outside"), "keep");
    symlinkSync(join(directory, "outside"), join(root, "session_1", "file_4.md"));
    expect(() => store(storage, "file_4")).toThrow("EEXIST");
    expect(readFileSync(join(directory, "outside"), "utf8")).toBe("keep");
    for (const storagePath of ["../state.sqlite", "session_1/../session_1/file_1.md", join(root, victim.storagePath)]) {
      expect(() => storage.remove(storagePath)).toThrow("left its storage directory");
    }
    expect(Buffer.from(storage.read(victim)).toString()).toBe("hello");
  });

  it("refuses a linked root and a database without a file", () => {
    mkdirSync(join(directory, "elsewhere"));
    symlinkSync(join(directory, "elsewhere"), join(directory, "artifacts"));
    expect(() => store(new GeneratedFileStorage(databasePath()), "file_1")).toThrow("symbolic link");
    expect(readdirSync(join(directory, "elsewhere"))).toEqual([]);
    expect(() => store(new GeneratedFileStorage(":memory:"), "file_1")).toThrow("need a database file");
  });
});

describe("schema v11", () => {
  const insertFile = `INSERT INTO generated_files (id, session_id, turn_id, bot_id, filename, title,
    format, mime_type, size_bytes, storage_path, created_at)
    VALUES ('f1', 's1', 't1', 'azusa', 'a.md', 'a', 'md', 'text/markdown', 1, 's1/f1.md', '${NOW}')`;

  it("adds the table to a v10 database and keeps its data", async () => {
    const raw = new DatabaseSync(databasePath());
    for (const migrate of MIGRATIONS.slice(0, 10)) {
      migrate(raw);
    }
    raw.exec(`PRAGMA user_version = 10;
      INSERT INTO sessions (id, session_kind, bot_ids_json, is_group_chat, title, active_tokens,
        compaction_count, compacted_summary, created_at, updated_at)
      VALUES ('s1', 'chat', '["azusa"]', 0, 'Old', 0, 0, NULL, '${NOW}', '${NOW}');`);
    raw.close();
    const controlPlane = open();
    expect(controlPlane.getSession("s1").session.title).toBe("Old");
    expect(controlPlane.listGeneratedFiles()).toEqual([]);
    await controlPlane.close();
    const upgraded = new DatabaseSync(databasePath());
    expect(upgraded.prepare("PRAGMA user_version").get()).toEqual({ user_version: 16 });
    expect(
      upgraded
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'generated_files_%' ORDER BY name")
        .all()
        .map((row) => row["name"])
    ).toEqual(["generated_files_by_session", "generated_files_by_turn"]);
    expect(() => upgraded.exec(insertFile.replace("'md', 'text", "'exe', 'text"))).toThrow("CHECK");
    upgraded.close();
  });

  it("counts a generated file as owner data", () => {
    new SqliteStore(databasePath()).close();
    const raw = new DatabaseSync(databasePath(), { enableForeignKeyConstraints: false });
    const before = new SqliteStore(databasePath());
    expect(before.hasOwnerData()).toBe(false);
    before.close();
    raw.exec(insertFile);
    raw.close();
    const after = new SqliteStore(databasePath());
    expect(after.hasOwnerData()).toBe(true);
    after.close();
  });
});

describe("file_create in a chat", () => {
  it("saves a scrubbed private file and shows its artifact, live and after a restart", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    replies = [
      ask(file({ filename: `x/${SECRET}.md`, title: "Trip", content: `Plan ${SECRET}\n${"é".repeat(900)}` })),
      "Saved."
    ];
    const events = await send(controlPlane, id);
    const [result] = results(events);
    expect(result).toMatchObject({
      kind: "file_create",
      serverId: "files",
      toolName: "create",
      toolClass: "read",
      status: "completed"
    });
    const artifact = artifactOf(result?.message);
    const [asked] = controlPlane.getSession(id).messages.filter(({ role }) => role === "assistant");
    expect(artifact.file).toMatchObject({
      sessionId: id,
      messageId: asked?.id,
      turnId: result?.turnId,
      botId: "azusa",
      title: "Trip",
      mimeType: "text/markdown"
    });
    expect(artifact.preview).toHaveLength(600);
    expect(controlPlane.listApprovals()).toEqual([]);
    const path = join(directory, "artifacts", id, `${artifact.file.id}.md`);
    expect([mode(path), statSync(path).size]).toEqual([0o600, artifact.file.sizeBytes]);
    const visible = JSON.stringify([
      results(events),
      controlPlane.getSession(id),
      controlPlane.listAudit(),
      turns.map(({ prompt }) => prompt),
      readFileSync(path, "utf8")
    ]);
    expect(visible).not.toContain("abcdefghijklmnop");
    expect(JSON.stringify(controlPlane.listAudit())).not.toMatch(/Trip|\.md"/);

    await controlPlane.close();
    const reopened = open();
    const stored = reopened.getSession(id).messages.find(({ role }) => role === "tool");
    expect(stored?.actionKind).toBe("file_create");
    expect(artifactOf(stored)).toEqual(artifact);
    expect(reopened.listGeneratedFiles()).toEqual([artifact.file]);
    expect(reopened.listGeneratedFiles("other")).toEqual([]);
    expect(Buffer.from(reopened.getGeneratedFile(artifact.file.id).bytes)).toEqual(readFileSync(path));

    reopened.deleteGeneratedFile(artifact.file.id);
    expect(existsSync(path)).toBe(false);
    expect(reopened.listGeneratedFiles()).toEqual([]);
    expect(() => reopened.getGeneratedFile(artifact.file.id)).toThrow("Unknown generated file");
    expect(() => reopened.deleteGeneratedFile(artifact.file.id)).toThrow("Unknown generated file");
    expect(reopened.listAudit().at(-1)?.summary ?? "").toContain(`Deleted generated file '${artifact.file.id}'`);
  });

  it("keeps the row when its file on disk was replaced by a link", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    replies = [ask(file()), "Saved."];
    const { file: created } = artifactOf(results(await send(controlPlane, id))[0]?.message);
    const path = join(directory, "artifacts", id, `${created.id}.md`);
    rmSync(path);
    symlinkSync(databasePath(), path);
    expect(() => controlPlane.getGeneratedFile(created.id)).toThrow("symbolic link");
    expect(() => controlPlane.deleteGeneratedFile(created.id)).toThrow("symbolic link");
    expect(controlPlane.listGeneratedFiles()).toHaveLength(1);
    expect(existsSync(databasePath())).toBe(true);
  });

  it("shows pre_tool hooks the scrubbed file and saves nothing when one blocks", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    controlPlane.createInferenceHook({
      name: "dlp",
      stage: "pre_tool",
      endpointUrl: "https://hooks.example.com/"
    });
    const seen: unknown[] = [];
    hookAnswer = (event) => {
      seen.push(event);
      return { decision: "block", reason: "No exports." };
    };
    replies = [ask(file({ content: `a ${SECRET}` })), "Understood."];
    const [result] = results(await send(controlPlane, id));
    expect(result).toMatchObject({ status: "blocked", kind: "file_create" });
    expect(result?.message.content).toContain("No exports.");
    expect(seen).toMatchObject([
      {
        tool: {
          serverId: "files",
          name: "create",
          toolClass: "read",
          arguments: { filename: "notes.md", content: "a [REDACTED]" }
        }
      }
    ]);
    expect(controlPlane.listGeneratedFiles()).toEqual([]);
    expect(existsSync(join(directory, "artifacts"))).toBe(false);
  });

  it("saves nothing when the turn is cancelled during its hook", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    controlPlane.createInferenceHook({
      name: "slow",
      stage: "pre_tool",
      endpointUrl: "https://hooks.example.com/"
    });
    replies = [ask(file())];
    const stream = controlPlane.sendMessage(id, { content: "Go", acceptToolEvents: true });
    const reached = new Promise<void>((resolve) => {
      hookAnswer = () => {
        resolve();
        return new Promise<object>(() => undefined);
      };
    });
    await stream.next();
    await reached;
    await stream.return();
    expect(controlPlane.listGeneratedFiles()).toEqual([]);
    expect(existsSync(join(directory, "artifacts"))).toBe(false);
  });

  it("refuses invalid JSON and never acts without governed access", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    replies = [ask(file({ format: "json", content: "{oops" })), "Sorry."];
    const [result] = results(await send(controlPlane, id));
    expect(result).toMatchObject({ status: "blocked" });
    expect(result?.message.content).toContain("must be valid JSON");
    replies = [ask(file())];
    expect(results(await send(controlPlane, id, { allowActions: false }))).toEqual([]);
    expect(controlPlane.listGeneratedFiles()).toEqual([]);
  });

  it("stores the reply that asked for a JSON file as redacted as the file", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    const content = JSON.stringify({ accessToken: "hunter2", credentials: { value: "hunter3" }, n: 1 });
    replies = [ask(file({ format: "json", content })), "Saved."];
    const events = await send(controlPlane, id);
    expect(results(events)).toMatchObject([{ status: "completed" }]);
    expect(JSON.stringify([controlPlane.getSession(id), results(events)])).not.toMatch(/hunter[23]/);
    expect(turns[1]?.prompt).not.toMatch(/hunter[23]/);
  });

  it("hides names and text of files from ungoverned prompts and compaction summaries", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    replies = [ask(file({ filename: "severance.md", content: "owed 4242" })), "Saved."];
    await send(controlPlane, id);
    await send(controlPlane, id, { allowActions: false, allowAttachments: false });
    expect(turns.at(-1)?.prompt).not.toMatch(/severance|4242/);
    await send(controlPlane, id);
    expect(turns.at(-1)?.prompt).toMatch(/severance[\s\S]*4242/);
    const { session } = await controlPlane.compactSession(id);
    expect(session.compactedSummary).toContain("private file");
    expect(session.compactedSummary).not.toMatch(/severance|4242/);
  });
});

describe("withoutPrivateFiles", () => {
  const message = (fields: Partial<MessageRecord>): MessageRecord => ({
    id: "m",
    sessionId: "s",
    turnId: "t",
    role: "assistant",
    content: "Hi",
    estimatedTokens: 1,
    createdAtIso: NOW,
    ...fields
  });

  it("replaces only results and replies that hold a file", () => {
    const hidden = "[A bot created a private file here.]";
    const escaped = `\`\`\`requena-action\n{"kind":"file\\u005fcreate","content":"x"}\n\`\`\``;
    expect(withoutPrivateFiles(message({ role: "tool", actionKind: "file_create" })).content).toBe(hidden);
    expect(withoutPrivateFiles(message({ content: ask(file()) })).content).toBe(hidden);
    expect(withoutPrivateFiles(message({ content: escaped })).content).toBe(hidden);
    const page = "[A bot created a private page here.]";
    expect(withoutPrivateFiles(message({ role: "tool", actionKind: "page_create" })).content).toBe(page);
    expect(
      withoutPrivateFiles(message({ content: ask({ kind: "page_create", title: "x", blocks: [] }) })).content
    ).toBe(page);
    for (const kept of [
      message({}),
      message({ role: "user", content: ask(file()) }),
      message({ content: ask({ kind: "plan", title: "x", steps: [] }) })
    ]) {
      expect(withoutPrivateFiles(kept)).toEqual(kept);
    }
  });
});
