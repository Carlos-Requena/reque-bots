import {
  createVoiceReplyParser,
  voiceStyleForEmotion,
  type AvatarEmotion,
  type ChatStreamEvent,
  type TranscribeLanguage,
  type VoiceEmotion,
  type VoiceReplyEvent
} from "@requena-bots/shared";
import { createVad, encodeWav, resample, type VadOptions } from "./audio.js";
import type { Microphone, Player } from "./devices.js";

export type CallPhase = "connecting" | "listening" | "hearing" | "transcribing" | "thinking" | "speaking" | "ended" | "failed";

export interface CallLine {
  readonly id: number;
  readonly role: "user" | "bot";
  readonly text: string;
  readonly spoken: string;
  readonly done: boolean;
}

export interface CallState {
  readonly phase: CallPhase;
  readonly lines: readonly CallLine[];
  readonly emotion: AvatarEmotion;
  readonly muted: boolean;
  readonly level: number;
  readonly error: string;
}

export interface CallDeps {
  openMicrophone(onFrame: (frame: Float32Array) => void): Promise<Microphone>;
  createPlayer(onIdle: () => void): Player;
  transcribe(wav: Uint8Array, language: TranscribeLanguage): Promise<string>;
  speak(text: string, emotion: VoiceEmotion): Promise<Uint8Array<ArrayBuffer>>;
  send(text: string, onEvent: (event: ChatStreamEvent) => void, signal: AbortSignal): Promise<void>;
  onState(state: CallState): void;
  language?: TranscribeLanguage;
  vad?: VadOptions;
}

const INITIAL: CallState = { phase: "connecting", lines: [], emotion: "neutral", muted: false, level: 0, error: "" };

function message(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong.";
}

/**
 * A hands-free voice call: listen with voice-activity detection, transcribe on the Mac, send the
 * text as a voice turn, show the Spanish subtitles as they stream and speak each Japanese sentence
 * as soon as it is complete, synthesising the next one while the current one plays.
 */
