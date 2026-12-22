import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AVATAR_EMOTIONS as SHARED_EMOTIONS } from "@requena-bots/shared";
import {
  AVATAR_EMOTIONS,
  EMOTION_MAP,
  FALLBACK_IDLE_CLIP,
  FALLBACK_TALKING_CLIP,
  OFFERING_CLIP,
  VIDEO_CHARACTER_IDS,
  VIDEO_CHARACTERS,
  clipUrl,
  isVideoCharacterId,
  resolveClipPool,
  resolveClipScale,
  type AvatarOverlay
} from "./manifest.js";
import {
  DEFAULT_IDLE_COOLDOWN_MS,
  pickNextClip,
  resolveAvatarTarget,
  resolvePlaybackRate,
  type AvatarSignal
} from "./stateMachine.js";
import { say } from "../labels.js";
import { AvatarOverlays } from "./AvatarOverlays.js";
import { VideoAvatar, type AvatarPlaybackInfo, type VideoAvatarProps } from "./VideoAvatar.js";
import { analyserRms, createSpeechPauseDetector, useSpeechPause, type SpeechPauseOptions } from "./speechPause.js";
import { AvatarDebugPanel, DEFAULT_DEBUG } from "./AvatarDebugPanel.js";

function idleSignal(overrides: Partial<AvatarSignal> = {}): AvatarSignal {
  return {
    emotion: "neutral",
    isThinking: false,
    isSpeaking: false,
    isSpeechPaused: false,
    isAwaitingConfirmation: false,
    ...overrides
  };
}

describe("video avatar manifest", () => {
  it("maps all 33 emotions, keeps Ofrecer.mp4 exclusive, and uses a single anger clip", () => {
    expect(AVATAR_EMOTIONS).toHaveLength(33);
    expect(Object.keys(EMOTION_MAP).sort()).toEqual([...AVATAR_EMOTIONS].sort());
    for (const emotion of AVATAR_EMOTIONS) {
      const spec = EMOTION_MAP[emotion];
      const all = [
        ...(typeof spec.idle === "string" ? [spec.idle] : spec.idle),
        ...(typeof spec.talking === "string" ? [spec.talking] : spec.talking)
      ];
      expect(all).not.toContain(OFFERING_CLIP);
    }
    for (const anger of ["angry", "pout", "furious", "annoyed", "no"] as const) {
      expect(EMOTION_MAP[anger].idle).toBe("Enfadado.mp4");
      expect(EMOTION_MAP[anger].talking).toBe("HablarEnfadado.mp4");
    }
    expect(VIDEO_CHARACTERS.mio.availableClips).not.toContain("Molesto.mp4");
    expect(VIDEO_CHARACTERS.mio.availableClips).toContain("Enfadado.mp4");
  });

  it("shares the LLM emotion contract and has no screen-vibration effects", () => {
    expect(AVATAR_EMOTIONS).toBe(SHARED_EMOTIONS);
    for (const emotion of AVATAR_EMOTIONS) expect(Object.keys(EMOTION_MAP[emotion])).not.toContain("effect");
    for (const emotion of ["laugh", "cheer", "clap"] as const) expect(EMOTION_MAP[emotion]).toEqual(EMOTION_MAP.happy);
    expect(EMOTION_MAP.furious.overlay).toBe("anger-vein");
  });

  it("validates character ids and resolves per-character clip URLs and scales", () => {
    for (const id of VIDEO_CHARACTER_IDS) expect(isVideoCharacterId(id)).toBe(true);
    expect(isVideoCharacterId("ralsei-classic")).toBe(false);
    expect(isVideoCharacterId(null)).toBe(false);
    expect(clipUrl("azusa", "FrameCentral.mp4")).toBe("/avatars/azusa/FrameCentral.mp4");
    expect(resolveClipScale("mihari", "FrameCentral.mp4", 1.1)).toBeCloseTo(1.1);
  });

  it("uses Asentir.mp4 for nod when present and falls back cleanly for missing or failed clips", () => {
    expect(resolveClipPool("azusa-sleepy", EMOTION_MAP.nod.idle, "idle")).toEqual(["Asentir.mp4"]);
    expect(resolveClipPool("mihari", EMOTION_MAP.nod.idle, "idle")).toEqual(["Asentir.mp4"]);
    expect(resolveClipPool("azusa", EMOTION_MAP.nod.idle, "idle")).toEqual([FALLBACK_IDLE_CLIP]);
    expect(resolveClipPool("mio", EMOTION_MAP.nod.idle, "idle")).toEqual([FALLBACK_IDLE_CLIP]);

    expect(resolveClipPool("azusa", EMOTION_MAP.angry.idle, "idle")).toEqual([FALLBACK_IDLE_CLIP]);
    expect(resolveClipPool("azusa", EMOTION_MAP.angry.talking, "talking")).toEqual(["HablarEnfadado.mp4"]);
    expect(resolveClipPool("azusa-sleepy", EMOTION_MAP.sad.idle, "idle")).toEqual([FALLBACK_IDLE_CLIP]);
    expect(resolveClipPool("azusa-sleepy", EMOTION_MAP.surprised.idle, "idle")).toEqual([FALLBACK_IDLE_CLIP]);

    const brokenTalking = new Set(["HablarEnfadado.mp4"]);
    expect(resolveClipPool("mio", EMOTION_MAP.angry.talking, "talking", brokenTalking)).toEqual([
      FALLBACK_TALKING_CLIP
    ]);
    const brokenAllTalking = new Set(["HablarEnfadado.mp4", FALLBACK_TALKING_CLIP]);
    expect(resolveClipPool("mio", EMOTION_MAP.angry.talking, "talking", brokenAllTalking)).toEqual([
      FALLBACK_IDLE_CLIP
    ]);
  });
});

