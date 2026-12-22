import {
  ArrowLeftRight, Banknote, Bus, HeartPulse, House, Plane, Repeat, ShoppingBag, ShoppingBasket, Tag, Ticket, Utensils, type LucideIcon
} from "lucide-react";
import type { ExpenseGroup, ExpenseImportResult, ExpensePeriod, ExpenseStatus, NotificationRecord } from "@requena-bots/shared";
import { countOf, WEEK } from "./look/when.js";

/** The fixed panel of expenses, where a page id would go. */
export const EXPENSES_PANEL = "@gastos";
/** The rest of a list that was cut, as the ledger names it. */
export const REST = "…";

const LOOKS: Readonly<Record<string, readonly [LucideIcon, number]>> = {
  Supermercado: [ShoppingBasket, 6], Restaurantes: [Utensils, 2], Transporte: [Bus, 1], Casa: [House, 7],
  Suscripciones: [Repeat, 5], Compras: [ShoppingBag, 4], Salud: [HeartPulse, 3], Ocio: [Ticket, 8],
  Viajes: [Plane, 0], Transferencias: [ArrowLeftRight, 0], Efectivo: [Banknote, 0]
};

/** The icon of a category and its color, which never depends on its place in a list. */
export function categoryLook(category: string) {
  const [Icon, slot] = Object.hasOwn(LOOKS, category) ? LOOKS[category] ?? [Tag, 0] : [Tag, 0];
  return { Icon, color: "var(--money-" + slot + ")" };
}

/** "1.234,50 €". `whole` drops the cents when they add nothing to a glance. */
export function money(cents: number, currency: string, whole = false) {
  const digits = whole && Math.abs(cents) >= 10_000 || cents % 100 === 0 ? 0 : 2;
  return new Intl.NumberFormat("es", {
    style: "currency", currency, useGrouping: "always", minimumFractionDigits: digits, maximumFractionDigits: digits
  }).format(cents / 100);
}

/** Reads "12,50", "12.5" and "1.234,50" as the owner writes them. */
export function parseAmount(text: string) {
  const clean = text.replace(/[\s€]/g, "");
  const whole = /^-?\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/.test(clean) ? clean.replaceAll(".", "") : clean;
  const value = /^-?\d+(?:[.,]\d{1,2})?$/.test(whole) ? Number(whole.replace(",", ".")) : NaN;
  if (!value) throw new Error("Escribe el importe con números, como 12,50.");
  return value;
}

const at = (date: string) => new Date(date + "T00:00:00Z");
const upper = (text: string) => text.replace(/^./, (letter) => letter.toUpperCase());

