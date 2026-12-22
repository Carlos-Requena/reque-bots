import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatStreamEvent } from "@requena-bots/shared";
import { createVad, encodeWav, fromBase64, resample, toBase64 } from "./audio.js";
import { createCall, createDictation, INITIAL_CALL, MAX_DICTATION_SECONDS, type CallDeps, type CallState } from "./call.js";
import { createPlayer, openMicrophone, type Player } from "./devices.js";
import { append, beatAt, createTape, cutAt, endOf, progressAt, type Beat } from "./timeline.js";
import { callMood, preloadCallVoice, resolveCallVoiceCharacter, voiceFor, waitForMac } from "./useVoice.js";

const RATE = 48_000;
const frame = (amplitude: number, size = 2048) =>
  Float32Array.from({ length: size }, (_, i) => amplitude * Math.sin((i / size) * Math.PI * 40));

describe("audio helpers", () => {
  it("resamples to 16 kHz and encodes 16-bit mono WAV that round-trips through base64", () => {
    const samples = resample(frame(0.5, 4800), RATE);
    expect(samples.length).toBe(1600);
    const wav = encodeWav(samples);
    expect(String.fromCharCode(...wav.subarray(0, 4))).toBe("RIFF");
    expect(new DataView(wav.buffer).getUint32(24, true)).toBe(16_000);
    expect(wav.byteLength).toBe(44 + 1600 * 2);
    expect([...fromBase64(toBase64(wav))]).toEqual([...wav]);
  });

  it("detects an utterance after silence and ignores a click", () => {
    const vad = createVad(RATE);
    for (let i = 0; i < 20; i++) expect(vad.push(frame(0.002))).toBeNull();
    expect(vad.push(frame(0.3))).toBeNull();
    expect(vad.push(frame(0.3))).toBeNull();
    expect(vad.push(frame(0.3))).toEqual({ type: "start" });
    for (let i = 0; i < 10; i++) vad.push(frame(0.3));
    let end = null;
    for (let i = 0; i < 30 && !end; i++) end = vad.push(frame(0.001));
    expect(end?.type).toBe("end");
    expect(end && end.type === "end" ? end.samples.length / RATE : 0).toBeGreaterThan(0.5);
    for (let i = 0; i < 3; i++) vad.push(frame(0.3));
    let click = null;
    for (let i = 0; i < 30 && !click; i++) click = vad.push(frame(0.001));
    expect(click).toEqual({ type: "discard" });
  });
});

function fakePlayer(onIdle: () => void, log: string[]): Player {
  let playing = 0;
  return {
    analyser: null,
    get playing() {
      return playing > 0;
    },
    async enqueue(wav) {
      playing++;
      log.push("play:" + new TextDecoder().decode(wav));
      setTimeout(() => {
        playing--;
        if (playing === 0) onIdle();
      }, 5);
    },
    stop() {
      playing = 0;
      log.push("stop");
    },
    close() {
      log.push("close");
    }
  };
}

const reply = ["[EMOTION]: happy\n[JP]: はい！", "了解です。\n[ES]: ¡Sí! ", "Entendido."];

function setup(options: { transcript?: string; events?: (onEvent: (e: ChatStreamEvent) => void) => Promise<void> } = {}) {
  const log: string[] = [];
  const states: CallState[] = [];
  let feed: (frame: Float32Array) => void = () => {};
  const call = createCall({
    async openMicrophone(onFrame) {
      feed = onFrame;
      return { rate: RATE, level: 0.1, stop: () => log.push("mic:stop") };
    },
    createPlayer: (onIdle) => fakePlayer(onIdle, log),
    async transcribe(wav, language) {
      log.push(`transcribe:${wav.byteLength > 44}:${language}`);
      return options.transcript ?? "hola, ¿qué tal?";
    },
    async speak(text, emotion) {
      log.push(`speak:${emotion}:${text}`);
      return new TextEncoder().encode(text);
    },
    async send(text, onEvent) {
      log.push("send:" + text);
      if (options.events) return options.events(onEvent);
      for (const text of reply) onEvent({ type: "text_delta", text } as ChatStreamEvent);
      onEvent({ type: "turn_completed" } as ChatStreamEvent);
    },
    onState: (state) => {
      if (state.phase === "speaking" && states.at(-1)?.phase !== "speaking") log.push("state:speaking");
      states.push(state);
    },
    language: "es"
  });
  const speakUp = () => {
    for (let i = 0; i < 10; i++) feed(frame(0.001));
    for (let i = 0; i < 12; i++) feed(frame(0.3));
    for (let i = 0; i < 30; i++) feed(frame(0.001));
  };
  return { call, log, states, speakUp };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 40));

