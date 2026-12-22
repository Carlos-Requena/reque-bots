import {
  DEFAULT_EXPENSE_BOARD,
  DEFAULT_EXPENSE_CATEGORIES,
  ExpenseBoardSchema,
  ExpenseGoalsInputSchema,
  ExpenseInputSchema,
  ExpenseMonthSchema,
  ExpenseRecordSchema,
  ImportExpensesRequestSchema,
  MAX_EXPENSE_NOTE_CHARS,
  MAX_LISTED_EXPENSES,
  PatchExpenseSchema,
  type ExpenseArtifact,
  type ExpenseBoard,
  type ExpenseGoals,
  type ExpenseGoalsInput,
  type ExpenseGroup,
  type ExpenseImportResult,
  type ExpenseInput,
  type ExpensePair,
  type ExpensePeriod,
  type ExpensePoint,
  type ExpenseRecord,
  type ExpenseSettings,
  type ExpenseSource,
  type ExpenseStatus,
  type ExpenseView,
  type ExpenseWidget,
  type ExpenseWidgetData,
  type PatchExpense,
  type SettleExpensePairRequest
} from "@requena-bots/shared";
import { controlPlaneCorrelation, newId, type GovernanceContext } from "./context.js";
import { ControlPlaneError, parseInput } from "./errors.js";
import type { NewNotification } from "./notifications.js";
import { redactSecrets } from "./observability.js";
import { cutChars } from "./text.js";
import { parseRevolutStatement, type StatementRow } from "./revolut.js";

const DAY_MS = 86_400_000;
const DEFAULT_CURRENCY = "EUR";
const MATCH_DAYS = 4;
const SAME_CATEGORY_DAYS = 1;
const MIN_WORD_CHARS = 3;
const PAIR_BATCH = 100;
const MAX_MERCHANT_CHARS = 120;
const MAX_CATEGORIES = 60;
const MAX_POINTS = 31;
const OTHER = "Otros";
const ALERTS = [
  [1, "over"],
  [0.8, "near"]
] as const;

const KNOWN_MERCHANTS: readonly (readonly [RegExp, string])[] = [
  [/\b(?:mercadona|carrefour|lidl|aldi|dia|eroski|consum|alcampo|hipercor|supermerc\w*|froiz|coviran|ahorramas|bonpreu|fruteria|carniceria|panaderia|pescaderia)\b/, "Supermercado"],
  [/\b(?:uber ?eats|glovo|just ?eat|deliveroo|mcdonald\w*|burger|kfc|telepizza|domino\w*|restaur\w*|cafe|cafeteria|bar|pizz\w*|starbucks|kebab|sushi)\b/, "Restaurantes"],
  [/\b(?:renfe|uber|cabify|bolt|alsa|metro|emt|taxi|repsol|cepsa|galp|bp|shell|gasolin\w*|parking|blablacar|bicimad|tmb)\b/, "Transporte"],
  [/\b(?:netflix|spotify|hbo|max|disney|prime video|youtube|icloud|apple\.com|google one|openai|chatgpt|anthropic|claude|github|notion|patreon|crunchyroll|dazn|twitch)\b/, "Suscripciones"],
  [/\b(?:ikea|leroy|endesa|iberdrola|naturgy|movistar|vodafone|orange|digi|pepephone|alquiler|luz|agua|gas)\b/, "Casa"],
  [/\b(?:farmacia|dentista|clinica|hospital|optica|gimnasio|gym|basic.?fit)\b/, "Salud"],
  [/\b(?:cines?|cinesa|yelmo|teatro|ticketmaster|entradas|steam|steamgames|playstation|nintendo|xbox|epic games)\b/, "Ocio"],
  [/\b(?:booking|airbnb|ryanair|vueling|iberia|easyjet|hotel|hostal|kayak|skyscanner)\b/, "Viajes"],
  [/\b(?:amazon|amzn|zara|h&m|corte ingles|mediamarkt|media markt|pccomponentes|decathlon|aliexpress|shein|primark|fnac|temu)\b/, "Compras"]
];
const KIND_CATEGORIES: Readonly<Record<StatementRow["kind"], string | undefined>> = {
  card: undefined,
  transfer: "Transferencias",
  cash: "Efectivo",
  fee: OTHER
};

