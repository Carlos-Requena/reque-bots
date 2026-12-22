import { isKnownApp, type AppItem, type AppResult } from "@requena-bots/shared";
import { own } from "./labels.js";

export interface Price {
  readonly amount: number;
  readonly unit: string;
  readonly label: string;
}

const PRICE_KEY = /(?:^|[._])(?:price|total|amount|cost|fare|total_?(?:price|amount)|precio|importe)$/i;
const CURRENCY_KEY = /(?:^|[._])(?:currency|currency_?code|moneda)$/i;
const MONEY = /^(€|\$|£|¥|EUR|USD|GBP|JPY)?\s?(-?\d[\d.,\s]*)\s?(€|\$|£|¥|EUR|USD|GBP|JPY)?$/i;
const CURRENCY = /^(?:[A-Z]{3}|[€$£¥])$/;
const SYMBOLS: Readonly<Record<string, string>> = { EUR: "€", USD: "$", GBP: "£", JPY: "¥" };

/**
 * Reads "1.234,50", "1,234.50" or "612" as a number. "1.234" may be a thousand or a bit more than one:
 * it is only read when `thousands` tells which mark groups the digits.
 */
export function readNumber(text: string, thousands?: "." | ","): number | undefined {
  const clean = text.replace(/\s/g, "");
  if (/^-?(?:0|[1-9]\d*)(?:[.,]\d+)?$/.test(clean)) {
    if (!/^-?[1-9]\d{0,2}[.,]\d{3}$/.test(clean)) return Number(clean.replace(",", "."));
    return thousands && clean.includes(thousands) ? Number(clean.replace(thousands, "")) : undefined;
  }
  const [, whole, fraction = "0"] = /^(-?[1-9]\d{0,2}(?:\.\d{3})+)(?:,(\d+))?$/.exec(clean) ??
    /^(-?[1-9]\d{0,2}(?:,\d{3})+)(?:\.(\d+))?$/.exec(clean) ?? [];
  return whole ? Number(whole.replace(/[.,]/g, "") + "." + fraction) : undefined;
}

/** Text of an app that goes inside a message of the owner: one short line that cannot close its quotes. */
export function quoted(text: string) {
  const line = text.replace(/[«»\p{Cc}\p{Cf}\s]+/gu, " ").trim();
  return "«" + (line.length > 90 ? line.slice(0, 90).trimEnd() + "…" : line) + "»";
}

/** An id of an app, only when it looks like one. */
export function idNote(id: string | undefined) {
  return id && /^[\w.:@/=+-]{1,200}$/.test(id) ? " (id " + id + ")" : "";
}

export function amountLabel(amount: number, unit = "") {
  const text = amount.toLocaleString("es", {
    minimumFractionDigits: unit && !Number.isInteger(amount) ? 2 : 0, maximumFractionDigits: 6, useGrouping: true
  });
  return unit ? text + " " + unit : text;
}

export function priceOf(item: AppItem): Price | undefined {
  const currency = item.fields.find(({ key }) => CURRENCY_KEY.test(key))?.value.toUpperCase() ?? "";
  for (const { key, value } of item.fields) {
    if (!PRICE_KEY.test(key)) continue;
    const [, before, digits, after] = MONEY.exec(value.trim()) ?? [];
    const written = (before ?? after ?? "").toUpperCase();
    const amount = digits === undefined ? undefined : readNumber(digits, !written ? undefined : /€|EUR/.test(written) ? "." : ",");
    if (amount === undefined) continue;
    const code = written || currency;
    const unit = own(SYMBOLS, code) ?? (CURRENCY.test(code) ? code : "");
    return { amount, unit, label: amountLabel(amount, unit) };
  }
  return undefined;
}

function place(item: AppItem, pattern: RegExp) {
  const value = item.fields.find((field) => pattern.test(field.key))?.value.trim();
  return value && /^[A-Z]{3}$/.test(value) ? value : undefined;
}

const DEPARTS = /(?:^|[._])(?:origin|from|departure)(?:[._](?:iata|code|airport|airport[._]code|iata_?code))?$/i;
const ARRIVES = /(?:^|[._])(?:destination|to|arrival)(?:[._](?:iata|code|airport|airport[._]code|iata_?code))?$/i;

