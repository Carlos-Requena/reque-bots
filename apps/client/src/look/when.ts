import { localTimeZone, type ClockSchedule } from "@requena-bots/shared";

const DAY = 86_400_000;

function midnight(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function clock(date: Date) {
  return date.toLocaleTimeString("es", { hour: "numeric", minute: "2-digit", hourCycle: "h23" });
}

/** Short label for a list: the time today, "ayer", the weekday this week, or the date. */
export function shortWhen(iso: string, now = new Date()) {
  const date = new Date(iso);
  const days = Math.round((midnight(now) - midnight(date)) / DAY);
  if (days === 0) return clock(date);
  if (days === 1) return "ayer";
  if (days > 1 && days < 7) return date.toLocaleDateString("es", { weekday: "long" });
  return date.toLocaleDateString("es", {
    day: "numeric", month: "short", ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" })
  });
}

/** A day and its time: "Hoy, 9:38", "Ayer, 18:20", "Mañana, 20:00" or the full day. */
export function longWhen(iso: string, now = new Date()) {
  const date = new Date(iso);
  const days = Math.round((midnight(now) - midnight(date)) / DAY);
  const day = days === 0 ? "Hoy" : days === 1 ? "Ayer" : days === -1 ? "Mañana" :
    date.toLocaleDateString("es", {
      weekday: "long", day: "numeric", month: "long", ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" })
    }).replace(/^./, (c) => c.toUpperCase());
  return day + ", " + clock(date);
}

export const isToday = (iso: string, now = new Date()) => midnight(new Date(iso)) === midnight(now);

export function countOf(count: number, one: string, many: string) {
  return count + " " + (count === 1 ? one : many);
}

export const WEEK = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"] as const;

function weekLabel(days: readonly number[]) {
  const names = days.map((day) => WEEK[day - 1] ?? "").map((name) => name.endsWith("s") ? name : name + "s");
  return "Los " + (names.length > 1 ? names.slice(0, -1).join(", ") + " y " : "") + (names.at(-1) ?? "");
}

/** When a routine runs: "Todos los días a las 20:00", "El 24 de diciembre a las 9:30". */
export function clockLabel({ time, repeat, date, days, timeZone }: ClockSchedule, now = new Date()) {
  const [hours = "", minutes = ""] = time.split(":");
  const day = date && new Date(date + "T00:00:00Z").toLocaleDateString("es", {
    timeZone: "UTC", day: "numeric", month: "long", ...(date.startsWith(now.getFullYear() + "-") ? {} : { year: "numeric" })
  });
  const when = repeat === "daily" ? "Todos los días" : repeat === "weekdays" ? "De lunes a viernes" :
    repeat === "weekly" ? weekLabel(days ?? []) : "El " + day;
  const zone = timeZone === localTimeZone() ? "" : " (hora de " + (timeZone.split("/").at(-1) ?? timeZone).replaceAll("_", " ") + ")";
  return when + (Number(hours) === 1 ? " a la " : " a las ") + Number(hours) + ":" + minutes + zone;
}