const plain = (text: string): string =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
const wordsOf = (merchant: string): readonly string[] =>
  plain(merchant).split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= MIN_WORD_CHARS);
const toCents = (amount: number): number => Math.round(amount * 100);
const sum = (records: readonly ExpenseRecord[]): number =>
  records.reduce((total, { amountCents }) => total + amountCents, 0);
const toTime = (date: string): number => Date.parse(`${date}T00:00:00.000Z`);
const toDate = (time: number): string => new Date(time).toISOString().slice(0, 10);
const addDays = (date: string, days: number): string => toDate(toTime(date) + days * DAY_MS);

function shiftMonth(month: string, by: number): string {
  const [year = 0, index = 1] = month.split("-").map(Number);
  return new Date(Date.UTC(year, index - 1 + by, 1)).toISOString().slice(0, 7);
}

function daysIn(month: string): number {
  return (toTime(`${shiftMonth(month, 1)}-01`) - toTime(`${month}-01`)) / DAY_MS;
}

const daysBetween = (one: ExpenseRecord, other: ExpenseRecord): number =>
  Math.abs(toTime(one.date) - toTime(other.date)) / DAY_MS;
const isAlike = (one: ExpenseRecord, other: ExpenseRecord): boolean =>
  plain(one.merchant) === plain(other.merchant) &&
  one.category === other.category &&
  one.date === other.date &&
  one.note === other.note;
const matchKey = ({ currency, amountCents, date }: Pick<ExpenseRecord, "currency" | "amountCents" | "date">): string =>
  `${currency}:${amountCents}:${date}`;

interface Candidate {
  readonly record: ExpenseRecord;
  readonly words: readonly string[];
}

type Candidates = ReadonlyMap<string, Map<string, Candidate>>;

interface Range {
  readonly from: string;
  readonly to: string;
}

export interface StoredExpense {
  readonly record: ExpenseRecord;
  readonly externalId?: string | undefined;
}

export interface ExpenseLedgerDeps {
  readonly context: GovernanceContext;
  readonly notify: (notification: NewNotification) => void;
}

/**
 * The payments of the owner, their goals, and the board that shows them. Every total is worked out here,
 * never by a model.
 *
 * - Totals stop at today. A payment with a later date is listed, but it only counts as scheduled.
 * - Only payments in the currency of the ledger count towards totals and goals. Others are listed apart
 *   and never converted.
 * - A payment without a category gets the one that somebody last chose for its merchant, then one from a
 *   list of known merchants, then `Otros`. Categories that differ only in case or accents are the same.
 * - Adding a payment with the merchant, day, and amount of a known one skips it, unless asked.
 * - An import never adds a statement row twice, nor one that was deleted. A row links to a payment logged
 *   by hand, which keeps its category and note, if the amount is the same within four days and they share a
 *   word of their names, or their category within one day, and no other fits as well. Any other pair with the
 *   same amount within four days waits in `similar`, because only the owner can tell.
 * - Crossing 80% or 100% of a goal of the present month leaves one notification.
 * - Secrets are scrubbed before a payment is stored, and it is refused if it is then too long.
 * - `tick` checks the goals once a day, because a payment with a later date may have come due.
 * - The board keeps the one before, so a change can be undone.
 */
export class ExpenseLedger {
  private lastTick = "";

  constructor(private readonly deps: ExpenseLedgerDeps) {}

  add(
    inputs: readonly ExpenseInput[],
    { source, allowDuplicates = false }: { readonly source: ExpenseSource; readonly allowDuplicates?: boolean }
  ): { readonly added: readonly ExpenseRecord[]; readonly skipped: readonly ExpenseRecord[] } {
    const requests = inputs.map((input) => parseInput(ExpenseInputSchema, input));
    return this.store.transaction(() => {
      const { currency } = this.settings();
      const added: ExpenseRecord[] = [];
      const skipped: ExpenseRecord[] = [];
      for (const request of requests) {
        const date = request.date ?? this.today();
        this.assertDate(date);
        const merchant = redactSecrets(request.merchant);
        const record: ExpenseRecord = {
          id: newId("expense"),
          date,
          amountCents: toCents(request.amount),
          currency: request.currency ?? currency,
          merchant,
          category: this.categoryFor(merchant, { wanted: request.category }),
          ...(request.note === undefined ? {} : { note: redactSecrets(request.note) }),
          source,
          createdAtIso: this.nowIso()
        };
        const twin = this.store
          .listExpenses({ from: date, to: date })
          .find(
            ({ record: known }) =>
              known.amountCents === record.amountCents &&
              known.currency === record.currency &&
              plain(known.merchant) === plain(merchant)
          );
        if (twin !== undefined && !allowDuplicates) {
          skipped.push(twin.record);
          continue;
        }
        this.store.insertExpense({ record: parseInput(ExpenseRecordSchema, record) });
        added.push(record);
      }
      if (added.length > 0) {
        this.audit(`Logged ${added.length} expense(s) from ${source}.`);
        this.alert();
      }
      return { added, skipped };
    });
  }

