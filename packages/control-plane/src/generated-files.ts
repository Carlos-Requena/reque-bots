import {
  BOT_ACTION_FENCE,
  CameoArtifactSchema,
  EXPENSE_ACTION_KINDS,
  GENERATED_FILE_MIME_TYPES,
  GeneratedFileArtifactSchema,
  GeneratedFileFormatSchema,
  MAX_GENERATED_FILE_BYTES,
  MAX_GENERATED_FILE_NAME_LENGTH,
  MAX_GENERATED_FILE_PREVIEW_CHARS,
  MAX_GENERATED_FILE_TITLE_LENGTH,
  type CreateFileAction,
  type ExpenseActionKind,
  type GeneratedFileArtifact,
  type GeneratedFileFormat,
  type GeneratedFileRecord,
  type MessageRecord
} from "@requena-bots/shared";
import { newId, type CorrelationInput, type GovernanceContext } from "./context.js";
import { ControlPlaneError, parseInput } from "./errors.js";
import { splitFencedBlocks } from "./fences.js";
import { isSecretKey, REDACTED, redactSecrets } from "./observability.js";
import { renderPdf, toPdfText } from "./pdf-writer.js";
import { PrivateFileStore } from "./private-files.js";

const FALLBACK_NAME = "file";
const PRIVATE_FILE_PLACEHOLDER = "[A bot created a private file here.]";
const PRIVATE_PAGE_PLACEHOLDER = "[A bot created a private page here.]";
const PRIVATE_EXPENSES_PLACEHOLDER = "[A bot used the private expenses of the owner here.]";
const EXTENSION_RE = new RegExp(`\\.(?:${GeneratedFileFormatSchema.options.join("|")})$`, "i");

/** `storagePath` is relative to the private `artifacts` directory beside the database. */
export interface StoredGeneratedFile {
  readonly record: GeneratedFileRecord;
  readonly storagePath: string;
}

/** A scrubbed file that is ready to be saved. `content` is its text, also for a PDF. */
export interface PreparedFile {
  readonly filename: string;
  readonly title: string;
  readonly format: GeneratedFileFormat;
  readonly content: string;
  readonly bytes: Uint8Array;
}

export type GeneratedFileOrigin = Pick<
  GeneratedFileRecord,
  "sessionId" | "messageId" | "turnId" | "botId"
>;

/** Private files under `<database dir>/artifacts/<session>/<file id>.<format>`. */
export class GeneratedFileStorage {
  private readonly files: PrivateFileStore;

  constructor(databasePath: string) {
    this.files = new PrivateFileStore(databasePath, {
      directory: "artifacts",
      noun: "A generated file",
      plural: "Generated files",
      maxBytes: MAX_GENERATED_FILE_BYTES
    });
  }

  write({ id, sessionId, format }: GeneratedFileRecord, bytes: Uint8Array): string {
    return this.files.write(sessionId, `${id}.${format}`, bytes);
  }

  read({ record, storagePath }: StoredGeneratedFile): Uint8Array {
    const bytes = this.files.read(storagePath, record.sizeBytes);
    if (bytes === undefined) {
      throw new ControlPlaneError("not_found", `Generated file ${record.id} is missing.`);
    }
    return bytes;
  }

  remove(storagePath: string): void {
    this.files.remove(storagePath);
  }
}

function cut(text: string, maxChars: number): string {
  return text.slice(0, maxChars).replace(/[\uD800-\uDBFF]$/, "");
}

function toPlainLine(text: string): string {
  return redactSecrets(
    redactSecrets(text)
      .replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, " ")
      .replace(/ {2,}/g, " ")
      .trim()
  );
}

/**
 * Turns a name that a bot chose into a plain file name with the extension of `format`: credentials are
 * redacted, and separators, control and bidirectional characters, and leading dots are removed.
 */