describe("video avatar state machine", () => {
  it("enforces priority talking > thinking > offering > idle and handles speech pauses", () => {
    const talking = resolveAvatarTarget(
      "mio",
      idleSignal({ emotion: "happy", isSpeaking: true, isThinking: true, isAwaitingConfirmation: true })
    );
    expect(talking.mode).toBe("talking");
    expect(talking.clipKind).toBe("talking");
    expect(talking.pool).toEqual(["HablarFeliz.mp4"]);
    expect(talking.crossfadeMs).toBe(135);

    const paused = resolveAvatarTarget(
      "mio",
      idleSignal({ emotion: "excited", isSpeaking: true, isSpeechPaused: true }),
      { previous: talking }
    );
    expect(paused.mode).toBe("talking");
    expect(paused.clipKind).toBe("idle");
    expect(paused.pool).toEqual(["Felicidad.mp4"]);
    expect(paused.overlay).toBe("sparkles");
    expect(paused.crossfadeMs).toBe(135);

    const thinking = resolveAvatarTarget(
      "mio",
      idleSignal({ emotion: "furious", isThinking: true, isAwaitingConfirmation: true })
    );
    expect(thinking.mode).toBe("thinking");
    expect(thinking.pool).toEqual(["Pensando.mp4"]);
    expect(thinking.overlay).toBeUndefined();

    const thinkingFallback = resolveAvatarTarget("mihari", idleSignal({ isThinking: true }));
    expect(thinkingFallback.pool).toEqual([FALLBACK_IDLE_CLIP]);

    const offering = resolveAvatarTarget(
      "azusa",
      idleSignal({ emotion: "furious", isAwaitingConfirmation: true }),
      { cooldownElapsed: true }
    );
    expect(offering.mode).toBe("offering");
    expect(offering.pool).toEqual([OFFERING_CLIP]);
    expect(offering.overlay).toBeUndefined();

    const cooledIdle = resolveAvatarTarget("mio", idleSignal({ emotion: "furious" }), { cooldownElapsed: true });
    expect(cooledIdle.mode).toBe("idle");
    expect(cooledIdle.pool).toEqual([FALLBACK_IDLE_CLIP]);
    expect(cooledIdle.overlay).toBeUndefined();
    expect(Object.keys(cooledIdle)).not.toContain("effect");
    expect(DEFAULT_IDLE_COOLDOWN_MS).toBe(7000);
  });

  it("rotates variants without consecutive repeats and respects explicit playback rates", () => {
    const pool = ["HablarNormal.mp4", "HablarNormal2.mp4", "HablarNormal3.mp4"];
    for (const current of pool) {
      for (const sample of [0, 0.25, 0.5, 0.99]) {
        const picked = pickNextClip(pool, current, () => sample);
        expect(picked).not.toBe(current);
        expect(pool).toContain(picked);
      }
    }
    expect(pickNextClip(["HablarFeliz.mp4"], "HablarFeliz.mp4")).toBe("HablarFeliz.mp4");
    expect(() => pickNextClip([], null)).toThrow(RangeError);

    expect(resolvePlaybackRate(0.85, true, () => 0.9)).toBe(0.85);
    expect(resolvePlaybackRate(0.8, true, () => 0.1)).toBe(0.8);
    expect(resolvePlaybackRate(undefined, false, () => 0.9)).toBe(1);
    expect(resolvePlaybackRate(undefined, true, () => 0)).toBeCloseTo(0.95);
    expect(resolvePlaybackRate(undefined, true, () => 0.9999)).toBeLessThanOrEqual(1.05);
  });
});

