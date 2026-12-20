import { z } from "zod";

export const ALLOWED_ATTACHMENT_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/pdf",
  "text/plain",
  "text/markdown"
] as const;
export const MAX_ATTACHMENTS_PER_MESSAGE = 4;
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACHMENT_NAME_LENGTH = 120;
export const MAX_ATTACHMENT_BASE64_CHARS = 14_000_000;
export const MAX_ATTACHMENT_EXCERPT_CHARS = 4_000;

const AttachmentIdSchema = z.string().trim().min(1).max(256);

function isSafeAttachmentName(name: string): boolean {
  if (name.includes("/") || name.includes("\\") || name.includes("..")) {
    return false;
  }
  for (let index = 0; index < name.length; index += 1) {
    const code = name.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) {
      return false;
    }
  }
  return true;
}

/** A display name only: it never becomes a path on disk. */
export const AttachmentNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_ATTACHMENT_NAME_LENGTH)
  .refine(isSafeAttachmentName, {
    message: "Attachment names cannot contain slashes, '..', or control characters."
  });

export const AttachmentMimeTypeSchema = z.enum(ALLOWED_ATTACHMENT_MIME_TYPES);
export type AttachmentMimeType = z.infer<typeof AttachmentMimeTypeSchema>;

/** An upload as a client sends it. The daemon checks `mimeType` against the decoded bytes. */
export const AttachmentInputSchema = z
  .object({
    name: AttachmentNameSchema,
    mimeType: AttachmentMimeTypeSchema,
    dataBase64: z.string().min(1).max(MAX_ATTACHMENT_BASE64_CHARS)
  })
  .strict();
export type AttachmentInput = z.infer<typeof AttachmentInputSchema>;

/** A stored, verified attachment. `textExcerpt` is a scrubbed preview of a text file. */
export const MessageAttachmentSchema = z
  .object({
    id: AttachmentIdSchema,
    name: AttachmentNameSchema,
    mimeType: AttachmentMimeTypeSchema,
    sizeBytes: z.number().int().min(1).max(MAX_ATTACHMENT_BYTES),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    textExcerpt: z.string().max(MAX_ATTACHMENT_EXCERPT_CHARS).optional()
  })
  .strict();
export type MessageAttachment = z.infer<typeof MessageAttachmentSchema>;

const HTTP_URL_RE = /^https?:\/\/[^\s/?#@]+(?:[/?#]\S*)?$/i;

export const InboxSourceSchema = z.enum(["ios_shortcut", "share_sheet", "api"]);
export type InboxSource = z.infer<typeof InboxSourceSchema>;

/**
 * A quick capture from the iOS share sheet or another client. It lands in the newest 1:1 chat of
 * `botId`, or in `sessionId`. `runTurn: true` also starts a reply in the background.
 */
export const InboxCaptureRequestSchema = z
  .object({
    botId: AttachmentIdSchema.default("azusa"),
    sessionId: AttachmentIdSchema.optional(),
    text: z.string().max(100_000).optional(),
    url: z
      .string()
      .trim()
      .max(2048)
      .refine((value) => HTTP_URL_RE.test(value), {
        message: "The URL must be an http(s) URL without credentials."
      })
      .optional(),
    attachments: z.array(AttachmentInputSchema).max(MAX_ATTACHMENTS_PER_MESSAGE).optional(),
    source: InboxSourceSchema.default("ios_shortcut"),
    runTurn: z.boolean().default(false)
  })
  .strict()
  .refine(
    (request) =>
      (request.text?.trim().length ?? 0) > 0 ||
      (request.url?.length ?? 0) > 0 ||
      (request.attachments?.length ?? 0) > 0,
    { message: "An inbox capture needs text, a URL, or an attachment." }
  );
export type InboxCaptureRequest = z.input<typeof InboxCaptureRequestSchema>;

export const InboxCaptureResponseSchema = z
  .object({
    sessionId: AttachmentIdSchema,
    messageId: AttachmentIdSchema,
    botId: AttachmentIdSchema,
    attachments: z.array(MessageAttachmentSchema),
    turnStarted: z.boolean()
  })
  .strict();
export type InboxCaptureResponse = z.infer<typeof InboxCaptureResponseSchema>;
