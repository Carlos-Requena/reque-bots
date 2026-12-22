import { z } from "zod";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const DAYS_IN_A_WEEK = 7;

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** `weekdays` is Monday to Friday. */
export const ClockRepeatSchema = z.enum(["daily", "weekdays", "once"]);
export type ClockRepeat = z.infer<typeof ClockRepeatSchema>;

export const ClockFields = {
  time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, "Times look like 20:00."),
  repeat: ClockRepeatSchema,
  date: z.string().date().optional(),
  timeZone: z.string().min(1).max(64).refine(isTimeZone, { message: "Unknown time zone." })
} as const;

export function checkClockDate(
  { repeat, date }: { readonly repeat: ClockRepeat; readonly date?: string | undefined },
  context: z.RefinementCtx
): void {
  if ((repeat === "once") !== (date !== undefined)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["date"],
      message: "'once' needs a date such as 2026-12-24, and other repeats take none."
    });
  }
}

/** A wall-clock time. Without a `timeZone`, the control plane uses its own. */
export const ClockScheduleInputSchema = z
  .object({ ...ClockFields, timeZone: ClockFields.timeZone.optional() })
  .strict()
  .superRefine(checkClockDate);
export type ClockScheduleInput = z.input<typeof ClockScheduleInputSchema>;

export const ClockScheduleSchema = z.object(ClockFields).strict().superRefine(checkClockDate);
export type ClockSchedule = z.output<typeof ClockScheduleSchema>;

/** The IANA zone of this machine, or UTC if it reports none. */
export function localTimeZone(): string {
  const { timeZone } = Intl.DateTimeFormat().resolvedOptions() as { timeZone?: string };
  return timeZone === undefined || timeZone === "Etc/Unknown" ? "UTC" : timeZone;
}

function wallClockMs(instantMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    calendar: "gregory",
    numberingSystem: "latn",
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric"
  }).formatToParts(instantMs);
  const read = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value);
  return Date.UTC(
    read("year"),
    read("month") - 1,
    read("day"),
    read("hour"),
    read("minute"),
    read("second")
  );
}

function toInstantMs(wallMs: number, timeZone: string): number {
  const offsetAt = (instantMs: number): number => wallClockMs(instantMs, timeZone) - instantMs;
  const before = wallMs - offsetAt(wallMs - DAY_MS);
  const after = wallMs - offsetAt(wallMs + DAY_MS);
  return [before, after].find((instantMs) => wallClockMs(instantMs, timeZone) === wallMs) ?? before;
}

/**
 * The first instant after `after` at which the schedule is due, or undefined once a `once` date is
 * over. It follows the wall clock across daylight saving changes: a time that is skipped runs as much
 * later as the clock jumped, and a time that happens twice runs only the first time.
 */
export function nextClockRun(
  { time, repeat, date, timeZone }: ClockSchedule,
  after: Date
): Date | undefined {
  const [hours = 0, minutes = 0] = time.split(":").map(Number);
  const timeOfDayMs = (hours * 60 + minutes) * MINUTE_MS;
  const nowWallMs = wallClockMs(after.getTime(), timeZone);
  const today = nowWallMs - (((nowWallMs % DAY_MS) + DAY_MS) % DAY_MS);
  const days =
    date === undefined
      ? Array.from({ length: DAYS_IN_A_WEEK + 1 }, (_, index) => today + index * DAY_MS)
      : [Date.parse(`${date}T00:00:00.000Z`)];
  const next = days
    .filter((day) => repeat !== "weekdays" || ![0, 6].includes(new Date(day).getUTCDay()))
    .map((day) => toInstantMs(day + timeOfDayMs, timeZone))
    .find((instantMs) => instantMs > after.getTime());
  return next === undefined ? undefined : new Date(next);
}
