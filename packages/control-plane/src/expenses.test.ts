import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderRegistry } from "@requena-bots/providers";
import {
  DEFAULT_EXPENSE_BOARD,
  ExpenseArtifactSchema,
  type ChatStreamEvent,
  type ExpenseArtifact,
  type ProviderStreamChunk,
  type ProviderTurnRequest
} from "@requena-bots/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DurableControlPlane, withoutPrivateFiles } from "./index.js";
import { isRevolutStatement, parseCsv, parseRevolutStatement, readCents } from "./revolut.js";

const HEADER = "Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance";
const STATEMENT = [
  HEADER,
  "Top-Up,Current,2026-12-01 09:00:00,2026-12-01 09:00:01,Payment from Carlos,500.00,0.00,EUR,COMPLETED,500.00",
  "Card Payment,Current,2026-12-02 13:10:00,2026-12-03 08:00:00,Mercadona,-42.10,0.00,EUR,COMPLETED,457.90",
  'Card Payment,Current,2026-12-04 21:10:00,2026-12-05 08:00:00,"Bar ""El Pi"", Jaén",-18.50,0.00,EUR,COMPLETED,439.40',
  "Card Payment,Current,2026-12-05 10:00:00,2026-12-06 08:00:00,Uber,-9.00,0.00,EUR,COMPLETED,430.40",
  "Card Payment,Current,2026-12-05 10:00:00,2026-12-06 08:00:00,Uber,-9.00,0.00,EUR,COMPLETED,430.40",
  "Card Payment,Current,2026-12-06 10:00:00,,Zara,-30.00,0.00,EUR,REVERTED,",
  "Transfer,Current,2026-12-07 10:00:00,2026-12-07 10:00:01,To EUR Pocket,-50.00,0.00,EUR,COMPLETED,380.40",
  "Transfer,Current,2026-12-08 10:00:00,2026-12-08 10:00:01,To Ana,-20.00,0.50,EUR,COMPLETED,359.90",
  "Card Refund,Current,2026-12-09 10:00:00,2026-12-09 10:00:01,Zara,15.00,0.00,EUR,COMPLETED,374.90",
  "ATM,Current,2026-12-10 10:00:00,2026-12-10 10:00:01,Cash withdrawal,-40.00,0.00,EUR,COMPLETED,334.90",
  "Card Payment,Current,2026-12-11 10:00:00,2026-12-11 10:00:01,Shop NYC,-10.00,0.00,USD,COMPLETED,20.00"
].join("\n");

let directory = "";
let clock: Date;
let opened: DurableControlPlane[] = [];
let turns: ProviderTurnRequest[] = [];
let replies: string[] = [];

const ask = (action: object): string => `\`\`\`requena-action\n${JSON.stringify(action)}\n\`\`\``;

function open(): DurableControlPlane {
  const providers = new ProviderRegistry();
  for (const provider of ["codex", "claude", "antigravity"] as const) {
    providers.register({
      provider,
      async checkHealth() {
        return { provider, available: true, binaryOrSdk: "fake", detail: "fake" };
      },
      async *runTurn(request): AsyncGenerator<ProviderStreamChunk> {
        turns.push(request);
        yield { type: "text_delta", text: replies.shift() ?? "Hecho." };
        yield { type: "completed", estimatedInputTokens: 1, estimatedOutputTokens: 1 };
      }
    });
  }
  const controlPlane = new DurableControlPlane({
    databasePath: join(directory, "state.sqlite"),
    providers,
    now: () => clock
  });
  opened.push(controlPlane);
  return controlPlane;
}

async function collect(stream: AsyncIterable<ChatStreamEvent>): Promise<void> {
  for await (const _event of stream) {
    continue;
  }
}

function artifacts(controlPlane: DurableControlPlane, id: string): readonly ExpenseArtifact[] {
  return controlPlane
    .getSession(id)
    .messages.filter(({ role }) => role === "tool")
    .flatMap(({ content }) => {
      const body = content.slice(content.indexOf("\n\n"));
      return body.trim().startsWith("{") ? [ExpenseArtifactSchema.parse(JSON.parse(body))] : [];
    });
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "requena-expenses-"));
  clock = new Date("2026-12-22T11:00:00.000Z");
  opened = [];
  turns = [];
  replies = [];
});

afterEach(async () => {
  await Promise.allSettled(opened.map((controlPlane) => controlPlane.close()));
  rmSync(directory, { recursive: true });
});

