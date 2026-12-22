import {
  createVoiceReplyParser,
  voiceStyleForEmotion,
  type AvatarEmotion,
  type ChatStreamEvent,
  type TranscribeLanguage,
  type VoiceEmotion,
  type VoiceReplyEvent
} from "@requena-bots/shared";
import { createVad, encodeWav, resample, SPEECH_RATE, waveform, wavWaveform, type VadOptions } from "./audio.js";
import type { Microphone, Player } from "./devices.js";
import { append, createTape, cutAt, endOf, WAIT_SECONDS, type Beat } from "./timeline.js";

export type CallPhase =
  | "connecting" | "listening" | "hearing" | "transcribing" | "thinking" | "speaking" | "lost" | "ended" | "failed";

export interface CallLine {
  readonly id: number;
  readonly role: "user" | "bot";
  readonly text: string;
  readonly spoken: string;
  readonly done: boolean;
}

/**
 * `playing` is the stretch that sounds now and the clock time when it was first heard. `replay` is set
 * while the owner listens to an earlier moment. `canCarryOn` means that the bot was cut off and can go on.
 */
export interface CallState {
  readonly phase: CallPhase;
  readonly lines: readonly CallLine[];
  readonly beats: readonly Beat[];
  readonly playing: { readonly beat: number; readonly since: number } | null;
  readonly replay: { readonly from: number; readonly since: number } | null;
  readonly canCarryOn: boolean;
  readonly emotion: AvatarEmotion;
  readonly muted: boolean;
  readonly level: number;
  readonly error: string;
}

/**
 * `isOffline` tells whether a failure means that the Mac cannot be reached. `reconnect` resolves when the
 * Mac answers again and rejects when it is not worth waiting any longer.
 */
export interface CallDeps {
  openMicrophone(onFrame: (frame: Float32Array) => void): Promise<Microphone>;
  createPlayer(onIdle: () => void): Player;
  transcribe(wav: Uint8Array, language: TranscribeLanguage): Promise<string>;
  speak(text: string, emotion: VoiceEmotion): Promise<Uint8Array<ArrayBuffer>>;
  send(text: string, onEvent: (event: ChatStreamEvent) => void, signal: AbortSignal): Promise<void>;
  onState(state: CallState): void;
  isOffline?(error: unknown): boolean;
  reconnect?(signal: AbortSignal): Promise<void>;
  language?: TranscribeLanguage;
  vad?: VadOptions;
}

export const INITIAL_CALL: CallState = {
  phase: "connecting", lines: [], beats: [], playing: null, replay: null, canCarryOn: false,
  emotion: "neutral", muted: false, level: 0, error: ""
};

const SECONDS_PER_TYPED_LETTER = 0.055;
const SECONDS_PER_SPOKEN_LETTER = 0.16;

function message(error: unknown) {
  return error instanceof Error ? error.message : "Algo ha fallado.";
}

const seconds = () => performance.now() / 1000;

interface Sentence {
  readonly line: number;
  readonly text: string;
  readonly style: VoiceEmotion;
}

/**
 * A hands-free voice call: listen with voice-activity detection, transcribe on the Mac, send the
 * text as a voice turn, show the Spanish subtitles as they stream and speak each Japanese sentence
 * as soon as it is complete, synthesising the next one while the current one plays. The audio stays
 * in memory until the call ends, so the owner can go back to any moment of it.
 */
