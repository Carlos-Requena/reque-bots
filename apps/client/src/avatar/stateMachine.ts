import {
  EMOTION_MAP, OFFERING_CLIP, THINKING_CLIP, resolveClipPool,
  type AvatarEmotion, type AvatarEffect, type AvatarOverlay, type VideoCharacterId
} from "./manifest.js";

export type AvatarMode = "thinking" | "talking" | "offering" | "idle";
export interface AvatarSignal {
  emotion: AvatarEmotion;
  isThinking: boolean;
  isSpeaking: boolean;
  isSpeechPaused: boolean;
  isAwaitingConfirmation: boolean;
}

export const DEFAULT_IDLE_COOLDOWN_MS = 7_000;

export interface AvatarTarget {
  mode: AvatarMode;
  clipKind: "idle" | "talking";
  pool: readonly string[];
  crossfadeMs: number;
  playbackRate: number | undefined;
  overlay: AvatarOverlay | undefined;
  effect: AvatarEffect | undefined;
  scale: number | undefined;
}

interface TargetOptions {
  cooldownElapsed?: boolean;
  failedClips?: ReadonlySet<string> | undefined;
  previous?: Pick<AvatarTarget, "mode" | "clipKind"> | undefined;
}

export function resolveAvatarTarget(
  characterId: VideoCharacterId, signal: AvatarSignal,
  { cooldownElapsed, failedClips, previous }: TargetOptions = {}
): AvatarTarget {
  const mode = signal.isSpeaking ? "talking" : signal.isThinking ? "thinking" :
    signal.isAwaitingConfirmation ? "offering" : "idle";
  const clipKind = signal.isSpeaking && !signal.isSpeechPaused ? "talking" : "idle";
  const spec = mode === "thinking" || mode === "offering" ? undefined :
    EMOTION_MAP[mode === "idle" && cooldownElapsed ? "neutral" : signal.emotion];
  const clips = spec?.[clipKind] ?? (mode === "thinking" ? THINKING_CLIP : OFFERING_CLIP);
  const speechChange = mode === "talking"
    ? !previous || previous.mode === "idle" || (previous.mode === "talking" && previous.clipKind !== clipKind)
    : mode === "idle" && previous?.mode === "talking";
  return {
    mode, clipKind, pool: resolveClipPool(characterId, clips, clipKind, failedClips),
    crossfadeMs: speechChange ? 135 : 180,
    playbackRate: spec?.playbackRate, overlay: spec?.overlay, effect: spec?.effect, scale: spec?.scale
  };
}

export function pickNextClip(pool: readonly string[], currentClip: string | null, random = Math.random): string {
  const choices = pool.filter((clip) => clip !== currentClip);
  const next = choices[Math.floor(random() * choices.length)] ?? choices[0] ?? pool[0];
  if (!next) throw new RangeError("Cannot pick from an empty clip pool");
  return next;
}

export function resolvePlaybackRate(explicitRate: number | undefined, isVariantRotation: boolean, random = Math.random) {
  return explicitRate ?? (isVariantRotation ? 0.95 + random() * 0.1 : 1);
}
