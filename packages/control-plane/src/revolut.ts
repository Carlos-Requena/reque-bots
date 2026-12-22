import { createHash } from "node:crypto";
import { ExpenseDateSchema } from "@requena-bots/shared";
import { ControlPlaneError } from "./errors.js";

/** A payment of a Revolut statement. `amountCents` is positive for money spent, with its fee. */
export interface StatementRow {
  readonly externalId: string;
  readonly date: string;
  readonly amountCents: number;
  readonly currency: string;
  readonly merchant: string;
  readonly kind: "card" | "transfer" | "cash" | "fee";
}

export interface Statement {
  readonly rows: readonly StatementRow[];
  readonly ignored: number;
  readonly unreadable: number;
}

const HEADINGS = {
  type: ["type", "tipo"],
  started: ["started date", "fecha de inicio"],
  completed: ["completed date", "fecha de finalizacion"],
  description: ["description", "descripcion"],
  amount: ["amount", "importe", "cantidad"],
  fee: ["fee", "comision"],
  currency: ["currency", "divisa", "moneda"],
  state: ["state", "estado"]
} as const;
type Heading = keyof typeof HEADINGS;
const REQUIRED: readonly Heading[] = ["type", "started", "description", "amount", "currency", "state"];
const HEADING_NAMES: readonly Heading[] = [...REQUIRED, "completed", "fee"];

const KINDS: readonly (readonly [RegExp, StatementRow["kind"] | "ignored"])[] = [
  [/top[-_ ]?up|recarga|exchange|cambio|conversion|reward|cashback|interest|interes|savings|ahorro|pocket|bolsillo/, "ignored"],
  [/atm|cajero|cash/, "cash"],
  [/fee|comision|charge/, "fee"],
  [/transfer|transferencia/, "transfer"],
  [/card|tarjeta|payment|pago|refund|reembolso/, "card"]
];
const MAX_ROW_CENTS = 1_000_000_000;
const OWN_POCKET_RE = /\b(?:pocket|vault|savings|bolsillo|hucha|ahorros?)\b/;
const DONE_RE = /^(?:completed|completad[oa]|complete)$/;

const plain = (text: string): string =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

/** Splits CSV text into records, with quoted cells, escaped quotes, and line breaks inside quotes. */
export function parseCsv(text: string): readonly (readonly string[])[] {
  const source = text.replace(/^\uFEFF/, "");
  const firstLine = source.slice(0, Math.max(0, source.search(/[\r\n]/)) || undefined);
  const separator = [",", ";", "\t"].toSorted(
    (a, b) => firstLine.split(b).length - firstLine.split(a).length
  )[0];
  const records: string[][] = [];
  let record: string[] = [];
  let cell = "";
  let isQuoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index] ?? "";
    if (isQuoted) {
      if (char !== '"') {
        cell += char;
      } else if (source[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else {
        isQuoted = false;
      }
    } else if (char === '"' && cell === "") {
      isQuoted = true;
    } else if (char === separator || char === "\n" || char === "\r") {
      record.push(cell);
      cell = "";
      if (char !== separator) {
        records.push(record);
        record = [];
      }
    } else {
      cell += char;
    }
  }
  records.push([...record, cell]);
  return records.filter((cells) => cells.some((value) => value.trim() !== ""));
}

/** Reads "-12.50", "1,234.50", "1.234,50" and "12,5" as cents, or undefined if it is no amount. */
export function readCents(text: string): number | undefined {
  const clean = text.replace(/[\s€$£]/g, "").replace("−", "-");
  const [, sign = "", whole = "", fraction = ""] =
    /^([-+]?)(\d+|\d{1,3}(?:[.,]\d{3})+)(?:[.,](\d{1,2}))?$/.exec(clean) ?? [];
  if (whole === "") {
    return undefined;
  }
  const cents = Number(whole.replace(/[.,]/g, "")) * 100 + Number(fraction.padEnd(2, "0"));
  return sign === "-" ? -cents : cents;
}

