import { describe, expect, it } from "vitest";
import { ClockScheduleInputSchema, nextClockRun, type ClockSchedule } from "./clock.js";
import { CreateRoutineTriggerRequestSchema } from "./routines.js";

const MADRID: ClockSchedule = { time: "20:00", repeat: "daily", timeZone: "Europe/Madrid" };

function next(schedule: Partial<ClockSchedule>, after: string): string | undefined {
  return nextClockRun({ ...MADRID, ...schedule }, new Date(after))?.toISOString();
}

function series(schedule: Partial<ClockSchedule>, after: string, count: number): readonly string[] {
  const runs: string[] = [];
  let from = after;
  while (runs.length < count) {
    from = next(schedule, from) ?? "over";
    runs.push(from);
  }
  return runs;
}

describe("nextClockRun", () => {
  it("runs today if the time is still ahead, and tomorrow from that minute on", () => {
    expect(next({}, "2026-12-22T18:59:59.999Z")).toBe("2026-12-22T19:00:00.000Z");
    expect(next({}, "2026-12-22T19:00:00.000Z")).toBe("2026-12-23T19:00:00.000Z");
    expect(next({ time: "00:00" }, "2026-12-31T22:30:00.000Z")).toBe("2026-12-31T23:00:00.000Z");
  });

  it("skips the weekend of the local calendar", () => {
    expect(series({ repeat: "weekdays" }, "2026-12-24T12:00:00.000Z", 3)).toEqual([
      "2026-12-24T19:00:00.000Z",
      "2026-12-25T19:00:00.000Z",
      "2026-12-28T19:00:00.000Z"
    ]);
    expect(next({ repeat: "weekdays", time: "08:00", timeZone: "Asia/Tokyo" }, "2026-12-27T12:00:00.000Z")).toBe(
      "2026-12-27T23:00:00.000Z"
    );
  });

  it("runs only on the chosen days of the local week", () => {
    expect(series({ repeat: "weekly", days: [2, 7] }, "2026-12-22T19:00:00.000Z", 3)).toEqual([
      "2026-12-27T19:00:00.000Z",
      "2026-12-29T19:00:00.000Z",
      "2027-01-03T19:00:00.000Z"
    ]);
    expect(next({ repeat: "weekly", days: [2] }, "2026-12-22T19:00:00.000Z")).toBe("2026-12-29T19:00:00.000Z");
  });

  it("runs once on its date and never again", () => {
    const once = { repeat: "once", date: "2027-01-05" } as const;
    expect(series(once, "2026-12-22T12:00:00.000Z", 1)).toEqual(["2027-01-05T19:00:00.000Z"]);
    expect(next(once, "2027-01-05T19:00:00.000Z")).toBeUndefined();
  });

  it("keeps the wall-clock time across daylight saving changes", () => {
    expect(series({}, "2027-03-27T12:00:00.000Z", 2)).toEqual([
      "2027-03-27T19:00:00.000Z",
      "2027-03-28T18:00:00.000Z"
    ]);
    expect(series({ time: "02:30" }, "2027-03-27T12:00:00.000Z", 2)).toEqual([
      "2027-03-28T01:30:00.000Z",
      "2027-03-29T00:30:00.000Z"
    ]);
    expect(series({ time: "02:30" }, "2026-10-24T12:00:00.000Z", 2)).toEqual([
      "2026-10-25T00:30:00.000Z",
      "2026-10-26T01:30:00.000Z"
    ]);
    expect(next({ time: "02:30", timeZone: "America/New_York" }, "2027-03-13T12:00:00.000Z")).toBe(
      "2027-03-14T07:30:00.000Z"
    );
  });
});

it("counts the seconds of old offsets", () => {
  expect(next({ time: "12:00", timeZone: "Europe/Paris" }, "1900-06-01T00:00:00.000Z")).toBe("1900-06-01T11:50:39.000Z");
});

describe("clock schedules", () => {
  it.each([
    ["an impossible hour", { time: "24:00", repeat: "daily" }],
    ["a time without a leading zero", { time: "8:00", repeat: "daily" }],
    ["once without a date", { time: "20:00", repeat: "once" }],
    ["a date on a daily one", { time: "20:00", repeat: "daily", date: "2027-01-05" }],
    ["an impossible date", { time: "20:00", repeat: "once", date: "2027-02-30" }],
    ["weekly without days", { time: "20:00", repeat: "weekly" }],
    ["days out of order", { time: "20:00", repeat: "weekly", days: [4, 1] }],
    ["an eighth day", { time: "20:00", repeat: "weekly", days: [8] }],
    ["days on a daily one", { time: "20:00", repeat: "daily", days: [1] }],
    ["an unknown zone", { time: "20:00", repeat: "daily", timeZone: "Mars/Base" }]
  ])("refuses %s", (_name, schedule) => {
    expect(ClockScheduleInputSchema.safeParse(schedule).success).toBe(false);
    expect(CreateRoutineTriggerRequestSchema.safeParse({ ...schedule, kind: "clock" }).success).toBe(false);
  });
});
