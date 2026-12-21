import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  EngineStatus,
  SwitchVoiceCharacterResponse,
  TranscribeLanguage,
  VoiceCharacterId,
  VoiceCharactersResponse,
  VoiceEmotion,
  VoiceStatus
} from "@requena-bots/shared";
import { buildChildEnvironment } from "./process-runner.js";
import {
  callEngine,
  engineStatus,
  executable,
  LocalEngine,
  readWav,
  VoiceError,
  type EngineSpec,
  type TtsSynthesisResult
} from "./voice-engine.js";
import { GptSovitsTtsProvider, RvcVoiceConverter, VoicevoxTtsProvider } from "./voice-providers.js";
import { VoiceCharacterRegistry, type ResolvedVoiceCharacter, type VoicePrompt } from "./voice-registry.js";

export { readWav, VoiceError, type WavInfo } from "./voice-engine.js";

/**
 * Without `charactersFile`, only the built-in characters exist. `rvcUrl` connects to a running RVC
 * worker and wins over `rvcCommand`, the executable to start in `rvcDir`. `directTtsCommand` starts the
 * direct speech worker for characters whose `fallback_direct_tts` has no endpoint.
 */
export interface VoiceEngineConfig {
  readonly whisperServer: string;
  readonly whisperModel: string;
  readonly voicevoxDir: string;
  readonly startTimeoutMs: number;
  readonly requestTimeoutMs: number;
  readonly charactersFile?: string | undefined;
  readonly rvcUrl?: string | undefined;
  readonly rvcCommand?: string | undefined;
  readonly rvcDir?: string | undefined;
  readonly rvcFallbackToBase?: boolean | undefined;
  readonly directTtsCommand?: string | undefined;
  readonly directTtsDir?: string | undefined;
}

function launcher(dir: string, command: string | undefined, commandDir: string | undefined) {
  const run = join(dir, "run");
  const installed = command === undefined && executable(run, {});
  return { command: installed ? run : command, dir: commandDir ?? (installed ? dir : undefined) };
}

/**
 * Defaults: Homebrew `whisper-server`, and under `~/.requena-bots/voice` the large-v3-turbo model, the
 * native VOICEVOX engine and, if they are installed, the `rvc/run` and `fish/run` workers.
 */