  get(id: string): ExpenseRecord {
    const stored = this.store.getExpense(id);
    if (stored === undefined) {
      throw new ControlPlaneError("not_found", `Unknown expense: ${id}`);
    }
    return stored.record;
  }

  update(id: string, input: PatchExpense): ExpenseRecord {
    const patch = parseInput(PatchExpenseSchema, input);
    return this.store.transaction(() => {
      const { note: currentNote, ...current } = this.get(id);
      const note = patch.note === undefined ? currentNote : (patch.note ?? undefined);
      const next: ExpenseRecord = {
        ...current,
        ...(patch.amount === undefined ? {} : { amountCents: toCents(patch.amount) }),
        ...(patch.merchant === undefined ? {} : { merchant: redactSecrets(patch.merchant) }),
        ...(patch.date === undefined ? {} : { date: patch.date }),
        ...(patch.category === undefined
          ? {}
          : {
              category: this.categoryFor(redactSecrets(patch.merchant ?? current.merchant), {
                wanted: patch.category
              })
            }),
        ...(note === undefined ? {} : { note: redactSecrets(note) })
      };
      this.assertDate(next.date);
      this.store.updateExpense(parseInput(ExpenseRecordSchema, next));
      this.audit(`Changed expense '${id}': ${Object.keys(patch).join(", ")}.`);
      this.alert();
      return next;
    });
  }

  delete(id: string): ExpenseRecord {
    return this.store.transaction(() => {
      const record = this.get(id);
      this.store.deleteExpense(id);
      this.audit(`Deleted expense '${id}'.`);
      return record;
    });
  }

  setGoals(input: ExpenseGoalsInput): ExpenseGoals {
    const { monthly, categories = {} } = parseInput(ExpenseGoalsInputSchema, input);
    return this.store.transaction(() => {
      const settings = this.settings();
      const { monthlyCents: currentMonthly, categoryCents } = settings.goals;
      const nextCategories = new Map(Object.entries(categoryCents));
      for (const [name, goal] of Object.entries(categories)) {
        const known = [...nextCategories.keys()].filter((key) => plain(key) === plain(name));
        for (const key of known) {
          nextCategories.delete(key);
        }
        if (goal !== null) {
          nextCategories.set(known[0] ?? this.canonicalCategory(name), toCents(goal));
        }
      }
      if (nextCategories.size > MAX_CATEGORIES) {
        throw new ControlPlaneError("conflict", `There can be at most ${MAX_CATEGORIES} category goals.`);
      }
      const monthlyCents =
        monthly === undefined ? currentMonthly : monthly === null ? undefined : toCents(monthly);
      const goals: ExpenseGoals = {
        ...(monthlyCents === undefined ? {} : { monthlyCents }),
        categoryCents: Object.fromEntries(nextCategories)
      };
      const changed = [
        ...(monthlyCents === currentMonthly ? [] : [""]),
        ...[...new Set([...Object.keys(categoryCents), ...nextCategories.keys()])]
          .filter((name) => categoryCents[name] !== nextCategories.get(name))
          .map(plain)
      ];
      const alerts = settings.alerts.filter(
        (key) => !changed.includes(key.split(":").slice(2).join(":"))
      );
      this.store.saveExpenseSettings({ ...settings, goals, alerts });
      this.audit("Changed the expense goals.");
      this.alert();
      return goals;
    });
  }

  tick(now?: Date): void {
    const today = this.today(now);
    if (today !== this.lastTick) {
      this.store.transaction(() => this.alert(today));
      this.lastTick = today;
    }
  }

