import { useEffect, useRef, useState } from "react";
import {
  voiceStyleForEmotion, type BotVisualMood, type TranscribeLanguage, type VoiceCharacterId
} from "@requena-bots/shared";
import { useSpeechPause } from "../avatar/speechPause.js";
import { isCompanionModel, type Model } from "../preferences.js";
import type { VideoCharacterId } from "../avatar/manifest.js";
import { applyEvent, conversation, resumeConversation, type Conversation } from "../conversation.js";
import { DaemonError } from "../daemonClient.js";
import type { CallTarget, Workspace } from "../useWorkspace.js";
import { fromBase64, toBase64 } from "./audio.js";
import { createCall, createDictation, type Call, type CallState } from "./call.js";
import { createPlayer, openMicrophone } from "./devices.js";

export function voiceForVideoCharacter(character: VideoCharacterId): VoiceCharacterId {
  return character === "azusa-sleepy" ? "azusa" : character;
}

/** The voice a call uses: `requested`, or Azusa's for Mio when the Mac answered that it has no Mio. */
export function resolveCallVoiceCharacter(
  requested: VoiceCharacterId, availableIds: readonly VoiceCharacterId[] | null
): VoiceCharacterId {
  return requested === "mio" && availableIds !== null && !availableIds.includes("mio") ? "azusa" : requested;
}

/**
 * Picks the voice of a call and asks the Mac to load it before the first phrase. Never rejects, and
 * loads nothing once `signal` aborts.
 */
export async function preloadCallVoice(
  api: Partial<Pick<NonNullable<Workspace["api"]>, "voiceCharacters" | "switchVoiceCharacter">> | null,
  requested: VoiceCharacterId,
  signal?: AbortSignal
): Promise<VoiceCharacterId> {
  let effective = requested;
  if (requested === "mio") {
    const found = await api?.voiceCharacters?.().catch(() => null);
    effective = resolveCallVoiceCharacter(requested, found?.characters.map(({ id }) => id) ?? null);
  }
  if (signal?.aborted) return requested;
  void api?.switchVoiceCharacter?.(effective).catch(() => undefined);
  return effective;
}

/** The voice of a 3D model. Characters without their own voice use Azusa's. */
export function voiceFor(model: Model): VoiceCharacterId {
  return isCompanionModel(model) ? model : "azusa";
}

/** Companion mood for a call phase and the emotion of the current line. */
export function callMood(state: CallState | null): BotVisualMood {
  if (!state) return "idle";
  if (state.phase === "failed") return "error";
  if (state.phase === "transcribing" || state.phase === "thinking") return "thinking";
  if (state.phase === "lost") return "error";
  if (state.phase === "speaking") {
    const style = voiceStyleForEmotion(state.emotion);
    return style === "happy" ? "happy" : style === "annoyed" ? "working" : "idle";
  }
  return "idle";
}

const NO_MAC = "Conecta con tu Mac para usar la voz.";
const RETRY_MS = 1500;
const GIVE_UP_MS = 60_000;

function isOffline(error: unknown) {
  return error instanceof TypeError || (error instanceof DOMException && error.name === "TimeoutError") ||
    (error instanceof DaemonError && [502, 503, 504].includes(error.status ?? 0));
}

/** Asks the Mac for its health until it answers, for up to a minute. */
export async function waitForMac(health: () => Promise<unknown>, signal: AbortSignal) {
  const deadline = Date.now() + GIVE_UP_MS;
  while (!signal.aborted && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    if (signal.aborted) break;
    if (await health().then(() => true, () => false) && !signal.aborted) return;
  }
  throw new Error("Tu Mac no responde.");
}

function transcriber(w: Workspace) {
  return async (wav: Uint8Array, language: TranscribeLanguage) => {
    if (!w.api) throw new Error(NO_MAC);
    return (await w.api.transcribe(toBase64(wav), language)).text;
  };
}

/**
 * Voice call with the bot that is open when it starts: hands-free listening, local transcription, a
 * spoken reply in `character`'s voice and an AnalyserNode for lip sync. The turns also appear in the
 * chat of that bot, and `talk` holds what happened in the call, whatever chat is open meanwhile.
 */
