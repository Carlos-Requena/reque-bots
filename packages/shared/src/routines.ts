import { z } from "zod";
import { IdSchema, IsoTimestampSchema } from "./api.js";
import { checkClockDate, ClockFields } from "./clock.js";
import { McpServerIdSchema } from "./mcp.js";

export const MAX_ROUTINES_PER_BOT = 50;
export const MAX_TRIGGERS_PER_ROUTINE = 8;
export const MAX_RUN_HISTORY_PER_ROUTINE = 20;
export const MAX_ROUTINE_RUNS_PER_HOUR = 200;
export const MAX_ACCOUNT_RUNS_PER_HOUR = 300;
export const MAX_WATCH_TRIGGERS_ACCOUNT = 5;
export const MIN_SCHEDULE_INTERVAL_MINUTES = 5;
export const MIN_WATCH_INTERVAL_MINUTES = 15;
export const MAX_TRIGGER_INTERVAL_MINUTES = 43_200;
export const MAX_CODE_SCRIPT_CHARS = 32_768;
export const AUTOMATION_RATE_LIMIT_MESSAGE = "Automation run rate limit exceeded";

/** What a routine reads through its web watches. */
export const WEB_WATCH_READ = "web_watch";
export const MAX_ROUTINE_READS = 20;

/**
 * What the runs of a routine may read: ids of `APP_CATALOG`, `web_watch`, or ids of other MCP servers.
 * An empty list reads nothing, and a routine without one may use every read tool.
 */
export const RoutineReadsSchema = z
  .array(McpServerIdSchema)
  .max(MAX_ROUTINE_READS)
  .refine((reads) => new Set(reads).size === reads.length, { message: "Reads must be unique." });

export const RoutineNameSchema = z.string().trim().min(1).max(120);
export const RoutineInstructionsSchema = z.string().trim().min(1).max(20_000);
const ScheduleIntervalSchema = z
  .number()
  .int()
  .min(MIN_SCHEDULE_INTERVAL_MINUTES)
  .max(MAX_TRIGGER_INTERVAL_MINUTES);
const WatchIntervalSchema = z
  .number()
  .int()
  .min(MIN_WATCH_INTERVAL_MINUTES)
  .max(MAX_TRIGGER_INTERVAL_MINUTES);

export const RoutineEventSourceSchema = z.enum(["github", "mail", "watch"]);
export type RoutineEventSource = z.infer<typeof RoutineEventSourceSchema>;

const EventFields = {
  kind: z.literal("event"),
  source: RoutineEventSourceSchema,
  filter: z.string().trim().min(1).max(1000).optional(),
  watchUrl: z.string().min(1).max(2048).optional(),
  intervalMinutes: WatchIntervalSchema.optional()
} as const;

/**
 * `watchUrl` must be an https URL on a public DNS name. It and `intervalMinutes` are required for
 * the `watch` source, and forbidden for the others. A `clock` trigger is due at a wall-clock time,
 * and `once` needs its `date`. Without a `timeZone`, the control plane uses its own.
 */
export const CreateRoutineTriggerRequestSchema = z
  .discriminatedUnion("kind", [
    z
      .object({
        kind: z.literal("schedule"),
        intervalMinutes: ScheduleIntervalSchema,
        enabled: z.boolean().default(true)
      })
      .strict(),
    z
      .object({
        kind: z.literal("clock"),
        ...ClockFields,
        timeZone: ClockFields.timeZone.optional(),
        enabled: z.boolean().default(true)
      })
      .strict(),
    z.object({ kind: z.literal("webhook"), enabled: z.boolean().default(true) }).strict(),
    z.object({ ...EventFields, enabled: z.boolean().default(true) }).strict()
  ])
  .superRefine((trigger, context) => {
    if (trigger.kind === "clock") {
      checkClockDate(trigger, context);
    }
    if (trigger.kind !== "event") {
      return;
    }
    for (const field of ["watchUrl", "intervalMinutes"] as const) {
      if ((trigger.source === "watch") !== (trigger[field] !== undefined)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: [field],
          message: "'watch' triggers need a watchUrl and an intervalMinutes, and other sources take none."
        });
      }
    }
  });
export type CreateRoutineTriggerRequest = z.input<typeof CreateRoutineTriggerRequestSchema>;

const TriggerBase = {
  id: IdSchema,
  routineId: IdSchema,
  enabled: z.boolean(),
  createdAtIso: IsoTimestampSchema
} as const;

