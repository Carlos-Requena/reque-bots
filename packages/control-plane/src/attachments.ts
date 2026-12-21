import { createHash } from "node:crypto";
import { realpathSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENT_EXCERPT_CHARS,
  MAX_ATTACHMENT_NAME_LENGTH,
  MAX_TOTAL_ATTACHMENT_BYTES,
  type AttachmentInput,
  type AttachmentMimeType,
  type MessageAttachment
} from "@requena-bots/shared";
import { newId } from "./context.js";
import { ControlPlaneError } from "./errors.js";
import { redactSecrets } from "./observability.js";
import {
  createPrivateFile,
  isInside,
  makePrivateDirectory,
  PrivateFileStore
} from "./private-files.js";

export const WORKSPACE_ATTACHMENTS_DIR = ".attachments";

const EXTENSIONS: Readonly<Record<AttachmentMimeType, string>> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "application/pdf": ".pdf",
  "text/plain": ".txt",
  "text/markdown": ".md"
};

const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff];
const PDF_SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d];
const RIFF_SIGNATURE = [0x52, 0x49, 0x46, 0x46];
const WEBP_SIGNATURE = [0x57, 0x45, 0x42, 0x50];
const RIFF_HEADER_BYTES = 12;
const DIGIT_ONE = 0x31;
const DIGIT_NINE = 0x39;
const ATTACHMENT_NOUN = "An attachment";

/** A decoded upload whose bytes match its declared MIME type. */
export interface VerifiedAttachment {
  readonly record: MessageAttachment;
  readonly bytes: Uint8Array;
}

/** `storagePath` is relative to the private attachments directory beside the database. */
export interface StoredAttachment {
  readonly record: MessageAttachment;
  readonly sessionId: string;
  readonly messageId: string;
  readonly storagePath: string;
}

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  return signature.every((value, index) => bytes[offset + index] === value);
}

function invalid(name: string, reason: string): ControlPlaneError {
  return new ControlPlaneError("invalid", `Attachment '${name}' ${reason}`);
}

/**
 * Decodes canonical base64 only. Line breaks are dropped first, because share sheets wrap long
 * encodings; any other character, bad padding, or a non-canonical tail is refused.
 */
export function decodeBase64Strict(name: string, data: string): Buffer {
  const compact = data.replace(/\r?\n/g, "");
  if (compact.length % 4 !== 0 || !BASE64_RE.test(compact)) {
    throw invalid(name, "is not valid base64.");
  }
  const bytes = Buffer.from(compact, "base64");
  if (bytes.toString("base64") !== compact) {
    throw invalid(name, "is not canonical base64.");
  }
  if (bytes.length < 1 || bytes.length > MAX_ATTACHMENT_BYTES) {
    throw invalid(name, `must hold 1 to ${MAX_ATTACHMENT_BYTES} bytes.`);
  }
  return bytes;
}

function decodeText(name: string, bytes: Uint8Array): string {
  if (bytes.includes(0)) {
    throw invalid(name, "is not plain UTF-8 text.");
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw invalid(name, "is not plain UTF-8 text.");
  }
}

function hasRiffSize(bytes: Uint8Array): boolean {
  if (bytes.length < RIFF_HEADER_BYTES) {
    return false;
  }
  const declared = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).readUInt32LE(4);
  return declared >= 4 && declared <= bytes.length - 8;
}

function hasPdfVersion(bytes: Uint8Array): boolean {
  const major = bytes[PDF_SIGNATURE.length] ?? 0;
  return major >= DIGIT_ONE && major <= DIGIT_NINE;
}

function hasSignature(mimeType: AttachmentMimeType, bytes: Uint8Array): boolean {
  switch (mimeType) {
    case "image/png":
      return bytes.length > PNG_SIGNATURE.length && startsWith(bytes, PNG_SIGNATURE);
    case "image/jpeg":
      return bytes.length > JPEG_SIGNATURE.length && startsWith(bytes, JPEG_SIGNATURE);
    case "image/webp":
      return (
        startsWith(bytes, RIFF_SIGNATURE) && startsWith(bytes, WEBP_SIGNATURE, 8) && hasRiffSize(bytes)
      );
    case "application/pdf":
      return startsWith(bytes, PDF_SIGNATURE) && hasPdfVersion(bytes);
    case "text/plain":
    case "text/markdown":
      return true;
  }
}