describe("call voice", () => {
  const listing = (...ids: readonly string[]) => async () => ({
    activeCharacter: "azusa",
    characters: ids.map((id) => ({
      id, displayName: id, rvcEnabled: false, fallbackDirectTtsEnabled: false, ready: true, detail: ""
    }))
  });

  it("falls back to Azusa only for a Mio the Mac does not have", () => {
    expect(resolveCallVoiceCharacter("mio", ["azusa"])).toBe("azusa");
    expect(resolveCallVoiceCharacter("mio", ["azusa", "mio"])).toBe("mio");
    expect(resolveCallVoiceCharacter("mio", null)).toBe("mio");
    expect(resolveCallVoiceCharacter("mihari", ["azusa"])).toBe("mihari");
  });

  it("preloads the effective voice without waiting for the model or failing the call", async () => {
    const switchVoiceCharacter = vi.fn(() => new Promise<never>(() => {}));
    expect(await preloadCallVoice({ voiceCharacters: listing("azusa"), switchVoiceCharacter }, "mio")).toBe("azusa");
    expect(switchVoiceCharacter).toHaveBeenCalledExactlyOnceWith("azusa");
    const failing = vi.fn().mockRejectedValue(new Error("offline"));
    expect(await preloadCallVoice({ voiceCharacters: failing, switchVoiceCharacter: failing }, "mio")).toBe("mio");
    expect(await preloadCallVoice({}, "mihari")).toBe("mihari");
    expect(await preloadCallVoice(null, "azusa")).toBe("azusa");
  });

  it("reads the character list only for Mio", async () => {
    const voiceCharacters = vi.fn(listing("azusa"));
    const switchVoiceCharacter = vi.fn().mockRejectedValue(new Error("no RVC"));
    expect(await preloadCallVoice({ voiceCharacters, switchVoiceCharacter }, "mihari")).toBe("mihari");
    expect(voiceCharacters).not.toHaveBeenCalled();
    expect(switchVoiceCharacter).toHaveBeenCalledExactlyOnceWith("mihari");
  });

  it.each(["mio", "mihari"])("loads no model for a call with %s that already ended", async (requested) => {
    const switchVoiceCharacter = vi.fn().mockRejectedValue(new Error("no RVC"));
    const ended = new AbortController();
    if (requested === "mihari") ended.abort();
    const voice = preloadCallVoice({ voiceCharacters: listing("azusa"), switchVoiceCharacter }, requested, ended.signal);
    ended.abort();
    expect(await voice).toBe(requested);
    expect(switchVoiceCharacter).not.toHaveBeenCalled();
  });
});

