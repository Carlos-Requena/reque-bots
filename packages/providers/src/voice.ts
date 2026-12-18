import { spawn, type ChildProcess } from "node:child_process";
import { accessSync, constants, existsSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import {
  VOICE_CHARACTERS,
  type TranscribeLanguage,
  type VoiceCharacterId,
  type VoiceEmotion,
  type VoiceStatus
} from "@requena-bots/shared";
import { buildChildEnvironment } from "./process-runner.js";

export interface VoiceEngineConfig {
  readonly whisperServer: string;
  readonly whisperModel: string;
  readonly voicevoxDir: string;
  readonly startTimeoutMs: number;
  readonly requestTimeoutMs: number;
}

/** Defaults: Homebrew `whisper-server`, the large-v3-turbo model and the native VOICEVOX engine under `~/.requena-bots/voice`. */
export function defaultVoiceConfig(env: Readonly<Record<string, string | undefined>> = process.env): VoiceEngineConfig {
  const root = join(env.HOME ?? homedir(), ".requena-bots", "voice");
  return {
    whisperServer: env.REQUENA_WHISPER_SERVER ?? "whisper-server",
    whisperModel: env.REQUENA_WHISPER_MODEL ?? join(root, "whisper", "ggml-large-v3-turbo-q5_0.bin"),
    voicevoxDir: env.REQUENA_VOICEVOX_DIR ?? join(root, "voicevox", "macos-arm64"),
    startTimeoutMs: 60_000,
    requestTimeoutMs: 30_000
  };
}

export class VoiceError extends Error {
  constructor(
    readonly kind: "unavailable" | "invalid_audio" | "engine",
    message: string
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

interface EngineSpec {
  readonly name: string;
  command(port: number): { readonly file: string; readonly args: readonly string[]; readonly cwd?: string };
  ready(origin: string, signal: AbortSignal): Promise<boolean>;
  missing(): string | null;
}

function executable(file: string, env: Readonly<Record<string, string>>): boolean {
  const candidates = file.includes("/") ? [file] : (env.PATH ?? "").split(delimiter).filter(Boolean).map((dir) => join(dir, file));
  return candidates.some((candidate) => {
    try {
      accessSync(candidate, constants.X_OK);
      return true;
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

class LocalEngine {
  private child: ChildProcess | undefined;
  private starting: Promise<string> | undefined;
  private origin = "";
  private closed = false;

  constructor(
    private readonly spec: EngineSpec,
    private readonly config: VoiceEngineConfig
  ) {}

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

function whisperSpec(config: VoiceEngineConfig): EngineSpec {
  return {
    name: "whisper.cpp",
    missing: () =>
      !executable(config.whisperServer, buildChildEnvironment(process.env))
        ? `${config.whisperServer} not found. Install it with: brew install whisper-cpp`
        : existsSync(config.whisperModel)
          ? null
          : `Whisper model not found at ${config.whisperModel}.`,
    command: (port) => ({
      file: config.whisperServer,
      args: ["-m", config.whisperModel, "--host", "127.0.0.1", "--port", String(port), "-nt"]
    }),
    async ready(origin, signal) {
      const response = await fetch(origin + "/", { signal });
      return response.ok && (await response.text()).toLowerCase().includes("whisper");
    }
  };
}

function voicevoxSpec(config: VoiceEngineConfig): EngineSpec {
  const run = join(config.voicevoxDir, "run");
  return {
    name: "VOICEVOX",
    missing: () => (executable(run, {}) ? null : `VOICEVOX engine not found at ${config.voicevoxDir}.`),
    command: (port) => ({
      file: run,
      args: ["--host", "127.0.0.1", "--port", String(port)],
      cwd: config.voicevoxDir
    }),
    async ready(origin, signal) {
      const response = await fetch(origin + "/version", { signal });
      return response.ok && /^"?\d+\.\d+/.test(await response.text());
    }
  };
}

export interface VoiceEngines {
  status(): VoiceStatus;
  transcribe(wav: Uint8Array, language: TranscribeLanguage): Promise<{ text: string; language: string; durationMs: number }>;
  speak(text: string, voice: VoiceCharacterId, emotion: VoiceEmotion): Promise<{ wav: Uint8Array; durationMs: number }>;
  dispose(): Promise<void>;
}

async function expectOk(response: Response, engine: string) {
  if (!response.ok) throw new VoiceError("engine", `${engine} answered ${response.status}.`);
  return response;
}

/**
 * Local speech-to-text (whisper.cpp server) and text-to-speech (VOICEVOX) for voice calls and
 * dictation. Both engines run only on this Mac, bound to loopback, and start on first use.
 */
export function createVoiceEngines(config: VoiceEngineConfig = defaultVoiceConfig()): VoiceEngines {
  const whisper = new LocalEngine(whisperSpec(config), config);
  const voicevox = new LocalEngine(voicevoxSpec(config), config);
  const signal = () => AbortSignal.timeout(config.requestTimeoutMs);
  return {
    status() {
      const stt = whisperSpec(config).missing();
      const tts = voicevoxSpec(config).missing();
      return {
        transcription: { ready: stt === null, detail: stt ?? (whisper.running ? "Running" : "Starts on first use") },
        speech: { ready: tts === null, detail: tts ?? (voicevox.running ? "Running" : "Starts on first use") }
      };
    },
    async transcribe(wav, language) {
      const info = readWav(wav);
      if (info.sampleRate !== 16_000 || info.channels !== 1 || info.bitsPerSample !== 16)
        throw new VoiceError("invalid_audio", "Send 16 kHz mono 16-bit PCM WAV.");
      const origin = await whisper.ensure();
      const form = new FormData();
      form.append("file", new Blob([Uint8Array.from(wav)], { type: "audio/wav" }), "speech.wav");
      form.append("language", language);
      form.append("response_format", "json");
      form.append("temperature", "0");
      const response = await expectOk(
        await fetch(origin + "/inference", { method: "POST", body: form, signal: signal() }),
        "whisper.cpp"
      );
      const body: unknown = await response.json();
      const text = body && typeof body === "object" && "text" in body && typeof body.text === "string" ? body.text : "";
      return { text: text.replace(/\s+/g, " ").trim(), language, durationMs: info.durationMs };
    },
    async speak(text, voice, emotion) {
      const character = VOICE_CHARACTERS[voice];
      const speaker = String(character.styles[emotion]);
      const origin = await voicevox.ensure();
      const query = new URLSearchParams({ text, speaker });
      const draft = await expectOk(
        await fetch(`${origin}/audio_query?${query}`, { method: "POST", signal: signal() }),
        "VOICEVOX"
      );
      const audioQuery: unknown = await draft.json();
      if (!audioQuery || typeof audioQuery !== "object") throw new VoiceError("engine", "VOICEVOX returned no query.");
      const tuned = {
        ...audioQuery,
        speedScale: character.speed,
        pitchScale: character.pitch,
        intonationScale: character.intonation
      };
      const synthesis = await expectOk(
        await fetch(`${origin}/synthesis?speaker=${speaker}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(tuned),
          signal: signal()
        }),
        "VOICEVOX"
      );
      const wav = new Uint8Array(await synthesis.arrayBuffer());
      return { wav, durationMs: readWav(wav).durationMs };
    },
    async dispose() {
      await Promise.all([whisper.close(), voicevox.close()]);
    }
  };
}
