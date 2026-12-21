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
    .replace(/&#x0*([1-9a-f][0-9a-f]{0,5}|0);?/gi, (_match, hex: string) => decodeCodePoint(hex, 16))
    .replace(/&#0*([1-9]\d{0,6}|0);?/g, (_match, digits: string) => decodeCodePoint(digits, 10))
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

/** Text of a page that stays inert, whatever wrote it. */
export const pageText = (maxChars: number) =>
  z.string().max(maxChars).refine(isInertPageText, {
    message: "Pages are local-only: HTML tags, images, remote URLs, and scripts are not allowed."
  });
/** `pageText` that also cannot be blank. */
export const requiredPageText = (maxChars: number) =>
  pageText(maxChars).refine((value) => value.trim().length > 0, { message: "Cannot be blank." });

export const PageBlockIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, "Block ids use letters, digits, '-' and '_'.");

/** The name of a glyph that the client draws, never a file or a URL. */
export const PageIconSchema = z
  .string()
  .regex(/^[a-z0-9_-]{1,32}$/, "Icon names use lowercase letters, digits, '-' and '_'.");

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

export const ChecklistItemSchema = z
  .object({
    id: PageBlockIdSchema,
    text: requiredPageText(400),
    done: z.boolean(),
    note: requiredPageText(400).optional()
  })
  .strict();
export type ChecklistItem = z.infer<typeof ChecklistItemSchema>;

const ChartPointSchema = z
  .object({
    label: requiredPageText(80),
    value: z.number().finite(),
    tone: z.enum(["neutral", "positive", "warning", "accent"]).optional()
  })
  .strict();

const PageTabSchema = z
  .object({
    id: PageBlockIdSchema,
    label: requiredPageText(60),
    summary: pageText(1000).optional(),
    rows: z
      .array(z.object({ label: requiredPageText(200), value: requiredPageText(400) }).strict())
      .max(60)
      .optional()
  })
  .strict();

const hasUniqueIds = (entries: readonly { readonly id: string }[]): boolean =>
  new Set(entries.map(({ id }) => id)).size === entries.length;

/**
 * A declarative block. It holds data, never markup or code, so a client renders it natively. The ids
 * of the items of a `checklist`, and of the tabs of a `tabs` block, are unique within that block. Only
 * a `combo` chart has a `secondarySeries`, with one point for each point of `series`.
 */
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
        description: requiredPageText(400).optional(),
        action: PageActionSchema
      })
      .strict(),
    z
      .object({
        id: PageBlockIdSchema,
        kind: z.literal("checklist"),
        title: requiredPageText(200).optional(),
        items: z.array(ChecklistItemSchema).max(200)
      })
      .strict(),
    z
      .object({
        id: PageBlockIdSchema,
        kind: z.literal("chart"),
        title: requiredPageText(200).optional(),
        chartType: z.enum(["bar", "line", "donut", "combo"]),
        unit: requiredPageText(32).optional(),
        primaryLabel: requiredPageText(60).optional(),
        secondaryLabel: requiredPageText(60).optional(),
        series: z.array(ChartPointSchema).min(1).max(60),
        secondarySeries: z.array(ChartPointSchema).min(1).max(60).optional()
      })
      .strict(),
    z
      .object({
        id: PageBlockIdSchema,
        kind: z.literal("tabs"),
        title: requiredPageText(200).optional(),
        tabs: z.array(PageTabSchema).min(1).max(12)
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
    if (block.kind === "chart") {
      const expectedLength = block.chartType === "combo" ? block.series.length : undefined;
      if (block.secondarySeries?.length !== expectedLength) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["secondarySeries"],
          message:
            expectedLength === undefined
              ? "Only a combo chart can have a secondary series."
              : "A combo chart needs one secondary point per primary point."
        });
      }
    }
    if (block.kind === "checklist" && !hasUniqueIds(block.items)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["items"],
        message: "Item ids must be unique within a checklist."
      });
    }
    if (block.kind === "tabs" && !hasUniqueIds(block.tabs)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["tabs"],
        message: "Tab ids must be unique within a block."
      });
    }
  });
export type PageBlock = z.infer<typeof PageBlockSchema>;

export const PageBlocksSchema = z.array(PageBlockSchema).max(100).refine(hasUniqueIds, {
  message: "Block ids must be unique within a page."
});

/**
 * Where a refresh reads the content of the `markdown` block `targetBlockId` from. Every source is
 * read-only: `mcp_read` accepts only a tool registered with `readOnlyHint: true`.
 */
export const PageDataBindingSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("mcp_read"),
      serverId: McpServerIdSchema,
      toolName: McpToolNameSchema,
      arguments: z.record(z.unknown()).optional(),
      targetBlockId: PageBlockIdSchema,
      skillId: IdSchema.optional()
    })
    .strict(),
  z
    .object({
      kind: z.literal("web_watch"),
      watchId: IdSchema,
      targetBlockId: PageBlockIdSchema
    })
    .strict(),
  z.object({ kind: z.literal("today_summary"), targetBlockId: PageBlockIdSchema }).strict()
]);
export type PageDataBinding = z.infer<typeof PageDataBindingSchema>;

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

/** `pinnedToToday` shows the page in the daily view. */
export const PageRecordSchema = z
  .object({
    ...PageFields,
    pinnedToToday: z.boolean().default(false),
    icon: PageIconSchema.optional(),
    dataBinding: PageDataBindingSchema.optional(),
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
    blocks: PageFields.blocks.default([]),
    pinnedToToday: z.boolean().default(false),
    icon: PageIconSchema.optional(),
    dataBinding: PageDataBindingSchema.optional()
  })
  .strict();
export type CreatePageRequest = z.input<typeof CreatePageRequestSchema>;

/** `icon: null` and `dataBinding: null` clear the field. */
export const PatchPageRequestSchema = z
  .object({
    ...PageFields,
    pinnedToToday: z.boolean(),
    icon: PageIconSchema.nullable(),
    dataBinding: PageDataBindingSchema.nullable()
  })
  .partial()
  .strict()
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
    message: "A page patch must change at least one field."
  });
export type PatchPageRequest = z.infer<typeof PatchPageRequestSchema>;

export const ToggleChecklistItemRequestSchema = z
  .object({ blockId: PageBlockIdSchema, itemId: PageBlockIdSchema, done: z.boolean() })
  .strict();
export type ToggleChecklistItemRequest = z.infer<typeof ToggleChecklistItemRequestSchema>;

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
