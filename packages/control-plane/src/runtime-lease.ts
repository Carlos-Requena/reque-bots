import { randomUUID } from "node:crypto";
import { closeSync, existsSync, openSync, readdirSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * Identity of one control-plane runtime, backed by an exclusive OS file lock next to the database.
 * The kernel drops the lock when the process dies, even on SIGKILL, so liveness needs neither
 * clocks nor PIDs. Construct it and call `isAlive` inside a store transaction: that serializes
 * lock creation with the removal of locks left by dead runtimes.
 */
export class RuntimeLease {
  readonly id = randomUUID();
  private readonly prefix: string | undefined;
  private readonly lock: DatabaseSync | undefined;

  constructor(databasePath: string) {
    if (databasePath === ":memory:") {
      return;
    }
    this.prefix = `${databasePath}.runtime-`;
    this.removeDeadLocks(databasePath);
    closeSync(openSync(this.prefix + this.id, "wx", 0o600));
    this.lock = new DatabaseSync(this.prefix + this.id);
    this.lock.exec("BEGIN EXCLUSIVE");
  }

  private removeDeadLocks(databasePath: string): void {
    const directory = dirname(databasePath);
    const namePrefix = `${basename(databasePath)}.runtime-`;
    for (const name of readdirSync(directory)) {
      const path = join(directory, name);
      if (name.startsWith(namePrefix) && !this.isLocked(path)) {
        rmSync(path, { force: true });
      }
    }
  }

  private isLocked(path: string): boolean {
    const probe = new DatabaseSync(path);
    try {
      probe.exec("BEGIN EXCLUSIVE; ROLLBACK;");
      return false;
    } catch {
      return true;
    } finally {
      probe.close();
    }
  }

  isAlive(runtimeId: string): boolean {
    if (runtimeId === this.id) {
      return true;
    }
    const path = this.prefix === undefined ? undefined : this.prefix + runtimeId;
    return path !== undefined && existsSync(path) && this.isLocked(path);
  }

  release(): void {
    this.lock?.close();
    if (this.prefix !== undefined) {
      rmSync(this.prefix + this.id, { force: true });
    }
  }
}