export function monthName(month: string, today: string) {
  return upper(at(month + "-01").toLocaleDateString("es", {
    timeZone: "UTC", month: "long", ...(month.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" })
  }).replace(" de ", " "));
}

export function shiftMonth(month: string, by: number) {
  const date = at(month + "-01");
  date.setUTCMonth(date.getUTCMonth() + by);
  return date.toISOString().slice(0, 7);
}

/** "Hoy", "Ayer", or "Viernes 18", with its month if it is another one. */
export function dayName(date: string, today: string) {
  const days = Math.round((at(today).getTime() - at(date).getTime()) / 86_400_000);
  if (days === 0) return "Hoy";
  if (days === 1) return "Ayer";
  return upper(at(date).toLocaleDateString("es", {
    timeZone: "UTC", weekday: "long", day: "numeric",
    ...(date.slice(0, 7) === today.slice(0, 7) ? {} : { month: "long" }),
    ...(date.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" })
  }).replace(",", ""));
}

/** The name of a point in a chart, short under its axis and full in its reading. */
export function pointName(by: ExpenseGroup, key: string, full = false) {
  if (key === REST) return "El resto";
  if (by === "weekday") {
    const day = WEEK[Number(key) - 1] ?? "";
    return full ? upper(day) : day.slice(0, 3);
  }
  if (by === "month") return at(key + "-01").toLocaleDateString("es", { timeZone: "UTC", month: full ? "long" : "short", ...(full ? { year: "numeric" } : {}) });
  if (by === "day") return full ? at(key).toLocaleDateString("es", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }) : String(Number(key.slice(8)));
  return key;
}

export const PERIODS: Readonly<Record<ExpensePeriod, string>> = {
  month: "", last_month: "El mes pasado", week: "Esta semana", last_30_days: "Últimos 30 días", year: "Últimos 12 meses"
};
export const GROUPS: Readonly<Record<ExpenseGroup, string>> = {
  category: "Por categoría", merchant: "Por comercio", day: "Día a día", month: "Mes a mes", weekday: "Por día de la semana"
};

export type Tone = "good" | "warn" | "over" | "calm";

/** How the month goes, said as a person would, and what is left of it. */
export function monthHeadline(status: ExpenseStatus, currency: string, now = new Date()): { tone: Tone; title: string; detail: string } {
  const { month, spentCents, goalCents, expectedCents = 0, previousCents, projectedCents, day, days, count } = status;
  const say = (cents: number) => money(Math.abs(cents), currency, true);
  const present = now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0");
  const isPast = month < present;
  const left = days - day + 1;
  if (!day) return { tone: "calm", title: "Aún no ha empezado", detail: "" };
  if (goalCents === undefined) {
    const change = spentCents - previousCents;
    const since = isPast ? "que el mes anterior" : "que el mes pasado a estas alturas";
    return {
      tone: "calm",
      title: !count ? "Sin gastos apuntados" : previousCents <= 0 ? countOf(count, "pago", "pagos") :
        change === 0 ? "Lo mismo " + since : say(change) + (change > 0 ? " más " : " menos ") + since,
      detail: isPast || !count || left === 1 || projectedCents <= 0 ? "" : "A este paso acabas en " + say(projectedCents) + "."
    };
  }
  const rest = goalCents - spentCents;
  if (rest < 0) return {
    tone: "over", title: (isPast ? "Te pasaste " : "Te has pasado ") + say(rest),
    detail: isPast ? "" : left === 1 ? "Hoy acaba el mes." : "Y quedan " + left + " días de mes."
  };
  if (isPast) return { tone: "good", title: "Te sobraron " + say(rest), detail: "" };
  const margin = expectedCents - spentCents;
  const detail = "Te quedan " + say(rest) + (left === 1 ? " para hoy." : " para " + left + " días, unos " + say(Math.floor(rest / left / 100) * 100) + " al día.");
  if (Math.abs(margin) * 50 <= goalCents) return { tone: "good", title: "Vas justo al ritmo", detail };
  return margin > 0
    ? { tone: "good", title: "Vas " + say(margin) + " por debajo del ritmo", detail }
    : { tone: "warn", title: "Vas " + say(margin) + " por encima del ritmo", detail };
}

/** What an import did, in one or two sentences. */
export function importText({ added, known, matched, ignored, unreadable }: ExpenseImportResult) {
  const parts = [
    added && countOf(added, "pago nuevo", "pagos nuevos"),
    matched && countOf(matched, "que ya habías apuntado tú", "que ya habías apuntado tú"),
    known && countOf(known, "que ya estaba", "que ya estaban")
  ].filter(Boolean);
  return (parts.length ? parts.join(", ") + "." : "No había ningún pago.") + (ignored ? " " + countOf(ignored, "movimiento no era un gasto.", "movimientos no eran gastos.") : "") +
    (unreadable ? " " + countOf(unreadable, "fila no se ha podido leer.", "filas no se han podido leer.") : "");
}

const NOTICE = /^Expenses: (near|over)(?: · (.+))?$/;

/** The notice of a goal that is near or over, or nothing if it is about something else. */
export function expenseNotice({ title, body }: Pick<NotificationRecord, "title" | "body">) {
  const [, level, category] = NOTICE.exec(title) ?? [];
  const [, spent, goal, currency] = /^(-?[\d.]+) \/ ([\d.]+) ([A-Z]{3})$/.exec(body) ?? [];
  if (!level || !currency) return;
  return {
    title: level === "over" ? "Te has pasado en " + (category ?? "el mes") : "Te acercas al tope " + (category ? "de " + category : "del mes"),
    body: "Llevas " + money(Math.round(Number(spent) * 100), currency) + " de " + money(Math.round(Number(goal) * 100), currency) + "."
  };
}
