import { z } from "zod";
import { DEFAULT_OWNER_USER, IdSchema, IsoTimestampSchema, UserSchema } from "./api.js";
import {
  McpInvocationOutcomeSchema,
  McpServerIdSchema,
  McpToolNameSchema
} from "./mcp.js";
import { RoutineRunRecordSchema } from "./routines.js";

const HTML_TAG_RE = /<[a-z!/?]/i;
const IMAGE_RE = /!\[/;
const REMOTE_URL_RE = /:\/\/|\bwww\.|\bhttps?:\S|\]\(\s*[\\/]{2}|\]:\s*[\\/]{2}/i;
const ACTIVE_SCHEME_RE =
  /\b(?:javascript|vbscript|livescript|file|blob)\s*:\S|\bdata\s*:(?:,|;|[a-z]+\/[a-z])/i;
const UNSAFE_CONTENT_RES = [HTML_TAG_RE, IMAGE_RE, REMOTE_URL_RE, ACTIVE_SCHEME_RE];

function stripAsciiControlChars(text: string): string {
  let result = "";
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) >= 0x20) {
      result += text[index];
    }
  }
  return result;
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  colon: ":",
  sol: "/",
  bsol: "\\",
  excl: "!",
  lsqb: "[",
  lbrack: "[",
  period: ".",
  tab: "",
  newline: ""
};

function decodeCodePoint(digits: string, radix: number): string {
  const code = Number.parseInt(digits, radix);
  return code > 0x20 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]{1,6});?/gi, (_match, hex: string) => decodeCodePoint(hex, 16))
    .replace(/&#(\d{1,7});?/g, (_match, digits: string) => decodeCodePoint(digits, 10))
    .replace(/&([a-z]+);/gi, (match, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? match);
}

/**
 * Tells whether page text is inert: no HTML tags, images, remote URLs, or script URLs, even when
 * hidden behind character references or Markdown escapes.
 */
export function isInertPageText(text: string): boolean {
  const decoded = decodeEntities(text);
  const unescaped = decoded.replace(/\\([!-/:-@[-`{-~])/g, "$1");
  const stripped = stripAsciiControlChars(unescaped);
  return [text, decoded, unescaped, stripped].every((form) =>
    UNSAFE_CONTENT_RES.every((pattern) => !pattern.test(form))
  );
}

const pageText = (maxChars: number) =>
  z.string().max(maxChars).refine(isInertPageText, {
    message: "Pages are local-only: HTML tags, images, remote URLs, and scripts are not allowed."
  });
const requiredPageText = (maxChars: number) =>
  pageText(maxChars).refine((value) => value.trim().length > 0, { message: "Cannot be blank." });

const PageBlockIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, "Block ids use letters, digits, '-' and '_'.");

export const PageActionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("run_routine"), routineId: IdSchema }).strict(),
  z
    .object({
      kind: z.literal("invoke_mcp"),
      serverId: McpServerIdSchema,
      toolName: McpToolNameSchema,
      arguments: z.record(z.unknown()).optional(),
      skillId: IdSchema.optional()
    })
    .strict()
]);
export type PageAction = z.infer<typeof PageActionSchema>;

/** A declarative block. It holds data, never markup or code, so a client renders it natively. */
export const PageBlockSchema = z
  .discriminatedUnion("kind", [
    z
      .object({
        id: PageBlockIdSchema,
        kind: z.literal("markdown"),
        title: requiredPageText(200).optional(),
        markdown: requiredPageText(50_000)
      })
      .strict(),
    z
      .object({
        id: PageBlockIdSchema,
        kind: z.literal("metric"),
        label: requiredPageText(200),
        value: requiredPageText(200),
        delta: requiredPageText(200).optional(),
        tone: z.enum(["neutral", "positive", "warning"]).optional()
      })
      .strict(),
    z
      .object({
        id: PageBlockIdSchema,
        kind: z.literal("table"),
        title: requiredPageText(200).optional(),
        columns: z.array(requiredPageText(200)).min(1).max(30),
        rows: z.array(z.array(pageText(2000))).max(500)
      })
      .strict(),
    z
      .object({
        id: PageBlockIdSchema,
        kind: z.literal("action_button"),
        label: requiredPageText(120),
        action: PageActionSchema
      })
      .strict()
  ])
  .superRefine((block, context) => {
    if (block.kind === "table" && block.rows.some((row) => row.length !== block.columns.length)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["rows"],
        message: "Every row needs one cell per column."
      });
    }
  });
export type PageBlock = z.infer<typeof PageBlockSchema>;

const PageBlocksSchema = z
  .array(PageBlockSchema)
  .max(100)
  .refine((blocks) => new Set(blocks.map((block) => block.id)).size === blocks.length, {
    message: "Block ids must be unique within a page."
  });

const PageFields = {
  title: requiredPageText(200),
  summary: pageText(2000),
  blocks: PageBlocksSchema
} as const;

/** `comment` is plain text. `replacedBlock` tells whether the comment also edited its block. */
export const PageCommentRecordSchema = z
  .object({
    id: IdSchema,
    blockId: PageBlockIdSchema,
    author: UserSchema,
    comment: z.string().trim().min(1).max(4000),
    replacedBlock: z.boolean(),
    createdAtIso: IsoTimestampSchema
  })
  .strict();
export type PageCommentRecord = z.infer<typeof PageCommentRecordSchema>;

export const PageRecordSchema = z
  .object({
    ...PageFields,
    id: IdSchema,
    botId: IdSchema,
    version: z.number().int().positive(),
    createdAtIso: IsoTimestampSchema,
    updatedAtIso: IsoTimestampSchema,
    lastRefreshedAtIso: IsoTimestampSchema,
    comments: z.array(PageCommentRecordSchema)
  })
  .strict();
export type PageRecord = z.infer<typeof PageRecordSchema>;

export const CreatePageRequestSchema = z
  .object({
    botId: IdSchema,
    title: PageFields.title,
    summary: PageFields.summary.default(""),
    blocks: PageFields.blocks.default([])
  })
  .strict();
export type CreatePageRequest = z.input<typeof CreatePageRequestSchema>;

export const PatchPageRequestSchema = z
  .object(PageFields)
  .partial()
  .strict()
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
    message: "A page patch must change at least one field."
  });
export type PatchPageRequest = z.infer<typeof PatchPageRequestSchema>;

/** `updatedBlock` replaces only the commented block, and must keep its id. */
export const CommentOnPageBlockRequestSchema = z
  .object({
    author: UserSchema.default(DEFAULT_OWNER_USER),
    comment: PageCommentRecordSchema.shape.comment,
    updatedBlock: PageBlockSchema.optional()
  })
  .strict();
export type CommentOnPageBlockRequest = z.input<typeof CommentOnPageBlockRequestSchema>;

/**
 * Correlation of an MCP action. To run an action after its approval, send the `sessionId`,
 * `turnId`, and `toolCallId` of the answer that asked for it.
 */
export const TriggerPageActionRequestSchema = z
  .object({
    sessionId: IdSchema.optional(),
    turnId: IdSchema.optional(),
    toolCallId: IdSchema.optional()
  })
  .strict();
export type TriggerPageActionRequest = z.infer<typeof TriggerPageActionRequestSchema>;

export const PageActionResultSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("run_routine"), run: RoutineRunRecordSchema }).strict(),
  z
    .object({
      kind: z.literal("invoke_mcp"),
      sessionId: IdSchema,
      turnId: IdSchema,
      toolCallId: IdSchema,
      outcome: McpInvocationOutcomeSchema
    })
    .strict()
]);
export type PageActionResult = z.infer<typeof PageActionResultSchema>;
