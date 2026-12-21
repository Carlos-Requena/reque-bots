import { z } from "zod";
import { IdSchema, IsoTimestampSchema } from "./api.js";

export const MAX_GENERATED_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_GENERATED_FILE_CONTENT_CHARS = 512_000;
export const MAX_GENERATED_FILE_PREVIEW_CHARS = 600;
export const MAX_GENERATED_FILE_NAME_LENGTH = 120;
export const MAX_GENERATED_FILE_TITLE_LENGTH = 160;

export const GeneratedFileFormatSchema = z.enum(["md", "csv", "txt", "json", "pdf"]);
export type GeneratedFileFormat = z.infer<typeof GeneratedFileFormatSchema>;

export const GeneratedFileMimeTypeSchema = z.enum([
  "text/markdown",
  "text/csv",
  "text/plain",
  "application/json",
  "application/pdf"
]);
export type GeneratedFileMimeType = z.infer<typeof GeneratedFileMimeTypeSchema>;

export const GENERATED_FILE_MIME_TYPES: Readonly<Record<GeneratedFileFormat, GeneratedFileMimeType>> =
  Object.freeze({
    md: "text/markdown",
    csv: "text/csv",
    txt: "text/plain",
    json: "application/json",
    pdf: "application/pdf"
  });

/**
 * A file that a bot made for the owner. `messageId` is the assistant message whose action asked for
 * it; for a delegated bot, that is the message that delegated the task.
 */
export const GeneratedFileRecordSchema = z
  .object({
    id: IdSchema,
    sessionId: IdSchema,
    messageId: IdSchema.optional(),
    turnId: IdSchema,
    botId: IdSchema,
    filename: z.string().min(1).max(MAX_GENERATED_FILE_NAME_LENGTH),
    title: z.string().min(1).max(MAX_GENERATED_FILE_TITLE_LENGTH),
    format: GeneratedFileFormatSchema,
    mimeType: GeneratedFileMimeTypeSchema,
    sizeBytes: z.number().int().min(1).max(MAX_GENERATED_FILE_BYTES),
    createdAtIso: IsoTimestampSchema
  })
  .strict();
export type GeneratedFileRecord = z.infer<typeof GeneratedFileRecordSchema>;

/**
 * The JSON body of the `tool` message that a `file_create` action stores, after the first blank line
 * of its content. `preview` is the scrubbed start of the text, and never the raw bytes of a PDF.
 */
export const GeneratedFileArtifactSchema = z
  .object({
    kind: z.literal("file"),
    file: GeneratedFileRecordSchema,
    preview: z.string().max(MAX_GENERATED_FILE_PREVIEW_CHARS)
  })
  .strict();
export type GeneratedFileArtifact = z.infer<typeof GeneratedFileArtifactSchema>;