  setBoard(input: ExpenseBoard): ExpenseBoard {
    const board = parseInput(ExpenseBoardSchema, input);
    return this.store.transaction(() => {
      const settings = this.settings();
      this.store.saveExpenseSettings({ ...settings, board, previousBoard: settings.board });
      this.audit(`Changed the expense board: ${board.widgets.map(({ kind }) => kind).join(", ")}.`);
      return board;
    });
  }

  restoreBoard(): ExpenseBoard {
    return this.store.transaction(() => {
      const settings = this.settings();
      const board = settings.previousBoard ?? DEFAULT_EXPENSE_BOARD;
      this.store.saveExpenseSettings({ ...settings, board, previousBoard: settings.board });
      this.audit("Restored the expense board.");
      return board;
    });
  }

  board(): ExpenseBoard {
    return this.settings().board;
  }

  goals(): ExpenseGoals {
    return this.settings().goals;
  }

  importStatement(input: string): ExpenseImportResult {
    const { text } = parseInput(ImportExpensesRequestSchema, { text: input });
    const { rows, ignored, unreadable: unread } = parseRevolutStatement(text);
    return this.store.transaction(() => {
      const { currency } = this.settings();
      const manual = this.manualPayments(rows);
      const added: ExpenseRecord[] = [];
      let known = 0;
      let matched = 0;
      let unreadable = unread;
      for (const row of rows) {
        if (this.store.hasExternalExpense(row.externalId)) {
          known += 1;
          continue;
        }
        const merchant = cutChars(redactSecrets(row.merchant), MAX_MERCHANT_CHARS);
        const category = this.categoryFor(merchant, { fallback: KIND_CATEGORIES[row.kind] });
        const { success, data: record } = ExpenseRecordSchema.safeParse({
          id: newId("expense"),
          date: row.date,
          amountCents: row.amountCents,
          currency: row.currency,
          merchant,
          category,
          source: "revolut",
          createdAtIso: this.nowIso()
        });
        if (!success) {
          unreadable += 1;
          continue;
        }
        const same = this.findSame({ ...row, category }, manual);
        if (same !== undefined) {
          manual.get(matchKey(same))?.delete(same.id);
          this.store.linkExpense(same.id, row.externalId);
          matched += 1;
          continue;
        }
        this.store.insertExpense({ record, externalId: row.externalId });
        added.push(record);
      }
      const similar = added.filter((record) => this.store.hasExpenseTwin(record, MATCH_DAYS)).length;
      const dates = rows.map(({ date }) => date).toSorted();
      const [from] = dates;
      const to = dates.at(-1);
      this.audit(
        `Imported a Revolut statement: ${added.length} added, ${known} known, ${matched} matched, ${ignored} ignored, ${unreadable} unreadable.`
      );
      this.alert();
      return {
        added: added.length,
        known,
        matched,
        ignored,
        unreadable,
        similar,
        addedCents: sum(added.filter((record) => record.currency === currency)),
        currency,
        ...(from === undefined ? {} : { from }),
        ...(to === undefined ? {} : { to })
      };
    });
  }

  settlePair({ ownId, importedId, isSame }: SettleExpensePairRequest): ExpenseRecord {
    return this.store.transaction(() => {
      const own = this.store.getExpense(ownId);
      const imported = this.store.getExpense(importedId);
      const externalId = imported?.externalId;
      const isPair =
        own !== undefined &&
        own.externalId === undefined &&
        imported?.record.source === "revolut" &&
        externalId !== undefined &&
        own.record.amountCents === imported.record.amountCents &&
        own.record.currency === imported.record.currency &&
        daysBetween(own.record, imported.record) <= MATCH_DAYS;
      if (!isPair) {
        throw new ControlPlaneError("conflict", "Those payments changed, or they are not alike.");
      }
      if (!isSame) {
        this.store.markDistinctExpenses(ownId, importedId);
        this.audit(`Kept expense '${ownId}' apart from its row of the statement.`);
        return own.record;
      }
      const notes = [...new Set([own.record.note, imported.record.note].filter((note) => note !== undefined))];
      const joined: ExpenseRecord = {
        ...own.record,
        category: own.record.category === OTHER ? imported.record.category : own.record.category,
        ...(notes.length === 0 ? {} : { note: notes.join(" · ") })
      };
      if ((joined.note?.length ?? 0) > MAX_EXPENSE_NOTE_CHARS) {
        throw new ControlPlaneError("conflict", "The notes of both do not fit in one. Shorten one first.");
      }
      this.store.mergeExpenses(joined, importedId, externalId);
      this.audit(`Joined expense '${ownId}' with its row of the statement.`);
      return joined;
    });
  }