describe("video avatar rendering, overlays, and debug panel", () => {
  it("renders dual muted playsInline video buffers and the active emotion overlay", () => {
    const html = renderToStaticMarkup(
      <VideoAvatar character="mihari" emotion="furious" variant="call" containerStyle="framed" />
    );
    expect(html.match(/<video /g)).toHaveLength(2);
    expect(html.match(/playsInline=""/g)).toHaveLength(2);
    expect(html).toContain('data-variant="call"');
    expect(html).toContain('data-character="mihari"');
    expect(html).not.toContain("data-effect");
    expect(html).toContain('data-overlay="anger-vein"');
  });

  it("renders all seven 2D anime overlay graphics", () => {
    const overlays: AvatarOverlay[] = [
      "sparkles",
      "anger-vein",
      "hearts",
      "sweatdrop",
      "lightbulb",
      "tear",
      "impact-shadow"
    ];
    for (const overlay of overlays) {
      const html = renderToStaticMarkup(<AvatarOverlays overlay={overlay} />);
      expect(html).toContain(`data-overlay="${overlay}"`);
      expect(html).toContain("<svg");
    }
  });

  it("exposes all 33 emotions, 4 characters, and state switches in AvatarDebugPanel", () => {
    const html = renderToStaticMarkup(
      <AvatarDebugPanel
        character="azusa-sleepy"
        onCharacterChange={vi.fn()}
        value={{ ...DEFAULT_DEBUG, emotion: "idea", isSpeaking: true }}
        onChange={vi.fn()}
        info={{
          clip: "HablarFeliz.mp4",
          layer: "A",
          poolCount: 1,
          mode: "talking",
          playbackRate: 1,
          overlay: "lightbulb",
          cooldown: "off"
        }}
      />
    );
    for (const id of VIDEO_CHARACTER_IDS) expect(html).toContain(VIDEO_CHARACTERS[id].name);
    for (const emotion of AVATAR_EMOTIONS) expect(html).toContain(`>${say(emotion)}</button>`);
    expect(html).toContain("A · HablarFeliz.mp4");
    expect(html).not.toContain("Effect");
    expect(html).toContain("Pausa al hablar");
    expect(html).toContain("Ofreciendo");
  });
});