/**
 * Public view of a trigger. It never holds the secret of a webhook. A `clock` trigger that runs once
 * has no `nextRunAtIso` after that.
 */
export const RoutineTriggerRecordSchema = z.discriminatedUnion("kind", [
  z
    .object({
      ...TriggerBase,
      kind: z.literal("schedule"),
      intervalMinutes: ScheduleIntervalSchema,
      nextRunAtIso: IsoTimestampSchema
    })
    .strict(),
  z
    .object({
      ...TriggerBase,
      kind: z.literal("clock"),
      ...ClockFields,
      nextRunAtIso: IsoTimestampSchema.optional()
    })
    .strict(),
  z
    .object({
      ...TriggerBase,
      kind: z.literal("webhook"),
      secretRotatedAtIso: IsoTimestampSchema.optional()
    })
    .strict(),
  z
    .object({ ...TriggerBase, ...EventFields, nextRunAtIso: IsoTimestampSchema.optional() })
    .strict()
]);
export type RoutineTriggerRecord = z.infer<typeof RoutineTriggerRecordSchema>;

export const WebhookSecretSchema = z.string().regex(/^whrt_[0-9a-f]{32}$/);

/** `webhookSecret` is present only for webhooks, and only in the answer that created or rotated it. */
export const RoutineTriggerWithSecretSchema = z
  .object({ trigger: RoutineTriggerRecordSchema, webhookSecret: WebhookSecretSchema.optional() })
  .strict();
export type RoutineTriggerWithSecret = z.infer<typeof RoutineTriggerWithSecretSchema>;

/** `code` runs a fixed script in the sandbox zone of the bot, and `llm` runs a bot turn. */
export const RoutineExecutionModeSchema = z.enum(["llm", "code"]);
export type RoutineExecutionMode = z.infer<typeof RoutineExecutionModeSchema>;

export const RoutineCodeLanguageSchema = z.enum(["node", "python", "sh"]);
export type RoutineCodeLanguage = z.infer<typeof RoutineCodeLanguageSchema>;

export const RoutineScriptHashSchema = z.string().regex(/^sha256:[0-9a-f]{64}$/);

const CodeScriptSourceSchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_CODE_SCRIPT_CHARS)
  .refine((value) => !value.includes("\0"), { message: "No NUL bytes." });

/**
 * The script of a routine. `scriptHash` is the digest of the canonical `{ language, source }`, and
 * the control plane computes it. With `synthesizeOutput`, one bot turn summarizes a successful run.
 */
export const RoutineCodeScriptSchema = z
  .object({
    language: RoutineCodeLanguageSchema,
    source: CodeScriptSourceSchema,
    scriptHash: RoutineScriptHashSchema,
    synthesizeOutput: z.boolean()
  })
  .strict();
export type RoutineCodeScript = z.infer<typeof RoutineCodeScriptSchema>;

/** A `scriptHash` from a client is only a claim, which must match the digest of its source. */
export const RoutineCodeScriptInputSchema = RoutineCodeScriptSchema.extend({
  scriptHash: RoutineScriptHashSchema.optional(),
  synthesizeOutput: z.boolean().default(false)
}).strict();
export type RoutineCodeScriptInput = z.input<typeof RoutineCodeScriptInputSchema>;

function checkExecutionMode(
  routine: {
    readonly executionMode: RoutineExecutionMode;
    readonly codeScript?: RoutineCodeScriptInput | undefined;
  },
  context: z.RefinementCtx
): void {
  if (routine.executionMode === "code" && routine.codeScript === undefined) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["codeScript"],
      message: "A 'code' routine needs a codeScript."
    });
  }
}

/** An `llm` routine may hold a `codeScript` as a draft, which does not run. */
export const StoredRoutineRecordSchema = z
  .object({
    id: IdSchema,
    botId: IdSchema,
    name: RoutineNameSchema,
    instructions: RoutineInstructionsSchema,
    skillId: IdSchema.optional(),
    executionMode: RoutineExecutionModeSchema.default("llm"),
    codeScript: RoutineCodeScriptSchema.optional(),
    reads: RoutineReadsSchema.optional(),
    enabled: z.boolean(),
    triggers: z.array(RoutineTriggerRecordSchema),
    createdAtIso: IsoTimestampSchema,
    updatedAtIso: IsoTimestampSchema
  })
  .strict()
  .superRefine(checkExecutionMode);

