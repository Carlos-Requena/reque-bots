import type { PageBlock } from "@requena-bots/shared";

type Table = Pick<Extract<PageBlock, { kind: "table" }>, "columns" | "rows">;

const LONG = 28;
const NUMBER = /^[-+−]?\s?[€$£¥]?\s?\d[\d.,\s]*\s?(?:[€$£¥%]|[A-Z]{3})?$/;
const NAMES = {
  amount: /importe|total|precio|coste|cuant[ií]a|gasto|saldo|amount|price|cost/i,
  when: /fecha|date|^d[ií]a\b|\bhora\b|cu[aá]ndo|when|vence|plazo|recibid/i,
  level: /priorid|priority|urgen|nivel|severi|estado|status|situaci/i,
  who: /^(?:de|from|remitente|sender|persona|nombre|name|empresa|cliente|contacto|autor|responsable|qui[eé]n|tienda|comercio|proveedor)\b/i,
  title: /asunto|subject|t[ií]tulo|title|concepto|tarea|task|producto|tema|evento|art[ií]culo/i
} as const;
const RANK = /priorid|priority|urgen|severi/i;
const NEXT = /acci[oó]n|action|siguiente|next|hacer|recomend|paso/i;

/** `unit` is what the heading says in brackets, such as a time zone or a currency. It goes beside each value. */
export interface Column {
  readonly index: number;
  readonly name: string;
  readonly unit: string;
}

/** `isProse` means that some cells hold sentences, which never read well in a grid. */
export interface TableShape {
  readonly title: Column;
  readonly who?: Column | undefined;
  readonly when?: Column | undefined;
  readonly amount?: Column | undefined;
  readonly level?: Column | undefined;
  readonly next?: Column | undefined;
  readonly notes: readonly Column[];
  readonly facts: readonly Column[];
  readonly isProse: boolean;
  readonly isRanked: boolean;
}

export const cellOf = (row: readonly string[], column: Column | undefined) => column ? row[column.index]?.trim() ?? "" : "";

/** What each column of a table is for, from its heading and its values. Every column gets one place. */
export function shapeTable({ columns, rows }: Table): TableShape | undefined {
  if (columns.length < 3 || !rows.length) return undefined;
  const width = Math.max(columns.length, ...rows.map((row) => row.length));
  const left = new Map(Array.from({ length: width }, (_, index) => {
    const heading = columns[index] ?? "";
    const unit = /\(([^()]{1,12})\)\s*$/.exec(heading)?.[1] ?? "";
    return [index, { index, name: unit ? heading.replace(/\s*\([^()]*\)\s*$/, "") : heading, unit }];
  }));
  const values = (column: Column) => rows.map((row) => cellOf(row, column)).filter(Boolean);
  const longest = (column: Column) => Math.max(0, ...values(column).map((value) => value.length));
  function take(test: (column: Column) => boolean) {
    const column = [...left.values()].find(test);
    if (column) left.delete(column.index);
    return column;
  }
  const amount = take((column) => NAMES.amount.test(column.name) && values(column).length > 0 && values(column).every((value) => NUMBER.test(value)));
  const when = take((column) => NAMES.when.test(column.name) && longest(column) <= LONG);
  const level = take((column) => NAMES.level.test(column.name) && longest(column) <= 18);
  const named = take((column) => NAMES.who.test(column.name) && longest(column) <= 40);
  const found = take((column) => NAMES.title.test(column.name) && values(column).length > 0) ??
    (named ? undefined : take((column) => new Set(values(column)).size === rows.length) ?? take(() => true));
  const title = found ?? named;
  if (!title) return undefined;
  const next = take((column) => NEXT.test(column.name) && longest(column) > 0);
  const notes = [...left.values()].filter((column) => longest(column) > LONG);
  return {
    title, who: found ? named : undefined, when, amount, level, next, notes,
    facts: [...left.values()].filter((column) => !notes.includes(column)),
    isProse: notes.length > 0 || (!!next && longest(next) > LONG),
    isRanked: !!level && RANK.test(level.name) && new Set(values(level)).size < rows.length
  };
}

export type Tone = "high" | "mid" | "good" | "plain";

export function toneOf(value: string): Tone {
  if (/^(?:muy )?(?:alt|urgent|high|cr[ií]tic|vencid|fall|error|bloquead|rechazad)/i.test(value)) return "high";
  if (/^(?:medi|normal|pendient|en (?:curso|marcha|proceso)|abiert|open)/i.test(value)) return "mid";
  if (/^(?:baj|low|hech|pagad|complet|done|ok\b|list[oa]|activ|confirmad)/i.test(value)) return "good";
  return "plain";
}

/** Rows with the same level go together, in the order in which each level first appears. */
export function groupRows(rows: Table["rows"], shape: TableShape) {
  if (!shape.isRanked) return [{ level: "", rows }];
  const groups = new Map<string, string[][]>();
  for (const row of rows) {
    const level = cellOf(row, shape.level);
    const group = groups.get(level);
    if (group) group.push(row);
    else groups.set(level, [row]);
  }
  return [...groups].map(([level, items]) => ({ level, rows: items }));
}