describe("speech pause detector", () => {
  it("ignores short syllable gaps and pauses after 310 ms of continuous silence", () => {
    const detector = createSpeechPauseDetector();
    expect(detector.sample(0.001, 0)).toBe(false);
    expect(detector.sample(0.001, 250)).toBe(false);
    expect(detector.sample(0.02, 280)).toBe(false);
    expect(detector.sample(0.001, 300)).toBe(false);
    expect(detector.sample(0.001, 609)).toBe(false);
    expect(detector.sample(0.001, 610)).toBe(true);
    expect(detector.sample(0.001, 2000)).toBe(true);
  });

  it("stays paused inside the 0.015–0.025 hysteresis band and resumes after 40 ms at or above 0.025", () => {
    const detector = createSpeechPauseDetector();
    detector.sample(0, 0);
    expect(detector.sample(0, 310)).toBe(true);
    expect(detector.sample(0.016, 400)).toBe(true);
    expect(detector.sample(0.024, 600)).toBe(true);
    expect(detector.sample(0.03, 700)).toBe(true);
    expect(detector.sample(0.02, 720)).toBe(true);
    expect(detector.sample(0.025, 730)).toBe(true);
    expect(detector.sample(0.025, 769)).toBe(true);
    expect(detector.sample(0.025, 770)).toBe(false);
    expect(detector.sample(0.02, 900)).toBe(false);
  });

  it("can be disabled and reset", () => {
    const off = createSpeechPauseDetector({ enabled: false });
    for (let t = 0; t <= 2000; t += 100) expect(off.sample(0, t)).toBe(false);

    const detector = createSpeechPauseDetector({ silenceDurationMs: 280 });
    detector.sample(0, 0);
    expect(detector.sample(0, 280)).toBe(true);
    detector.reset();
    expect(detector.sample(0, 300)).toBe(false);
    expect(detector.sample(0, 579)).toBe(false);
    expect(detector.sample(0, 580)).toBe(true);
  });

  it("reads the analyser RMS safely", () => {
    const analyser = (fill: (buffer: Float32Array) => void) =>
      ({ fftSize: 4, getFloatTimeDomainData: fill }) as unknown as AnalyserNode;
    expect(analyserRms(analyser((buffer) => buffer.set([0.5, -0.5, 0.5, -0.5])), new Float32Array(4))).toBeCloseTo(0.5);
    expect(analyserRms(analyser(() => {
      throw new DOMException("Cross-origin audio", "SecurityError");
    }), new Float32Array(4))).toBe(0);
    expect(analyserRms(analyser(() => {}), new Float32Array(0))).toBe(0);
  });
});

class StyleStub {
  animation = "";
  animationDuration = "";
  objectPosition = "";
  readonly custom = new Map<string, string>();
  setProperty(name: string, value: string) {
    this.custom.set(name, value);
  }
}