export function tripOf(item: AppItem) {
  const from = place(item, DEPARTS);
  const to = place(item, ARRIVES);
  const day = (pattern: RegExp) => {
    const value = item.fields.find(({ key }) => pattern.test(key))?.value;
    return value && /^\d{4}-\d\d-\d\d(?:T|$)/.test(value) && !Number.isNaN(Date.parse(value)) ? value : undefined;
  };
  return from && to ? {
    from, to, out: item.date ?? day(/(?:depart(?:s|ure)?|outbound)[._]?(?:date|at|time)?$/i), back: day(/(?:return|inbound)[._]?(?:date|at|time)?$/i)
  } : undefined;
}

/** An event of one day. `start` and `end` are hours since midnight, and one that goes past the day ends at 24. */
export interface Block {
  readonly item: AppItem;
  readonly start: number;
  readonly end: number;
}

const ENDS = /^(?:end|end[._]?(?:date_?time|time|at)|finish)$/i;
const hours = (date: Date) => date.getHours() + date.getMinutes() / 60;

function blockOf(item: AppItem): (Block & { day: string }) | undefined {
  if (!item.date || item.date.length === 10) return undefined;
  const start = new Date(item.date);
  const ends = item.fields.find(({ key }) => ENDS.test(key.replace(/\.dateTime$/, "")))?.value;
  const end = new Date(ends ?? "");
  if (!(end > start)) return undefined;
  const day = start.toDateString();
  return { item, start: hours(start), end: end.toDateString() === day ? hours(end) : 24, day };
}

/** Pairs of events that share some time. */
export function clashes(blocks: readonly Block[]) {
  const pairs: [Block, Block][] = [];
  blocks.forEach((one, i) => blocks.slice(i + 1).forEach((other) => {
    if (one.start < other.end && other.start < one.end) pairs.push([one, other]);
  }));
  return pairs;
}

export interface Series {
  readonly name: string;
  readonly points: readonly { label: string; value: number }[];
}

function seriesOf(items: readonly AppItem[]): Series | undefined {
  if (items.length < 3) return undefined;
  const keys = items[0]?.fields.map(({ key }) => key) ?? [];
  const name = keys.find((key) => !/(?:^|[._])(?:id|row|index|year|número|numero)$/i.test(key) &&
    items.every((item) => readNumber(item.fields.find((field) => field.key === key)?.value ?? "") !== undefined));
  if (!name) return undefined;
  const dated = items.every((item) => item.date) ? items.toSorted((a, b) => (a.date ?? "").localeCompare(b.date ?? "")) : items;
  return {
    name, points: dated.map((item) => ({
      label: item.title, value: readNumber(item.fields.find((field) => field.key === name)?.value ?? "") ?? 0
    }))
  };
}

export type Shape =
  | { kind: "change" }
  | { kind: "day"; date: Date; blocks: readonly Block[] }
  | { kind: "ticket"; item: AppItem; trip: NonNullable<ReturnType<typeof tripOf>>; price: Price }
  | { kind: "compare"; options: readonly { item: AppItem; price: Price }[] }
  | { kind: "number"; item: AppItem; price: Price }
  | { kind: "series"; series: Series }
  | { kind: "list" };

/**
 * Picks how a result is drawn from what it holds. The daemon marks every call of an app it does not
 * know as a possible change, so those are never shown as one.
 */
export function shapeOf(result: AppResult, view: string | undefined): Shape {
  const { items } = result;
  const [first] = items;
  if (!first) return { kind: "list" };
  const known = isKnownApp(result.app);
  if (result.isChange && known) return { kind: "change" };
  if (view === "events" && items.length <= 8) {
    const blocks = items.flatMap((item) => blockOf(item) ?? []);
    if (blocks.length === items.length && new Set(blocks.map(({ day }) => day)).size === 1)
      return { kind: "day", date: new Date(first.date ?? ""), blocks: blocks.toSorted((a, b) => a.start - b.start) };
  }
  const prices = known && view !== "rows" ? [] : items.flatMap((item) => {
    const price = priceOf(item);
    return price ? [{ item, price }] : [];
  });
  const [only] = prices;
  if (prices.length === items.length && only) {
    const trip = tripOf(only.item);
    if (items.length === 1) return trip ? { kind: "ticket", ...only, trip } : { kind: "number", ...only };
    if (items.length <= 4 && prices.every(({ price }) => price.unit === only.price.unit)) return { kind: "compare", options: prices };
  }
  if (view === "rows" || !known) {
    const series = seriesOf(items);
    if (series) return { kind: "series", series };
  }
  return { kind: "list" };
}
