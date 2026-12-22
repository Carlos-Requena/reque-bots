import { z } from "zod";
import {
  AccountMemoryKeySchema,
  BotMemoryCategorySchema,
  IdSchema,
  IsoTimestampSchema,
  MAX_GROUP_CHAT_BOTS,
  MAX_HANDOFF_DEPTH,
  MemoryContentSchema
} from "./api.js";
import { ClockScheduleInputSchema, ClockScheduleSchema } from "./clock.js";
import {
  AddExpensesActionSchema,
  ChangeExpenseActionSchema,
  ImportExpensesActionSchema,
  QueryExpensesActionSchema,
  SetExpenseBoardActionSchema,
  SetExpenseGoalsActionSchema
} from "./expenses.js";
import {
  GeneratedFileFormatSchema,
  MAX_GENERATED_FILE_CONTENT_CHARS,
  MAX_GENERATED_FILE_NAME_LENGTH,
  MAX_GENERATED_FILE_TITLE_LENGTH
} from "./generated-files.js";
import { McpServerIdSchema, McpToolNameSchema } from "./mcp.js";
import {
  isInertPageText,
  PageBlocksSchema,
  PageIconSchema,
  pageText,
  requiredPageText
} from "./pages.js";
import { RoutineInstructionsSchema, RoutineNameSchema, RoutineReadsSchema } from "./routines.js";
import { SandboxExecCommandSchema } from "./sandbox.js";
import { EffortSchema } from "./subscription.js";
import { VoiceReplyRequestSchema } from "./voice.js";
import {
  DEFAULT_WEB_WATCH_INTERVAL_MINUTES,
  WatchIntervalSchema,
  WatchTitleSchema,
  WatchUrlSchema
} from "./watches.js";

/** How many times one bot turn may act. Each time is followed by another reply of the bot. */
export const MAX_TOOL_ROUNDS = 16;
/** How many actions one reply may ask for. They run in order. */
export const MAX_ACTIONS_PER_REPLY = 5;
export const BOT_ACTION_FENCE = "requena-action";
export const MAX_MERMAID_SOURCE_CHARS = 20_000;
/** How many levels of bots may work for another bot. A helping bot can never involve a third one. */
export const MAX_COLLABORATION_DEPTH = 1;
/** How many times a bot may act for one delegated task. */
export const MAX_DELEGATED_TOOL_ROUNDS = 4;

export const UI_SERVER_ID = "ui";
export const FILES_SERVER_ID = "files";
export const BOTS_SERVER_ID = "bots";
export const PAGES_SERVER_ID = "pages";
export const WATCHES_SERVER_ID = "watches";
export const ROUTINES_SERVER_ID = "routines";
export const MEMORY_SERVER_ID = "memory";
export const WEB_SERVER_ID = "web";
export const EXPENSES_SERVER_ID = "expenses";
/** The server ids that events of built-in actions use. No MCP server may ever take one. */
export const RESERVED_MCP_SERVER_IDS: ReadonlySet<string> = new Set([
  UI_SERVER_ID,
  FILES_SERVER_ID,
  BOTS_SERVER_ID,
  PAGES_SERVER_ID,
  WATCHES_SERVER_ID,
  ROUTINES_SERVER_ID,
  MEMORY_SERVER_ID,
  WEB_SERVER_ID,
  EXPENSES_SERVER_ID
]);

/** Mermaid diagram headers that a `mermaid` action may start with. */
export const MERMAID_DIAGRAM_TYPES = [
  "flowchart",
  "graph",
  "sequenceDiagram",
  "stateDiagram",
  "stateDiagram-v2",
  "classDiagram",
  "erDiagram",
  "gantt",
  "pie",
  "mindmap",
  "timeline",
  "gitGraph",
  "xychart-beta",
  "quadrantChart",
  "journey",
  "C4Context",
  "C4Container",
  "C4Component",
  "sankey-beta",
  "block-beta",
  "packet-beta",
  "architecture-beta"
] as const;
export type MermaidDiagramType = (typeof MERMAID_DIAGRAM_TYPES)[number];

const FORBIDDEN_MERMAID_ELEMENTS = [
  "script",
  "iframe",
  "object",
  "embed",
  "svg",
  "style",
  "link",
  "meta",
  "img",
  "image",
  "feImage",
  "a",
  "div",
  "span",
  "foreignObject",
  "animate",
  "animateTransform",
  "animateMotion",
  "set",
  "handler",
  "use",
  "audio",
  "video",
  "base",
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "math",
  "marquee",
  "details",
  "summary"
] as const;

