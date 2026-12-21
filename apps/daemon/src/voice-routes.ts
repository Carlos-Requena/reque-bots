import { ControlPlaneError, parseInput } from "@requena-bots/control-plane";
import { VoiceError, type VoiceEngines } from "@requena-bots/providers";
import {
  MAX_VOICE_AUDIO_BYTES,
  SpeakRequestSchema,
  SwitchVoiceCharacterRequestSchema,
  TranscribeRequestSchema,
  type SpeakResponse,
  type SwitchVoiceCharacterResponse,
  type TranscribeResponse,
  type VoiceCharactersResponse
} from "@requena-bots/shared";
import { json, route, type RequestContext, type Route } from "./routing.js";

export const VOICE_TRANSCRIBE_PATH = "/api/voice/transcribe";
/** JSON body cap for transcription: base64 of the largest accepted WAV plus room for the envelope. */
export const MAX_VOICE_BODY_BYTES = Math.ceil(MAX_VOICE_AUDIO_BYTES / 3) * 4 + 4096;

/** Concurrent voice work admitted per route: across all callers and for one caller (its bearer token). */
export const VOICE_LIMITS = {
  transcribe: { total: 2, perCaller: 1 },
  speak: { total: 4, perCaller: 2 },
  character: { total: 2, perCaller: 1 }
} as const;

function limiter({ total, perCaller }: { readonly total: number; readonly perCaller: number }) {
  let running = 0;
  const callers = new Map<string, number>();
  return async <T>(caller: string, work: () => Promise<T>): Promise<T> => {
    const mine = callers.get(caller) ?? 0;
    if (running >= total || mine >= perCaller)
      throw new ControlPlaneError("rate_limited", "Voice is busy. Try again in a moment.");
    running++;
    callers.set(caller, mine + 1);
    try {
      return await work();
    } finally {
      running--;
      const left = (callers.get(caller) ?? 1) - 1;
      if (left > 0) callers.set(caller, left);
      else callers.delete(caller);
    }
  };
}

function engineError(error: unknown): never {
  if (error instanceof VoiceError) {
    throw new ControlPlaneError(error.kind === "invalid_audio" ? "invalid" : "upstream_failed", error.message);
  }
  throw error;
}

/**
 * Local speech routes for calls and dictation. They follow the chat routes: any authenticated
 * caller, including a paired phone, may use them. Audio never leaves this Mac.
 */
export function createVoiceRoutes(voice: VoiceEngines): readonly Route[] {
  const hearing = limiter(VOICE_LIMITS.transcribe);
  const speaking = limiter(VOICE_LIMITS.speak);
  const switching = limiter(VOICE_LIMITS.character);
  const caller = (context: RequestContext) => context.presentedBearer ?? "owner";
  return [
    route("GET", "/api/voice/status", () => json(voice.status())),
    route("GET", "/api/voice/characters", async () => {
      const result = await Promise.resolve().then(() => voice.characters()).catch(engineError);
      return json(result satisfies VoiceCharactersResponse);
    }),
    route("POST", "/api/voice/character", (context) =>
      switching(caller(context), async () => {
        const request = parseInput(SwitchVoiceCharacterRequestSchema, await context.readBody());
        const result = await voice.switchCharacter(request.character).catch(engineError);
        return json(result satisfies SwitchVoiceCharacterResponse);
      })
    ),
    route("POST", VOICE_TRANSCRIBE_PATH, (context) =>
      hearing(caller(context), async () => {
        const request = parseInput(TranscribeRequestSchema, await context.readBody());
        const wav = Buffer.from(request.audio, "base64");
        if (wav.byteLength > MAX_VOICE_AUDIO_BYTES)
          throw new ControlPlaneError("invalid", "The recording is too long.");
        const result = await voice.transcribe(wav, request.language).catch(engineError);
        return json(result satisfies TranscribeResponse);
      })
    ),
    route("POST", "/api/voice/speak", (context) =>
      speaking(caller(context), async () => {
        const request = parseInput(SpeakRequestSchema, await context.readBody());
        const result = await voice.speak(request.text, request.voice, request.emotion).catch(engineError);
        const body: SpeakResponse = {
          audio: Buffer.from(result.wav).toString("base64"),
          mimeType: "audio/wav",
          durationMs: result.durationMs
        };
        return json(body);
      })
    )
  ];
}