describe("voice call", () => {
  it("listens, transcribes, sends a voice turn, subtitles and speaks each sentence in order", async () => {
    const { call, log, states, speakUp } = setup();
    await call.start();
    expect(call.state.phase).toBe("listening");
    speakUp();
    await settle();
    expect(log.indexOf("play:はい！")).toBeLessThan(log.indexOf("state:speaking"));
    expect(log.filter((entry) => !entry.startsWith("state:"))).toEqual([
      "transcribe:true:es",
      "send:hola, ¿qué tal?",
      "speak:happy:はい！",
      "play:はい！",
      "speak:happy:了解です。",
      "play:了解です。"
    ]);
    const [user, bot] = call.state.lines;
    expect(user).toMatchObject({ role: "user", text: "hola, ¿qué tal?" });
    expect(bot).toMatchObject({ role: "bot", text: "¡Sí! Entendido.", spoken: "はい！ 了解です。", done: true });
    expect(states.map((s) => s.phase)).toEqual(expect.arrayContaining(["hearing", "transcribing", "thinking", "speaking"]));
    expect(call.state.phase).toBe("listening");
    expect(call.state.emotion).toBe("happy");

    call.end();
    expect(log.slice(-3)).toEqual(["stop", "mic:stop", "close"]);
    expect(call.state.phase).toBe("ended");
  });

  it("speaks and subtitles the reply that follows a tool result", async () => {
    const { call, log } = setup({
      async events(onEvent) {
        const say = (text: string) => onEvent({ type: "text_delta", text } as ChatStreamEvent);
        say("[EMOTION]: neutral\n[JP]: 見てみるね。\n[ES]: Voy a mirar.\n```requena-action\n{}\n```");
        onEvent({ type: "tool_result" } as ChatStreamEvent);
        say("[EMOTION]: happy\n[JP]: 三通あるよ。\n[ES]: Tienes tres correos.");
        onEvent({ type: "turn_completed" } as ChatStreamEvent);
      }
    });
    await call.start();
    await call.ask("¿Tengo correos?");
    await settle();
    expect(log.filter((entry) => entry.startsWith("speak:"))).toEqual([
      "speak:neutral:見てみるね。", "speak:happy:三通あるよ。"
    ]);
    expect(call.state.lines.at(-1)?.text).toBe("Voy a mirar.\nTienes tres correos.");
    expect(call.state).toMatchObject({ phase: "listening", emotion: "happy" });
  });

  it("speaks a turn that resumes after an approval, without a new user line", async () => {
    const { call, log } = setup();
    await call.start();
    await call.ask("manda el correo");
    await settle();
    await call.resume(async (onEvent) => {
      onEvent({ type: "tool_result" } as ChatStreamEvent);
      onEvent({ type: "text_delta", text: "[EMOTION]: happy\n[JP]: 送ったよ。\n[ES]: Enviado." } as ChatStreamEvent);
      onEvent({ type: "turn_completed" } as ChatStreamEvent);
    });
    await settle();
    expect(log).toContain("play:送ったよ。");
    expect(call.state.lines.map(({ role }) => role)).toEqual(["user", "bot", "bot"]);
    expect(call.state.lines.at(-1)).toMatchObject({ text: "Enviado.", done: true });
    expect(call.state.phase).toBe("listening");
  });

  it("starts a resumed turn at once, even if the call ends right after", async () => {
    const { call } = setup();
    await call.start();
    await call.ask("manda el correo");
    await settle();
    const send = vi.fn(async () => {});
    const resumed = call.resume(send);
    expect(send).toHaveBeenCalledOnce();
    call.end();
    await resumed;
    expect(send).toHaveBeenCalledOnce();
    expect(call.state.phase).toBe("ended");
  });

  it("keeps the last subtitle when an approval cannot be sent", async () => {
    const { call } = setup();
    await call.start();
    await call.ask("manda el correo");
    await settle();
    await call.resume(() => Promise.reject(new Error("Conflict")));
    expect(call.state).toMatchObject({ phase: "listening", error: "Conflict" });
    expect(call.state.lines.at(-1)?.text).toBe("¡Sí! Entendido.");
  });

  it("separates the subtitles of two bots in a handoff", async () => {
    const { call } = setup({
      async events(onEvent) {
        for (const text of ["[ES]: Te paso con Mihari.", "[ES]: ¡Claro!"]) {
          onEvent({ type: "turn_started" } as ChatStreamEvent);
          onEvent({ type: "text_delta", text } as ChatStreamEvent);
          onEvent({ type: "turn_completed" } as ChatStreamEvent);
        }
      }
    });
    await call.start();
    await call.ask("hola");
    expect(call.state.lines.at(-1)?.text).toBe("Te paso con Mihari.\n¡Claro!");
  });

  it("keeps the 33-tag emotion for the companion, speaks its VOICEVOX style and resets it on the next turn", async () => {
    let tag = "celebrate";
    const { call, log, states } = setup({
      events: async (onEvent) => {
        onEvent({ type: "text_delta", text: `[EMOTION]: ${tag}\n[JP]: はい。\n[ES]: Sí.` } as ChatStreamEvent);
        onEvent({ type: "turn_completed" } as ChatStreamEvent);
      }
    });
    const spoken = () => log.filter((entry) => entry.startsWith("speak:")).at(-1);
    await call.start();
    await call.ask("¡Lo logramos!");
    await settle();
    expect(call.state.emotion).toBe("celebrate");
    expect(spoken()).toBe("speak:happy:はい。");

    tag = "furious";
    const turn = call.ask("¿Otra vez?");
    expect(call.state).toMatchObject({ phase: "thinking", emotion: "neutral" });
    await turn;
    await settle();
    expect(call.state.emotion).toBe("furious");
    expect(spoken()).toBe("speak:annoyed:はい。");

    tag = "tired";
    states.length = 0;
    await call.ask("¿Cansada?");
    await settle();
    expect(states.find((s) => s.phase === "thinking")?.emotion).toBe("neutral");
    expect(call.state.emotion).toBe("tired");
    expect(spoken()).toBe("speak:shy:はい。");

    tag = "ecstatic";
    await call.ask("¿Y ahora?");
    await settle();
    expect(call.state.emotion).toBe("neutral");
    expect(spoken()).toBe("speak:neutral:はい。");
  });

  it("ignores empty transcripts and audio while muted", async () => {
    const { call, log, speakUp } = setup({ transcript: " … " });
    await call.start();
    speakUp();
    await settle();
    expect(log).toEqual(["transcribe:true:es"]);
    call.mute(true);
    speakUp();
    await settle();
    expect(log).toEqual(["transcribe:true:es"]);
    expect(call.state.phase).toBe("listening");
  });

  it("stops speaking and drops late events when interrupted", async () => {
    let late: (e: ChatStreamEvent) => void = () => {};
    const { call, log } = setup({
      events: async (onEvent) => {
        late = onEvent;
        onEvent({ type: "text_delta", text: "[JP]: ひとつめ。" } as ChatStreamEvent);
      }
    });
    await call.start();
    await call.ask("cuenta algo");
    call.interrupt();
    late({ type: "text_delta", text: "ふたつめ。\n" } as ChatStreamEvent);
    await settle();
    expect(log.filter((entry) => entry.startsWith("speak:"))).toEqual([]);
    expect(log).toContain("stop");
    expect(call.state.phase).toBe("listening");
  });

  it("closes a microphone that opens after the call already ended", async () => {
    const log: string[] = [];
    let grant: () => void = () => {};
    const call = createCall({
      openMicrophone: () =>
        new Promise((resolve) => {
          grant = () => resolve({ rate: RATE, level: 0, stop: () => log.push("mic:stop") });
        }),
      createPlayer: (onIdle) => fakePlayer(onIdle, log),
      transcribe: async () => "",
      speak: async () => new Uint8Array(new ArrayBuffer(0)),
      send: async () => {},
      onState: () => {}
    });
    const started = call.start();
    call.end();
    grant();
    await started;
    expect(log).toContain("mic:stop");
    expect(call.state.phase).toBe("ended");
  });

  it("does not let synthesis from an interrupted reply stall the next one", async () => {
    const slow: { release: () => void }[] = [];
    let turn = 0;
    const log: string[] = [];
    const call = createCall({
      async openMicrophone() {
        return { rate: RATE, level: 0, stop: () => {} };
      },
      createPlayer: (onIdle) => fakePlayer(onIdle, log),
      transcribe: async () => "",
      speak: (text) =>
        turn === 1
          ? new Promise((resolve) => slow.push({ release: () => resolve(new TextEncoder().encode(text)) }))
          : Promise.resolve(new TextEncoder().encode(text)),
      async send(_text, onEvent) {
        turn++;
        onEvent({ type: "text_delta", text: "[JP]: いち。に。\n" } as ChatStreamEvent);
        onEvent({ type: "turn_completed" } as ChatStreamEvent);
      },
      onState: () => {}
    });
    await call.start();
    await call.ask("primera");
    call.interrupt();
    await call.ask("segunda");
    for (const item of slow) item.release();
    await settle();
    expect(call.state.phase).toBe("listening");
  });

  it("reports a missing microphone instead of throwing", async () => {
    const call = createCall({
      openMicrophone: () => Promise.reject(new Error("Permission denied")),
      createPlayer: (onIdle) => fakePlayer(onIdle, []),
      transcribe: async () => "",
      speak: async () => new Uint8Array(new ArrayBuffer(0)),
      send: async () => {},
      onState: () => {}
    });
    await call.start();
    expect(call.state).toMatchObject({ phase: "failed", error: "Permission denied" });
    expect(callMood(call.state)).toBe("error");
  });
});

