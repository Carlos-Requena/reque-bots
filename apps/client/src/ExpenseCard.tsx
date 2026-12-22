import type { CSSProperties } from "react";
import { ChevronRight, Trash2, Wallet } from "lucide-react";
import { ExpenseDeletionParametersSchema, type ExpenseArtifact, type ExpenseDeletionParameters, type PendingApprovalRecord } from "@requena-bots/shared";
import { visibleText } from "./ApprovalPreview.js";
import { Bars, Columns, MonthBar } from "./ExpenseCharts.js";
import { categoryLook, dayName, EXPENSES_PANEL, GROUPS, importText, money, monthHeadline, monthName, PERIODS } from "./expenseWords.js";
import { countOf } from "./look/when.js";

const SHOWN = 4;

/** The payment that an approval would delete, or nothing if its parameters are not exactly one. */
export function expenseDeletion({ actionKey, parameters }: PendingApprovalRecord): ExpenseDeletionParameters | undefined {
  return actionKey === "expense.delete" ? ExpenseDeletionParametersSchema.safeParse(parameters).data : undefined;
}

type Payment = Pick<ExpenseDeletionParameters, "category" | "merchant" | "date" | "amountCents" | "currency">;

export function PaymentLine({ payment, today }: { payment: Payment; today: string }) {
  const { Icon, color } = categoryLook(payment.category);
  return (
    <div className="payment-line">
      <span className="money-icon" style={{ "--money": color } as CSSProperties}><Icon aria-hidden="true" /></span>
      <span><b dir="auto">{visibleText(payment.merchant)}</b><small>{visibleText(payment.category)} · {dayName(payment.date, today)}</small></span>
      <strong>{money(payment.amountCents, payment.currency)}</strong>
    </div>
  );
}

const localToday = () => {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
};

export function DeletionRequest({ payment }: { payment: ExpenseDeletionParameters }) {
  return <>
    <div className="request-heading"><Trash2 aria-hidden="true" /><h3>Borrar un gasto</h3></div>
    <PaymentLine payment={payment} today={localToday()} />
    <p className="routine-promise">Desaparece de tus cuentas. Si vino de Revolut, no volverá al importar.</p>
  </>;
}

/** What an expense action did, said in a few words. */
export function expenseDeed({ did, items, omitted, imported }: ExpenseArtifact) {
  const [first] = items;
  switch (did) {
    case "added": return !first ? "Ya estaba apuntado" : items.length === 1 ? "Apuntado: " + first.merchant + ", " + money(first.amountCents, first.currency) :
      countOf(items.length + omitted, "gasto apuntado", "gastos apuntados");
    case "changed": return "Corregido: " + (first?.merchant ?? "un gasto");
    case "deleted": return "Borrado: " + (first?.merchant ?? "un gasto");
    case "goals": return "Objetivos guardados";
    case "board": return "Panel de gastos cambiado";
    case "imported": return imported?.added ? countOf(imported.added, "pago importado", "pagos importados") : "No había pagos nuevos";
    case "read": return "Tus gastos";
  }
}

/** The result of an expense action in a chat or a call. */
export function ExpenseCard({ expenses, openPage }: { expenses: ExpenseArtifact; openPage?: ((id: string) => void) | undefined }) {
  const { did, status, currency, items, omitted, split, skipped = [], imported, goals } = expenses;
  const today = localToday();
  const { title, tone } = monthHeadline(status, currency);
  const isRead = did === "read" && split !== undefined;
  const isTime = split && split.by !== "category" && split.by !== "merchant";
  const shown = items.slice(0, SHOWN);
  const { page = 1, pages = 1 } = expenses;
  const more = items.length - shown.length + omitted;
  return (
    <article className="expense-card" aria-label={expenseDeed(expenses)}>
      <header><Wallet aria-hidden="true" /><strong>{isRead ? GROUPS[split.by] : expenseDeed(expenses)}</strong>
        {isRead && <small>{PERIODS[split.period] || monthName(status.month, today)}</small>}</header>
      {isRead && <>
        <p className="card-sum"><b>{money(split.totalCents, currency)}</b></p>
        {split.points.some(({ cents }) => cents) && (isTime ? <Columns title={GROUPS[split.by]} by={split.by} points={split.points} currency={currency} /> :
          <Bars by={split.by} points={split.points.slice(0, 5)} currency={currency} />)}
        {!!items.length && <details><summary>{countOf(items.length + omitted, "pago", "pagos")}{pages > 1 && ", parte " + page + " de " + pages}</summary>
          {items.map((item) => <PaymentLine key={item.id} payment={item} today={today} />)}</details>}
      </>}
      {(did === "added" || did === "changed" || did === "deleted") && !!shown.length && <div>
        {shown.map((item) => <PaymentLine key={item.id} payment={item} today={today} />)}
        {more > 0 && <small>Y {more} más.</small>}
      </div>}
      {!!skipped.length && <small>{countOf(skipped.length, "ya estaba y no se repite.", "ya estaban y no se repiten.")}</small>}
      {imported && <p>{importText(imported)}{imported.added > 0 && <> Suman <b>{money(imported.addedCents, currency)}</b>.</>}
        {imported.similar.length > 0 && <> {countOf(imported.similar.length, "se parece a uno que apuntaste tú, y he dejado los dos.", "se parecen a otros que apuntaste tú, y he dejado todos.")}</>}</p>}
      {did === "goals" && goals && !!Object.keys(goals.categoryCents).length &&
        <p>{Object.entries(goals.categoryCents).map(([name, cents]) => visibleText(name) + " " + money(cents, currency, true)).join(" · ")}</p>}
      {did !== "board" && <div className="card-month">
        <span>{monthName(status.month, today)}: <b>{money(status.spentCents, currency, true)}</b>{status.goalCents !== undefined && " de " + money(status.goalCents, currency, true)}</span>
        <MonthBar status={status} currency={currency} />
        <small data-tone={tone}>{title}</small>
      </div>}
      {openPage && <button type="button" className="card-more" onClick={() => openPage(EXPENSES_PANEL)}>Abrir el panel<ChevronRight /></button>}
    </article>
  );
}