describe("a Revolut statement", () => {
  it("keeps only money that was spent, with refunds and fees", () => {
    const { rows, ignored } = parseRevolutStatement(STATEMENT);
    expect(rows.map(({ date, merchant, amountCents, currency, kind }) => [date, merchant, amountCents, currency, kind])).toEqual([
      ["2026-12-02", "Mercadona", 4210, "EUR", "card"],
      ["2026-12-04", 'Bar "El Pi", Jaén', 1850, "EUR", "card"],
      ["2026-12-05", "Uber", 900, "EUR", "card"],
      ["2026-12-05", "Uber", 900, "EUR", "card"],
      ["2026-12-08", "To Ana", 2050, "EUR", "transfer"],
      ["2026-12-09", "Zara", -1500, "EUR", "card"],
      ["2026-12-10", "Cash withdrawal", 4000, "EUR", "cash"],
      ["2026-12-11", "Shop NYC", 1000, "USD", "card"]
    ]);
    expect(ignored).toBe(3);
    expect(new Set(rows.map(({ externalId }) => externalId)).size).toBe(rows.length);
  });

  it("reads the Spanish export with semicolons, commas, and a byte order mark", () => {
    const text =
      "﻿Tipo;Producto;Fecha de inicio;Fecha de finalización;Descripción;Importe;Comisión;Divisa;Estado;Saldo\r\n" +
      "Pago con tarjeta;Actual;02/12/2026 13:10;03/12/2026 08:00;Mercadona;-1.042,10;0,00;EUR;COMPLETADO;457,90\r\n" +
      "Recarga;Actual;02/12/2026 13:10;03/12/2026 08:00;Recarga;50,00;0,00;EUR;COMPLETADO;457,90\r\n";
    expect(isRevolutStatement(text)).toBe(true);
    expect(parseRevolutStatement(text)).toMatchObject({
      rows: [{ date: "2026-12-02", amountCents: 104210, merchant: "Mercadona" }],
      ignored: 1
    });
  });

  it("refuses any other file", () => {
    expect(isRevolutStatement("a,b\n1,2")).toBe(false);
    expect(() => parseRevolutStatement("a,b\n1,2")).toThrow("not a Revolut statement");
    expect(parseCsv('a,"b\nc"\n')).toEqual([["a", "b\nc"]]);
    expect(["12.5", "1,234.50", "1.234,50", "-3", "x", ""].map(readCents)).toEqual([1250, 123450, 123450, -300, undefined, undefined]);
  });
});