describe("dictation and mapping", () => {
  it("records until stopped and skips taps that are too short", async () => {
    let feed: (frame: Float32Array) => void = () => {};
    const dictation = createDictation({
      async openMicrophone(onFrame) {
        feed = onFrame;
        return { rate: RATE, level: 0, stop: () => {} };
      },
      transcribe: async (wav) => `heard ${wav.byteLength}`
    });
    await dictation.start();
    feed(frame(0.2, 2400));
    expect(await dictation.stop()).toBe("");
    await dictation.start();
    for (let i = 0; i < 24; i++) feed(frame(0.2));
    expect(await dictation.stop()).toBe(`heard ${44 + Math.round((24 * 2048) / 3) * 2}`);
  });

  it("maps models to voices and call phases to companion moods", () => {
    expect(voiceFor("mahiro")).toBe("mahiro");
    expect(voiceFor("megumin")).toBe("azusa");
    expect(callMood(null)).toBe("idle");
    const base: CallState = { ...INITIAL_CALL, phase: "thinking" };
    expect(callMood(base)).toBe("thinking");
    expect(callMood({ ...base, phase: "speaking", emotion: "happy" })).toBe("happy");
    expect(callMood({ ...base, phase: "speaking", emotion: "celebrate" })).toBe("happy");
    expect(callMood({ ...base, phase: "speaking", emotion: "furious" })).toBe("working");
    expect(callMood({ ...base, phase: "speaking", emotion: "cry" })).toBe("idle");
    expect(callMood({ ...base, phase: "listening", emotion: "love" })).toBe("idle");
    expect(callMood({ ...base, phase: "lost" })).toBe("error");
  });
});

