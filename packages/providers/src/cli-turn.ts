import type {
  ProviderHealthStatus,
  ProviderStreamChunk,
  ProviderTurnRequest,
  SubscriptionProvider
} from "@requena-bots/shared";
import {
  NodeProcessRunner,
  ProcessRunError,
  type ProcessRunner,
  type ProcessRunRequest
} from "./process-runner.js";

export type JsonObject = Readonly<Record<string, unknown>>;

export interface CliAdapterOptions {
  readonly runner?: ProcessRunner;
  readonly command?: string;
  readonly turnTimeoutMs?: number;
  readonly healthTimeoutMs?: number;
}

export interface ResolvedCliOptions {
  readonly runner: ProcessRunner;
  readonly command: string;
  readonly setupHint: string;
  readonly turnTimeoutMs: number;
  readonly healthTimeoutMs: number;
}

/** Translates one parsed JSON line of a provider stream into zero or more provider chunks. */
export type LineInterpreter = (line: JsonObject) => readonly ProviderStreamChunk[];

export const DEFAULT_TURN_TIMEOUT_MS = 10 * 60 * 1000;
export const DEFAULT_HEALTH_TIMEOUT_MS = 10_000;

const STDERR_TAIL_CHARS = 2_000;
const MODEL_HINT_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]*$/;

export function resolveCliOptions(
  options: CliAdapterOptions,
  defaultCommand: string,
  setupHint: string
): ResolvedCliOptions {
  return {
    runner: options.runner ?? new NodeProcessRunner(),
    command: options.command ?? defaultCommand,
    setupHint,
    turnTimeoutMs: options.turnTimeoutMs ?? DEFAULT_TURN_TIMEOUT_MS,
    healthTimeoutMs: options.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS
  };
}

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function getObject(source: JsonObject, key: string): JsonObject {
  const value = source[key];
  return isJsonObject(value) ? value : {};
}

export function getString(source: JsonObject, key: string): string | undefined {
  const value = source[key];
  return typeof value === "string" ? value : undefined;
}

export function getCount(source: JsonObject, key: string): number {
  const value = source[key];
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

/** Reassembles newline-delimited records from arbitrarily split stream fragments. */
export class LineBuffer {
  private fragments: string[] = [];

  push(text: string): readonly string[] {
    const [first = "", ...rest] = text.split("\n");
    this.fragments.push(first);
    const next = rest.pop();
    if (next === undefined) {
      return [];
    }
    const completed = this.fragments.join("");
    this.fragments = [next];
    return [completed, ...rest];
  }

  flush(): readonly string[] {
    const remainder = this.fragments.join("");
    this.fragments = [];
    return remainder.length === 0 ? [] : [remainder];
  }
}

function parseJsonObject(line: string): JsonObject | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return isJsonObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

export function modelArguments(flag: string, modelHint: string | undefined): readonly string[] {
  if (modelHint === undefined) {
    return [];
  }
  if (!MODEL_HINT_RE.test(modelHint)) {
    throw new Error(`Invalid model hint: ${JSON.stringify(modelHint)}`);
  }
  return [flag, modelHint];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Runs one CLI turn and yields its chunks, always ending in exactly one `completed` or `error`.
 * Lines that are not JSON objects are skipped and reported if the stream never completes.
 */
export async function* streamCliTurn(
  options: ResolvedCliOptions,
  request: ProviderTurnRequest,
  buildInvocation: () => Pick<ProcessRunRequest, "args" | "stdin">,
  interpret: LineInterpreter
): AsyncGenerator<ProviderStreamChunk, void, undefined> {
  const buffer = new LineBuffer();
  let terminal: ProviderStreamChunk | undefined;
  let exitCode: number | null = null;
  let exitSignal: string | null = null;
  let stderrTail = "";
  let skippedLines = 0;

  function* readLines(lines: readonly string[]): Generator<ProviderStreamChunk> {
    for (const line of lines) {
      if (line.trim().length === 0) {
        continue;
      }
      const parsed = parseJsonObject(line);
      if (parsed === undefined) {
        skippedLines += 1;
        continue;
      }
      for (const chunk of interpret(parsed)) {
        if (chunk.type === "error" || chunk.type === "completed") {
          terminal = terminal?.type === "error" ? terminal : chunk;
        } else {
          yield chunk;
        }
      }
    }
  }

  try {
    const events = options.runner.run({
      ...buildInvocation(),
      command: options.command,
      timeoutMs: options.turnTimeoutMs,
      workingDirectory: request.workingDirectory,
      signal: request.signal
    });
    for await (const event of events) {
      if (event.type === "stdout") {
        yield* readLines(buffer.push(event.text));
      } else if (event.type === "stderr") {
        stderrTail = (stderrTail + event.text).slice(-STDERR_TAIL_CHARS);
      } else {
        exitCode = event.code;
        exitSignal = event.signal;
      }
    }
    yield* readLines(buffer.flush());
  } catch (error) {
    const isMissing = error instanceof ProcessRunError && error.kind === "not_found";
    yield {
      type: "error",
      message: isMissing ? `${error.message} ${options.setupHint}` : errorMessage(error)
    };
    return;
  }

  if (terminal?.type === "error") {
    yield terminal;
  } else if (exitCode !== 0) {
    const outcome = exitSignal === null ? `code ${exitCode ?? "unknown"}` : `signal ${exitSignal}`;
    const detail = stderrTail.trim();
    yield {
      type: "error",
      message: `'${options.command}' exited with ${outcome}${detail.length === 0 ? "." : `: ${detail}`}`
    };
  } else if (terminal === undefined) {
    yield {
      type: "error",
      message: `'${options.command}' ended without a completion event (${skippedLines} unreadable lines).`
    };
  } else {
    yield terminal;
  }
}

export type ProbeResult =
  | { readonly ok: true; readonly output: string }
  | { readonly ok: false; readonly detail: string };

export async function probeCommand(
  options: Pick<ResolvedCliOptions, "runner" | "healthTimeoutMs">,
  command: string,
  args: readonly string[]
): Promise<ProbeResult> {
  let output = "";
  let stderr = "";
  let exitCode: number | null = null;
  try {
    const events = options.runner.run({
      command,
      args,
      stdin: "",
      timeoutMs: options.healthTimeoutMs
    });
    for await (const event of events) {
      if (event.type === "stdout") {
        output += event.text;
      } else if (event.type === "stderr") {
        stderr += event.text;
      } else {
        exitCode = event.code;
      }
    }
  } catch (error) {
    return { ok: false, detail: errorMessage(error) };
  }
  return exitCode === 0
    ? { ok: true, output: output.trim() }
    : {
        ok: false,
        detail: `'${command} ${args.join(" ")}' exited with code ${exitCode ?? "unknown"}: ${stderr.trim().slice(-300)}`
      };
}

export async function checkCliHealth(
  provider: SubscriptionProvider,
  options: ResolvedCliOptions
): Promise<ProviderHealthStatus> {
  const probe = await probeCommand(options, options.command, ["--version"]);
  return {
    provider,
    available: probe.ok,
    binaryOrSdk: options.command,
    detail: probe.ok
      ? `${probe.output} is installed. Sign-in is checked on the first turn.`
      : `${probe.detail} ${options.setupHint}`
  };
}