  status(month: string = this.today().slice(0, 7), today = this.today()): ExpenseStatus {
    parseInput(ExpenseMonthSchema, month);
    const { currency, goals } = this.settings();
    const present = today.slice(0, 7);
    const days = daysIn(month);
    const day = month === present ? Number(today.slice(8)) : month < present ? days : 0;
    const all = this.list({ from: `${month}-01`, to: `${month}-${days}` });
    const own = all.filter((record) => record.currency === currency);
    const posted = own.filter(({ date }) => date <= today);
    const spentCents = sum(posted);
    const scheduledCents = sum(own) - spentCents;
    const before = shiftMonth(month, -1);
    const sameDay = String(Math.min(day === 0 ? 31 : day, daysIn(before))).padStart(2, "0");
    const others = new Map<string, number>();
    for (const record of all) {
      if (record.currency !== currency && record.date <= today) {
        others.set(record.currency, (others.get(record.currency) ?? 0) + record.amountCents);
      }
    }
    const goalCents = goals.monthlyCents;
    return {
      month,
      spentCents,
      ...(goalCents === undefined
        ? {}
        : { goalCents, expectedCents: Math.round((goalCents * day) / days) }),
      scheduledCents,
      projectedCents: Math.max(
        spentCents + scheduledCents,
        day === 0 ? 0 : Math.round((spentCents / day) * days)
      ),
      previousCents: this.total({ from: `${before}-01`, to: `${before}-${sameDay}` }),
      day,
      days,
      count: posted.length,
      others: [...others].map(([other, cents]) => ({ currency: other, cents }))
    };
  }

  split(
    { by, period, category, search, limit }: {
      readonly by: ExpenseGroup;
      readonly period: ExpensePeriod;
      readonly category?: string | undefined;
      readonly search?: string | undefined;
      readonly limit?: number | undefined;
    },
    month: string = this.today().slice(0, 7)
  ): {
    readonly points: readonly ExpensePoint[];
    readonly totalCents: number;
    readonly items: readonly ExpenseRecord[];
  } {
    const range = this.rangeOf(period, month);
    const wanted = category === undefined ? undefined : plain(category);
    const term = search === undefined ? undefined : plain(search);
    const { currency } = this.settings();
    const items = this.list(range).filter(
      (record) =>
        (wanted === undefined || plain(record.category) === wanted) &&
        (term === undefined || plain(`${record.merchant} ${record.note ?? ""}`).includes(term))
    );
    const today = this.today();
    const own = items.filter((record) => record.currency === currency && record.date <= today);
    return { points: this.group(own, by, range, limit), totalCents: sum(own), items };
  }

  view(month: string = this.today().slice(0, 7)): ExpenseView {
    const { currency, goals, board, previousBoard } = this.settings();
    const firstMonth = this.store.firstExpenseDate()?.slice(0, 7);
    return {
      currency,
      today: this.today(),
      status: this.status(month),
      goals,
      categories: [...this.categories()],
      board,
      canRestoreBoard: previousBoard !== undefined,
      similar: this.pairs(),
      data: Object.fromEntries(board.widgets.map((widget) => [widget.id, this.dataFor(widget, month)])),
      ...(firstMonth === undefined ? {} : { firstMonth })
    };
  }

