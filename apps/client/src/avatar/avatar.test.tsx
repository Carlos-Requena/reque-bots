import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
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
import { AvatarOverlays } from "./AvatarOverlays.js";
import { VideoAvatar } from "./VideoAvatar.js";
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
    expect(thinking.effect).toBeUndefined();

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
    expect(cooledIdle.effect).toBeUndefined();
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
    expect(html).toContain('data-effect="micro-shake"');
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
          effect: undefined,
          cooldown: "off"
        }}
      />
    );
    for (const id of VIDEO_CHARACTER_IDS) expect(html).toContain(VIDEO_CHARACTERS[id].name);
    for (const emotion of AVATAR_EMOTIONS) expect(html).toContain(`>${emotion}</button>`);
    expect(html).toContain("A · HablarFeliz.mp4");
    expect(html).toContain("Speech paused");
    expect(html).toContain("Offering");
  });
});
