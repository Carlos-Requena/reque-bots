import { z } from "zod";
import { IdSchema, IsoTimestampSchema } from "./api.js";

/** What a routine reads through the expense ledger. */
export const EXPENSES_READ = "expenses";
export const MAX_EXPENSES_PER_ACTION = 50;
/** The longest note of a payment. A new one is shorter, so the notes of two joined payments fit. */
export const MAX_EXPENSE_NOTE_CHARS = 700;
/** How many payments one result shows. */
export const MAX_LISTED_EXPENSES = 25;
export const MAX_BOARD_WIDGETS = 12;
export const MAX_IMPORT_CHARS = 4_000_000;
/** The categories that a new ledger starts with. The owner may use any other name. */
export const DEFAULT_EXPENSE_CATEGORIES = [
  "Supermercado",
  "Restaurantes",
  "Transporte",
  "Casa",
  "Suscripciones",
  "Compras",
  "Salud",
  "Ocio",
  "Viajes",
  "Transferencias",
  "Efectivo",
  "Otros"
] as const;

const MAX_AMOUNT = 10_000_000;
const plainText = (maxChars: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(maxChars)
    .refine((value) => !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value), { message: "One line of plain text." });

/** A day of the calendar, such as 2026-12-22. A day that no month has is refused. */
export const ExpenseDateSchema = z
  .string()
  .date()
  .refine((value) => {
    const time = Date.parse(`${value}T00:00:00.000Z`);
    return Number.isFinite(time) && new Date(time).toISOString().startsWith(value);
  }, { message: "That day does not exist." });
export const ExpenseMonthSchema = z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])$/, "Months look like 2026-12.");
export const CurrencySchema = z.string().regex(/^[A-Z]{3}$/, "Currencies look like EUR.");
const CentsSchema = z.number().int().safe();
const CategorySchema = plainText(40).refine((value) => value !== "__proto__", {
  message: "That name cannot be used."
});
const MerchantSchema = plainText(120);
const InputNoteSchema = plainText(300);
const NoteSchema = plainText(MAX_EXPENSE_NOTE_CHARS);

const hasCents = (value: number): boolean => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;
const PRECISION = { message: "Use at most two decimals." };

/** Money in units, such as 12.5. A negative amount is a refund. */
export const AmountSchema = z
  .number()
  .finite()
  .min(-MAX_AMOUNT)
  .max(MAX_AMOUNT)
  .refine((value) => Math.round(value * 100) !== 0, { message: "The amount cannot be zero." })
  .refine(hasCents, PRECISION);

export const ExpenseSourceSchema = z.enum(["chat", "manual", "revolut"]);
export type ExpenseSource = z.infer<typeof ExpenseSourceSchema>;

/** One payment of the owner. `amountCents` is positive for money spent and negative for a refund. */
export const ExpenseRecordSchema = z
  .object({
    id: IdSchema,
    date: ExpenseDateSchema,
    amountCents: CentsSchema,
    currency: CurrencySchema,
    merchant: MerchantSchema,
    category: CategorySchema,
    note: NoteSchema.optional(),
    source: ExpenseSourceSchema,
    createdAtIso: IsoTimestampSchema
  })
  .strict();
export type ExpenseRecord = z.infer<typeof ExpenseRecordSchema>;

/** Without a `date`, it is today. Without a `category`, the ledger picks one from the merchant. */
export const ExpenseInputSchema = z
  .object({
    amount: AmountSchema,
    merchant: MerchantSchema,
    date: ExpenseDateSchema.optional(),
    category: CategorySchema.optional(),
    currency: CurrencySchema.optional(),
    note: InputNoteSchema.optional()
  })
  .strict();
export type ExpenseInput = z.infer<typeof ExpenseInputSchema>;

export const AddExpenseRequestSchema = ExpenseInputSchema.extend({
  allowDuplicates: z.boolean().default(false)
}).strict();
export type AddExpenseRequest = z.input<typeof AddExpenseRequestSchema>;

export const ListExpensesQuerySchema = z
  .object({
    month: ExpenseMonthSchema.optional(),
    category: CategorySchema.optional(),
    search: plainText(80).optional()
  })
  .strict();
export type ListExpensesQuery = z.input<typeof ListExpensesQuerySchema>;

export const PatchExpenseSchema = z
  .object({
    amount: AmountSchema,
    merchant: MerchantSchema,
    date: ExpenseDateSchema,
    category: CategorySchema,
    note: NoteSchema.nullable()
  })
  .partial()
  .strict()
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
    message: "Change at least one field."
  });