  artifact(
    did: ExpenseArtifact["did"],
    {
      month,
      items = [],
      skipped = [],
      after,
      ...rest
    }: {
      readonly after?: string | undefined;
      readonly month?: string | undefined;
      readonly items?: readonly ExpenseRecord[];
      readonly skipped?: readonly ExpenseRecord[];
    } & Pick<ExpenseArtifact, "split" | "imported" | "goals" | "board"> = {}
  ): ExpenseArtifact {
    const start = after === undefined ? 0 : items.findIndex(({ id }) => id === after) + 1;
    if (after !== undefined && start === 0) {
      throw new ControlPlaneError("not_found", "That payment is not in this list. Read it again from the start.");
    }
    const listed = items.slice(start, start + MAX_LISTED_EXPENSES);
    const last = listed.at(-1);
    return {
      kind: "expenses",
      did,
      currency: this.settings().currency,
      status: this.status(month),
      items: listed,
      omitted: items.length - listed.length,
      ...(did !== "read" || last === undefined || start + listed.length >= items.length
        ? {}
        : { next: last.id }),
      ...(skipped.length === 0 ? {} : { skipped: skipped.slice(0, MAX_LISTED_EXPENSES) }),
      ...rest
    };
  }

  private dataFor(widget: ExpenseWidget, month: string): ExpenseWidgetData {
    switch (widget.kind) {
      case "goal":
        return { kind: "status" };
      case "note":
        return { kind: "text" };
      case "pace":
        return this.paceOf(month);
      case "budgets":
        return this.budgetsOf(month);
      case "breakdown": {
        const { points, totalCents } = this.split(widget, month);
        return { kind: "series", points: [...points], totalCents };
      }
      case "recent": {
        const { items } = this.split({ by: "day", period: "month", category: widget.category }, month);
        return { kind: "items", items: items.slice(0, widget.limit) };
      }
    }
  }

  private paceOf(month: string): ExpenseWidgetData {
    const { day, days, goalCents } = this.status(month);
    const { currency } = this.settings();
    const daily = new Map<string, number>();
    for (const record of this.list({ from: `${month}-01`, to: `${month}-${days}` })) {
      if (record.currency === currency) {
        daily.set(record.date, (daily.get(record.date) ?? 0) + record.amountCents);
      }
    }
    let cents = 0;
    const points = Array.from({ length: day }, (_, index) => {
      const key = `${month}-${String(index + 1).padStart(2, "0")}`;
      cents += daily.get(key) ?? 0;
      return {
        key,
        cents,
        ...(goalCents === undefined ? {} : { compareCents: Math.round((goalCents * (index + 1)) / days) })
      };
    });
    return { kind: "series", points, totalCents: cents };
  }

  private budgetsOf(month: string): ExpenseWidgetData {
    const { categoryCents } = this.settings().goals;
    const spent = this.spentByCategory(month);
    const budgets = Object.entries(categoryCents)
      .map(([key, compareCents]) => ({ key, cents: spent.get(plain(key)) ?? 0, compareCents }))
      .toSorted((a, b) => b.cents / b.compareCents - a.cents / a.compareCents);
    return {
      kind: "series",
      points: budgets,
      totalCents: budgets.reduce((total, { cents }) => total + cents, 0)
    };
  }

  private spentByCategory(month: string, today = this.today()): ReadonlyMap<string, number> {
    const { currency } = this.settings();
    const spent = new Map<string, number>();
    for (const record of this.list({ from: `${month}-01`, to: `${month}-${daysIn(month)}` })) {
      if (record.currency === currency && record.date <= today) {
        const category = plain(record.category);
        spent.set(category, (spent.get(category) ?? 0) + record.amountCents);
      }
    }
    return spent;
  }