export function defaultVoiceConfig(env: Readonly<Record<string, string | undefined>> = process.env): VoiceEngineConfig {
  const root = join(env.HOME ?? homedir(), ".requena-bots", "voice");
  const rvc = launcher(join(root, "rvc"), env.REQUENA_RVC_COMMAND, env.REQUENA_RVC_DIR);
  const directTts = launcher(join(root, "fish"), env.REQUENA_DIRECT_TTS_COMMAND, env.REQUENA_DIRECT_TTS_DIR);
  return {
    whisperServer: env.REQUENA_WHISPER_SERVER ?? "whisper-server",
    whisperModel: env.REQUENA_WHISPER_MODEL ?? join(root, "whisper", "ggml-large-v3-turbo-q5_0.bin"),
    voicevoxDir: env.REQUENA_VOICEVOX_DIR ?? join(root, "voicevox", "macos-arm64"),
    startTimeoutMs: 60_000,
    requestTimeoutMs: 30_000,
    charactersFile: env.REQUENA_VOICE_CHARACTERS_FILE ?? join(root, "characters.json"),
    rvcUrl: env.REQUENA_RVC_URL,
    rvcCommand: rvc.command,
    rvcDir: rvc.dir,
    rvcFallbackToBase: env.REQUENA_RVC_FALLBACK_TO_BASE === "1",
    directTtsCommand: directTts.command,
    directTtsDir: directTts.dir
  };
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

export interface VoiceEngines {
  status(): VoiceStatus;
  characters(): VoiceCharactersResponse;
  switchCharacter(characterId: VoiceCharacterId): Promise<SwitchVoiceCharacterResponse>;
  resolvePrompt(characterId: VoiceCharacterId): VoicePrompt | undefined;
  transcribe(wav: Uint8Array, language: TranscribeLanguage): Promise<{ text: string; language: string; durationMs: number }>;
  speak(text: string, voice: VoiceCharacterId, emotion: VoiceEmotion): Promise<TtsSynthesisResult>;
  dispose(): Promise<void>;
}

/**
 * Local speech-to-text (whisper.cpp server) and text-to-speech for voice calls and dictation. A
 * character speaks through VOICEVOX and then RVC if it is on, or directly through GPT-SoVITS or Fish Speech.
 * Everything runs only on this Mac, over loopback, and the managed engines start on first use.
 */
export function createVoiceEngines(config: VoiceEngineConfig = defaultVoiceConfig()): VoiceEngines {
  const whisper = new LocalEngine(whisperSpec(config), config);
  const registry = new VoiceCharacterRegistry(config.charactersFile);
  const voicevox = new VoicevoxTtsProvider(config);
  const direct = new GptSovitsTtsProvider(config);
  const converter = new RvcVoiceConverter(config);
  let selected: VoiceCharacterId | undefined;

  const usesDirectTts = (character: ResolvedVoiceCharacter) => character.config.fallback_direct_tts?.enabled === true;
  function requireCharacter(id: VoiceCharacterId): ResolvedVoiceCharacter {
    const character = registry.get(id);
    if (!character) throw new VoiceError("unavailable", `No voice character is called ${id}.`);
    return character;
  }
  const activeCharacter = () =>
    (selected === undefined ? undefined : registry.get(selected)) ?? requireCharacter(registry.activeCharacterId());
  const speechStatus = (character: ResolvedVoiceCharacter) =>
    usesDirectTts(character) ? direct.status(character) : voicevox.status();
  const converterStatus = (character: ResolvedVoiceCharacter): EngineStatus =>
    usesDirectTts(character) ? engineStatus(null, "Not used with direct speech") : converter.status(character);

  return {
    status() {
      const transcription = engineStatus(
        whisperSpec(config).missing(),
        whisper.running ? "Running" : "Starts on first use"
      );
      try {
        const character = activeCharacter();
        return {
          transcription,
          speech: speechStatus(character),
          converter: converterStatus(character),
          activeCharacter: character.id
        };
      } catch (error) {
        if (!(error instanceof VoiceError)) throw error;
        const broken = engineStatus(error.message, "");
        return { transcription, speech: broken, converter: broken };
      }
    },
    characters() {
      return {
        activeCharacter: activeCharacter().id,
        characters: registry.list().map((character) => {
          const { config: settings, id } = character;
          const speech = speechStatus(character);
          const conversion = converterStatus(character);
          return {
            id,
            displayName: settings.display_name,
            ...(settings.series === undefined ? {} : { series: settings.series }),
            rvcEnabled: settings.rvc.enabled,
            fallbackDirectTtsEnabled: usesDirectTts(character),
            ready: speech.ready && conversion.ready,
            detail: speech.ready ? conversion.detail : speech.detail
          };
        })
      };
    },
    async switchCharacter(characterId) {
      const character = requireCharacter(characterId);
      const status = usesDirectTts(character) ? converterStatus(character) : await converter.switchCharacter(character);
      selected = character.id;
      return { activeCharacter: character.id, converter: status };
    },
    resolvePrompt: (characterId) => registry.loadPrompt(characterId),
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
      const body = await callEngine(
        "whisper.cpp",
        origin + "/inference",
        { method: "POST", body: form, signal: AbortSignal.timeout(config.requestTimeoutMs) },
        (response): Promise<unknown> => response.json()
      );
      const text = body && typeof body === "object" && "text" in body && typeof body.text === "string" ? body.text : "";
      return { text: text.replace(/\s+/g, " ").trim(), language, durationMs: info.durationMs };
    },
    async speak(text, voice, emotion) {
      const character = requireCharacter(voice);
      let speech: TtsSynthesisResult;
      if (usesDirectTts(character)) speech = await direct.synthesize(text, emotion, character);
      else {
        speech = await voicevox.synthesize(text, emotion, character);
        if (character.config.rvc.enabled) speech = await converter.convert(speech.wav, character);
      }
      selected = character.id;
      return speech;
    },
    async dispose() {
      await Promise.all([whisper.close(), voicevox.dispose(), direct.dispose(), converter.dispose()]);
    }
  };
}