class NodeStub extends EventTarget {
  readonly nodeType = 1;
  readonly ownerDocument = document;
  readonly style = new StyleStub();
  readonly children: NodeStub[] = [];
  readonly attributes = new Map<string, string>();
  textContent = "";
  constructor(readonly tagName: string) {
    super();
  }
  appendChild(child: NodeStub) {
    this.children.push(child);
  }
  removeChild(child: NodeStub) {
    this.children.splice(this.children.indexOf(child), 1);
  }
  insertBefore(child: NodeStub, next: NodeStub) {
    this.children.splice(this.children.indexOf(next), 0, child);
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
  all(): NodeStub[] {
    return [this, ...this.children.flatMap((child) => child.all())];
  }
}

class VideoStub extends NodeStub {
  readonly dataset: Record<string, string | undefined> = {};
  readonly sources: string[] = [];
  readyState = 0;
  currentTime = 0;
  duration = 4;
  ended = false;
  loop = false;
  playbackRate = 1;
  autoplay = false;
  muted = false;
  paused = true;
  onloadeddata: (() => void) | null = null;
  oncanplay: (() => void) | null = null;
  #src = "";
  get src() {
    return this.#src;
  }
  set src(value: string) {
    this.#src = value;
    this.sources.push(value);
    this.readyState = 0;
    this.currentTime = 0;
  }
  play() {
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
}

const roots: Root[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function domHarness() {
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrame = 0;
  const createElement = (tag: string) => tag === "video" ? new VideoStub(tag) : new NodeStub(tag);
  const doc = Object.assign(new EventTarget(), {
    documentElement: { dataset: {} },
    querySelector: () => null,
    createElement,
    createElementNS: (_namespace: string, tag: string) => createElement(tag),
    createTextNode: (textContent: string) => Object.assign(createElement("#text"), { textContent })
  });
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", Object.assign(new EventTarget(), {
    document: doc,
    HTMLIFrameElement: NodeStub,
    matchMedia: () => Object.assign(new EventTarget(), { matches: false })
  }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++nextFrame, callback);
    return nextFrame;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const container = createElement("div");
  const root = createRoot(container as unknown as HTMLElement);
  roots.push(root);
  return {
    container,
    frames,
    root,
    async flushFrames(now = 0) {
      await act(async () => {
        const due = [...frames.values()];
        frames.clear();
        for (const callback of due) callback(now);
      });
    },
    async advance(ms: number) {
      await act(async () => {
        vi.advanceTimersByTime(ms);
      });
    }
  };
}

type AvatarProps = Omit<VideoAvatarProps, "onTelemetry">;

async function mountAvatar(initial: AvatarProps) {
  const dom = domHarness();
  const infos: AvatarPlaybackInfo[] = [];
  const onTelemetry = (info: AvatarPlaybackInfo) => infos.push(info);
  let props = initial;
  async function render(patch: Partial<AvatarProps> = {}) {
    props = { ...props, ...patch };
    await act(async () => dom.root.render(<VideoAvatar {...props} onTelemetry={onTelemetry} />));
  }
  await render();
  const videos = dom.container.all().filter((node) => node instanceof VideoStub);
  const [a, b] = videos;
  if (videos.length !== 2 || !a || !b) throw new Error("Expected two video buffers");
  return {
    ...dom,
    a,
    b,
    render,
    info: () => infos.at(-1),
    mode: () => dom.container.children[0]?.attributes.get("data-mode"),
    front: () => videos.filter((video) => video.dataset.layer === "front"),
    async buffer(video: VideoStub, readyState = 4) {
      await act(async () => {
        video.readyState = readyState;
        video.oncanplay?.();
      });
    },
    async error(video: VideoStub) {
      await act(async () => {
        video.dispatchEvent(new Event("error"));
      });
    }
  };
}

const url = (character: string, clip: string) => `/avatars/${character}/${clip}`;

describe("video avatar DOM lifecycle", () => {
  it.each(VIDEO_CHARACTER_IDS)("frames the %s poster exactly like its first FrameCentral.mp4 frame", async (character) => {
    const view = await mountAvatar({ character, emotion: "neutral" });
    const [poster, ...buffers] = view.container.children[0]?.children[0]?.children ?? [];
    expect(poster?.tagName).toBe("img");
    expect(buffers).toEqual([view.a, view.b]);
    expect(poster?.attributes.get("src")).toBe(url(character, "poster.jpg"));
    expect(view.front()).toEqual([]);
    await view.buffer(view.a);
    expect(poster?.style.objectPosition).toBe(view.a.style.objectPosition);
    expect(String(poster?.style.custom.get("--clip-scale"))).toBe(view.a.style.custom.get("--clip-scale"));
  });

  it("replaces the poster element when the character changes", async () => {
    const view = await mountAvatar({ character: "azusa", emotion: "neutral" });
    const poster = () => view.container.all().filter((node) => node.tagName === "img");
    const [before] = poster();
    await view.render({ character: "mio" });
    expect(poster()).toHaveLength(1);
    expect(poster()[0] === before).toBe(false);
    expect(poster()[0]?.attributes.get("src")).toBe(url("mio", "poster.jpg"));
  });

  it("never hot-swaps the visible slot and flips layers only once the incoming clip can play", async () => {
    const view = await mountAvatar({ character: "azusa", emotion: "neutral" });
    const { a, b } = view;
    expect(a.sources).toEqual([url("azusa", FALLBACK_IDLE_CLIP)]);
    expect(a.dataset.layer).toBe("hidden");
    await view.buffer(a);
    expect(view.front()).toEqual([a]);
    expect(a.style.animationDuration).toBe("0ms");

    await view.render({ emotion: "happy" });
    expect(a.sources).toHaveLength(1);
    expect(b.sources).toEqual([url("azusa", "Felicidad.mp4")]);
    expect(view.front()).toEqual([a]);
    expect(b.dataset.layer).toBe("hidden");
    expect(view.info()?.clip).toBe(FALLBACK_IDLE_CLIP);

    await view.buffer(b, 1);
    expect(view.front()).toEqual([a]);
    expect(view.info()?.clip).toBe(FALLBACK_IDLE_CLIP);

    await view.buffer(b, 2);
    expect(view.front()).toEqual([b]);
    expect(a.dataset.layer).toBe("back");
    expect(b.style.animationDuration).toBe("180ms");
    expect(view.info()).toMatchObject({ clip: "Felicidad.mp4", layer: "B", mode: "idle" });
    await view.advance(180);
    expect(a.dataset.layer).toBe("hidden");
    expect(a.paused).toBe(true);

    await view.render({ emotion: "sad" });
    expect(b.sources).toEqual([url("azusa", "Felicidad.mp4")]);
    expect(a.sources).toEqual([url("azusa", FALLBACK_IDLE_CLIP), url("azusa", "Triste.mp4")]);
    expect(view.front()).toEqual([b]);
  });

  it("snaps a half-faded front slot before hiding the back one when a second change lands within 180 ms", async () => {
    const view = await mountAvatar({ character: "azusa", emotion: "neutral" });
    const { a, b } = view;
    await view.buffer(a);
    await view.render({ emotion: "happy" });
    await view.buffer(b);
    expect(b.style.animationDuration).toBe("180ms");
    await view.advance(50);
    expect(a.dataset.layer).toBe("back");

    await view.render({ emotion: "sad" });
    expect(view.front()).toEqual([b]);
    expect(b.style.animation).toBe("none");
    expect(a.dataset.layer).toBe("hidden");
    expect(a.sources.at(-1)).toBe(url("azusa", "Triste.mp4"));

    await view.buffer(a);
    expect(view.front()).toEqual([a]);
    expect(a.style.animation).toBe("");
    expect(a.style.animationDuration).toBe("180ms");
    expect(b.dataset.layer).toBe("back");
  });

  it("cancels a stale load when the state changes again before it is ready", async () => {
    const view = await mountAvatar({ character: "azusa", emotion: "neutral" });
    const { a, b } = view;
    await view.buffer(a);
    await view.render({ emotion: "happy" });
    const stale = b.oncanplay;
    expect(stale).not.toBeNull();

    await view.render({ emotion: "sad" });
    expect(b.sources).toEqual([url("azusa", "Felicidad.mp4"), url("azusa", "Triste.mp4")]);
    expect(b.oncanplay).not.toBe(stale);
    await act(async () => {
      b.readyState = 4;
      stale?.();
    });
    expect(view.front()).toEqual([a]);
    expect(b.dataset.layer).toBe("hidden");
    expect(view.info()?.clip).toBe(FALLBACK_IDLE_CLIP);

    await view.buffer(b);
    expect(view.front()).toEqual([b]);
    expect(view.info()).toMatchObject({ clip: "Triste.mp4", layer: "B" });
  });

  it("rotates talking variants before the end without repeats, jitters the rate and keeps explicit rates", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.7);
    const view = await mountAvatar({ character: "azusa", emotion: "neutral", isSpeaking: true });
    const { a, b } = view;
    expect(a.dataset.clip).toBe("HablarNormal3.mp4");
    await view.buffer(a);
    expect(a.playbackRate).toBe(1);
    expect(a.loop).toBe(false);
    await view.flushFrames();
    expect(b.sources).toEqual([]);

    a.currentTime = 3.85;
    await view.flushFrames();
    expect(b.dataset.clip).toBe("HablarNormal2.mp4");
    await view.buffer(b);
    expect(view.front()).toEqual([b]);
    expect(b.playbackRate).toBeCloseTo(1.02);
    expect(b.playbackRate).toBeGreaterThanOrEqual(0.95);
    expect(b.playbackRate).toBeLessThanOrEqual(1.05);
    expect(b.style.animationDuration).toBe("180ms");

    b.currentTime = 3.9;
    await view.flushFrames();
    expect(a.sources).toEqual([url("azusa", "HablarNormal3.mp4")]);
    expect(view.front()).toEqual([a]);
    expect(a.currentTime).toBe(0);

    await view.render({ emotion: "bored" });
    expect(a.playbackRate).toBe(0.85);
    a.currentTime = 3.9;
    await view.flushFrames();
    await view.buffer(b);
    expect(view.front()).toEqual([b]);
    expect(b.playbackRate).toBe(0.85);

    await view.render({ emotion: "tired" });
    b.currentTime = 3.9;
    await view.flushFrames();
    expect(view.front()).toEqual([a]);
    expect(a.playbackRate).toBe(0.8);
    expect(view.info()?.playbackRate).toBe(0.8);
  });