  private group(
    records: readonly ExpenseRecord[],
    by: ExpenseGroup,
    { from, to }: Range,
    limit = MAX_POINTS
  ): readonly ExpensePoint[] {
    const totals = new Map<string, number>();
    const today = this.today();
    const end = to < today ? to : today;
    if (by === "month") {
      for (let month = from.slice(0, 7); month <= end.slice(0, 7); month = shiftMonth(month, 1)) {
        totals.set(month, 0);
      }
    }
    if (by === "day") {
      for (let day = from; day <= end; day = addDays(day, 1)) {
        totals.set(day, 0);
      }
    }
    if (by === "weekday") {
      for (let day = 1; day <= 7; day += 1) {
        totals.set(String(day), 0);
      }
    }
    const names = new Map<string, string>();
    const refunds = new Map<string, number>();
    for (const { date, merchant, category, amountCents } of records) {
      const key =
        by === "month"
          ? date.slice(0, 7)
          : by === "day"
            ? date
            : by === "weekday"
              ? String(((new Date(toTime(date)).getUTCDay() + 6) % 7) + 1)
              : plain(by === "category" ? category : merchant);
      if (by === "category" || by === "merchant") {
        names.set(key, names.get(key) ?? (by === "category" ? category : merchant));
      }
      totals.set(key, (totals.get(key) ?? 0) + amountCents);
      if (amountCents < 0) {
        refunds.set(key, (refunds.get(key) ?? 0) - amountCents);
      }
    }
    const toPoint = (key: string, cents: number, refundCents = 0): ExpensePoint => ({
      key,
      cents,
      ...(refundCents === 0 ? {} : { refundCents })
    });
    const points = [...totals].map(([key, cents]) =>
      toPoint(names.get(key) ?? key, cents, refunds.get(key))
    );
    if (by !== "category" && by !== "merchant") {
      return points.slice(by === "month" ? -limit : -MAX_POINTS);
    }
    const sorted = points.toSorted((a, b) => b.cents - a.cents || a.key.localeCompare(b.key));
    if (sorted.length <= limit) {
      return sorted;
    }
    const rest = sorted.slice(limit - 1);
    const add = (of: (point: ExpensePoint) => number): number =>
      rest.reduce((total, point) => total + of(point), 0);
    return [
      ...sorted.slice(0, limit - 1),
      toPoint("…", add(({ cents }) => cents), add(({ refundCents = 0 }) => refundCents))
    ];
  }

  private rangeOf(period: ExpensePeriod, month: string): Range {
    const present = this.today();
    const isPresent = month === present.slice(0, 7);
    const last = isPresent ? present : `${month}-${daysIn(month)}`;
    switch (period) {
      case "month":
        return { from: `${month}-01`, to: `${month}-${daysIn(month)}` };
      case "last_month": {
        const before = shiftMonth(month, -1);
        return { from: `${before}-01`, to: `${before}-${daysIn(before)}` };
      }
      case "week":
        return { from: addDays(last, -((new Date(toTime(last)).getUTCDay() + 6) % 7)), to: last };
      case "last_30_days":
        return { from: addDays(last, -29), to: last };
      case "year":
        return { from: `${shiftMonth(month, -11)}-01`, to: `${month}-${daysIn(month)}` };
    }
  }

  private pairs(): ExpensePair[] {
    const taken = new Set<string>();
    const pairs: ExpensePair[] = [];
    for (let offset = 0; pairs.length < MAX_LISTED_EXPENSES; offset += PAIR_BATCH) {
      const batch = this.store.listUnsettledExpenses(MATCH_DAYS, PAIR_BATCH, offset);
      for (const own of batch) {
        const imported = this.store
          .listImportedTwins(own, MATCH_DAYS, MAX_LISTED_EXPENSES)
          .find(({ id }) => !taken.has(id));
        if (imported !== undefined && pairs.length < MAX_LISTED_EXPENSES) {
          taken.add(imported.id);
          pairs.push({ own, imported });
        }
      }
      if (batch.length < PAIR_BATCH) {
        break;
      }
    }
    return pairs;
  }

  private manualPayments(rows: readonly StatementRow[]): Candidates {
    const candidates = new Map<string, Map<string, Candidate>>();
    const dates = rows.map(({ date }) => date).toSorted();
    const [from] = dates;
    const to = dates.at(-1);
    if (from === undefined || to === undefined) {
      return candidates;
    }
    const range = { from: addDays(from, -MATCH_DAYS), to: addDays(to, MATCH_DAYS) };
    for (const { record, externalId } of this.store.listExpenses(range)) {
      if (externalId === undefined) {
        const key = matchKey(record);
        const sameDay = candidates.get(key) ?? new Map<string, Candidate>();
        candidates.set(key, sameDay.set(record.id, { record, words: wordsOf(record.merchant) }));
      }
    }
    return candidates;
  }

  private findSame(
    row: StatementRow & Pick<ExpenseRecord, "category">,
    manual: Candidates
  ): ExpenseRecord | undefined {
    const words = new Set(wordsOf(row.merchant));
    const category = plain(row.category);
    for (let distance = 0; distance <= MATCH_DAYS; distance += 1) {
      const days = distance === 0 ? [row.date] : [addDays(row.date, -distance), addDays(row.date, distance)];
      const fitting = days
        .flatMap((date) => [...(manual.get(matchKey({ ...row, date }))?.values() ?? [])])
        .filter(
          ({ record, words: own }) =>
            own.some((word) => words.has(word)) ||
            (distance <= SAME_CATEGORY_DAYS &&
              row.category !== OTHER &&
              plain(record.category) === category)
        )
        .map(({ record }) => record);
      const [first] = fitting;
      if (first !== undefined) {
        return fitting.every((other) => isAlike(first, other)) ? first : undefined;
      }
    }
    return undefined;
  }

