import { spawn, type ChildProcess } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { createServer } from "node:net";
import { delimiter, join } from "node:path";
import type { EngineStatus } from "@requena-bots/shared";
import { buildChildEnvironment } from "./process-runner.js";

export interface TtsSynthesisResult {
  readonly wav: Uint8Array;
  readonly durationMs: number;
}

export class VoiceError extends Error {
  constructor(
    readonly kind: "unavailable" | "invalid_audio" | "engine",
    message: string,
    readonly engineStatus?: number
  ) {
    super(message);
  }
}

export interface WavInfo {
  readonly sampleRate: number;
  readonly channels: number;
  readonly bitsPerSample: number;
  readonly durationMs: number;
}

/** Reads a RIFF/WAVE PCM header. Throws `invalid_audio` for anything else. */
export function readWav(bytes: Uint8Array): WavInfo {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  if (bytes.byteLength < 44 || tag(0) !== "RIFF" || tag(8) !== "WAVE")
    throw new VoiceError("invalid_audio", "Send a WAV file.");
  let offset = 12;
  let format: { channels: number; sampleRate: number; bitsPerSample: number } | undefined;
  while (offset + 8 <= bytes.byteLength) {
    const id = tag(offset);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (body + size > bytes.byteLength) throw new VoiceError("invalid_audio", "The WAV file is truncated.");
    if (id === "fmt ") {
      if (size < 16 || view.getUint16(body, true) !== 1) throw new VoiceError("invalid_audio", "Send PCM WAV audio.");
      format = {
        channels: view.getUint16(body + 2, true),
        sampleRate: view.getUint32(body + 4, true),
        bitsPerSample: view.getUint16(body + 14, true)
      };
    } else if (id === "data" && format) {
      const frame = format.channels * (format.bitsPerSample / 8);
      if (!format.sampleRate || !frame || size % frame !== 0)
        throw new VoiceError("invalid_audio", "The WAV audio is not whole frames.");
      return { ...format, durationMs: Math.round((size / frame / format.sampleRate) * 1000) };
    }
    offset = body + size + (size % 2);
  }
  throw new VoiceError("invalid_audio", "The WAV file has no audio data.");
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

const live = new Set<ChildProcess>();
process.on("exit", () => {
  for (const child of live) if (child.pid !== undefined) killGroup(child.pid, "SIGKILL");
});

function killGroup(pid: number, signal: NodeJS.Signals) {
  try {
    process.kill(-pid, signal);
  } catch {
    return;
  }
}

/** How to start a local engine process and tell when it answers. */
export interface EngineSpec {
  readonly name: string;
  command(port: number): { readonly file: string; readonly args: readonly string[]; readonly cwd?: string };
  ready(origin: string, signal: AbortSignal): Promise<boolean>;
  missing(): string | null;
}

/** Whether `file`, a path or a name on `PATH`, is a file that can be executed. */
export function executable(file: string, env: Readonly<Record<string, string>>): boolean {
  const candidates = file.includes("/") ? [file] : (env.PATH ?? "").split(delimiter).filter(Boolean).map((dir) => join(dir, file));
  return candidates.some((candidate) => {
    try {
      accessSync(candidate, constants.X_OK);
      return statSync(candidate).isFile();
    } catch {
      return false;
    }
  });
}

const exited = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;

async function waitExit(child: ChildProcess, ms: number) {
  if (exited(child)) return true;
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

/**
 * One engine process bound to a free loopback port. It starts on first use and again after a crash;
 * `generation` counts those starts, so a caller can tell that in-memory state was lost.
 */
export class LocalEngine {
  private child: ChildProcess | undefined;
  private starting: Promise<string> | undefined;
  private origin = "";
  private closed = false;
  private starts = 0;

  constructor(
    private readonly spec: EngineSpec,
    private readonly config: { readonly startTimeoutMs: number }
  ) {}

  get generation() {
    return this.starts;
  }

  get running() {
    return this.child !== undefined && !exited(this.child) && this.origin !== "";
  }

  async ensure(): Promise<string> {
    if (this.closed) throw new VoiceError("unavailable", `${this.spec.name} is shutting down.`);
    if (this.running) return this.origin;
    this.starting ??= this.start().finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  private assertOpen(child?: ChildProcess) {
    if (!this.closed) return;
    if (child?.pid !== undefined) killGroup(child.pid, "SIGKILL");
    throw new VoiceError("unavailable", `${this.spec.name} is shutting down.`);
  }

  private async start(): Promise<string> {
    const problem = this.spec.missing();
    if (problem) throw new VoiceError("unavailable", problem);
    const port = await freePort();
    this.assertOpen();
    const { file, args, cwd } = this.spec.command(port);
    const child = spawn(file, args, {
      cwd,
      env: buildChildEnvironment(process.env),
      detached: true,
      stdio: "ignore"
    });
    this.starts += 1;
    live.add(child);
    const forget = () => {
      live.delete(child);
      if (this.child === child) {
        this.child = undefined;
        this.origin = "";
      }
    };
    const failed = new Promise<never>((_, reject) => {
      child.once("error", (error) => {
        forget();
        reject(new VoiceError("unavailable", `${this.spec.name} could not start: ${error.message}`));
      });
      child.once("exit", () => {
        forget();
        reject(new VoiceError("unavailable", `${this.spec.name} stopped.`));
      });
    });
    failed.catch(() => undefined);
    this.child = child;
    const origin = `http://127.0.0.1:${port}`;
    const deadline = performance.now() + this.config.startTimeoutMs;
    while (performance.now() < deadline) {
      this.assertOpen(child);
      const probe = AbortSignal.timeout(1_000);
      const ok = await Promise.race([this.spec.ready(origin, probe).catch(() => false), failed]);
      this.assertOpen(child);
      if (ok) {
        this.origin = origin;
        return origin;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    await this.stop();
    throw new VoiceError("unavailable", `${this.spec.name} did not start in time.`);
  }

  async stop() {
    const child = this.child;
    this.child = undefined;
    this.origin = "";
    if (!child || child.pid === undefined) return;
    killGroup(child.pid, "SIGTERM");
    if (!(await waitExit(child, 2_000))) {
      killGroup(child.pid, "SIGKILL");
      await waitExit(child, 1_000);
    }
    live.delete(child);
  }

  async close() {
    this.closed = true;
    await this.starting?.catch(() => undefined);
    await this.stop();
  }
}

/** The status of an engine from its `missing()` problem, if any. */
export function engineStatus(problem: string | null, detail: string): EngineStatus {
  return { ready: problem === null, detail: (problem ?? detail).slice(0, 300) };
}

/**
 * Calls a loopback engine and reads its answer. Every failure becomes a `VoiceError`, and redirects
 * are refused so audio cannot be sent on to another host.
 */
export async function callEngine<T>(
  engine: string,
  url: string,
  init: RequestInit & { readonly signal: AbortSignal },
  read: (response: Response) => Promise<T>
): Promise<T> {
  try {
    const response = await fetch(url, { ...init, redirect: "error" });
    if (!response.ok) throw new VoiceError("engine", `${engine} answered ${response.status}.`, response.status);
    return await read(response);
  } catch (error) {
    if (error instanceof VoiceError) throw error;
    throw new VoiceError("unavailable", `${engine} did not answer: ${error instanceof Error ? error.message : "unknown error"}`);
  }
}

/** Reads the WAV an engine answered with. A bad one is the engine's fault, not the caller's. */
export async function readEngineWav(engine: string, response: Response): Promise<TtsSynthesisResult> {
  const wav = new Uint8Array(await response.arrayBuffer());
  try {
    return { wav, durationMs: readWav(wav).durationMs };
  } catch (error) {
    if (!(error instanceof VoiceError)) throw error;
    throw new VoiceError("engine", `${engine} returned bad audio: ${error.message}`);
  }
}