  it("forgets the last spoken variant when the character changes", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.7);
    const view = await mountAvatar({ character: "azusa", emotion: "neutral", isSpeaking: true });
    await view.buffer(view.a);
    expect(view.a.dataset.clip).toBe("HablarNormal3.mp4");
    await view.render({ character: "mio" });
    expect(view.b.sources).toEqual([url("mio", "HablarNormal3.mp4")]);
  });

  it("blacklists a clip that fails to load and falls back without throwing", async () => {
    const view = await mountAvatar({ character: "azusa", emotion: "happy" });
    const { a, b } = view;
    await view.buffer(a);
    expect(a.dataset.clip).toBe("Felicidad.mp4");

    await view.error(a);
    expect(b.sources).toEqual([url("azusa", FALLBACK_IDLE_CLIP)]);
    await view.buffer(b);
    expect(view.front()).toEqual([b]);
    expect(view.info()?.clip).toBe(FALLBACK_IDLE_CLIP);

    await view.render({ emotion: "excited" });
    expect(a.sources).toEqual([url("azusa", "Felicidad.mp4")]);
    expect(view.front()).toEqual([b]);

    await view.error(b);
    expect(view.front()).toEqual([b]);
    expect(a.sources).toEqual([url("azusa", "Felicidad.mp4")]);
  });

  it("cools idle emotions to FrameCentral.mp4 on schedule, ignoring speech-pause toggles and never while offering", async () => {
    const view = await mountAvatar({ character: "mio", emotion: "furious", idleCooldownMs: 1000 });
    const { a, b } = view;
    await view.buffer(a);
    expect(view.info()).toMatchObject({ clip: "Enfadado.mp4", cooldown: "running", overlay: "anger-vein" });
    await view.advance(600);
    await view.render({ isSpeechPaused: true });
    await view.advance(300);
    await view.render({ isSpeechPaused: false });
    await view.advance(99);
    expect(b.sources).toEqual([]);
    await view.advance(1);
    expect(b.sources).toEqual([url("mio", FALLBACK_IDLE_CLIP)]);
    await view.buffer(b);
    expect(view.info()).toMatchObject({ clip: FALLBACK_IDLE_CLIP, cooldown: "elapsed", overlay: undefined });

    const offering = await mountAvatar({
      character: "mio", emotion: "furious", isAwaitingConfirmation: true, idleCooldownMs: 1000
    });
    await offering.buffer(offering.a);
    expect(offering.a.dataset.clip).toBe(OFFERING_CLIP);
    expect(offering.mode()).toBe("offering");
    await offering.advance(10_000);
    expect(offering.b.sources).toEqual([]);
    expect(offering.info()).toMatchObject({ clip: OFFERING_CLIP, cooldown: "off", mode: "offering" });
  });
});