const MERMAID_REFUSALS: readonly (readonly [RegExp, string])[] = [
  [/%%\{/, "Mermaid directives (%%{...}%%) are not allowed."],
  [
    new RegExp(`<\\/?(?:${FORBIDDEN_MERMAID_ELEMENTS.join("|")})\\b|<!--`, "i"),
    "HTML tags are not allowed."
  ],
  [/<[a-z][a-z0-9:_-]*\s+[^>]*>/i, "HTML tags with attributes are not allowed."],
  [/(?<!<)<\/?[a-z][a-z0-9:_-]*(?:\s|\/|>)/i, "HTML tags are not allowed."],
  [/\bon[a-z]+\s*=/i, "Inline event handlers are not allowed."],
  [
    /\b(?:javascript|vbscript|livescript|file|blob)\s*:|\bdata\s*:/i,
    "Script, file, and data URLs are not allowed."
  ],
  [/(?:^|[\n;])\s*click\s+/i, "Click directives are not allowed."]
];

const NAMED_ESCAPES: Readonly<Record<string, string>> = {
  lt: "<",
  gt: ">",
  colon: ":",
  quot: '"',
  apos: "'",
  tab: "\t",
  newline: "\n"
};

function stripControlChars(text: string): string {
  return Array.from(text)
    .filter((char) => char === "\n" || (char >= " " && char !== "\u007f"))
    .join("");
}

const codePoint = (value: number): string => String.fromCodePoint(Math.min(value, 0x10ffff));

function decodeOnce(text: string): string {
  return stripControlChars(
    text
      .replace(/[&#]amp;/gi, "&")
      .replace(/&?#x([0-9a-f]{1,6});?/gi, (_match, hex: string) => codePoint(Number.parseInt(hex, 16)))
      .replace(/&?#(\d{1,7});/g, (_match, digits: string) => codePoint(Number.parseInt(digits, 10)))
      .replace(/[&#](lt|gt|colon|quot|apos|tab|newline);/gi, (_match, name: string) =>
        NAMED_ESCAPES[name.toLowerCase()] ?? ""
      )
      .replace(/\\([!-/:-@[-`{-~])/g, "$1")
  );
}

function decodeMarkupEscapes(text: string): string {
  return decodeOnce(decodeOnce(stripControlChars(text)));
}

export type MermaidValidation =
  | { readonly ok: true; readonly diagramType: MermaidDiagramType }
  | { readonly ok: false; readonly reason: string };

/**
 * Checks Mermaid source before any client renders it: bounded size, a supported diagram header on its
 * first line that is not a `%%` comment, and no directives, HTML, tags with attributes, event handlers,
 * active URL schemes, or click directives, even behind one or two layers of character or backslash
 * escapes.
 */
export function validateMermaidSource(code: string): MermaidValidation {
  const source = code.trim();
  if (source.length === 0 || source.length > MAX_MERMAID_SOURCE_CHARS) {
    return {
      ok: false,
      reason: `Mermaid source must have 1 to ${MAX_MERMAID_SOURCE_CHARS} characters.`
    };
  }
  const forms = [source, decodeMarkupEscapes(source)];
  for (const [pattern, reason] of MERMAID_REFUSALS) {
    if (forms.some((form) => pattern.test(form))) {
      return { ok: false, reason };
    }
  }
  const header = source
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !line.startsWith("%%"));
  const token = /^[A-Za-z0-9-]+/.exec(header ?? "")?.[0];
  const diagramType = MERMAID_DIAGRAM_TYPES.find((type) => type === token);
  return diagramType === undefined
    ? { ok: false, reason: "Mermaid source must start with a supported diagram type." }
    : { ok: true, diagramType };
}

const nonBlank = (maxChars: number) => z.string().trim().min(1).max(maxChars);
const inertText = (maxChars: number) =>
  nonBlank(maxChars).refine(isInertPageText, {
    message: "Plain text only: HTML tags, images, remote URLs, and scripts are not allowed."
  });

export const MermaidSourceSchema = z
  .string()
  .trim()
  .superRefine((code, context) => {
    const result = validateMermaidSource(code);
    if (!result.ok) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: result.reason });
    }
  });

const isUnique = (values: readonly string[]): boolean => new Set(values).size === values.length;

export const PlanStepStatusSchema = z.enum(["pending", "in_progress", "completed", "blocked"]);
export type PlanStepStatus = z.infer<typeof PlanStepStatusSchema>;

export const PlanStepSchema = z
  .object({
    id: nonBlank(64),
    label: inertText(240),
    status: PlanStepStatusSchema,
    ownerBotId: IdSchema.optional()
  })
  .strict();
export type PlanStep = z.infer<typeof PlanStepSchema>;

const PlanStepsSchema = z
  .array(PlanStepSchema)
  .min(1)
  .max(20)
  .refine((steps) => isUnique(steps.map(({ id }) => id)), { message: "Step ids must be unique." });

export const ChoiceOptionSchema = z
  .object({
    key: z.string().regex(/^[A-H1-8]$/, "Option keys are one of A-H or 1-8."),
    label: inertText(160),
    description: inertText(240).optional()
  })
  .strict();
export type ChoiceOption = z.infer<typeof ChoiceOptionSchema>;

const ChoiceOptionsSchema = z
  .array(ChoiceOptionSchema)
  .min(2)
  .max(8)
  .refine((options) => isUnique(options.map(({ key }) => key)), {
    message: "Option keys must be unique."
  });

const MermaidFields = {
  kind: z.literal("mermaid"),
  title: inertText(160).optional(),
  caption: inertText(400).optional(),
  code: MermaidSourceSchema
};
const PlanFields = {
  kind: z.literal("plan"),
  planId: nonBlank(64).default("default"),
  title: inertText(200),
  steps: PlanStepsSchema
};
const ChoiceFields = {
  kind: z.literal("choice"),
  choiceId: nonBlank(64).optional(),
  question: inertText(300),
  options: ChoiceOptionsSchema,
  allowMultiple: z.boolean().default(false)
};

/** Shows a Mermaid diagram in the chat. Read-only: it changes nothing outside the chat. */
export const MermaidActionSchema = z.object(MermaidFields).strict();
/** Shows or updates a step plan in the chat, keyed by `planId`. Read-only. */
export const PlanActionSchema = z.object(PlanFields).strict();
/** Asks the owner to pick from 2 to 8 options, answered in their next message. Read-only. */
export const ChoiceActionSchema = z.object(ChoiceFields).strict();

/** Saves a downloadable file for the owner. It writes only to the private file store of the daemon. */
export const CreateFileActionSchema = z
  .object({
    kind: z.literal("file_create"),
    filename: nonBlank(MAX_GENERATED_FILE_NAME_LENGTH),
    title: nonBlank(MAX_GENERATED_FILE_TITLE_LENGTH).optional(),
    format: GeneratedFileFormatSchema,
    content: z.string().min(1).max(MAX_GENERATED_FILE_CONTENT_CHARS)
  })
  .strict();
export type CreateFileAction = z.output<typeof CreateFileActionSchema>;

/** Asks another bot one question. That bot only answers: it can run no action. */
export const AskBotActionSchema = z
  .object({
    kind: z.literal("ask_bot"),
    targetBotId: nonBlank(64),
    question: nonBlank(4000)
  })
  .strict();
export type AskBotAction = z.output<typeof AskBotActionSchema>;

/** Gives another bot a task. That bot may only read, draw, and create files, never write or delegate. */
export const DelegateToBotActionSchema = z
  .object({
    kind: z.literal("delegate_to_bot"),
    targetBotId: nonBlank(64),
    task: nonBlank(6000),
    context: z.string().trim().max(4000).optional()
  })
  .strict();
export type DelegateToBotAction = z.output<typeof DelegateToBotActionSchema>;

/** Creates a page that the bot owns. Its blocks are inert, and the bridge refuses action buttons. */
export const CreatePageActionSchema = z
  .object({
    kind: z.literal("page_create"),
    title: requiredPageText(200),
    summary: pageText(2000).optional(),
    icon: PageIconSchema.optional(),
    pinnedToToday: z.boolean().optional(),
    blocks: PageBlocksSchema
  })
  .strict();
export type CreatePageAction = z.output<typeof CreatePageActionSchema>;

/** Checks a web watch that the owner configured. It never names a URL. */
export const WebWatchActionSchema = z
  .object({ kind: z.literal("web_watch"), watchId: IdSchema })
  .strict();
export type WebWatchAction = z.output<typeof WebWatchActionSchema>;

/**
 * Creates a routine of the bot that runs at a wall-clock time and is on from the start. `reads` is all
 * that its runs may read. The owner approves every one of them.
 */
export const CreateRoutineActionSchema = z
  .object({
    kind: z.literal("routine_create"),
    name: RoutineNameSchema,
    instructions: RoutineInstructionsSchema,
    schedule: ClockScheduleInputSchema,
    reads: RoutineReadsSchema
  })
  .strict();
export type CreateRoutineAction = z.output<typeof CreateRoutineActionSchema>;

/**
 * Remembers something about the owner. It is saved at once if the owner asked for it in this message,
 * and otherwise waits as a proposal. `account` facts have a `key` and every bot sees them.
 */
export const SaveMemoryActionSchema = z
  .object({
    kind: z.literal("memory_save"),
    scope: z.enum(["account", "bot"]).default("bot"),
    key: AccountMemoryKeySchema.optional(),
    category: BotMemoryCategorySchema.default("preference"),
    content: MemoryContentSchema
  })
  .strict();
export type SaveMemoryAction = z.output<typeof SaveMemoryActionSchema>;

/** Starts to watch a public page. A link that the owner did not write needs their approval. */
export const CreateWatchActionSchema = z
  .object({
    kind: z.literal("watch_create"),
    title: WatchTitleSchema,
    url: WatchUrlSchema,
    intervalMinutes: WatchIntervalSchema.default(DEFAULT_WEB_WATCH_INTERVAL_MINUTES)
  })
  .strict();
export type CreateWatchAction = z.output<typeof CreateWatchActionSchema>;

/** Reads a public page as text. A link that the owner did not write needs their approval. */
export const FetchWebActionSchema = z
  .object({
    kind: z.literal("web_fetch"),
    url: z.string().trim().min(1).max(2048),
    part: z.number().int().min(1).max(500).default(1)
  })
  .strict();
export type FetchWebAction = z.output<typeof FetchWebActionSchema>;

/** Lists the routines of the bot. Read-only. */
export const ListRoutinesActionSchema = z.object({ kind: z.literal("routine_list") }).strict();

export const RoutineChangeSchema = z.enum(["pause", "resume", "delete"]);
export type RoutineChange = z.infer<typeof RoutineChangeSchema>;

/** Pauses, resumes, or deletes a routine of the bot. The owner approves it every time. */
export const ChangeRoutineActionSchema = z
  .object({ kind: z.literal("routine_change"), routineId: IdSchema, change: RoutineChangeSchema })
  .strict();
export type ChangeRoutineAction = z.output<typeof ChangeRoutineActionSchema>;

/** The parameters of a `routine.pause`, `routine.resume`, or `routine.delete` approval. */
export const RoutineChangeParametersSchema = z
  .object({
    routineId: IdSchema,
    name: RoutineNameSchema,
    change: RoutineChangeSchema,
    schedules: z.array(ClockScheduleSchema)
  })
  .strict();
export type RoutineChangeParameters = z.output<typeof RoutineChangeParametersSchema>;

/** The parameters of a `routine.create` approval: exactly the routine that an approval creates. */
export const RoutineApprovalParametersSchema = z
  .object({
    name: RoutineNameSchema,
    instructions: RoutineInstructionsSchema,
    schedule: ClockScheduleSchema,
    reads: RoutineReadsSchema
  })
  .strict();
export type RoutineApprovalParameters = z.output<typeof RoutineApprovalParametersSchema>;

/**
 * An action that a bot asks for in a fenced `requena-action` block of its reply. It carries no
 * authority: the gateway, the sandbox, or the page library checks it again before it runs. The UI
 * kinds `mermaid`, `plan`, and `choice` only present inert content in the chat, `file_create` saves a
 * private download, `ask_bot` and `delegate_to_bot` involve one other bot, `page_create` adds a page
 * of the bot, `web_watch` checks a watch that the owner configured, and `routine_create` and
 * `routine_change` add or change a routine once the owner allows it, and `routine_list` lists them.
 * `memory_save` remembers something, and `watch_create` and `web_fetch` open links of the owner. The
 * `expense_*` kinds keep the expense ledger of the owner.
 */
export const BotActionSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("mcp"),
      serverId: McpServerIdSchema,
      toolName: McpToolNameSchema,
      arguments: z.record(z.unknown()).default({}),
      skillId: IdSchema.optional()
    })
    .strict(),
  SandboxExecCommandSchema.extend({ kind: z.literal("sandbox_exec") }).strict(),
  z
    .object({
      kind: z.literal("page_update"),
      pageId: IdSchema,
      blockId: IdSchema,
      comment: z.string(),
      updatedBlock: z.record(z.unknown()).optional()
    })
    .strict(),
  MermaidActionSchema,
  PlanActionSchema,
  ChoiceActionSchema,
  CreateFileActionSchema,
  AskBotActionSchema,
  DelegateToBotActionSchema,
  CreatePageActionSchema,
  WebWatchActionSchema,
  CreateRoutineActionSchema,
  ListRoutinesActionSchema,
  ChangeRoutineActionSchema,
  SaveMemoryActionSchema,
  CreateWatchActionSchema,
  FetchWebActionSchema,
  AddExpensesActionSchema,
  QueryExpensesActionSchema,
  ChangeExpenseActionSchema,
  SetExpenseGoalsActionSchema,
  SetExpenseBoardActionSchema,
  ImportExpensesActionSchema
]);
export type BotAction = z.output<typeof BotActionSchema>;

/**
 * The checkpoint state of a chat turn that stopped for an approval: the action to run once it is
 * allowed, the actions of the same reply that come after it, the round they were asked in, the
 * positions of all of them among the action blocks of the reply, and what the turn needs to continue,
 * such as the voice of a call. Without `isAsked`, the owner did not ask for the actions directly.
 * In a group chat it also keeps the handoff chain: the bots that spoke since the user message, in order,
 * the handoff depth of the paused turn, and the mentions of the user message.
 */
export const SuspendedChatTurnStateSchema = z
  .object({
    approvalId: IdSchema,
    action: BotActionSchema,
    remaining: z.array(BotActionSchema).max(MAX_ACTIONS_PER_REPLY).optional(),
    round: z.number().int().nonnegative().max(MAX_TOOL_ROUNDS),
    user: z.string().trim().min(1).max(128),
    effort: EffortSchema.optional(),
    replyMessageId: IdSchema,
    allowVaultEndpoints: z.boolean(),
    voice: VoiceReplyRequestSchema.optional(),
    isAsked: z.boolean().optional(),
    blocks: z.array(z.number().int().nonnegative()).optional(),
    handoffSpokenBotIds: z.array(IdSchema).max(MAX_HANDOFF_DEPTH + 1).optional(),
    handoffDepth: z.number().int().min(1).max(MAX_HANDOFF_DEPTH + 1).optional(),
    originalMentions: z
      .array(IdSchema)
      .max(MAX_GROUP_CHAT_BOTS * (MAX_HANDOFF_DEPTH + 1))
      .optional()
  })
  .strict();
export type SuspendedChatTurnState = z.output<typeof SuspendedChatTurnStateSchema>;

export const UI_TOOL_KINDS = ["mermaid", "plan", "choice"] as const;
export type UiToolKind = (typeof UI_TOOL_KINDS)[number];
export type UiToolAction = Extract<BotAction, { kind: UiToolKind }>;
export const UiToolActionSchema = z.discriminatedUnion("kind", [
  MermaidActionSchema,
  PlanActionSchema,
  ChoiceActionSchema
]);

export function isUiToolAction(action: BotAction): action is UiToolAction {
  return (UI_TOOL_KINDS as readonly string[]).includes(action.kind);
}

/**
 * The JSON body of the `tool` message that `ask_bot` and `delegate_to_bot` store. `prompt` and `reply`
 * are scrubbed and may be cut. `fileIds` lists the files that the other bot created for the task.
 */
export const CameoArtifactSchema = z
  .object({
    kind: z.literal("cameo"),
    mode: z.enum(["ask", "delegate"]),
    fromBotId: z.string(),
    targetBotId: z.string(),
    targetBotName: z.string(),
    prompt: z.string(),
    reply: z.string(),
    durationMs: z.number().int().min(0),
    fileIds: z.array(z.string())
  })
  .strict();
export type CameoArtifact = z.output<typeof CameoArtifactSchema>;

/** The JSON body of the `tool` message that `page_create` stores. The page itself stays behind `/api/pages`. */
export const PageArtifactSchema = z
  .object({
    kind: z.literal("page"),
    pageId: IdSchema,
    title: z.string(),
    summary: z.string(),
    icon: z.string().optional(),
    pinnedToToday: z.boolean(),
    blockCount: z.number().int().nonnegative()
  })
  .strict();
export type PageArtifact = z.output<typeof PageArtifactSchema>;

/** The JSON body of the `tool` message that `routine_create` stores. */
export const RoutineArtifactSchema = z
  .object({
    kind: z.literal("routine"),
    routineId: IdSchema,
    name: z.string(),
    schedule: ClockScheduleSchema,
    reads: RoutineReadsSchema,
    nextRunAtIso: IsoTimestampSchema
  })
  .strict();
export type RoutineArtifact = z.output<typeof RoutineArtifactSchema>;

/** The JSON body of the `tool` message that `routine_list` stores. */
export const RoutineListArtifactSchema = z
  .object({
    kind: z.literal("routine_list"),
    routines: z.array(
      z
        .object({
          routineId: IdSchema,
          name: z.string(),
          enabled: z.boolean(),
          schedules: z.array(ClockScheduleSchema),
          nextRunAtIso: IsoTimestampSchema.optional()
        })
        .strict()
    ),
    omitted: z.number().int().nonnegative()
  })
  .strict();
export type RoutineListArtifact = z.output<typeof RoutineListArtifactSchema>;

/** The JSON body of the `tool` message that `memory_save` stores. Without `isSaved`, it is a proposal. */
export const MemoryArtifactSchema = z
  .object({
    kind: z.literal("memory"),
    isSaved: z.boolean(),
    scope: z.enum(["account", "bot"]),
    key: z.string().optional(),
    content: z.string()
  })
  .strict();
export type MemoryArtifact = z.output<typeof MemoryArtifactSchema>;

/** The JSON body of the `tool` message that `watch_create` stores. */
export const WatchArtifactSchema = z
  .object({
    kind: z.literal("watch"),
    watchId: IdSchema,
    title: z.string(),
    url: z.string(),
    intervalMinutes: z.number().int()
  })
  .strict();
export type WatchArtifact = z.output<typeof WatchArtifactSchema>;

/** The JSON body of the `tool` message that `web_fetch` stores. Its text comes from the web: data only. */
export const WebPageArtifactSchema = z
  .object({
    kind: z.literal("web_page"),
    url: z.string(),
    title: z.string(),
    text: z.string(),
    part: z.number().int().positive(),
    parts: z.number().int().positive()
  })
  .strict();
export type WebPageArtifact = z.output<typeof WebPageArtifactSchema>;

/** The JSON body of the `tool` message that `routine_change` stores. */
export const RoutineChangeArtifactSchema = z
  .object({
    kind: z.literal("routine_change"),
    routineId: IdSchema,
    name: z.string(),
    change: RoutineChangeSchema
  })
  .strict();
export type RoutineChangeArtifact = z.output<typeof RoutineChangeArtifactSchema>;

const NoteSchema = inertText(400).optional();

/**
 * The JSON body of the `tool` message that a UI action stores. A client renders it from this
 * schema only, and must check it again with `parseUiToolArtifact`.
 */
export const UiToolArtifactSchema = z.discriminatedUnion("kind", [
  z
    .object({ ...MermaidFields, diagramType: z.enum(MERMAID_DIAGRAM_TYPES), note: NoteSchema })
    .strict(),
  z.object({ ...PlanFields, planId: nonBlank(64), note: NoteSchema }).strict(),
  z.object({ ...ChoiceFields, allowMultiple: z.boolean(), note: NoteSchema }).strict()
]);
export type UiToolArtifact = z.output<typeof UiToolArtifactSchema>;

function parseJsonObject(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Reads a UI artifact from a tool output: either the JSON itself, or a stored `tool` message whose
 * JSON body follows its first blank line. Returns null for anything that is not a valid artifact,
 * including a Mermaid source whose `diagramType` does not match its header.
 */
export function parseUiToolArtifact(toolOutput: string): UiToolArtifact | null {
  const separator = toolOutput.indexOf("\n\n");
  const candidates = [toolOutput, ...(separator < 0 ? [] : [toolOutput.slice(separator + 2)])];
  for (const candidate of candidates) {
    const parsed = UiToolArtifactSchema.safeParse(parseJsonObject(candidate.trim()));
    if (!parsed.success) {
      continue;
    }
    const artifact = parsed.data;
    if (artifact.kind !== "mermaid") {
      return artifact;
    }
    const validation = validateMermaidSource(artifact.code);
    return validation.ok && validation.diagramType === artifact.diagramType ? artifact : null;
  }
  return null;
}