  private alert(today = this.today()): void {
    const settings = this.settings();
    const status = this.status(today.slice(0, 7), today);
    const { categoryCents, monthlyCents } = settings.goals;
    const spent = this.spentByCategory(status.month, today);
    const goals = [
      ...(monthlyCents === undefined
        ? []
        : [{ name: "", spentCents: status.spentCents, goalCents: monthlyCents }]),
      ...Object.entries(categoryCents).map(([name, goalCents]) => ({
        name,
        spentCents: spent.get(plain(name)) ?? 0,
        goalCents
      }))
    ];
    const alerts = new Set(settings.alerts.filter((key) => key.startsWith(status.month)));
    for (const { name, spentCents, goalCents } of goals) {
      const crossed = ALERTS.find(([share]) => spentCents >= goalCents * share);
      if (crossed === undefined) {
        continue;
      }
      const [, level] = crossed;
      const keyOf = (reached: string): string => `${status.month}:${reached}:${plain(name)}`;
      if (alerts.has(keyOf(level)) || alerts.has(keyOf("over"))) {
        continue;
      }
      alerts.add(keyOf(level));
      this.deps.notify({
        kind: "proactive",
        title: `Expenses: ${level}${name === "" ? "" : ` · ${name}`}`,
        body: `${(spentCents / 100).toFixed(2)} / ${(goalCents / 100).toFixed(2)} ${settings.currency}`
      });
    }
    if (alerts.size !== settings.alerts.length || settings.alerts.some((key) => !alerts.has(key))) {
      this.store.saveExpenseSettings({ ...settings, alerts: [...alerts] });
    }
  }

  private categoryFor(
    merchant: string,
    { wanted, fallback }: { readonly wanted?: string | undefined; readonly fallback?: string | undefined }
  ): string {
    const name = plain(merchant);
    if (wanted !== undefined) {
      const category = this.canonicalCategory(wanted);
      this.store.saveMerchantCategory(name, category);
      return category;
    }
    return (
      this.store.getMerchantCategory(name) ??
      fallback ??
      KNOWN_MERCHANTS.find(([pattern]) => pattern.test(name))?.[1] ??
      OTHER
    );
  }

  private canonicalCategory(name: string): string {
    const wanted = plain(name);
    return (
      this.categories().find((known) => plain(known) === wanted) ??
      parseInput(ExpenseRecordSchema.shape.category, redactSecrets(name.trim()))
    );
  }

  private categories(): readonly string[] {
    return [
      ...new Set([
        ...DEFAULT_EXPENSE_CATEGORIES,
        ...this.store.listExpenseCategories(),
        ...Object.keys(this.settings().goals.categoryCents)
      ])
    ];
  }

  private list(range: Range): readonly ExpenseRecord[] {
    return this.store.listExpenses(range).map(({ record }) => record);
  }

  private total(range: Range): number {
    const { currency } = this.settings();
    return sum(this.list(range).filter((record) => record.currency === currency));
  }

  private settings(): ExpenseSettings {
    return (
      this.store.getExpenseSettings() ?? {
        currency: DEFAULT_CURRENCY,
        goals: { categoryCents: {} },
        board: DEFAULT_EXPENSE_BOARD,
        alerts: []
      }
    );
  }

  private assertDate(date: string): void {
    if (date > addDays(this.today(), 366) || date < "2000-01-01") {
      throw new ControlPlaneError("invalid", "That date is too far away.");
    }
  }

  private today(now = this.deps.context.now()): string {
    return toDate(now.getTime() - now.getTimezoneOffset() * 60_000);
  }

  private get store(): GovernanceContext["store"] {
    return this.deps.context.store;
  }

  private nowIso(): string {
    return this.deps.context.now().toISOString();
  }

  private audit(summary: string): void {
    this.deps.context.audit("expense_change", controlPlaneCorrelation(), summary);
  }
}