export function createCall(deps: CallDeps) {
  let state: CallState = INITIAL_CALL;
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
  let unsaid: Sentence[] = [];
  let tail: { generation: number; sentences: Sentence[] } | null = null;
  let adopted: { from: number; to: number } | null = null;
  const closed = new AbortController();
  const tape = createTape();
  const player = deps.createPlayer(() => settle());
  let replayer: Player | undefined;
  let replays = 0;

  function set(patch: Partial<CallState>) {
    state = { ...state, ...patch };
    deps.onState(state);
  }

  const over = () => state.phase === "ended" || state.phase === "failed";

  function updateLine(id: number, change: (line: CallLine) => CallLine) {
    set({ lines: state.lines.map((line) => (line.id === id ? change(line) : line)) });
  }

  function settle() {
    if (over()) return;
    if (!streaming && pending === 0 && !player.playing) {
      vad?.reset();
      set({ phase: "listening", playing: null });
    }
  }

  async function reach<T>(task: () => Promise<T>, worthRetrying: () => boolean = () => true): Promise<T> {
    for (;;) {
      try {
        return await task();
      } catch (error) {
        if (over() || !worthRetrying() || !deps.reconnect || !deps.isOffline?.(error)) throw error;
        const before = state.phase;
        set({ phase: "lost" });
        await deps.reconnect(closed.signal).catch(() => { throw error; });
        if (state.phase === "lost") set({ phase: before === "lost" ? "thinking" : before });
        if (over() || !worthRetrying()) throw error;
      }
    }
  }

  function onFrame(frame: Float32Array) {
    if (!vad || !microphone) return;
    set({ level: microphone.level });
    if (state.muted || state.replay || (state.phase !== "listening" && state.phase !== "hearing")) return;
    const event = vad.push(frame);
    if (event?.type === "start") set({ phase: "hearing" });
    else if (event?.type === "discard") set({ phase: "listening" });
    else if (event?.type === "end") void heard(event.samples, microphone.rate);
  }

  async function heard(samples: Float32Array, rate: number) {
    const mine = generation;
    const speech = resample(samples, rate);
    const wav = encodeWav(speech);
    set({ phase: "transcribing" });
    let text = "";
    try {
      text = (await reach(() => deps.transcribe(wav, deps.language ?? "auto"), () => mine === generation)).trim();
    } catch (error) {
      if (mine === generation && !over()) set({ phase: "listening", error: message(error) });
      return;
    }
    if (mine !== generation || state.phase === "ended") return;
    if (!/[\p{L}\p{N}]/u.test(text)) {
      set({ phase: "listening" });
      return;
    }
    const wave = waveform(speech, SPEECH_RATE);
    await run((onEvent, signal) => deps.send(text, onEvent, signal), text, { wave, wav: new Uint8Array(wav) });
  }

  function began(sentence: Sentence, wav: Uint8Array<ArrayBuffer>) {
    const id = nextId++;
    const wave = wavWaveform(wav) ?? { seconds: sentence.text.length * SECONDS_PER_SPOKEN_LETTER, peaks: [] };
    tape.keep(id, wav, wave.seconds);
    set({
      beats: append(state.beats, { id, kind: "bot", line: sentence.line, spoken: sentence.text, ...wave }),
      playing: { beat: id, since: seconds() }
    });
  }

  function utter(sentence: Sentence, mine: number) {
    const audio = synthesis.then(() =>
      mine === generation ? reach(() => deps.speak(sentence.text, sentence.style), () => mine === generation) : null);
    synthesis = audio.catch(() => undefined);
    unsaid.push(sentence);
    pending++;
    speech = speech
      .then(async () => {
        const wav = await audio;
        if (mine !== generation || !wav) return;
        await player.enqueue(wav, {
          started: () => { if (mine === generation) began(sentence, wav); },
          finished: () => { unsaid = unsaid.filter((item) => item !== sentence); }
        });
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

  function say(event: VoiceReplyEvent, line: number, mine: number) {
    if (event.type === "emotion") set({ emotion: event.emotion });
    else if (event.type === "subtitle") updateLine(line, (l) => ({ ...l, text: l.text + event.text }));
    else {
      updateLine(line, (l) => ({ ...l, spoken: l.spoken ? l.spoken + " " + event.text : event.text }));
      utter({ line, text: event.text, style: voiceStyleForEmotion(state.emotion) }, mine);
    }
  }

  function overhear(event: VoiceReplyEvent, line: number, mine: number) {
    if (tail?.generation !== mine) return;
    if (event.type === "subtitle") updateLine(line, (l) => ({ ...l, text: l.text + event.text }));
    else if (event.type !== "emotion") {
      updateLine(line, (l) => ({ ...l, spoken: l.spoken ? l.spoken + " " + event.text : event.text }));
      tail.sentences.push({ line, text: event.text, style: voiceStyleForEmotion(state.emotion) });
      set({ canCarryOn: true });
    }
  }

  async function ask(text: string) {
    await run((onEvent, signal) => deps.send(text, onEvent, signal), text);
  }

  async function run(
    send: (onEvent: (event: ChatStreamEvent) => void, signal: AbortSignal) => Promise<unknown>,
    text?: string,
    voice?: { wave: { seconds: number; peaks: readonly number[] }; wav: Uint8Array<ArrayBuffer> }
  ) {
    const before = previous;
    let finished: () => void = () => {};
    previous = new Promise((resolve) => (finished = resolve));
    const mine = generation;
    const user = nextId++;
    const bot = nextId++;
    stopReplay();
    tail = null;
    adopted = null;
    unsaid = [];
    let beats = state.beats;
    if (text !== undefined) {
      const said = nextId++;
      if (voice) tape.keep(said, voice.wav, voice.wave.seconds);
      const wave = voice?.wave ?? { seconds: Math.min(2.4, Math.max(0.9, text.length * SECONDS_PER_TYPED_LETTER)), peaks: [] };
      beats = append(beats, { id: said, kind: "you", line: user, spoken: text, ...wave });
    }
    beats = append(beats, { id: nextId++, kind: "wait", line: bot, spoken: "", seconds: WAIT_SECONDS, peaks: [] });
    set({
      phase: "thinking",
      emotion: "neutral",
      error: "",
      canCarryOn: false,
      playing: null,
      beats,
      lines: [
        ...state.lines,
        ...(text === undefined ? [] : [{ id: user, role: "user" as const, text, spoken: "", done: true }]),
        { id: bot, role: "bot", text: "", spoken: "", done: false }
      ]
    });
    let parser = createVoiceReplyParser();
    turn = new AbortController();
    const { signal } = turn;
    streaming = true;
    let started = false;
    const reader = (event: ChatStreamEvent) => {
      if (event.type === "turn_started") started = true;
      const live = mine === generation || (adopted?.from === mine && adopted.to === generation);
      if (!live && tail?.generation !== mine) return;
      const take = (e: VoiceReplyEvent) => live ? say(e, bot, generation) : overhear(e, bot, mine);
      if (event.type === "text_delta") for (const e of parser.feed(event.text)) take(e);
      else if (event.type === "tool_result" || event.type === "turn_completed") {
        for (const e of parser.end()) take(e);
        parser = createVoiceReplyParser();
      }
      if (event.type === "tool_result" || event.type === "turn_started")
        updateLine(bot, (l) => (l.text && !l.text.endsWith("\n") ? { ...l, text: l.text + "\n" } : l));
      if (event.type === "error" && live) set({ error: event.message });
    };
    try {
      if (text !== undefined) await before;
      if (mine !== generation || state.phase === "ended") return;
      await reach(() => send(reader, signal), () => text !== undefined && !started && mine === generation);
    } catch (error) {
      if (mine === generation && !signal.aborted) set({ error: message(error) });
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

  function heardSoFar() {
    const beat = state.beats.find((item) => item.id === state.playing?.beat);
    if (!beat || !state.playing) return endOf(state.beats);
    return Math.min(beat.at + beat.seconds, beat.at + Math.max(0.2, seconds() - state.playing.since));
  }

  function interrupt() {
    const cut = state.phase === "speaking" || state.phase === "thinking";
    const beats = state.playing ? cutAt(state.beats, heardSoFar()) : state.beats;
    if (cut) tail = { generation: adopted?.to === generation ? adopted.from : generation, sentences: unsaid };
    adopted = null;
    generation++;
    player.stop();
    streaming = false;
    pending = 0;
    unsaid = [];
    speech = Promise.resolve();
    set({
      beats, playing: null, canCarryOn: !!tail?.sentences.length,
      lines: state.lines.map((line) => ({ ...line, done: true }))
    });
    settle();
  }

  function carryOn() {
    const rest = tail;
    if (!rest || state.phase !== "listening") return;
    tail = null;
    const mine = generation;
    adopted = { from: rest.generation, to: mine };
    set({ canCarryOn: false });
    if (!rest.sentences.length) return;
    set({ phase: "thinking" });
    for (const sentence of rest.sentences) utter(sentence, mine);
  }

  function stopReplay() {
    replays++;
    if (!state.replay) return;
    replayer?.stop();
    set({ replay: null });
  }

  async function replay(time: number) {
    if (over()) return;
    const mine = ++replays;
    if (state.phase === "speaking" || state.phase === "thinking") interrupt();
    if (state.phase !== "listening" && state.phase !== "hearing") return;
    replayer ??= deps.createPlayer(() => { if (state.replay) set({ replay: null }); });
    replayer.stop();
    vad?.reset();
    const clips = state.beats.filter((beat) => beat.at + beat.seconds > time && tape.get(beat.id));
    const first = clips[0];
    if (!first) return set({ replay: null });
    const from = Math.max(time, first.at);
    set({ replay: { from, since: seconds() }, phase: "listening" });
    for (const [index, beat] of clips.entries()) {
      const wav = tape.get(beat.id);
      if (!wav || !state.replay || mine !== replays) return;
      const offset = index ? 0 : from - beat.at;
      await replayer.enqueue(wav, {
        from: offset,
        started: () => { if (state.replay) set({ replay: { from: beat.at + offset, since: seconds() } }); }
      });
    }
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
    carryOn,
    replay,
    stopReplay,
    end() {
      interrupt();
      stopReplay();
      closed.abort();
      turn?.abort();
      microphone?.stop();
      microphone = undefined;
      player.close();
      replayer?.close();
      tape.erase();
      tail = null;
      set({ phase: "ended", level: 0, canCarryOn: false });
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