describe("the ledger", () => {
  it("imports a statement once, links what was logged by hand, and never brings back what was deleted", () => {
    const controlPlane = open();
    controlPlane.addExpense({ amount: 42.1, merchant: "La compra del Mercadona", category: "Casa", date: "2026-11-29", note: "Navidad" });
    expect(controlPlane.importExpenses({ text: STATEMENT })).toEqual({
      added: 7,
      known: 0,
      matched: 1,
      ignored: 3,
      unreadable: 0,
      similar: 0,
      addedCents: 8200,
      currency: "EUR",
      from: "2026-12-02",
      to: "2026-12-11"
    });
    expect(controlPlane.listExpenses({ month: "2026-11", search: "compra" })).toMatchObject([{ category: "Casa", note: "Navidad", date: "2026-11-29" }]);
    const [zara] = controlPlane.listExpenses({ search: "zara" });
    controlPlane.deleteExpense(zara?.id ?? "");
    expect(controlPlane.importExpenses({ text: STATEMENT })).toMatchObject({ added: 0, known: 8, matched: 0 });
    expect(controlPlane.getExpenses()).toMatchObject({
      status: { spentCents: 9700, count: 5, others: [{ currency: "USD", cents: 1000 }] },
      firstMonth: "2026-11"
    });
  });

  it("knows a row again when its balance, its language, or its seconds change, and keeps equal rows apart", () => {
    const controlPlane = open();
    controlPlane.importExpenses({ text: STATEMENT });
    const [zara] = controlPlane.listExpenses({ search: "zara" });
    controlPlane.deleteExpense(zara?.id ?? "");
    const later = STATEMENT.replaceAll(/COMPLETED,.*$/gm, "COMPLETED,1.00").replaceAll("Card Payment", "Pago con tarjeta").replaceAll(/(2026-12-\d\d) (\d\d)/g, "$1T$2");
    expect(controlPlane.importExpenses({ text: later })).toMatchObject({ added: 0, known: 8 });
    expect(controlPlane.listExpenses({ search: "uber" })).toHaveLength(2);
  });

  it("only joins what surely is the same payment, and keeps asking about the rest until the owner says", () => {
    const controlPlane = open();
    const mine = (merchant: string, amount: number, extra: object = {}) =>
      controlPlane.addExpense({ merchant, amount, date: "2026-12-04", ...extra });
    mine("cenar", 18.5, { category: "Restaurantes" });
    const gift = mine("Regalo de Leo", 9, { note: "cumple" });
    const lunch = [mine("Mercadona", 42.1, { note: "una" }), mine("Mercadona", 42.1, { note: "otra", allowDuplicates: true })];
    expect(controlPlane.importExpenses({ text: STATEMENT })).toMatchObject({ added: 7, matched: 1, similar: 3 });
    const pairs = () => controlPlane.getExpenses("2026-01").similar;
    expect(pairs().map(({ own, imported }) => [own.merchant, imported.merchant])).toEqual([["Mercadona", "Mercadona"], ["Regalo de Leo", "Uber"]]);
    const zara = controlPlane.listExpenses({ search: "zara" })[0]?.id ?? "";
    expect(() => controlPlane.settleExpensePair({ ownId: gift.id, importedId: zara, isSame: true })).toThrow("not alike");
    const [, uber] = pairs();
    controlPlane.updateExpense(uber?.imported.id ?? "", { note: "taxi", category: "Transporte" });
    const settled = { ownId: gift.id, importedId: uber?.imported.id ?? "", isSame: true };
    expect(controlPlane.settleExpensePair(settled)).toMatchObject({ merchant: "Regalo de Leo", note: "cumple · taxi", category: "Transporte" });
    expect(() => controlPlane.settleExpensePair(settled)).toThrow("not alike");
    for (let left = pairs()[0]; left !== undefined; left = pairs()[0]) {
      controlPlane.settleExpensePair({ ownId: left.own.id, importedId: left.imported.id, isSame: false });
    }
    expect(lunch.map(({ id }) => controlPlane.listExpenses({}).some((item) => item.id === id))).toEqual([true, true]);
    expect(controlPlane.importExpenses({ text: STATEMENT })).toMatchObject({ added: 0, known: 8, similar: 0 });
  });

  it("keeps both notes whole when it joins, or joins nothing if they do not fit", () => {
    const controlPlane = open();
    const own = controlPlane.addExpense({ merchant: "Regalo", amount: 42.1, date: "2026-12-02", note: "a".repeat(300) });
    controlPlane.importExpenses({ text: STATEMENT });
    const imported = controlPlane.getExpenses().similar[0]?.imported.id ?? "";
    controlPlane.updateExpense(imported, { note: "b".repeat(700) });
    const settle = () => controlPlane.settleExpensePair({ ownId: own.id, importedId: imported, isSame: true });
    expect(settle).toThrow("do not fit");
    expect(controlPlane.listExpenses({ search: "mercadona" })).toHaveLength(1);
    controlPlane.updateExpense(imported, { note: "b".repeat(300) });
    expect(settle().note).toBe(`${"a".repeat(300)} · ${"b".repeat(300)}`);
  });

  it("refuses a text that is too long once its secrets are scrubbed, and keeps the month readable", () => {
    const controlPlane = open();
    const secret = "token=abcdefgh ";
    const { id } = controlPlane.addExpense({ merchant: "Glovo", amount: 5, note: "bien" });
    expect(() => controlPlane.updateExpense(id, { note: secret + "a".repeat(700 - secret.length) })).toThrow();
    expect(() => controlPlane.addExpense({ amount: 1, merchant: secret + "a".repeat(120 - secret.length) })).toThrow();
    expect(controlPlane.listExpenses({})).toMatchObject([{ note: "bien" }]);
    const long = STATEMENT.replace("Shop NYC", secret + "a".repeat(120 - secret.length));
    expect(controlPlane.importExpenses({ text: long })).toMatchObject({ added: 8 });
    expect(controlPlane.getExpenses().status.count).toBe(8);
  });

  it("never lets a bad category or one bad row spoil a statement", () => {
    const controlPlane = open();
    controlPlane.addExpense({ merchant: "Mercadona", amount: 3 });
    const category = "token=abcdefgh ".padEnd(40, "a");
    expect(() => controlPlane.addExpense({ merchant: "Mercadona", amount: 3, category })).toThrow();
    expect(() => controlPlane.setExpenseGoals({ categories: { [category]: 5 } })).toThrow();
    const bad = "Card Payment,Current,2026-12-11 10:00:00,2026-12-11 10:00:01,Fee,-1.00,99999999999999999999.00,EUR,COMPLETED,1.00";
    expect(controlPlane.importExpenses({ text: `${STATEMENT}\n${bad}` })).toMatchObject({ added: 8, unreadable: 1 });
    expect(controlPlane.listExpenses({ search: "mercadona" }).map((item) => item.category)).toEqual(["Supermercado", "Supermercado"]);
  });

  it("skips a row whose fee it cannot read, and takes it once it is right without repeating its twin", () => {
    const controlPlane = open();
    const row = (fee: string) => `ATM,Current,2026-12-11 10:00:00,2026-12-11 10:00:01,Cajero,-20.00,${fee},EUR,COMPLETED,1.00`;
    const read = (...fees: string[]) => controlPlane.importExpenses({ text: [HEADER, ...fees.map(row)].join("\n") });
    expect(read("2.5O", "2.50")).toMatchObject({ added: 1, unreadable: 1 });
    expect(read("", "2.50")).toMatchObject({ added: 1, known: 1, unreadable: 0 });
    expect(controlPlane.listExpenses({}).map((item) => item.amountCents).toSorted()).toEqual([2000, 2250]);
  });

  it("finds a doubt behind thousands of payments that compete for one row in little time", () => {
    const controlPlane = open();
    controlPlane.addExpense({ merchant: "Regalo", amount: 9, date: "2026-12-05" });
    controlPlane.addExpense({ merchant: "Otro", amount: 40, date: "2026-12-12" });
    const database = new DatabaseSync(join(directory, "state.sqlite"));
    database.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 4000)
      INSERT INTO expenses (id, spent_on, amount_cents, currency, merchant, category, source, created_at_iso)
      SELECT 'e' || i, spent_on, amount_cents, currency, merchant, category, source, created_at_iso FROM expenses, n WHERE merchant = 'Otro'`);
    database.close();
    controlPlane.importExpenses({ text: STATEMENT });
    const startedAt = performance.now();
    expect(controlPlane.getExpenses().similar.map(({ own }) => own.merchant)).toEqual(["Otro", "Regalo"]);
    expect(performance.now() - startedAt).toBeLessThan(3000);
  });

  it("shows a doubt that waits behind many others about one same payment", () => {
    const controlPlane = open();
    controlPlane.addExpense({ merchant: "Regalo", amount: 9, date: "2026-12-05" });
    for (let index = 0; index < 30; index += 1) {
      controlPlane.addExpense({ merchant: "Otro", amount: 40, date: "2026-12-12", allowDuplicates: true });
    }
    controlPlane.importExpenses({ text: STATEMENT });
    expect(controlPlane.getExpenses().similar.map(({ own }) => own.merchant)).toEqual(["Otro", "Regalo"]);
  });

  it("asks which one it is when two fit on different days, and never forgets an old pair", () => {
    const controlPlane = open();
    for (const date of ["2026-12-01", "2026-12-03"]) {
      controlPlane.addExpense({ merchant: "Mercadona", amount: 42.1, date });
    }
    expect(controlPlane.importExpenses({ text: STATEMENT })).toMatchObject({ matched: 0, similar: 1 });
    const database = new DatabaseSync(join(directory, "state.sqlite"));
    database.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 900)
      INSERT INTO expenses (id, spent_on, amount_cents, currency, merchant, category, source, created_at_iso)
      SELECT 'n' || i, '2026-12-20', 777000 + i, 'EUR', 'Otro', 'Otros', 'manual', created_at_iso FROM expenses, n GROUP BY i`);
    database.close();
    expect(controlPlane.getExpenses().similar).toMatchObject([{ own: { date: "2026-12-03" }, imported: { merchant: "Mercadona" } }]);
    const again = STATEMENT.split("\n")[2]?.replace("13:10:00", "18:30:00") ?? "";
    expect(controlPlane.importExpenses({ text: `${HEADER}\n${again}` })).toMatchObject({ added: 1, similar: 1 });
    expect(controlPlane.getExpenses().similar).toHaveLength(2);
  });

  it("does not ask about payments of the same amount that are far apart", () => {
    const controlPlane = open();
    const { id } = controlPlane.addExpense({ merchant: "Regalo", amount: 9, date: "2026-12-10" });
    expect(controlPlane.importExpenses({ text: STATEMENT })).toMatchObject({ matched: 0, similar: 0 });
    const uber = controlPlane.listExpenses({ search: "uber" })[0]?.id ?? "";
    expect(() => controlPlane.settleExpensePair({ ownId: id, importedId: uber, isSame: true })).toThrow("not alike");
  });

  it("reports rows with an impossible day or amount instead of storing them", () => {
    const controlPlane = open();
    const row = (day: string, amount: string) => `Card Payment,Current,${day} 10:00:00,${day} 10:00:01,X,${amount},0.00,EUR,COMPLETED,1.00`;
    const text = [HEADER, row("2026-02-30", "-10.00"), row("2026-02-03", "abc"), row("2026-02-04", "-99999999999.00"), row("2026-02-05", "-1.00")].join("\n");
    expect(controlPlane.importExpenses({ text })).toMatchObject({ added: 1, unreadable: 3, ignored: 0 });
    expect(() => controlPlane.addExpense({ amount: 1, merchant: "x", date: "2026-02-30" })).toThrow();
  });

  it("imports thousands of payments of one day in little time, also next to thousands by hand", () => {
    const controlPlane = open();
    controlPlane.addExpense({ amount: 1, merchant: "Mi pago", date: "2026-12-05" });
    const database = new DatabaseSync(join(directory, "state.sqlite"));
    database.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 4000)
      INSERT INTO expenses (id, spent_on, amount_cents, currency, merchant, category, source, created_at_iso)
      SELECT 'e' || i, spent_on, amount_cents, currency, merchant, category, source, created_at_iso FROM expenses, n`);
    database.close();
    const rows = Array.from({ length: 4000 }, (_, index) =>
      `Card Payment,Current,2026-12-05 10:00:00,2026-12-05 10:00:01,Shop ${index},-${index < 2000 ? "1.00" : (index + 100) / 100},0.00,EUR,COMPLETED,1.00`);
    const startedAt = performance.now();
    expect(controlPlane.importExpenses({ text: [HEADER, ...rows].join("\n") })).toMatchObject({ added: 4000, similar: 2000 });
    controlPlane.getExpenses();
    expect(performance.now() - startedAt).toBeLessThan(4000);
  });

  it("counts a later payment as scheduled until its day comes", () => {
    const controlPlane = open();
    controlPlane.setExpenseGoals({ monthly: 100 });
    controlPlane.addExpense({ amount: 150, merchant: "Seguro", date: "2026-12-30" });
    controlPlane.addExpense({ amount: -10, merchant: "Zara" });
    const { status, data } = controlPlane.getExpenses();
    expect(status).toMatchObject({ spentCents: -1000, scheduledCents: 15000, projectedCents: 14000, count: 1 });
    expect(data["categories"]).toMatchObject({ totalCents: -1000 });
    expect(controlPlane.listExpenses({})).toHaveLength(2);
    controlPlane.addExpense({ amount: 5, currency: "USD", merchant: "Later", date: "2026-12-30" });
    controlPlane.addExpense({ amount: 7, merchant: "Enero", date: "2027-01-01" });
    expect(controlPlane.getExpenses().status.others).toEqual([]);
    expect(controlPlane.getExpenses("2027-01")).toMatchObject({ status: { spentCents: 0, day: 0 }, data: { pace: { points: [], totalCents: 0 } } });
    controlPlane.tickRoutines();
    expect(controlPlane.listNotifications()).toEqual([]);
    controlPlane.tickRoutines(new Date("2026-12-30T11:00:00.000Z"));
    controlPlane.tickRoutines(new Date("2026-12-30T11:01:00.000Z"));
    expect(controlPlane.listNotifications()).toMatchObject([{ title: "Expenses: over" }]);
  });

  it("keeps working when a stored board no longer fits", async () => {
    const first = open();
    first.setExpenseGoals({ monthly: 500 });
    await first.close();
    const database = new DatabaseSync(join(directory, "state.sqlite"));
    const old = { title: "Viejo", accent: "bot", widgets: [{ id: "a", kind: "obsolete", size: "full" }] };
    database.prepare("UPDATE expense_settings SET settings_json = json_set(settings_json, '$.previousBoard', json(?), '$.board', json(?))").run(JSON.stringify(old), JSON.stringify(old));
    database.close();
    const controlPlane = open();
    controlPlane.addExpense({ amount: 1, merchant: "x" });
    expect(controlPlane.getExpenses()).toMatchObject({ board: DEFAULT_EXPENSE_BOARD, canRestoreBoard: false, goals: { monthlyCents: 50000 } });
  });

  it("learns the category of a merchant, also for its transfers, and joins names that differ in accents", () => {
    const controlPlane = open();
    const categoryOf = (merchant: string, date: string) => controlPlane.addExpense({ amount: 5, merchant, date }).category;
    expect(categoryOf("MERCADONA Jaén", "2026-12-01")).toBe("Supermercado");
    expect(categoryOf("Tienda rara", "2026-12-01")).toBe("Otros");
    expect(["Librería Metrópolis", "Barbería Paco", "Huber S.L.", "Metro Madrid", "Uber Eats"].map((name) => categoryOf(name, "2026-12-01"))).toEqual([
      "Otros", "Otros", "Otros", "Transporte", "Restaurantes"
    ]);
    controlPlane.importExpenses({ text: STATEMENT });
    const [ana] = controlPlane.listExpenses({ search: "ana" });
    expect(ana?.category).toBe("Transferencias");
    controlPlane.updateExpense(ana?.id ?? "", { category: "  casa" });
    expect(categoryOf("to ana", "2026-12-12")).toBe("Casa");
  });

  it("skips a payment that is already there unless it is another one", () => {
    const controlPlane = open();
    controlPlane.addExpense({ amount: 3, merchant: "Café" });
    expect(() => controlPlane.addExpense({ amount: 3, merchant: "cafe" })).toThrow("already there");
    controlPlane.addExpense({ amount: 3, merchant: "cafe", allowDuplicates: true });
    expect(controlPlane.getExpenses().status).toMatchObject({ spentCents: 600, count: 2 });
    expect(() => controlPlane.addExpense({ amount: 0.001, merchant: "x" })).toThrow("two decimals");
    expect(() => controlPlane.addExpense({ amount: 1.005, merchant: "x" })).toThrow("two decimals");
    expect(() => controlPlane.addExpense({ amount: 0.000000001, merchant: "x" })).toThrow("cannot be zero");
    expect(() => controlPlane.setExpenseGoals({ monthly: 0.000000001 })).toThrow();
    expect(() => controlPlane.setExpenseGoals({ monthly: 1.005 })).toThrow("two decimals");
    expect(controlPlane.addExpense({ amount: 1.1 + 2.2, merchant: "y" }).amountCents).toBe(330);
    controlPlane.deleteExpense(controlPlane.listExpenses({ search: "y" })[0]?.id ?? "");
    expect(() => controlPlane.addExpense({ amount: 1, merchant: "x", date: "2036-01-01" })).toThrow("too far");
  });

  it("compares the month with its goal, its pace, and the same days of the month before", () => {
    const controlPlane = open();
    controlPlane.setExpenseGoals({ monthly: 620, categories: { restaurantes: 100 } });
    controlPlane.addExpense({ amount: 100, merchant: "x", date: "2026-11-20" });
    controlPlane.addExpense({ amount: 50, merchant: "x", date: "2026-11-25" });
    controlPlane.addExpense({ amount: 220, merchant: "x", date: "2026-12-10" });
    const { status, goals } = controlPlane.getExpenses();
    expect(status).toMatchObject({
      spentCents: 22000,
      goalCents: 62000,
      expectedCents: 44000,
      projectedCents: 31000,
      previousCents: 10000,
      day: 22,
      days: 31
    });
    expect(goals).toEqual({ monthlyCents: 62000, categoryCents: { Restaurantes: 10000 } });
    expect(controlPlane.getExpenses("2026-11").status).toMatchObject({ spentCents: 15000, projectedCents: 15000, day: 30 });
    controlPlane.setExpenseGoals({ monthly: null, categories: { Restaurantes: null } });
    expect(controlPlane.getExpenses().goals).toEqual({ categoryCents: {} });
  });

  it("tells the owner once near a goal and once over it", () => {
    const controlPlane = open();
    const titles = () => controlPlane.listNotifications().map(({ title }) => title);
    controlPlane.setExpenseGoals({ monthly: 1000, categories: { Ocio: 100 } });
    controlPlane.addExpense({ amount: 79, merchant: "Cine", category: "Ocio" });
    expect(titles()).toEqual([]);
    controlPlane.addExpense({ amount: 5, merchant: "Cine 2", category: "Ocio" });
    controlPlane.addExpense({ amount: 6, merchant: "Cine 3", category: "Ocio" });
    expect(titles()).toEqual(["Expenses: near · Ocio"]);
    controlPlane.addExpense({ amount: 60, merchant: "Cine 4", category: "Ocio" });
    controlPlane.addExpense({ amount: 60, merchant: "Cine 5", category: "Ocio" });
    expect(titles()).toEqual(["Expenses: over · Ocio", "Expenses: near · Ocio"]);
    expect(controlPlane.listNotifications()[0]?.body).toBe("150.00 / 100.00 EUR");
    controlPlane.setExpenseGoals({ monthly: 200 });
    expect(titles()).toHaveLength(3);
    clock = new Date("2027-01-02T11:00:00.000Z");
    controlPlane.addExpense({ amount: 90, merchant: "Cine", category: "Ocio" });
    expect(titles()[0]).toBe("Expenses: near · Ocio");
    expect(titles()).toHaveLength(4);
  });

  it("keeps one goal for each category, whatever its case, and repeats a notice only if its goal changes", () => {
    const controlPlane = open();
    controlPlane.setExpenseGoals({ categories: { "Café: Sur": 10, "cafe: sur": 20 } });
    controlPlane.setExpenseGoals({ monthly: 1000, categories: { "CAFÉ: SUR": 30 } });
    expect(controlPlane.getExpenses().goals).toEqual({ monthlyCents: 100000, categoryCents: { "Café: Sur": 3000 } });
    controlPlane.addExpense({ amount: 28, merchant: "x", category: "café: sur" });
    expect(controlPlane.listNotifications()).toHaveLength(1);
    controlPlane.setExpenseGoals({ monthly: 900, categories: { "Café: Sur": 30, Ocio: null } });
    expect(controlPlane.listNotifications()).toHaveLength(1);
    controlPlane.setExpenseGoals({ categories: { "Café: Sur": 31 } });
    expect(controlPlane.listNotifications()).toHaveLength(2);
    expect(() => controlPlane.setExpenseGoals(JSON.parse('{"categories":{"__proto__":5}}') as object)).toThrow("cannot be used");
  });

  it("counts a goal whose category falls in the rest of the chart", () => {
    const controlPlane = open();
    for (let index = 0; index < 34; index += 1) {
      controlPlane.addExpense({ amount: 100 - index, merchant: `m${index}`, category: `c${index}` });
    }
    controlPlane.setExpenseGoals({ categories: { c33: 200 } });
    expect(controlPlane.getExpenses().data["budgets"]).toMatchObject({ points: [{ key: "c33", cents: 6700 }] });
  });

  it("works out every widget of the board", () => {
    const controlPlane = open();
    controlPlane.importExpenses({ text: STATEMENT });
    controlPlane.setExpenseGoals({ monthly: 310, categories: { Transporte: 30, Restaurantes: 20 } });
    const { data } = controlPlane.getExpenses();
    expect(Object.keys(data)).toEqual(DEFAULT_EXPENSE_BOARD.widgets.map(({ id }) => id));
    expect(data["goal"]).toEqual({ kind: "status" });
    const pace = data["pace"];
    expect(pace?.kind === "series" && [pace.points.length, pace.points.at(-1)]).toEqual([
      22,
      { key: "2026-12-22", cents: 12410, compareCents: 22000 }
    ]);
    expect(data["categories"]).toMatchObject({
      totalCents: 12410,
      points: [
        { key: "Supermercado", cents: 4210 },
        { key: "Efectivo", cents: 4000 },
        { key: "Transferencias", cents: 2050 },
        { key: "Restaurantes", cents: 1850 },
        { key: "Transporte", cents: 1800 },
        { key: "Compras", cents: -1500, refundCents: 1500 }
      ]
    });
    expect(data["budgets"]).toMatchObject({ points: [{ key: "Restaurantes", compareCents: 2000 }, { key: "Transporte" }] });
    expect(data["months"]).toMatchObject({ points: { length: 6, 5: { key: "2026-12", cents: 12410 } } });
    expect(data["merchants"]).toMatchObject({ points: { length: 6 } });
    expect(data["recent"]).toMatchObject({ items: { length: 8, 0: { merchant: "Shop NYC" } } });
    controlPlane.addExpense({ amount: 1, merchant: "Kiosko" });
    const merchants = controlPlane.getExpenses().data["merchants"];
    expect(merchants).toMatchObject({ totalCents: 12510, points: { length: 6, 5: { key: "…", cents: -1400 } } });
  });
});

describe("the expense actions of a bot", () => {
  it("logs, corrects, reads, sets goals, and changes the board at once, and undoes the board", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    const say = (action: object) => {
      replies = [ask(action), "Hecho."];
      return collect(controlPlane.sendMessage(id, { content: "Hola", acceptToolEvents: true }));
    };
    await say({ kind: "expense_add", items: [{ amount: 12.5, merchant: "Glovo" }, { amount: 30, merchant: "Repsol", date: "2026-12-20" }] });
    expect(turns[0]?.prompt).toContain('"kind":"expense_add"');
    const [added] = artifacts(controlPlane, id);
    expect(added).toMatchObject({ did: "added", items: [{ category: "Restaurantes", source: "chat", date: "2026-12-22" }, { category: "Transporte" }], status: { spentCents: 4250 } });
    await say({ kind: "expense_change", expenseId: added?.items[0]?.id, patch: { category: "Ocio", amount: 13 } });
    await say({ kind: "expense_goals", goals: { monthly: 500 } });
    await say({ kind: "expense_query", search: "glo" });
    expect(artifacts(controlPlane, id).at(-1)).toMatchObject({
      did: "read",
      items: [{ category: "Ocio", amountCents: 1300 }],
      split: { by: "category", totalCents: 1300 },
      goals: { monthlyCents: 50000 },
      board: DEFAULT_EXPENSE_BOARD
    });
    await say({ kind: "expense_board", board: { accent: "green", widgets: [{ id: "a", kind: "breakdown", by: "weekday", draw: "columns" }] } });
    expect(controlPlane.getExpenses()).toMatchObject({ board: { accent: "green", title: "Gastos" }, canRestoreBoard: true, data: { a: { points: { length: 7 } } } });
    await say({ kind: "expense_board", isRestored: true });
    expect(controlPlane.getExpenses().board).toEqual(DEFAULT_EXPENSE_BOARD);
    expect(controlPlane.listApprovals()).toEqual([]);
  });

  it("gives every payment part by part, also if one is added in between", async () => {
    const controlPlane = open();
    for (let index = 1; index <= 27; index += 1) {
      controlPlane.addExpense({ amount: index, merchant: `m${index}` });
    }
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    const read = async (after?: string) => {
      replies = [ask({ kind: "expense_query", ...(after === undefined ? {} : { after }) }), "Hecho."];
      await collect(controlPlane.sendMessage(id, { content: "Expórtalo", acceptToolEvents: true }));
      return artifacts(controlPlane, id).at(-1);
    };
    const one = await read();
    controlPlane.addExpense({ amount: 99, merchant: "Entre medias" });
    const two = await read(one?.next);
    expect([one?.items.length, two?.items.length, two?.next]).toEqual([25, 2, undefined]);
    expect(new Set([...(one?.items ?? []), ...(two?.items ?? [])].map((item) => item.id)).size).toBe(27);
  });

  it("scrubs secrets before they reach a hook, a payment, or the board, and hides the results without access", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    const secret = "password=hunter2hunter2";
    replies = [
      `${ask({ kind: "expense_add", items: [{ amount: 7, merchant: "Glovo", note: secret }] })}\n${ask({ kind: "expense_board", board: { title: secret, widgets: [{ id: "n", kind: "note", text: secret }] } })}`,
      "Hecho."
    ];
    await collect(controlPlane.sendMessage(id, { content: "Hola", acceptToolEvents: true }));
    expect(JSON.stringify([controlPlane.getExpenses(), controlPlane.listExpenses({})])).not.toContain("hunter2");
    const hidden = controlPlane.getSession(id).messages.map(withoutPrivateFiles);
    expect(JSON.stringify(hidden)).not.toContain("Glovo");
    expect(hidden.filter(({ content }) => content.includes("private expenses"))).toHaveLength(3);
  });

  it("asks every time before it deletes a payment, whatever the rules say", async () => {
    const controlPlane = open();
    controlPlane.addApprovalRule({ kind: "allow_automatically", actionPattern: "*" });
    expect(() => controlPlane.addApprovalRule({ kind: "allow_automatically", actionPattern: "expense.*" })).toThrow("allow_once only");
    const { id: expenseId } = controlPlane.addExpense({ amount: 12, merchant: "Glovo" });
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    replies = [ask({ kind: "expense_change", expenseId, isDeleted: true }), "Borrado."];
    await collect(controlPlane.sendMessage(id, { content: "Bórralo", acceptToolEvents: true }));
    const [approval] = controlPlane.listApprovals("pending");
    expect(approval).toMatchObject({ actionKey: "expense.delete", parameters: { merchant: "Glovo", amountCents: 1200 } });
    expect(controlPlane.listExpenses({})).toHaveLength(1);
    await collect(controlPlane.resumeApproval(id, approval?.id ?? "", { action: "allow_once" }));
    expect(controlPlane.listExpenses({})).toEqual([]);
  });

  it("imports the statement attached to the chat, and says how to get one if there is none", async () => {
    const controlPlane = open();
    const { id } = controlPlane.createSession({ botIds: ["azusa"] });
    replies = [ask({ kind: "expense_import" }), "Falta."];
    await collect(controlPlane.sendMessage(id, { content: "Lee mi Revolut", acceptToolEvents: true }));
    expect(turns[1]?.prompt).toContain("There is no Revolut statement in this chat");
    replies = [ask({ kind: "expense_import" }), "Hecho."];
    await collect(
      controlPlane.sendMessage(id, {
        content: "Aquí está",
        acceptToolEvents: true,
        attachments: [{ name: "extracto.csv", mimeType: "text/plain", dataBase64: Buffer.from(STATEMENT).toString("base64") }]
      })
    );
    expect(artifacts(controlPlane, id).at(-1)).toMatchObject({ did: "imported", imported: { added: 8, ignored: 3 } });
  });

  it("lets a routine read the expenses only within its reads, and never change them", async () => {
    const controlPlane = open();
    controlPlane.addExpense({ amount: 12, merchant: "Glovo" });
    const run = async (reads: string[]) => {
      const { id } = controlPlane.createRoutine({ botId: "azusa", name: "Gastos", instructions: "Cómo voy", reads });
      replies = [`${ask({ kind: "expense_query" })}\n${ask({ kind: "expense_add", items: [{ amount: 1, merchant: "x" }] })}`, "Vas bien."];
      await controlPlane.testRoutine(id);
      return turns.at(-1)?.prompt ?? "";
    };
    const allowed = await run(["expenses"]);
    expect(allowed).toContain('"spentCents":1200');
    expect(allowed).toContain("A routine cannot do this on its own");
    expect(await run([])).toContain("The owner allowed this routine to read only: nothing.");
    expect(controlPlane.listExpenses({})).toHaveLength(1);
  });
});