export function useVoiceCall(
  w: Workspace, character: VoiceCharacterId, language: TranscribeLanguage = "auto", speechPauseDetection = true
) {
  const [state, setState] = useState<CallState | null>(null);
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);
  const isSpeechPaused = useSpeechPause(analyser, state?.phase === "speaking", { enabled: speechPauseDetection });
  const [talk, setTalk] = useState<Conversation | null>(null);
  const target = useRef<CallTarget | null>(null);
  const call = useRef<Call | null>(null);
  const preload = useRef<AbortController | null>(null);
  const latest = useRef(w);
  latest.current = w;
  function hangUp() {
    preload.current?.abort();
    call.current?.end();
  }
  useEffect(() => hangUp, []);
  function start() {
    hangUp();
    const { signal: ended } = (preload.current = new AbortController());
    const voice = preloadCallVoice(latest.current.api, character, ended);
    const line: CallTarget = { botId: latest.current.bot.id, session: latest.current.session };
    target.current = line;
    setTalk(line.session ? conversation(line.session) : null);
    const next = createCall({
      openMicrophone,
      createPlayer,
      language,
      transcribe: (wav, lang) => transcriber(latest.current)(wav, lang),
      async speak(text, emotion) {
        const api = latest.current.api;
        if (!api) throw new Error(NO_MAC);
        const effective = await voice;
        if (ended.aborted) throw new Error("La llamada ha terminado.");
        return fromBase64((await api.speak(text, effective, emotion)).audio);
      },
      async send(text, onEvent, signal) {
        const effective = await voice;
        if (signal.aborted || ended.aborted) return;
        await latest.current.callTurn(line, text, {
          voice: { character: effective }, signal,
          opened: (session) => setTalk((old) => old ?? conversation(session)),
          onEvent: (event) => {
            setTalk((old) => old && applyEvent(old, event));
            onEvent(event);
          }
        });
      },
      isOffline,
      async reconnect(signal) {
        const api = latest.current.api;
        if (!api) throw new Error(NO_MAC);
        await waitForMac(() => api.health(), signal);
      },
      onState(next) {
        setState(next);
        setAnalyser(call.current?.analyser ?? null);
      }
    });
    call.current = next;
    void next.start();
  }
  return {
    state,
    talk,
    target: target.current,
    analyser,
    isSpeechPaused,
    mood: callMood(state),
    active: state !== null && state.phase !== "ended" && state.phase !== "failed",
    start,
    end() {
      hangUp();
      call.current = null;
      setAnalyser(null);
    },
    mute: (muted: boolean) => call.current?.mute(muted),
    interrupt: () => call.current?.interrupt(),
    carryOn: () => call.current?.carryOn(),
    replay: (time: number) => void call.current?.replay(time),
    stopReplay: () => call.current?.stopReplay(),
    decide(...[record, action]: Parameters<Workspace["decide"]>): ReturnType<Workspace["decide"]> {
      const active = call.current;
      if (!active || action === "deny") return latest.current.decide(record, action);
      let decision: ReturnType<Workspace["decide"]> | undefined;
      void active.resume((onEvent) => {
        let resumed = false;
        return (decision = latest.current.decide(record, action, (event) => {
          setTalk((old) => old && applyEvent(resumed ? old : resumeConversation(old, record), event));
          resumed = true;
          onEvent(event);
        }));
      });
      return decision ?? latest.current.decide(record, action);
    },
    type: (text: string) => call.current?.ask(text)
  };
}

/** Push-to-talk dictation that returns the transcript for the composer. */
export function useDictation(w: Workspace, language: TranscribeLanguage = "auto") {
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [error, setError] = useState("");
  const latest = useRef(w);
  latest.current = w;
  const dictation = useRef(
    createDictation({ openMicrophone, language, transcribe: (wav, lang) => transcriber(latest.current)(wav, lang) })
  );
  useEffect(() => () => dictation.current.cancel(), []);
  return {
    recording,
    transcribing,
    error,
    get level() {
      return dictation.current.level;
    },
    async start() {
      setError("");
      try {
        await dictation.current.start();
        setRecording(true);
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : "No se puede usar el micrófono.");
      }
    },
    async stop(): Promise<string> {
      setRecording(false);
      setTranscribing(true);
      try {
        return await dictation.current.stop();
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : "No se ha podido transcribir.");
        return "";
      } finally {
        setTranscribing(false);
      }
    },
    cancel() {
      dictation.current.cancel();
      setRecording(false);
    }
  };
}
