import { existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { EngineStatus, VoiceCharacterId, VoiceEmotion } from "@requena-bots/shared";
import { buildChildEnvironment } from "./process-runner.js";
import {
  callEngine,
  engineStatus,
  executable,
  LocalEngine,
  readEngineWav,
  readWav,
  VoiceError,
  type EngineSpec,
  type TtsSynthesisResult
} from "./voice-engine.js";
import type { ResolvedVoiceCharacter } from "./voice-registry.js";

export type { TtsSynthesisResult } from "./voice-engine.js";

export interface TTSProvider {
  readonly name: string;
  status(): EngineStatus;
  synthesize(text: string, emotion: VoiceEmotion, character: ResolvedVoiceCharacter): Promise<TtsSynthesisResult>;
  dispose(): Promise<void>;
}

/** Changes the timbre of base speech. A character with `rvc.enabled: false` passes through untouched. */
export interface VoiceConverter {
  readonly name: string;
  status(character?: ResolvedVoiceCharacter): EngineStatus;
  activeCharacterId(): VoiceCharacterId | null;
  switchCharacter(character: ResolvedVoiceCharacter): Promise<EngineStatus>;
  convert(wav: Uint8Array, character: ResolvedVoiceCharacter): Promise<TtsSynthesisResult>;
  dispose(): Promise<void>;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/** Returns `rawUrl` without a trailing slash, or throws unless it is plain HTTP on this Mac. */
export function assertLoopbackHttpUrl(rawUrl: string, label: string): string {
  const url = URL.canParse(rawUrl) ? new URL(rawUrl) : null;
  if (url?.protocol !== "http:" || !LOOPBACK_HOSTS.has(url.hostname))
    throw new VoiceError("engine", `${label} must be an http:// address on this Mac, such as http://127.0.0.1:9876.`);
  if (url.username || url.password || url.search || url.hash)
    throw new VoiceError("engine", `${label} must not have a user, password, query or fragment.`);
  return url.origin + url.pathname.replace(/\/+$/, "");
}

function problemOf(check: () => void): string | null {
  try {
    check();
    return null;
  } catch (error) {
    if (error instanceof VoiceError) return error.message;
    throw error;
  }
}

interface EngineTimeouts {
  readonly startTimeoutMs: number;
  readonly requestTimeoutMs: number;
}

function voicevoxSpec(dir: string): EngineSpec {
  const run = join(dir, "run");
  return {
    name: "VOICEVOX",
    missing: () => (executable(run, {}) ? null : `VOICEVOX engine not found at ${dir}.`),
    command: (port) => ({ file: run, args: ["--host", "127.0.0.1", "--port", String(port)], cwd: dir }),
    async ready(origin, signal) {
      const response = await fetch(origin + "/version", { signal });
      return response.ok && /^"?\d+\.\d+/.test(await response.text());
    }
  };
}

/** Base Japanese speech from the VOICEVOX engine that this daemon starts. */
export class VoicevoxTtsProvider implements TTSProvider {
  readonly name = "VOICEVOX";
  private readonly spec: EngineSpec;
  private readonly engine: LocalEngine;

  constructor(private readonly config: EngineTimeouts & { readonly voicevoxDir: string }) {
    this.spec = voicevoxSpec(config.voicevoxDir);
    this.engine = new LocalEngine(this.spec, config);
  }

  status(): EngineStatus {
    return engineStatus(this.spec.missing(), this.engine.running ? "Running" : "Starts on first use");
  }

  async synthesize(text: string, emotion: VoiceEmotion, character: ResolvedVoiceCharacter): Promise<TtsSynthesisResult> {
    const { styles, speed, pitch, intonation } = character.config.tts_base;
    const speaker = String(styles[emotion]);
    const origin = await this.engine.ensure();
    const signal = () => AbortSignal.timeout(this.config.requestTimeoutMs);
    const audioQuery = await callEngine(
      this.name,
      `${origin}/audio_query?${new URLSearchParams({ text, speaker })}`,
      { method: "POST", signal: signal() },
      (response): Promise<unknown> => response.json()
    );
    if (!audioQuery || typeof audioQuery !== "object") throw new VoiceError("engine", "VOICEVOX returned no query.");
    return callEngine(
      this.name,
      `${origin}/synthesis?speaker=${speaker}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...audioQuery, speedScale: speed, pitchScale: pitch, intonationScale: intonation }),
        signal: signal()
      },
      (response) => readEngineWav(this.name, response)
    );
  }

  dispose(): Promise<void> {
    return this.engine.close();
  }
}

/** Finished speech from the owner's own GPT-SoVITS server, for characters with `fallback_direct_tts`. */
export class GptSovitsTtsProvider implements TTSProvider {
  readonly name = "GPT-SoVITS";
  private readonly closing = new AbortController();

  constructor(private readonly config: Pick<EngineTimeouts, "requestTimeoutMs">) {}

  status(character?: ResolvedVoiceCharacter): EngineStatus {
    const problem = character ? problemOf(() => this.request(character)) : null;
    return engineStatus(problem, "Uses the character's local server");
  }

  async synthesize(text: string, _emotion: VoiceEmotion, character: ResolvedVoiceCharacter): Promise<TtsSynthesisResult> {
    const { url, voice } = this.request(character);
    return callEngine(
      this.name,
      url,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, ...voice }),
        signal: AbortSignal.any([this.closing.signal, AbortSignal.timeout(this.config.requestTimeoutMs)])
      },
      (response) => readEngineWav(this.name, response)
    );
  }

  async dispose(): Promise<void> {
    this.closing.abort();
  }

  private request({ id, config, refAudioPath }: ResolvedVoiceCharacter) {
    const direct = config.fallback_direct_tts;
    if (!direct) throw new VoiceError("unavailable", `${id} has no ${this.name} voice.`);
    return {
      url: `${assertLoopbackHttpUrl(direct.endpoint, `The ${this.name} endpoint of ${id}`)}/tts`,
      voice: {
        text_lang: config.language,
        ref_audio_path: refAudioPath ?? "",
        prompt_text: direct.prompt_text,
        prompt_lang: direct.prompt_lang
      }
    };
  }
}

export interface RvcVoiceConverterConfig extends EngineTimeouts {
  readonly rvcUrl?: string | undefined;
  readonly rvcCommand?: string | undefined;
  readonly rvcDir?: string | undefined;
  readonly rvcFallbackToBase?: boolean | undefined;
}

function rvcSpec({ rvcCommand, rvcDir }: RvcVoiceConverterConfig): EngineSpec {
  const file = rvcCommand?.includes("/") ? resolve(rvcDir ?? ".", rvcCommand) : (rvcCommand ?? "");
  return {
    name: "RVC",
    missing() {
      if (!file) return "RVC is not set up. Set REQUENA_RVC_URL or REQUENA_RVC_COMMAND.";
      if (rvcDir && !existsSync(rvcDir)) return `RVC folder not found at ${rvcDir}.`;
      return executable(file, buildChildEnvironment(process.env)) ? null : `RVC command not found at ${file}.`;
    },
    command: (port) => ({
      file,
      args: ["--host", "127.0.0.1", "--port", String(port)],
      ...(rvcDir ? { cwd: rvcDir } : {})
    }),
    async ready(origin, signal) {
      const response = await fetch(origin + "/health", { signal });
      return response.ok;
    }
  };
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function modelFiles({ id, pthPath, indexPath }: ResolvedVoiceCharacter) {
  if (pthPath === null) throw new VoiceError("unavailable", `${id} has no RVC model. Set its pth_path.`);
  for (const path of [pthPath, indexPath])
    if (path !== null && !isFile(path))
      throw new VoiceError("unavailable", `RVC file of ${id} not found at ${path}, or it is not a file.`);
  return { character_id: id, pth_path: pthPath, index_path: indexPath ?? "" };
}

/**
 * RVC v2 through a persistent loopback worker: the owner's (`rvcUrl`) or one this daemon starts. One
 * FIFO queue runs every model load and conversion, so requests cannot race for the loaded model. A
 * failure is an error unless `rvcFallbackToBase` allows the base voice, which `status()` then reports.
 * `status()` checks the setup and files live, and keeps a worker failure only for its own character.
 */
export class RvcVoiceConverter implements VoiceConverter {
  readonly name = "RVC";
  private readonly spec: EngineSpec;
  private readonly engine: LocalEngine;
  private readonly closing = new AbortController();
  private queue: Promise<unknown> = Promise.resolve();
  private loadedKey: string | null = null;
  private loadedGeneration = 0;
  private active: VoiceCharacterId | null = null;
  private failure: { readonly characterId: VoiceCharacterId; readonly detail: string } | null = null;

  constructor(private readonly config: RvcVoiceConverterConfig) {
    this.spec = rvcSpec(config);
    this.engine = new LocalEngine(this.spec, config);
  }

  status(character?: ResolvedVoiceCharacter): EngineStatus {
    if (character && !character.config.rvc.enabled) return engineStatus(null, "Passthrough (RVC disabled)");
    const problem = this.setupProblem(character);
    const failure = !character || this.failure?.characterId === character.id ? this.failure : null;
    const idle = this.config.rvcUrl ? "Uses your RVC server" : this.engine.running ? "Running" : "Starts on first use";
    const detail = problem !== null && this.config.rvcFallbackToBase ? this.describeFailure(problem) : problem;
    return engineStatus(detail ?? failure?.detail ?? null, idle);
  }

  activeCharacterId(): VoiceCharacterId | null {
    return this.active;
  }

  switchCharacter(character: ResolvedVoiceCharacter): Promise<EngineStatus> {
    return this.enqueue(async () => {
      if (character.config.rvc.enabled) await this.attempt(character, () => this.load(character), () => undefined);
      else {
        this.active = character.id;
        this.failure = null;
      }
      return this.status(character);
    });
  }

  async convert(wav: Uint8Array, character: ResolvedVoiceCharacter): Promise<TtsSynthesisResult> {
    const base = () => ({ wav, durationMs: readWav(wav).durationMs });
    const { rvc } = character.config;
    if (!rvc.enabled) return base();
    const query = new URLSearchParams({
      f0_method: rvc.f0_method,
      f0_up_key: String(rvc.f0_up_key),
      index_rate: String(rvc.index_rate),
      protect: String(rvc.protect),
      filter_radius: String(rvc.filter_radius),
      rms_mix_rate: String(rvc.rms_mix_rate)
    });
    return this.enqueue(() =>
      this.attempt(character, async () => {
        const origin = await this.load(character);
        return callEngine(
          this.name,
          `${origin}/convert?${query}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/octet-stream" },
            body: Uint8Array.from(wav),
            signal: this.signal(this.config.requestTimeoutMs)
          },
          (response) => readEngineWav(this.name, response)
        );
      }, base)
    );
  }

  async dispose(): Promise<void> {
    this.closing.abort();
    await this.engine.close();
  }

  private signal(timeoutMs: number): AbortSignal {
    return AbortSignal.any([this.closing.signal, AbortSignal.timeout(timeoutMs)]);
  }

  private externalOrigin(url: string): string {
    return assertLoopbackHttpUrl(url, "REQUENA_RVC_URL");
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private setupProblem(character?: ResolvedVoiceCharacter): string | null {
    const { rvcUrl } = this.config;
    const problem = problemOf(() => {
      if (character) modelFiles(character);
      if (rvcUrl) this.externalOrigin(rvcUrl);
    });
    return problem ?? (rvcUrl ? null : this.spec.missing());
  }

  private describeFailure(problem: string): string {
    return `${this.config.rvcFallbackToBase ? "Playing the base voice without RVC" : "RVC failed"}: ${problem}`;
  }

  private async attempt<T>(character: ResolvedVoiceCharacter, work: () => Promise<T>, fallback: () => T): Promise<T> {
    try {
      const result = await work();
      this.failure = null;
      return result;
    } catch (error) {
      if (!(error instanceof VoiceError)) throw error;
      this.loadedKey = null;
      this.active = null;
      if (this.setupProblem(character) === null)
        this.failure = { characterId: character.id, detail: this.describeFailure(error.message) };
      if (!this.config.rvcFallbackToBase) throw error;
      return fallback();
    }
  }

  private async load(character: ResolvedVoiceCharacter): Promise<string> {
    const files = modelFiles(character);
    const origin = this.config.rvcUrl ? this.externalOrigin(this.config.rvcUrl) : await this.engine.ensure();
    const { generation } = this.engine;
    const key = JSON.stringify(files);
    if (this.loadedKey !== key || this.loadedGeneration !== generation) {
      this.loadedKey = null;
      await callEngine(
        this.name,
        `${origin}/load`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: key,
          signal: this.signal(this.config.startTimeoutMs)
        },
        (response) => response.arrayBuffer()
      );
      this.loadedKey = key;
      this.loadedGeneration = generation;
    }
    this.active = character.id;
    return origin;
  }
}