describe("audit regressions", () => {
  it("cuts an utterance with pauses at the 30 s cap", () => {
    const vad = createVad(RATE);
    for (let i = 0; i < 10; i++) vad.push(frame(0.001));
    let cut = null;
    let frames = 0;
    while ((!cut || cut.type === "start") && frames < 2000) {
      cut = vad.push(frame(frames % 20 < 12 ? 0.3 : 0.001));
      frames++;
    }
    expect(cut?.type).toBe("end");
    expect(((frames * 2048) / RATE) * 1000).toBeLessThan(31_000);
  });

  it("handles a failed second sentence without an unhandled rejection", async () => {
    const rejections: unknown[] = [];
    const listener = (reason: unknown) => rejections.push(reason);
    process.on("unhandledRejection", listener);
    let first: (value: Uint8Array<ArrayBuffer>) => void = () => {};
    const call = createCall({
      async openMicrophone() {
        return { rate: RATE, level: 0, stop: () => {} };
      },
      createPlayer: (onIdle) => fakePlayer(onIdle, []),
      transcribe: async () => "",
      speak: (text) =>
        text.startsWith("いち")
          ? new Promise((resolve) => (first = resolve))
          : Promise.reject(new Error("VOICEVOX answered 500.")),
      async send(_text, onEvent) {
        onEvent({ type: "text_delta", text: "[JP]: いち。に。\n" } as ChatStreamEvent);
        onEvent({ type: "turn_completed" } as ChatStreamEvent);
      },
      onState: () => {}
    });
    await call.start();
    await call.ask("hola");
    await settle();
    first(new TextEncoder().encode("いち"));
    await settle();
    process.off("unhandledRejection", listener);
    expect(rejections).toEqual([]);
    expect(call.state.error).toBe("VOICEVOX answered 500.");
    expect(call.state.phase).toBe("listening");
  });

  it("waits for an interrupted turn to finish before sending the next one", async () => {
    const order: string[] = [];
    let finishFirst: () => void = () => {};
    const call = createCall({
      async openMicrophone() {
        return { rate: RATE, level: 0, stop: () => {} };
      },
      createPlayer: (onIdle) => fakePlayer(onIdle, []),
      transcribe: async () => "",
      speak: async (text) => new TextEncoder().encode(text),
      async send(text, onEvent, signal) {
        order.push("start:" + text);
        onEvent({ type: "text_delta", text: "[JP]: はい。\n" } as ChatStreamEvent);
        if (text === "primera") await new Promise<void>((resolve) => (finishFirst = resolve));
        order.push("done:" + text + ":" + signal.aborted);
      },
      onState: () => {}
    });
    await call.start();
    const first = call.ask("primera");
    await settle();
    call.interrupt();
    const second = call.ask("segunda");
    await settle();
    expect(order).toEqual(["start:primera"]);
    finishFirst();
    await Promise.all([first, second]);
    expect(order).toEqual(["start:primera", "done:primera:false", "start:segunda", "done:segunda:false"]);
  });

  it("caps dictation at the supported length", async () => {
    let feed: (frame: Float32Array) => void = () => {};
    let bytes = 0;
    const dictation = createDictation({
      async openMicrophone(onFrame) {
        feed = onFrame;
        return { rate: 16_000, level: 0, stop: () => {} };
      },
      transcribe: async (wav) => {
        bytes = wav.byteLength;
        return "ok";
      }
    });
    await dictation.start();
    for (let i = 0; i < (200 * 16_000) / 2048; i++) feed(frame(0.1));
    await dictation.stop();
    expect(bytes).toBeLessThanOrEqual(44 + (MAX_DICTATION_SECONDS * 16_000 + 2048) * 2);
    expect(bytes).toBeLessThan(6 * 1024 * 1024);
  });
});