export type PatchExpense = z.infer<typeof PatchExpenseSchema>;

const GoalSchema = z.number().finite().min(0.01).max(MAX_AMOUNT).refine(hasCents, PRECISION);

/** Monthly goals in units. `null` removes one. */
export const ExpenseGoalsInputSchema = z
  .object({
    monthly: GoalSchema.nullable().optional(),
    categories: z.record(CategorySchema, GoalSchema.nullable()).optional()
  })
  .strict();
export type ExpenseGoalsInput = z.infer<typeof ExpenseGoalsInputSchema>;

export const ExpenseGoalsSchema = z
  .object({ monthlyCents: CentsSchema.positive().optional(), categoryCents: z.record(CentsSchema.positive()) })
  .strict();
export type ExpenseGoals = z.infer<typeof ExpenseGoalsSchema>;

export const ExpensePeriodSchema = z.enum(["month", "last_month", "week", "last_30_days", "year"]);
export type ExpensePeriod = z.infer<typeof ExpensePeriodSchema>;
export const ExpenseGroupSchema = z.enum(["category", "merchant", "day", "month", "weekday"]);
export type ExpenseGroup = z.infer<typeof ExpenseGroupSchema>;

const WidgetBase = {
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/),
  title: plainText(60).optional(),
  size: z.enum(["half", "full"]).default("full")
} as const;

/**
 * One piece of the expense board. `goal` compares the month with its goal, `pace` draws the money spent
 * so far against the even pace of the goal, `breakdown` splits a period by something, `budgets` shows
 * the goal of each category, `recent` lists payments, and `note` holds a sentence.
 */
export const ExpenseWidgetSchema = z.discriminatedUnion("kind", [
  z.object({ ...WidgetBase, kind: z.literal("goal") }).strict(),
  z.object({ ...WidgetBase, kind: z.literal("pace") }).strict(),
  z
    .object({
      ...WidgetBase,
      kind: z.literal("breakdown"),
      by: ExpenseGroupSchema,
      period: ExpensePeriodSchema.default("month"),
      draw: z.enum(["bars", "donut", "columns", "line"]).default("bars"),
      category: CategorySchema.optional(),
      limit: z.number().int().min(2).max(31).default(8)
    })
    .strict(),
  z.object({ ...WidgetBase, kind: z.literal("budgets") }).strict(),
  z
    .object({
      ...WidgetBase,
      kind: z.literal("recent"),
      category: CategorySchema.optional(),
      limit: z.number().int().min(1).max(50).default(8)
    })
    .strict(),
  z.object({ ...WidgetBase, kind: z.literal("note"), text: plainText(400) }).strict()
]);
export type ExpenseWidget = z.output<typeof ExpenseWidgetSchema>;

export const ExpenseBoardSchema = z
  .object({
    title: plainText(60).default("Gastos"),
    accent: z.enum(["bot", "green", "blue", "violet", "amber", "pink"]).default("bot"),
    widgets: z
      .array(ExpenseWidgetSchema)
      .min(1)
      .max(MAX_BOARD_WIDGETS)
      .refine((widgets) => new Set(widgets.map(({ id }) => id)).size === widgets.length, {
        message: "Widget ids must be unique."
      })
  })
  .strict();
export type ExpenseBoard = z.output<typeof ExpenseBoardSchema>;

export const DEFAULT_EXPENSE_BOARD: ExpenseBoard = ExpenseBoardSchema.parse({
  accent: "green",
  widgets: [
    { id: "goal", kind: "goal", size: "half" },
    { id: "pace", kind: "pace", size: "half" },
    { id: "categories", kind: "breakdown", by: "category", limit: 6, size: "half", title: "En qué se va" },
    { id: "budgets", kind: "budgets", size: "half" },
    { id: "months", kind: "breakdown", by: "month", period: "year", draw: "columns", limit: 6, size: "half", title: "Mes a mes" },
    { id: "merchants", kind: "breakdown", by: "merchant", limit: 6, size: "half", title: "Dónde más" },
    { id: "recent", kind: "recent" }
  ]
});

/**
 * What the ledger keeps besides the payments. `alerts` holds the notices already sent this month. A stored
 * board that no longer fits falls back, so it never blocks the payments.
 */