function displayName(name: string): string {
  const redacted = redactSecrets(name).slice(0, MAX_ATTACHMENT_NAME_LENGTH).trim();
  return redacted.length === 0 ? "attachment" : redacted;
}

/**
 * Decodes an upload and checks its magic bytes, or for text, strict UTF-8 without NUL bytes. A
 * credential in its name is redacted before the name is stored or shown.
 */
export function verifyAttachment(input: AttachmentInput): VerifiedAttachment {
  const bytes = decodeBase64Strict(input.name, input.dataBase64);
  if (!hasSignature(input.mimeType, bytes)) {
    throw invalid(input.name, `does not contain ${input.mimeType} data.`);
  }
  const isText = input.mimeType === "text/plain" || input.mimeType === "text/markdown";
  const text = isText ? decodeText(input.name, bytes) : undefined;
  const excerpt =
    text === undefined
      ? undefined
      : redactSecrets(text.slice(0, MAX_ATTACHMENT_EXCERPT_CHARS * 4)).slice(
          0,
          MAX_ATTACHMENT_EXCERPT_CHARS
        );
  return {
    bytes,
    record: {
      id: newId("attachment"),
      name: displayName(input.name),
      mimeType: input.mimeType,
      sizeBytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      ...(excerpt === undefined || excerpt.trim().length === 0 ? {} : { textExcerpt: excerpt })
    }
  };
}

/** Verifies every upload of one message and refuses more than `MAX_TOTAL_ATTACHMENT_BYTES` in all. */
export function verifyAttachments(inputs: readonly AttachmentInput[] = []): readonly VerifiedAttachment[] {
  let totalBytes = 0;
  return inputs.map((input) => {
    const verified = verifyAttachment(input);
    totalBytes += verified.bytes.length;
    if (totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
      throw new ControlPlaneError(
        "invalid",
        `The attachments of one message can hold at most ${MAX_TOTAL_ATTACHMENT_BYTES} bytes in all.`
      );
    }
    return verified;
  });
}

/** The path of an attachment inside the working directory of a local CLI provider. */
export function workspaceAttachmentPath(record: Pick<MessageAttachment, "id" | "mimeType">): string {
  return `${WORKSPACE_ATTACHMENTS_DIR}/${record.id}${EXTENSIONS[record.mimeType]}`;
}

/**
 * Private attachment files in the `attachments` directory of a `PrivateFileStore`, which holds the
 * rules about permissions and symbolic links. A file name never comes from the upload.
 */
export class AttachmentStorage {
  private readonly files: PrivateFileStore;

  constructor(databasePath: string) {
    this.files = new PrivateFileStore(databasePath, {
      directory: "attachments",
      noun: ATTACHMENT_NOUN,
      plural: "Attachments",
      maxBytes: MAX_ATTACHMENT_BYTES
    });
  }

  write(sessionId: string, attachment: VerifiedAttachment): string {
    const { id, mimeType } = attachment.record;
    return this.files.write(sessionId, `${id}${EXTENSIONS[mimeType]}`, attachment.bytes);
  }

  read(stored: Pick<StoredAttachment, "record" | "storagePath">): Uint8Array {
    const bytes = this.files.read(stored.storagePath, stored.record.sizeBytes);
    if (bytes === undefined) {
      throw new ControlPlaneError("not_found", `Attachment ${stored.record.id} is missing.`);
    }
    return bytes;
  }

  remove(storagePath: string): void {
    this.files.remove(storagePath);
  }

  copyToWorkspace(workingDirectory: string, stored: StoredAttachment): string {
    const bytes = this.read(stored);
    const relativePath = workspaceAttachmentPath(stored.record);
    const workspace = realpathSync(workingDirectory);
    const directory = join(workspace, WORKSPACE_ATTACHMENTS_DIR);
    makePrivateDirectory(directory, ATTACHMENT_NOUN);
    const realDirectory = realpathSync(directory);
    if (!isInside(workspace, realDirectory)) {
      throw new ControlPlaneError("forbidden", "The workspace attachment directory left its workspace.");
    }
    const target = join(realDirectory, basename(relativePath));
    rmSync(target, { force: true });
    createPrivateFile(target, bytes);
    if (!isInside(workspace, realpathSync(target))) {
      rmSync(target, { force: true });
      throw new ControlPlaneError("forbidden", "The workspace attachment directory left its workspace.");
    }
    return relativePath;
  }
}