export function createCall(deps: CallDeps) {
  let state: CallState = INITIAL;
  let microphone: Microphone | undefined;
  let vad: ReturnType<typeof createVad> | undefined;
  let turn: AbortController | undefined;
  let speech: Promise<void> = Promise.resolve();
  let synthesis: Promise<unknown> = Promise.resolve();
  let previous: Promise<void> = Promise.resolve();
  let pending = 0;
  let streaming = false;
  let nextId = 1;
  let generation = 0;
  const player = deps.createPlayer(() => settle());

  function set(patch: Partial<CallState>) {
    state = { ...state, ...patch };
    deps.onState(state);
  }

  function updateLine(id: number, change: (line: CallLine) => CallLine) {
    set({ lines: state.lines.map((line) => (line.id === id ? change(line) : line)) });
  }

  function settle() {
    if (state.phase === "ended" || state.phase === "failed") return;
    if (!streaming && pending === 0 && !player.playing) {
      vad?.reset();
      set({ phase: "listening" });
    }
  }

  function onFrame(frame: Float32Array) {
    if (!vad || !microphone) return;
    set({ level: microphone.level });
    if (state.muted || (state.phase !== "listening" && state.phase !== "hearing")) return;
    const event = vad.push(frame);
    if (event?.type === "start") set({ phase: "hearing" });
    else if (event?.type === "discard") set({ phase: "listening" });
    else if (event?.type === "end") void heard(event.samples, microphone.rate);
  }

  async function heard(samples: Float32Array, rate: number) {
    const mine = generation;
    set({ phase: "transcribing" });
    let text = "";
    try {
      text = (await deps.transcribe(encodeWav(resample(samples, rate)), deps.language ?? "auto")).trim();
    } catch (error) {
      if (mine === generation) set({ phase: "listening", error: message(error) });
      return;
    }
    if (mine !== generation || state.phase === "ended") return;
    if (!/[\p{L}\p{N}]/u.test(text)) {
      set({ phase: "listening" });
      return;
    }
    await ask(text);
  }

  function say(event: VoiceReplyEvent, line: number, mine: number) {
    if (event.type === "emotion") set({ emotion: event.emotion });
    else if (event.type === "subtitle") updateLine(line, (l) => ({ ...l, text: l.text + event.text }));
    else {
      updateLine(line, (l) => ({ ...l, spoken: l.spoken ? l.spoken + " " + event.text : event.text }));
      const style = voiceStyleForEmotion(state.emotion);
      const audio = synthesis.then(() => (mine === generation ? deps.speak(event.text, style) : null));
      synthesis = audio.catch(() => undefined);
      pending++;
      speech = speech
        .then(async () => {
          const wav = await audio;
          if (mine !== generation || !wav) return;
          await player.enqueue(wav);
          if (mine === generation) set({ phase: "speaking" });
        })
        .catch((error: unknown) => {
          if (mine === generation) set({ error: message(error) });
        })
        .finally(() => {
          if (mine !== generation) return;
          pending--;
          settle();
        });
    }
  }

  async function ask(text: string) {
    await run((onEvent, signal) => deps.send(text, onEvent, signal), text);
  }

  async function run(send: (onEvent: (event: ChatStreamEvent) => void, signal: AbortSignal) => Promise<unknown>, text?: string) {
    const before = previous;
    let finished: () => void = () => {};
    previous = new Promise((resolve) => (finished = resolve));
    const mine = generation;
    const user = nextId++;
    const bot = nextId++;
    set({
      phase: "thinking",
      emotion: "neutral",
      error: "",
      lines: [
        ...state.lines,
        ...(text === undefined ? [] : [{ id: user, role: "user" as const, text, spoken: "", done: true }]),
        { id: bot, role: "bot", text: "", spoken: "", done: false }
      ]
    });
    let parser = createVoiceReplyParser();
    turn = new AbortController();
    streaming = true;
    try {
      if (text !== undefined) await before;
      if (mine !== generation || state.phase === "ended") return;
      await send(
        (event) => {
          if (mine !== generation) return;
          if (event.type === "text_delta") for (const e of parser.feed(event.text)) say(e, bot, mine);
          else if (event.type === "tool_result" || event.type === "turn_completed") {
            for (const e of parser.end()) say(e, bot, mine);
            parser = createVoiceReplyParser();
          }
          if (event.type === "tool_result" || event.type === "turn_started")
            updateLine(bot, (l) => (l.text && !l.text.endsWith("\n") ? { ...l, text: l.text + "\n" } : l));
          if (event.type === "error") set({ error: event.message });
        },
        turn.signal
      );
    } catch (error) {
      if (mine === generation && !turn.signal.aborted) set({ error: message(error) });
    } finally {
      finished();
      if (mine === generation) {
        streaming = false;
        if (text === undefined) set({ lines: state.lines.filter((l) => l.id !== bot || l.text || l.spoken) });
        updateLine(bot, (l) => ({ ...l, done: true }));
        settle();
      }
    }
  }

  function interrupt() {
    generation++;
    player.stop();
    streaming = false;
    pending = 0;
    speech = Promise.resolve();
    set({ lines: state.lines.map((line) => ({ ...line, done: true })) });
    settle();
  }

  return {
    get state() {
      return state;
    },
    get analyser() {
      return player.analyser;
    },
    async start() {
      deps.onState(state);
      try {
        player.unlock?.();
        const opened = await deps.openMicrophone(onFrame);
        if (state.phase === "ended") {
          opened.stop();
          player.close();
          return;
        }
        microphone = opened;
        vad = createVad(opened.rate, deps.vad);
        set({ phase: "listening" });
      } catch (error) {
        player.close();
        set({ phase: "failed", error: message(error) });
      }
    },
    mute(muted: boolean) {
      vad?.reset();
      set({ muted, phase: muted && state.phase === "hearing" ? "listening" : state.phase });
    },
    ask,
    async resume(send: (onEvent: (event: ChatStreamEvent) => void) => Promise<unknown>) {
      interrupt();
      await run(send);
    },
    interrupt,
    end() {
      interrupt();
      turn?.abort();
      microphone?.stop();
      microphone = undefined;
      player.close();
      set({ phase: "ended", level: 0 });
    }
  };
}

export type Call = ReturnType<typeof createCall>;

/** Longest dictation kept: under the daemon's 6 MiB WAV limit at 16 kHz mono. */
export const MAX_DICTATION_SECONDS = 170;

/** Push-to-talk dictation for the composer: record until `stop`, then transcribe on the Mac (at most `MAX_DICTATION_SECONDS`). */
export function createDictation(deps: Pick<CallDeps, "openMicrophone" | "transcribe" | "language">) {
  let microphone: Microphone | undefined;
  let frames: Float32Array[] = [];
  let captured = 0;
  return {
    get recording() {
      return microphone !== undefined;
    },
    get level() {
      return microphone?.level ?? 0;
    },
    async start() {
      frames = [];
      captured = 0;
      microphone = await deps.openMicrophone((frame) => {
        if (!microphone || captured >= microphone.rate * MAX_DICTATION_SECONDS) return;
        frames.push(frame);
        captured += frame.length;
      });
    },
    async stop(): Promise<string> {
      const mic = microphone;
      microphone = undefined;
      if (!mic) return "";
      mic.stop();
      const samples = new Float32Array(frames.reduce((n, f) => n + f.length, 0));
      let offset = 0;
      for (const frame of frames) {
        samples.set(frame, offset);
        offset += frame.length;
      }
      frames = [];
      if (samples.length < mic.rate * 0.25) return "";
      return (await deps.transcribe(encodeWav(resample(samples, mic.rate)), deps.language ?? "auto")).trim();
    },
    cancel() {
      microphone?.stop();
      microphone = undefined;
      frames = [];
    }
  };
}