export const ExpenseSettingsSchema = z
  .object({
    currency: CurrencySchema,
    goals: ExpenseGoalsSchema,
    board: ExpenseBoardSchema.catch(DEFAULT_EXPENSE_BOARD),
    previousBoard: ExpenseBoardSchema.optional().catch(undefined),
    alerts: z.array(z.string())
  })
  .strict();
export type ExpenseSettings = z.output<typeof ExpenseSettingsSchema>;

const SeriesPointSchema = z
  .object({
    key: z.string(),
    cents: CentsSchema,
    compareCents: CentsSchema.optional(),
    refundCents: CentsSchema.positive().optional()
  })
  .strict();
/** One value of a chart. `refundCents` is what came back, which `cents` already takes off. */
export type ExpensePoint = z.infer<typeof SeriesPointSchema>;

/**
 * Where a month stands. `spentCents` and `count` stop at today, and `scheduledCents` holds the payments
 * with a later date. `expectedCents` is what an even pace would have spent by now, and
 * `projectedCents` where the month ends at the present pace.
 */
export const ExpenseStatusSchema = z
  .object({
    month: ExpenseMonthSchema,
    spentCents: CentsSchema,
    goalCents: CentsSchema.optional(),
    expectedCents: CentsSchema.optional(),
    scheduledCents: CentsSchema,
    projectedCents: CentsSchema,
    previousCents: CentsSchema,
    day: z.number().int().min(0).max(31),
    days: z.number().int().min(28).max(31),
    count: z.number().int().nonnegative(),
    others: z.array(z.object({ currency: CurrencySchema, cents: CentsSchema }).strict())
  })
  .strict();
export type ExpenseStatus = z.infer<typeof ExpenseStatusSchema>;

export const ExpenseWidgetDataSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("status") }).strict(),
  z.object({ kind: z.literal("series"), points: z.array(SeriesPointSchema), totalCents: CentsSchema }).strict(),
  z.object({ kind: z.literal("items"), items: z.array(ExpenseRecordSchema) }).strict(),
  z.object({ kind: z.literal("text") }).strict()
]);
export type ExpenseWidgetData = z.infer<typeof ExpenseWidgetDataSchema>;

/** An imported payment and one logged by hand that may be the same. Only the owner can tell. */
export const ExpensePairSchema = z
  .object({ own: ExpenseRecordSchema, imported: ExpenseRecordSchema })
  .strict();
export type ExpensePair = z.infer<typeof ExpensePairSchema>;

/**
 * The board of one month with every number worked out. Amounts are cents of `currency`. `similar` holds the
 * next pairs that wait for the owner, of any month.
 */
export const ExpenseViewSchema = z
  .object({
    currency: CurrencySchema,
    today: ExpenseDateSchema,
    status: ExpenseStatusSchema,
    goals: ExpenseGoalsSchema,
    categories: z.array(z.string()),
    board: ExpenseBoardSchema,
    canRestoreBoard: z.boolean(),
    data: z.record(ExpenseWidgetDataSchema),
    similar: z.array(ExpensePairSchema).max(MAX_LISTED_EXPENSES),
    firstMonth: ExpenseMonthSchema.optional()
  })
  .strict();
export type ExpenseView = z.output<typeof ExpenseViewSchema>;

export const ImportExpensesRequestSchema = z
  .object({ text: z.string().min(1).max(MAX_IMPORT_CHARS) })
  .strict();
export type ImportExpensesRequest = z.infer<typeof ImportExpensesRequestSchema>;

/**
 * What an import did. `matched` counts the payments that the owner had already logged by hand, `ignored`
 * what is not spending, such as top-ups, exchanges, and declined payments, and `unreadable` the rows with
 * an impossible day or amount. `similar` counts the added ones that wait for the owner in the panel, because
 * they look like a payment logged by hand.
 */
export const ExpenseImportResultSchema = z
  .object({
    added: z.number().int().nonnegative(),
    known: z.number().int().nonnegative(),
    matched: z.number().int().nonnegative(),
    ignored: z.number().int().nonnegative(),
    unreadable: z.number().int().nonnegative(),
    similar: z.number().int().nonnegative(),
    addedCents: CentsSchema,
    currency: CurrencySchema,
    from: ExpenseDateSchema.optional(),
    to: ExpenseDateSchema.optional()
  })
  .strict();
export type ExpenseImportResult = z.infer<typeof ExpenseImportResultSchema>;