/** A routine as the control plane returns it, with its execution mode and script digest. */
export type StoredRoutineRecord = z.output<typeof StoredRoutineRecordSchema>;

/** The control plane always sends `executionMode`. A record built elsewhere may leave it out. */
export type RoutineRecord = Omit<StoredRoutineRecord, "executionMode" | "codeScript"> & {
  executionMode?: RoutineExecutionMode | undefined;
  codeScript?: RoutineCodeScriptInput | undefined;
};

/** `StoredRoutineRecordSchema`, typed for clients that know neither execution modes nor scripts. */
export const RoutineRecordSchema: z.ZodType<RoutineRecord, z.ZodTypeDef, unknown> =
  StoredRoutineRecordSchema;

export const CreateRoutineRequestSchema = z
  .object({
    botId: IdSchema,
    name: RoutineNameSchema,
    instructions: RoutineInstructionsSchema,
    skillId: IdSchema.optional(),
    executionMode: RoutineExecutionModeSchema.default("llm"),
    codeScript: RoutineCodeScriptInputSchema.optional(),
    reads: RoutineReadsSchema.optional(),
    enabled: z.boolean().default(true)
  })
  .strict()
  .superRefine(checkExecutionMode);
export type CreateRoutineRequest = z.input<typeof CreateRoutineRequestSchema>;

/**
 * `skillId: null` detaches the skill, and `codeScript: null` deletes the script, which a `code`
 * routine cannot do without. `reads: null` lets the routine use every read tool. The bot of a routine
 * is fixed.
 */
export const PatchRoutineRequestSchema = z
  .object({
    name: RoutineNameSchema,
    instructions: RoutineInstructionsSchema,
    skillId: IdSchema.nullable(),
    executionMode: RoutineExecutionModeSchema,
    codeScript: RoutineCodeScriptInputSchema.nullable(),
    reads: RoutineReadsSchema.nullable(),
    enabled: z.boolean()
  })
  .partial()
  .strict()
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
    message: "A routine patch must change at least one field."
  });
export type PatchRoutineRequest = z.input<typeof PatchRoutineRequestSchema>;

export const CompileRoutineCodeRequestSchema = z
  .object({ language: RoutineCodeLanguageSchema.default("node") })
  .strict();
export type CompileRoutineCodeRequest = z.input<typeof CompileRoutineCodeRequestSchema>;

/** A script that a bot drafted. Nothing runs or stores it until the owner saves it in a routine. */
export const RoutineCodeDraftSchema = z
  .object({
    language: RoutineCodeLanguageSchema,
    source: CodeScriptSourceSchema,
    scriptHash: RoutineScriptHashSchema,
    notes: z.string()
  })
  .strict();
export type RoutineCodeDraft = z.infer<typeof RoutineCodeDraftSchema>;

export const RoutineRunOriginSchema = z.enum(["test", "schedule", "webhook", "watch", "page"]);
export type RoutineRunOrigin = z.infer<typeof RoutineRunOriginSchema>;

/** `sessionId` is the chat that holds every run of the routine, and `error` is a fixed message. */
export const RoutineRunRecordSchema = z
  .object({
    id: IdSchema,
    routineId: IdSchema,
    origin: RoutineRunOriginSchema,
    triggerId: IdSchema.optional(),
    sessionId: IdSchema,
    turnId: IdSchema.optional(),
    status: z.enum(["running", "succeeded", "failed"]),
    error: z.string().min(1).optional(),
    startedAtIso: IsoTimestampSchema,
    finishedAtIso: IsoTimestampSchema.optional()
  })
  .strict();
export type RoutineRunRecord = z.infer<typeof RoutineRunRecordSchema>;

/** `rateLimited` lists the due triggers that a quota refused. They wait for their next interval. */
export const RoutineTickResultSchema = z
  .object({
    tickedAtIso: IsoTimestampSchema,
    started: z.array(RoutineRunRecordSchema),
    rateLimited: z.array(z.object({ routineId: IdSchema, triggerId: IdSchema }).strict())
  })
  .strict();
export type RoutineTickResult = z.infer<typeof RoutineTickResultSchema>;

export const WebhookAcceptedSchema = z
  .object({ accepted: z.literal(true), runId: IdSchema, routineId: IdSchema })
  .strict();
export type WebhookAccepted = z.infer<typeof WebhookAcceptedSchema>;
