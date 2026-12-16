import type { SchedulerStatus } from "@requena-bots/shared";

export interface DaemonSchedulerOptions {
  readonly intervalMs: number;
  readonly tick: () => unknown;
  readonly logError: (error: unknown) => void;
  readonly now?: () => Date;
}

/**
 * Starts due routines on a fixed interval. An interval of 0 turns it off. A tick that is still
 * running when the next one is due makes that one wait for the following interval, an error in a
 * tick is logged and never stops the loop, and the timer does not keep the process alive. `stop`
 * resolves once the tick in progress has ended, and no other one starts.
 */
export class DaemonScheduler {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;
  private lastTickAtIso: string | null = null;
  private totalTicks = 0;

  constructor(private readonly options: DaemonSchedulerOptions) {}

  start(): void {
    if (this.options.intervalMs > 0 && this.timer === undefined) {
      this.timer = setInterval(() => this.runTick(), this.options.intervalMs);
      this.timer.unref();
    }
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    await this.running;
  }

  getSchedulerStatus(): SchedulerStatus {
    return {
      enabled: this.options.intervalMs > 0,
      intervalMs: this.options.intervalMs,
      lastTickAtIso: this.lastTickAtIso,
      totalTicks: this.totalTicks
    };
  }

  private runTick(): void {
    if (this.running !== undefined) {
      return;
    }
    this.totalTicks += 1;
    this.lastTickAtIso = (this.options.now?.() ?? new Date()).toISOString();
    this.running = this.execute().finally(() => {
      this.running = undefined;
    });
  }

  private async execute(): Promise<void> {
    try {
      await this.options.tick();
    } catch (error) {
      this.options.logError(error);
    }
  }
}