describe("browser devices", () => {
  it("releases the microphone when audio setup fails after permission", async () => {
    const stopped: string[] = [];
    const globals = globalThis as unknown as Record<string, unknown>;
    const saved = { navigator: globals.navigator, AudioContext: globals.AudioContext };
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => stopped.push("track") }] }) } }
    });
    globals.AudioContext = class {
      state = "suspended";
      sampleRate = 48_000;
      destination = {};
      createMediaStreamSource = () => ({ connect() {}, disconnect() {} });
      createScriptProcessor = () => ({ connect() {}, disconnect() {}, onaudioprocess: null });
      createGain = () => ({ gain: { value: 1 }, connect() {} });
      resume = () => Promise.reject(new Error("blocked"));
      close = async () => {
        stopped.push("context");
      };
    };
    try {
      await expect(openMicrophone(() => {})).rejects.toThrow("blocked");
      expect(stopped).toEqual(["track", "context"]);
    } finally {
      Object.defineProperty(globalThis, "navigator", { configurable: true, value: saved.navigator });
      globals.AudioContext = saved.AudioContext;
    }
  });

  it.each(["AudioContext", "webkitAudioContext"])("unlocks %s output in the same task as the call start", async (name) => {
    const log: string[] = [];
    class FakeAudioContext {
      state = "suspended";
      sampleRate = 48_000;
      destination = "speakers";
      constructor() {
        log.push("context");
      }
      createAnalyser = () => ({ fftSize: 0, connect() {} });
      createBuffer = (channels: number, length: number, rate: number) => `silence:${channels}:${length}:${rate}`;
      createBufferSource = () => ({
        buffer: "",
        connect: (target: string) => log.push("connect:" + target),
        start(this: { buffer: string }) {
          log.push("start:" + this.buffer);
        }
      });
      resume = () => {
        log.push("resume");
        this.state = "running";
        return Promise.reject(new Error("not in a gesture"));
      };
      close = async () => {};
    }
    vi.stubGlobal("AudioContext", undefined);
    vi.stubGlobal(name, FakeAudioContext);
    try {
      let grant: (microphone: { rate: number; level: number; stop(): void }) => void = () => {};
      const call = createCall({
        openMicrophone: () => {
          log.push("microphone");
          return new Promise((resolve) => (grant = resolve));
        },
        createPlayer,
        transcribe: async () => "",
        speak: async () => new Uint8Array(new ArrayBuffer(0)),
        send: async () => {},
        onState: () => {}
      });
      expect(log).toEqual([]);
      const started = call.start();
      expect(log).toEqual(["context", "resume", "connect:speakers", "start:silence:1:1:48000", "microphone"]);
      expect(call.state.phase).toBe("connecting");
      grant({ rate: RATE, level: 0, stop: () => {} });
      await started;
      expect(call.state.phase).toBe("listening");
      call.end();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  describe("when audio output misbehaves", () => {
    const log: string[] = [];
    let state = "suspended";
    let broken = "";
    const step = (name: string) => {
      log.push(name);
      if (name === broken) throw new Error(name + " failed");
    };
    class FakeAudioContext {
      state = state;
      sampleRate = 48_000;
      destination = {};
      createAnalyser = () => ({ fftSize: 0, connect() {} });
      createBuffer = () => step("createBuffer");
      createBufferSource = () => ({ buffer: null, connect: () => step("connect"), start: () => step("start") });
      resume = async () => step("resume");
      close = async () => step("close");
    }
    const startCall = (open: () => Promise<{ rate: number; level: number; stop(): void }>) => {
      const call = createCall({
        openMicrophone: open,
        createPlayer,
        transcribe: async () => "",
        speak: async () => new Uint8Array(new ArrayBuffer(0)),
        send: async () => {},
        onState: () => {}
      });
      return { call, started: call.start() };
    };
    const microphone = { rate: RATE, level: 0, stop: () => {} };

    beforeEach(() => {
      log.length = 0;
      state = "suspended";
      broken = "";
      vi.stubGlobal("AudioContext", FakeAudioContext);
    });
    afterEach(() => vi.unstubAllGlobals());

    it.each([
      ["interrupted", ["resume", "createBuffer", "connect", "start"]],
      ["running", []]
    ])("unlocks an %s context as needed", (initial, expected) => {
      state = initial;
      createPlayer().unlock?.();
      expect(log).toEqual(expected);
    });

    it.each(["createBuffer", "start"])("starts the call even if %s throws", async (name) => {
      broken = name;
      const { call, started } = startCall(async () => microphone);
      await started;
      expect(log).toContain(name);
      expect(call.state).toMatchObject({ phase: "listening", error: "" });
    });

    it("closes the output when the microphone is refused", async () => {
      const { call, started } = startCall(() => Promise.reject(new Error("Permission denied")));
      await started;
      expect(call.state).toMatchObject({ phase: "failed", error: "Permission denied" });
      expect(call.analyser).toBeNull();
      expect(log.filter((entry) => entry === "close")).toEqual(["close"]);
      call.end();
      expect(log.filter((entry) => entry === "close")).toEqual(["close"]);
    });

    it("closes the output of a call that had ended before it started", async () => {
      const { call, started } = startCall(async () => microphone);
      await started;
      call.end();
      await call.start();
      expect(call.state.phase).toBe("ended");
      expect(log.filter((entry) => entry === "close")).toEqual(["close", "close"]);
    });
  });

  it("drops audio that finishes decoding after an interrupt", async () => {
    const started: string[] = [];
    let decoded: (buffer: { duration: number }) => void = () => {};
    const globals = globalThis as unknown as Record<string, unknown>;
    const saved = globals.AudioContext;
    globals.AudioContext = class {
      state = "running";
      currentTime = 0;
      destination = {};
      createAnalyser = () => ({ fftSize: 0, connect() {} });
      decodeAudioData = () => new Promise((resolve) => (decoded = resolve));
      createBufferSource = () => ({ connect() {}, start: () => started.push("start"), stop() {}, buffer: null, onended: null });
      close = async () => {};
    };
    try {
      const player = createPlayer();
      const pending = player.enqueue(new Uint8Array(new ArrayBuffer(8)));
      await settle();
      player.stop();
      decoded({ duration: 1 });
      await pending;
      expect(started).toEqual([]);
      expect(player.playing).toBe(false);
    } finally {
      globals.AudioContext = saved;
    }
  });
});

describe("timeline of a call", () => {
  const beat = (id: number, line: number, seconds: number, kind: Beat["kind"] = "bot", spoken = "はい") =>
    ({ id, line, seconds, kind, spoken, peaks: [0.1, 0.2, 0.3, 0.4] });
  const beats = [beat(1, 1, 1, "you"), beat(2, 2, 0.8, "wait", ""), beat(3, 2, 2), beat(4, 2, 2)]
    .reduce<readonly Beat[]>(append, []);

  it("lays the stretches one after another with a breath between lines", () => {
    expect(beats.map(({ at }) => at)).toEqual([0, 1.25, 2.05, 4.05]);
    expect(endOf(beats)).toBeCloseTo(6.05);
    expect(endOf([])).toBe(0);
  });
  it("finds what is heard at a moment and never a wait", () => {
    expect([0, 1.5, 2.05, 9].map((time) => beatAt(beats, time)?.id)).toEqual([1, 1, 3, 4]);
    expect(beatAt([], 1)).toBeUndefined();
  });
  it("tells how much of a subtitle has been said", () => {
    const total = 4;
    expect([1, 3.05, 4.05, 6.05].map((time) => progressAt(beats, 2, time, total))).toEqual([0, 0.25, 0.5, 1]);
    expect(progressAt(beats, 9, 3, 0)).toBe(1);
  });
  it("cuts the stretch that was interrupted and forgets the rest", () => {
    const cut = cutAt(beats, 3.05);
    expect(cut.map(({ id }) => id)).toEqual([1, 2, 3]);
    expect(cut[2]).toMatchObject({ seconds: expect.closeTo(1), peaks: [0.1, 0.2] });
    expect(endOf(cut)).toBeCloseTo(3.05);
  });
  it("keeps the newest audio within its limit", () => {
    const tape = createTape(5);
    const wav = new Uint8Array(1);
    for (const id of [1, 2, 3]) tape.keep(id, wav, 2);
    expect([1, 2, 3].map((id) => tape.get(id) !== undefined)).toEqual([false, true, true]);
    tape.keep(4, wav, 60);
    expect(tape.get(4)).toBe(wav);
    tape.erase();
    expect(tape.get(4)).toBeUndefined();
  });
});

describe("a call that can go back, go on and come back", () => {
  interface Clip { text: string; from: number; started: () => void; finished: () => void }

  function stage(deps: Partial<CallDeps> = {}) {
    const decks: { clips: Clip[]; idle: () => void; stopped: number }[] = [];
    let feed: (event: ChatStreamEvent) => void = () => {};
    let finish: () => void = () => {};
    const call = createCall({
      openMicrophone: async () => ({ rate: RATE, level: 0, stop: () => {} }),
      createPlayer(onIdle) {
        const deck = { clips: [] as Clip[], idle: onIdle, stopped: 0 };
        decks.push(deck);
        return {
          analyser: null,
          get playing() { return deck.clips.length > 0; },
          async enqueue(wav, cue) {
            deck.clips.push({
              text: new TextDecoder().decode(wav), from: cue?.from ?? 0,
              started: cue?.started ?? (() => {}), finished: cue?.finished ?? (() => {})
            });
          },
          stop() { deck.stopped++; deck.clips = []; },
          close() {}
        };
      },
      transcribe: async () => "hola",
      speak: async (text) => new TextEncoder().encode(text),
      async send(_text, onEvent) {
        feed = onEvent;
        await new Promise<void>((resolve) => { finish = resolve; });
      },
      onState: () => {},
      ...deps
    });
    const say = (text: string) => feed({ type: "text_delta", text } as ChatStreamEvent);
    const complete = () => { feed({ type: "turn_completed" } as ChatStreamEvent); finish(); };
    const live = () => decks[0]?.clips ?? [];
    const drain = () => { if (decks[0]) decks[0].clips = []; decks[0]?.idle(); };
    return { call, decks, say, complete, live, drain };
  }
  const THREE = "[EMOTION]: happy\n[JP]: 一つ。二つ。三つ。\n[ES]: Uno. Dos. Tres.";

  it("goes on from the sentence that was cut, with what arrived after the cut", async () => {
    const { call, say, complete, live, drain } = stage();
    await call.start();
    void call.ask("cuenta");
    await settle();
    say("[EMOTION]: happy\n[JP]: 一つ。二つ。三");
    await settle();
    live()[0]?.started();
    live()[0]?.finished();
    live()[1]?.started();
    expect(call.state.phase).toBe("speaking");
    call.interrupt();
    expect(call.state).toMatchObject({ phase: "listening", canCarryOn: true, playing: null });
    say("つ。\n[ES]: Uno. Dos. Tres.");
    complete();
    await settle();
    expect(live()).toEqual([]);
    expect(call.state.lines.at(-1)?.text).toBe("Uno. Dos. Tres.");
    call.carryOn();
    expect(call.state).toMatchObject({ phase: "thinking", canCarryOn: false });
    await settle();
    expect(live().map(({ text }) => text)).toEqual(["二つ。", "三つ。"]);
    drain();
    expect(call.state.phase).toBe("listening");
  });

  it("offers nothing to go on with after a reply that was heard whole, and forgets it on a new turn", async () => {
    const { call, say, complete, live, drain } = stage();
    await call.start();
    void call.ask("cuenta");
    await settle();
    say(THREE);
    complete();
    await settle();
    for (const clip of live()) { clip.started(); clip.finished(); }
    drain();
    call.interrupt();
    expect(call.state.canCarryOn).toBe(false);
    void call.ask("otra");
    await settle();
    say("[JP]: 四つ。五");
    await settle();
    call.interrupt();
    expect(call.state.canCarryOn).toBe(true);
    void call.ask("y otra");
    expect(call.state.canCarryOn).toBe(false);
  });

  it("replays from a moment, stops on request and leaves the microphone out meanwhile", async () => {
    const { call, decks, say, complete, live, drain } = stage();
    await call.start();
    void call.ask("cuenta");
    await settle();
    say(THREE);
    complete();
    await settle();
    for (const clip of live()) clip.started();
    drain();
    const [, , first, second] = call.state.beats;
    if (!first || !second) throw new Error("Missing beats");
    await call.replay(first.at + 0.1);
    expect(call.state.replay?.from).toBeCloseTo(first.at + 0.1);
    expect(decks[1]?.clips.map(({ text }) => text)).toEqual(["一つ。", "二つ。", "三つ。"]);
    expect(decks[1]?.clips[0]?.from).toBeCloseTo(0.1);
    decks[1]?.clips[1]?.started();
    expect(call.state.replay?.from).toBeCloseTo(second.at);
    call.stopReplay();
    expect(call.state).toMatchObject({ replay: null, phase: "listening" });
    await call.replay(first.at);
    decks[1]?.idle();
    expect(call.state.replay).toBeNull();
  });

  it("waits for the Mac and repeats what never reached it, but not a reply that had begun", async () => {
    const offline = new TypeError("offline");
    const reconnect = vi.fn(async () => {});
    const send = vi.fn<CallDeps["send"]>().mockRejectedValueOnce(offline).mockResolvedValue(undefined);
    const phases: string[] = [];
    const { call } = stage({ send, reconnect, isOffline: (error) => error === offline, onState: ({ phase }) => phases.push(phase) });
    await call.start();
    await call.ask("hola");
    expect(send).toHaveBeenCalledTimes(2);
    expect(phases).toContain("lost");
    expect(call.state).toMatchObject({ phase: "listening", error: "" });
    send.mockImplementationOnce(async (_text, onEvent) => {
      onEvent({ type: "turn_started" } as ChatStreamEvent);
      throw offline;
    });
    await call.ask("otra");
    expect(send).toHaveBeenCalledTimes(3);
    expect(call.state.error).toBe("offline");
  });

  it("does not repeat anything when the call ends while it waits for the Mac", async () => {
    const offline = new TypeError("offline");
    let back: () => void = () => {};
    const send = vi.fn<CallDeps["send"]>().mockRejectedValue(offline);
    const { call } = stage({ send, isOffline: () => true, reconnect: () => new Promise((resolve) => { back = resolve; }) });
    await call.start();
    const asked = call.ask("hola");
    await settle();
    expect(call.state.phase).toBe("lost");
    call.end();
    back();
    await asked;
    expect(send).toHaveBeenCalledOnce();
    expect(call.state).toMatchObject({ phase: "ended", error: "" });
    vi.useFakeTimers();
    try {
      const closing = new AbortController();
      let answer: (value: unknown) => void = () => {};
      const waiting = waitForMac(() => new Promise((resolve) => { answer = resolve; }), closing.signal);
      const outcome = expect(waiting).rejects.toThrow("Tu Mac no responde.");
      await vi.advanceTimersByTimeAsync(1_600);
      closing.abort();
      answer({});
      await outcome;
    } finally {
      vi.useRealTimers();
    }
  });

  it("plays only the last moment that was asked for", async () => {
    const { call, decks, say, complete, live, drain } = stage();
    await call.start();
    void call.ask("cuenta");
    await settle();
    say(THREE);
    complete();
    await settle();
    for (const clip of live()) clip.started();
    drain();
    const [, , first, , third] = call.state.beats;
    if (!first || !third) throw new Error("Missing beats");
    await Promise.all([call.replay(first.at), call.replay(third.at)]);
    expect(decks[1]?.clips.map(({ text }) => text)).toEqual(["三つ。"]);
  });

  it("gives up when the Mac does not come back", async () => {
    vi.useFakeTimers();
    try {
      const health = vi.fn().mockRejectedValue(new Error("no"));
      const waiting = waitForMac(health, new AbortController().signal);
      const outcome = expect(waiting).rejects.toThrow("Tu Mac no responde.");
      await vi.advanceTimersByTimeAsync(61_500);
      await outcome;
      const back = waitForMac(vi.fn().mockRejectedValueOnce(new Error("no")).mockResolvedValue({}), new AbortController().signal);
      await vi.advanceTimersByTimeAsync(3_000);
      await expect(back).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
