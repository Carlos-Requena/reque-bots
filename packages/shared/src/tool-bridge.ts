import { z } from "zod";
import { IdSchema, MAX_GROUP_CHAT_BOTS, MAX_HANDOFF_DEPTH } from "./api.js";
import { McpServerIdSchema, McpToolNameSchema } from "./mcp.js";
import { isInertPageText } from "./pages.js";
import { SandboxExecCommandSchema } from "./sandbox.js";
import { EffortSchema } from "./subscription.js";

/** How many actions one bot turn may run. Each one is followed by another reply of the bot. */
export const MAX_TOOL_ROUNDS = 3;
export const BOT_ACTION_FENCE = "requena-action";
export const MAX_MERMAID_SOURCE_CHARS = 20_000;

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

/**
 * An action that a bot asks for in a fenced `requena-action` block of its reply. It carries no
 * authority: the gateway, the sandbox, or the page library checks it again before it runs. The UI
 * kinds `mermaid`, `plan`, and `choice` only present inert content in the chat.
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
  ChoiceActionSchema
]);
export type BotAction = z.output<typeof BotActionSchema>;

/**
 * The checkpoint state of a chat turn that stopped for an approval: the action to run once it is
 * allowed, the round it was asked in, and what the turn needs to continue. In a group chat it also
 * keeps the handoff chain: the bots that spoke since the user message, in order, the handoff depth
 * of the paused turn, and the mentions of the user message.
 */
export const SuspendedChatTurnStateSchema = z
  .object({
    approvalId: IdSchema,
    action: BotActionSchema,
    round: z.number().int().nonnegative().max(MAX_TOOL_ROUNDS),
    user: z.string().trim().min(1).max(128),
    effort: EffortSchema.optional(),
    replyMessageId: IdSchema,
    allowVaultEndpoints: z.boolean(),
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
