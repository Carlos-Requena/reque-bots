import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import type { TurnAbortSignal } from "@requena-bots/shared";
import { AsyncEventQueue } from "./event-queue.js";

export interface ProcessRunRequest {
  readonly command: string;
  readonly args: readonly string[];
  readonly stdin: string;
  readonly keepStdinOpen?: boolean;
  readonly timeoutMs: number;
  readonly workingDirectory?: string | undefined;
  readonly signal?: TurnAbortSignal | undefined;
}

export type ProcessEvent =
  | { readonly type: "stdout"; readonly text: string }
  | { readonly type: "stderr"; readonly text: string }
  | { readonly type: "exit"; readonly code: number | null; readonly signal: string | null };

export interface ProcessRunner {
  run(request: ProcessRunRequest): AsyncIterable<ProcessEvent>;
}

export type ProcessRunErrorKind = "not_found" | "spawn_failed" | "timeout" | "aborted";

export class ProcessRunError extends Error {
  constructor(
    readonly kind: ProcessRunErrorKind,
    message: string
  ) {
    super(message);
    this.name = "ProcessRunError";
  }
}

const KILL_GRACE_MS = 2_000;
const EXIT_POLL_MS = 20;

const ALLOWED_ENVIRONMENT_VARS: readonly string[] = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "TMPDIR",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "CODEX_HOME",
  "CLAUDE_CONFIG_DIR"
];

/**
 * Copies only the variables a provider CLI needs to run and find its local subscription login. Any
 * other variable, such as a cloud credential, API key, or daemon secret, stays in the daemon.
 */
export function buildChildEnvironment(
  source: Readonly<Record<string, string | undefined>>
): Record<string, string> {
  return Object.fromEntries(
    ALLOWED_ENVIRONMENT_VARS.flatMap((name) => {
      const value = source[name];
      return value === undefined ? [] : [[name, value]];
    })
  );
}

function toSpawnError(command: string, error: NodeJS.ErrnoException): ProcessRunError {
  return error.code === "ENOENT"
    ? new ProcessRunError("not_found", `Could not start '${command}': command not found.`)
    : new ProcessRunError("spawn_failed", `Could not start '${command}': ${error.message}`);
}

const USES_PROCESS_GROUPS = process.platform !== "win32";
const liveChildren = new Set<ChildProcess>();

function signalTree(child: ChildProcess, signal: NodeJS.Signals | 0): boolean {
  if (child.pid === undefined) {
    return false;
  }
  if (!USES_PROCESS_GROUPS) {
    return child.exitCode === null && child.signalCode === null && child.kill(signal);
  }
  try {
    return process.kill(-child.pid, signal);
  } catch {
    return false;
  }
}

async function waitForTreeExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  const deadline = performance.now() + timeoutMs;
  while (signalTree(child, 0)) {
    if (performance.now() >= deadline) {
      return false;
    }
    await delay(EXIT_POLL_MS);
  }
  return true;
}

async function terminateTree(child: ChildProcess): Promise<void> {
  signalTree(child, "SIGTERM");
  if (!(await waitForTreeExit(child, KILL_GRACE_MS))) {
    signalTree(child, "SIGKILL");
    await waitForTreeExit(child, KILL_GRACE_MS);
  }
}

process.on("exit", () => {
  for (const child of liveChildren) {
    signalTree(child, "SIGKILL");
  }
});

/**
 * Spawns a command without a shell, as the leader of its own process group. The run ends only once
 * the whole group is gone: on exit, timeout, abort, or early consumer exit, every descendant gets
 * SIGTERM and then SIGKILL.
 */
export class NodeProcessRunner implements ProcessRunner {
  async *run(request: ProcessRunRequest): AsyncGenerator<ProcessEvent, void, undefined> {
    const { command, signal } = request;
    const abortError = new ProcessRunError("aborted", `'${command}' was cancelled.`);
    if (signal?.aborted === true) {
      throw abortError;
    }

    const queue = new AsyncEventQueue<ProcessEvent>();
    const child = spawn(command, [...request.args], {
      shell: false,
      detached: USES_PROCESS_GROUPS,
      stdio: ["pipe", "pipe", "pipe"],
      env: buildChildEnvironment(process.env),
      ...(request.workingDirectory === undefined ? {} : { cwd: request.workingDirectory })
    });
    liveChildren.add(child);
    let ending: Promise<void> | undefined;
    const endTree = (): Promise<void> =>
      (ending ??= terminateTree(child).finally(() => liveChildren.delete(child)));

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (text: string) => queue.push({ type: "stdout", text }));
    child.stderr.on("data", (text: string) => queue.push({ type: "stderr", text }));
    child.once("error", (error) => queue.fail(toSpawnError(command, error)));
    child.once("exit", () => void endTree());
    child.once("close", (code, exitSignal) => {
      queue.push({ type: "exit", code, signal: exitSignal });
      queue.end();
    });
    child.stdin.on("error", () => undefined);
    if (request.keepStdinOpen) child.stdin.write(request.stdin);
    else child.stdin.end(request.stdin);

    const stop = (error: ProcessRunError): void => {
      queue.fail(error);
      void endTree();
    };
    const onAbort = (): void => stop(abortError);
    signal?.addEventListener("abort", onAbort);
    const timer = setTimeout(
      () =>
        stop(
          new ProcessRunError("timeout", `'${command}' timed out after ${request.timeoutMs} ms.`)
        ),
      request.timeoutMs
    );

    try {
      yield* queue;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      await endTree();
    }
  }
}