describe("useSpeechPause", () => {
  function Probe({ analyser, active, options }: {
    analyser: AnalyserNode | null; active: boolean; options?: SpeechPauseOptions;
  }) {
    const paused = useSpeechPause(analyser, active, options);
    return <i data-paused={String(paused)} />;
  }

  it("samples every frame only while active and enabled, and resets when stopped", async () => {
    const dom = domHarness();
    let level = 0;
    const analyser = {
      fftSize: 4,
      getFloatTimeDomainData: (buffer: Float32Array) => buffer.fill(level)
    } as unknown as AnalyserNode;
    const paused = () => dom.container.children[0]?.attributes.get("data-paused");
    const render = (active: boolean, options?: SpeechPauseOptions) =>
      act(async () => dom.root.render(<Probe analyser={analyser} active={active} {...(options ? { options } : {})} />));

    await render(false);
    expect(dom.frames.size).toBe(0);
    expect(paused()).toBe("false");

    await render(true);
    expect(dom.frames.size).toBe(1);
    await dom.flushFrames(0);
    await dom.flushFrames(200);
    expect(paused()).toBe("false");
    await dom.flushFrames(320);
    expect(paused()).toBe("true");
    level = 0.2;
    await dom.flushFrames(330);
    await dom.flushFrames(380);
    expect(paused()).toBe("false");
    level = 0;
    await dom.flushFrames(400);
    await dom.flushFrames(720);
    expect(paused()).toBe("true");

    await render(false);
    expect(paused()).toBe("false");
    expect(dom.frames.size).toBe(0);

    await render(true, { enabled: false });
    expect(dom.frames.size).toBe(0);
    expect(paused()).toBe("false");

    await act(async () => dom.root.render(<Probe analyser={null} active />));
    expect(dom.frames.size).toBe(0);
  });
});
