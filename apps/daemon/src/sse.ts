import type { ServerResponse } from "node:http";

const FINISH_TIMEOUT_MS = 30_000;

/**
 * Writes to an SSE response without ever blocking its producer. Text waits in a queue while the
 * socket applies backpressure. If more than `maxQueuedBytes` is waiting, the client is
 * disconnected and later writes are dropped.
 */
export class SseWriter {
  private queue: string[] = [];
  private queuedBytes = 0;
  private isBlocked = false;
  private isFinished = false;

  constructor(
    private readonly response: ServerResponse,
    private readonly maxQueuedBytes: number
  ) {
    response.on("drain", () => this.flush());
  }

  write(text: string): void {
    if (this.response.destroyed) {
      return;
    }
    if (!this.isBlocked) {
      this.isBlocked = !this.response.write(text);
      return;
    }
    this.queue.push(text);
    this.queuedBytes += Buffer.byteLength(text, "utf8");
    if (this.queuedBytes > this.maxQueuedBytes) {
      this.queue = [];
      this.response.destroy();
    }
  }

  finish(): void {
    this.isFinished = true;
    this.response.setTimeout(FINISH_TIMEOUT_MS, () => this.response.destroy());
    if (!this.isBlocked) {
      this.response.end();
    }
  }

  private flush(): void {
    this.isBlocked = false;
    const waiting = this.queue.join("");
    this.queue = [];
    this.queuedBytes = 0;
    if (waiting.length > 0) {
      this.write(waiting);
    }
    if (this.isFinished && !this.isBlocked) {
      this.response.end();
    }
  }
}