export function sanitizeGeneratedFilename(name: string, format: GeneratedFileFormat): string {
  const extension = `.${format}`;
  const base = toPlainLine(name)
    .replace(/[/\\:*?"<>|]+/g, "_")
    .replace(/\.{2,}/g, ".")
    .replace(EXTENSION_RE, "")
    .slice(0, MAX_GENERATED_FILE_NAME_LENGTH - extension.length)
    .replace(/^[\s._]+|[\s.\uD800-\uDBFF]+$/g, "");
  return `${base.length === 0 ? FALLBACK_NAME : base}${extension}`;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function redactJsonValue(value: unknown, isCredential = false): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => redactJsonValue(entry, isCredential));
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        redactSecrets(key),
        redactJsonValue(entry, isCredential || namesCredential(key))
      ])
    );
  }
  if (isCredential) {
    return REDACTED;
  }
  return typeof value === "string" ? redactSecrets(value) : value;
}

function namesCredential(key: string): boolean {
  return key.toLowerCase() !== "key" && isSecretKey(key);
}

/**
 * Redacts a JSON document value by value, with everything below a key that names a credential. A
 * document without a credential keeps its exact text.
 */
export function redactJsonDocument(content: string): string {
  const parsed = parseJson(content);
  if (parsed === undefined) {
    throw new ControlPlaneError("invalid", "The content of a .json file must be valid JSON.");
  }
  const redacted = redactJsonValue(parsed);
  return JSON.stringify(redacted) === JSON.stringify(parsed) && redactSecrets(content) === content
    ? content
    : `${JSON.stringify(redacted, null, 2)}\n`;
}

function redactContent({ content, format }: CreateFileAction): string {
  switch (format) {
    case "json":
      return redactJsonDocument(content);
    case "pdf":
      return redactSecrets(toPdfText(redactSecrets(content)));
    default:
      return redactSecrets(content);
  }
}

/**
 * Checks and scrubs a file before anything is stored or shown to a hook. Credentials are redacted in
 * its name, title, and content, so a bot cannot pass a leaked secret on inside a download. JSON is
 * redacted value by value and stays valid, and keeps its exact text when it holds no credential.
 */
export function prepareGeneratedFile(action: CreateFileAction): PreparedFile {
  const { format } = action;
  const filename = sanitizeGeneratedFilename(action.filename, format);
  const title =
    cut(toPlainLine(action.title ?? ""), MAX_GENERATED_FILE_TITLE_LENGTH).trim() ||
    filename.slice(0, -format.length - 1);
  const content = redactContent(action);
  const bytes = format === "pdf" ? renderPdf(title, content) : Buffer.from(content, "utf8");
  if (bytes.byteLength > MAX_GENERATED_FILE_BYTES) {
    throw new ControlPlaneError(
      "invalid",
      `A generated file can hold at most ${MAX_GENERATED_FILE_BYTES} bytes.`
    );
  }
  return { filename, title, format, content, bytes };
}

function parseActionKind(content: string): unknown {
  const parsed = parseJson(content);
  return typeof parsed === "object" && parsed !== null && "kind" in parsed ? parsed.kind : undefined;
}

function isCameoWithFiles({ role, actionKind, content }: MessageRecord): boolean {
  if (role !== "tool" || (actionKind !== "delegate_to_bot" && actionKind !== "ask_bot")) {
    return false;
  }
  const body = content.slice(content.indexOf("\n\n") + 2);
  const cameo = CameoArtifactSchema.safeParse(parseJson(body)).data;
  return cameo !== undefined && cameo.fileIds.length > 0;
}

type PrivateActionKind = "file_create" | "page_create" | ExpenseActionKind;

function asksFor(message: MessageRecord, kind: PrivateActionKind): boolean {
  return (
    message.actionKind === kind ||
    (message.role === "assistant" &&
      splitFencedBlocks(message.content).blocks.some(
        ({ info, content }) => info === BOT_ACTION_FENCE && parseActionKind(content) === kind
      ))
  );
}

