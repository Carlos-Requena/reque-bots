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

/** Heading between messages: "Hoy, 9:38", "Ayer, 18:20" or the full day. */
export function longWhen(iso: string, now = new Date()) {
  const date = new Date(iso);
  const days = Math.round((midnight(now) - midnight(date)) / DAY);
  const day = days === 0 ? "Hoy" : days === 1 ? "Ayer" :
    date.toLocaleDateString("es", { weekday: "long", day: "numeric", month: "long" }).replace(/^./, (c) => c.toUpperCase());
  return day + ", " + clock(date);
}

export const isToday = (iso: string, now = new Date()) => midnight(new Date(iso)) === midnight(now);

export function countOf(count: number, one: string, many: string) {
  return count + " " + (count === 1 ? one : many);
}