function readMoment(text: string): { readonly date: string; readonly time: string } | undefined {
  const time = /(?:^|[\sT,])(\d{1,2}:\d{2})/.exec(text)?.[1]?.padStart(5, "0") ?? "";
  const [, year, month, day] = /^(\d{4})-(\d{2})-(\d{2})/.exec(text.trim()) ?? [];
  if (year !== undefined) {
    return { date: `${year}-${month}-${day}`, time };
  }
  const [, first = "", second = "", last] = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(text.trim()) ?? [];
  return last === undefined
    ? undefined
    : { date: `${last}-${second.padStart(2, "0")}-${first.padStart(2, "0")}`, time };
}

function readColumns(header: readonly string[]): ReadonlyMap<Heading, number> | undefined {
  const names = header.map(plain);
  const columns = new Map(
    HEADING_NAMES.map((heading) => [
      heading,
      names.findIndex((name) => HEADINGS[heading].some((known) => known === name))
    ])
  );
  return REQUIRED.some((heading) => (columns.get(heading) ?? -1) < 0) ? undefined : columns;
}

/** Tells whether a text starts with the headings of a Revolut statement. */
export function isRevolutStatement(text: string): boolean {
  const [firstLine = ""] = text.split(/[\r\n]/, 1);
  return readColumns(parseCsv(firstLine)[0] ?? []) !== undefined;
}

/**
 * Reads the CSV statement of a personal Revolut account, in English or Spanish. Only completed payments
 * that leave the account, and their refunds, are kept. Top-ups, exchanges, moves to an own pocket, money
 * received, and payments that did not complete are counted as `ignored`. A payment with an impossible day
 * or amount is `unreadable`. The external id of a row holds what never changes between two statements, in
 * any language: its kind, minute, name, amount, and currency, and its place among equal rows.
 */
export function parseRevolutStatement(text: string): Statement {
  const [header = [], ...records] = parseCsv(text);
  const columns = readColumns(header);
  if (columns === undefined) {
    throw new ControlPlaneError(
      "invalid",
      "This is not a Revolut statement in CSV. In Revolut, open the account, choose Statement, and export it as Excel."
    );
  }
  const rows: StatementRow[] = [];
  const seen = new Map<string, number>();
  let ignored = 0;
  let unreadable = 0;
  for (const record of records) {
    const read = (heading: Heading): string => record[columns.get(heading) ?? -1]?.trim() ?? "";
    const type = plain(read("type"));
    const amount = readCents(read("amount"));
    const moment = readMoment(read("started")) ?? readMoment(read("completed"));
    const merchant = read("description").replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ").trim().slice(0, 120);
    const kind = KINDS.find(([pattern]) => pattern.test(type))?.[1] ?? "ignored";
    const currency = read("currency").toUpperCase();
    const isDone = DONE_RE.test(plain(read("state")));
    if (kind === "ignored" || !isDone || (kind === "transfer" && OWN_POCKET_RE.test(plain(merchant)))) {
      ignored += 1;
      continue;
    }
    const isRefund = amount !== undefined && amount > 0 && /refund|reembolso/.test(type);
    if (amount !== undefined && amount >= 0 && !isRefund) {
      ignored += 1;
      continue;
    }
    if (
      amount === undefined ||
      Math.abs(amount) > MAX_ROW_CENTS ||
      moment === undefined ||
      !ExpenseDateSchema.safeParse(moment.date).success ||
      merchant === "" ||
      !/^[A-Z]{3}$/.test(currency)
    ) {
      unreadable += 1;
      continue;
    }
    const { date, time } = moment;
    const key = [kind, date, time, plain(merchant), amount, currency].join("\n");
    const repeats = seen.get(key) ?? 0;
    seen.set(key, repeats + 1);
    const fee = read("fee") === "" ? 0 : readCents(read("fee"));
    if (fee === undefined || Math.abs(fee) > MAX_ROW_CENTS) {
      unreadable += 1;
      continue;
    }
    rows.push({
      externalId: createHash("sha256").update(`${key}\n${repeats}`).digest("hex"),
      date,
      amountCents: -amount + Math.abs(fee),
      currency,
      merchant,
      kind
    });
  }
  return { rows, ignored, unreadable };
}