const PRIVATE_KINDS: readonly PrivateActionKind[] = ["file_create", "page_create", ...EXPENSE_ACTION_KINDS];

/** The kind of private file, page, or expense that a message asks for, also when its block is not valid. */
export function privateActionKind(message: MessageRecord): PrivateActionKind | undefined {
  return PRIVATE_KINDS.find((kind) => asksFor(message, kind));
}

/**
 * A message as a caller without governed access may see it: no attachments, and a placeholder instead
 * of the result of a `file_create`, `page_create`, or `expense_*` action, of the reply that asked for one,
 * or of the cameo of a bot that created files, because each holds private data of the owner.
 */
export function withoutPrivateFiles(message: MessageRecord): MessageRecord {
  const { attachments: _attachments, ...visible } = message;
  const kind = privateActionKind(message);
  if (kind === "file_create" || isCameoWithFiles(message)) {
    return { ...visible, content: PRIVATE_FILE_PLACEHOLDER };
  }
  if (kind === undefined) {
    return visible;
  }
  return {
    ...visible,
    content: kind === "page_create" ? PRIVATE_PAGE_PLACEHOLDER : PRIVATE_EXPENSES_PLACEHOLDER
  };
}

/**
 * The files that bots created for the owner. A file is on disk before its row is stored, and a failed
 * insert removes it again. Audit entries name a file by its id only, because its name is private.
 */
export class GeneratedFileLibrary {
  private readonly storage: GeneratedFileStorage;

  constructor(
    private readonly context: GovernanceContext,
    databasePath: string
  ) {
    this.storage = new GeneratedFileStorage(databasePath);
  }

  save(origin: GeneratedFileOrigin, file: PreparedFile): GeneratedFileArtifact {
    const record: GeneratedFileRecord = {
      ...origin,
      id: newId("file"),
      filename: file.filename,
      title: file.title,
      format: file.format,
      mimeType: GENERATED_FILE_MIME_TYPES[file.format],
      sizeBytes: file.bytes.byteLength,
      createdAtIso: this.context.now().toISOString()
    };
    const artifact = parseInput(GeneratedFileArtifactSchema, {
      kind: "file",
      file: record,
      preview: cut(file.content, MAX_GENERATED_FILE_PREVIEW_CHARS)
    });
    const storagePath = this.storage.write(record, file.bytes);
    try {
      this.context.store.insertGeneratedFile({ record, storagePath });
    } catch (error) {
      this.storage.remove(storagePath);
      throw error;
    }
    return artifact;
  }

  list(sessionId?: string): readonly GeneratedFileRecord[] {
    return this.context.store.listGeneratedFiles(sessionId);
  }

  read(id: string): { readonly record: GeneratedFileRecord; readonly bytes: Uint8Array } {
    const stored = this.require(id);
    return { record: stored.record, bytes: this.storage.read(stored) };
  }

  delete(id: string): void {
    this.context.store.transaction(() => {
      const { record, storagePath } = this.require(id);
      this.context.store.deleteGeneratedFile(id);
      this.context.audit(
        "session_lifecycle",
        { conversationId: record.sessionId, turnId: newId("op") },
        `Deleted generated file '${id}' of bot '${record.botId}'.`
      );
      this.storage.remove(storagePath);
    });
  }

  discard(ids: readonly string[], correlation: CorrelationInput): void {
    for (const id of ids) {
      try {
        this.delete(id);
      } catch {
        this.context.audit(
          "session_lifecycle",
          correlation,
          `Could not delete generated file '${id}' of a failed task.`
        );
      }
    }
  }

  private require(id: string): StoredGeneratedFile {
    const stored = this.context.store.getGeneratedFile(id);
    if (stored === undefined) {
      throw new ControlPlaneError("not_found", `Unknown generated file: ${id}`);
    }
    return stored;
  }
}