/** What the owner says of a pair in `similar`: one payment, which joins both, or two. */
export const SettleExpensePairRequestSchema = z
  .object({ ownId: IdSchema, importedId: IdSchema, isSame: z.boolean() })
  .strict();
export type SettleExpensePairRequest = z.infer<typeof SettleExpensePairRequestSchema>;

/** Logs payments of the owner. */
export const AddExpensesActionSchema = z
  .object({
    kind: z.literal("expense_add"),
    items: z.array(ExpenseInputSchema).min(1).max(MAX_EXPENSES_PER_ACTION),
    allowDuplicates: z.boolean().default(false)
  })
  .strict();
/** Reads the ledger: where the month stands, one split of a period, and the payments that match, 25 at a time. */
export const QueryExpensesActionSchema = z
  .object({
    kind: z.literal("expense_query"),
    month: ExpenseMonthSchema.optional(),
    period: ExpensePeriodSchema.default("month"),
    by: ExpenseGroupSchema.default("category"),
    category: CategorySchema.optional(),
    search: plainText(80).optional(),
    after: IdSchema.optional()
  })
  .strict();
/** Corrects one payment with `patch`, or deletes it with `isDeleted`, which the owner approves. */
export const ChangeExpenseActionSchema = z
  .object({
    kind: z.literal("expense_change"),
    expenseId: IdSchema,
    patch: PatchExpenseSchema.optional(),
    isDeleted: z.boolean().default(false)
  })
  .strict();
export const SetExpenseGoalsActionSchema = z
  .object({ kind: z.literal("expense_goals"), goals: ExpenseGoalsInputSchema })
  .strict();
/** Rearranges the expense board, or puts back the one before with `isRestored`. */
export const SetExpenseBoardActionSchema = z
  .object({
    kind: z.literal("expense_board"),
    board: ExpenseBoardSchema.optional(),
    isRestored: z.boolean().default(false)
  })
  .strict();
/** Imports the Revolut statement that the owner attached to this chat. */
export const ImportExpensesActionSchema = z.object({ kind: z.literal("expense_import") }).strict();

/** Every action on the expense ledger. */
export const ExpenseActionSchema = z.discriminatedUnion("kind", [
  AddExpensesActionSchema,
  QueryExpensesActionSchema,
  ChangeExpenseActionSchema,
  SetExpenseGoalsActionSchema,
  SetExpenseBoardActionSchema,
  ImportExpensesActionSchema
]);
export type ExpenseAction = z.output<typeof ExpenseActionSchema>;

/** The parameters of an `expense.delete` approval: the payment that it deletes. */
export const ExpenseDeletionParametersSchema = ExpenseRecordSchema.pick({
  id: true,
  date: true,
  amountCents: true,
  currency: true,
  merchant: true,
  category: true
}).strict();
export type ExpenseDeletionParameters = z.infer<typeof ExpenseDeletionParametersSchema>;

export const EXPENSE_ACTION_KINDS = [
  "expense_add",
  "expense_query",
  "expense_change",
  "expense_goals",
  "expense_board",
  "expense_import"
] as const;
export type ExpenseActionKind = (typeof EXPENSE_ACTION_KINDS)[number];

/**
 * The JSON body of the `tool` message that every `expense_*` action stores. Every amount in it is in
 * cents. `items` holds the newest payments that match, and `omitted` counts the rest. A query goes on `after` the id in
 * `next`.
 */
export const ExpenseArtifactSchema = z
  .object({
    kind: z.literal("expenses"),
    did: z.enum(["added", "read", "changed", "deleted", "goals", "board", "imported"]),
    currency: CurrencySchema,
    status: ExpenseStatusSchema,
    items: z.array(ExpenseRecordSchema).max(MAX_LISTED_EXPENSES),
    omitted: z.number().int().nonnegative(),
    next: IdSchema.optional(),
    skipped: z.array(ExpenseRecordSchema).max(MAX_LISTED_EXPENSES).optional(),
    split: z
      .object({
        by: ExpenseGroupSchema,
        period: ExpensePeriodSchema,
        points: z.array(SeriesPointSchema),
        totalCents: CentsSchema
      })
      .strict()
      .optional(),
    goals: ExpenseGoalsSchema.optional(),
    board: ExpenseBoardSchema.optional(),
    imported: ExpenseImportResultSchema.optional()
  })
  .strict();
export type ExpenseArtifact = z.output<typeof ExpenseArtifactSchema>;
