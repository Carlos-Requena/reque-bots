import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DaemonScheduler } from "./scheduler.js";

const NOW = new Date("2026-12-16T12:00:00.000Z");

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("DaemonScheduler", () => {
  it("ticks on its interval and reports it", async () => {
    let ticks = 0;
    const scheduler = new DaemonScheduler({
      intervalMs: 1000,
      tick: () => (ticks += 1),
      logError: () => undefined
    });
    expect(scheduler.getSchedulerStatus()).toEqual({
      enabled: true,
      intervalMs: 1000,
      lastTickAtIso: null,
      totalTicks: 0
    });
    scheduler.start();
    scheduler.start();
    await vi.advanceTimersByTimeAsync(2500);
    expect(ticks).toBe(2);
    expect(scheduler.getSchedulerStatus()).toMatchObject({
      lastTickAtIso: new Date(NOW.getTime() + 2000).toISOString(),
      totalTicks: 2
    });
    await scheduler.stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(ticks).toBe(2);
  });

  it("never overlaps ticks, and stop waits for the one in progress", async () => {
    let release: () => void = () => undefined;
    let running = 0;
    let peak = 0;
    const scheduler = new DaemonScheduler({
      intervalMs: 10,
      async tick() {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        running -= 1;
      },
      logError: () => undefined
    });
    scheduler.start();
    await vi.advanceTimersByTimeAsync(55);
    expect(scheduler.getSchedulerStatus().totalTicks).toBe(1);
    release();
    await vi.advanceTimersByTimeAsync(10);
    expect(scheduler.getSchedulerStatus().totalTicks).toBe(2);
    let isStopped = false;
    const stopping = scheduler.stop().then(() => {
      isStopped = true;
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(isStopped).toBe(false);
    release();
    await stopping;
    expect([peak, running]).toEqual([1, 0]);
  });

  it("logs failures of both kinds and keeps ticking, and stays off at 0", async () => {
    const errors: unknown[] = [];
    let ticks = 0;
    const scheduler = new DaemonScheduler({
      intervalMs: 10,
      tick() {
        ticks += 1;
        if (ticks === 1) {
          throw new Error("sync");
        }
        return ticks === 2 ? Promise.reject(new Error("async")) : undefined;
      },
      logError: (error) => errors.push(error)
    });
    scheduler.start();
    await vi.advanceTimersByTimeAsync(35);
    expect(errors).toEqual([new Error("sync"), new Error("async")]);
    expect(ticks).toBe(3);
    await scheduler.stop();

    const off = new DaemonScheduler({
      intervalMs: 0,
      tick: () => undefined,
      logError: () => undefined
    });
    off.start();
    expect(vi.getTimerCount()).toBe(0);
    expect(off.getSchedulerStatus()).toMatchObject({ enabled: false, intervalMs: 0 });
  });
});
