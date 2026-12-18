import { type AnimationClip, Mesh, type Object3D } from "three";
import type { BotVisualMood } from "@requena-bots/shared";
import { disposeTree, fetchGltf, normalizeModel } from "../glbModel.js";
import { createAnimator, type CompanionMood } from "./animator.js";
import { createFaceRig, type FaceFit } from "./faceRig.js";
import { FACE_STYLES, type FaceStyleId, type FaceTuning } from "./faceStyles.js";
import type { MouthDrive } from "./faceExpression.js";
import { createAudioLipSync, createTextLipSync, type Analyser, type LipSource } from "./lipSync.js";
import { adaptClip, findBone, retargetClip, SMART_RIG_TO_MIXAMO } from "./retarget.js";
import { applyAnimeToon, type AnimeToonOptions } from "./toon.js";

export interface CompanionSpec {
  url: string;
  face: FaceStyleId;
  fit: Partial<FaceFit>;
  toon: AnimeToonOptions;
}

/** Shared humanoid clips (idle, wave, happy) authored on the Meshy SmartRig skeleton. */
export const SHARED_MOVES_URL = "/models/moves.glb";
export const REQUIRED_CLIP = "idle";

/** A clip counts only if it rotates at least `minimum` of the named bones (all bones when `bones` is omitted). */
export function hasUsableClip(
  clips: readonly AnimationClip[],
  name: string,
  bones?: ReadonlySet<string>,
  minimum = 5
) {
  const drives = (track: string) =>
    track.endsWith(".quaternion") && (!bones || bones.has(track.slice(0, -".quaternion".length)));
  return clips.some((clip) => clip.name === name && clip.tracks.filter((track) => drives(track.name)).length >= minimum);
}


export const COMPANIONS = {
  azusa: {
    url: "/models/azusa.glb",
    face: "azusa",
    fit: { offsetY: 0.327, scale: 0.83 },
    toon: { ink: "#1b1a22" }
  },
  mihari: {
    url: "/models/mihari.glb",
    face: "mihari",
    fit: { offsetY: 0.195, scale: 0.865 },
    toon: { ink: "#5c4558" }
  },
  mahiro: {
    url: "/models/mahiro.glb",
    face: "mahiro",
    fit: { offsetY: 0.221, scale: 0.67, eraseMargin: 1.75 },
    toon: { ink: "#553d4a" }
  }
} as const satisfies Record<string, CompanionSpec>;

export type CompanionId = keyof typeof COMPANIONS;

export function isCompanion(value: string): value is CompanionId {
  return Object.hasOwn(COMPANIONS, value);
}

export interface CompanionInput {
  mood: BotVisualMood;
  lookX: number;
  lookY: number;
  reduced: boolean;
}

export function speakingMood(mood: BotVisualMood, speaking: boolean): CompanionMood {
  if (!speaking || mood === "waiting_approval" || mood === "error") return mood;
  return "talking";
}

/** Audio wins over text while it is audible. A queued line keeps the companion talking between visemes. */
export function mixSpeech(spoken: MouthDrive | null, heard: MouthDrive | null, pending: number, reduced: boolean) {
  const speaking = heard !== null || spoken !== null || pending > 0;
  return { speaking, speech: reduced ? null : (heard ?? spoken) };
}

export interface CompanionOptions {
  spec: CompanionSpec;
  signal: AbortSignal;
  movesUrl?: string | null;
  random?: () => number;
  tuning?: FaceTuning;
}

/** SmartRig bones whose Mixamo counterpart exists on `target`; only these can animate it. */
export function reachableSources(target: Object3D): ReadonlySet<string> {
  return new Set(Object.entries(SMART_RIG_TO_MIXAMO).flatMap(([bone, source]) => (findBone(target, bone) ? [source] : [])));
}

async function sharedClips(url: string | null, target: Object3D, signal: AbortSignal) {
  if (!url) return [];
  const moves = await fetchGltf(url, signal);
  const reachable = reachableSources(target);
  try {
    return moves.animations
      .filter((clip) => hasUsableClip([clip], clip.name, reachable))
      .map((clip) => retargetClip(clip, moves.scene, target, SMART_RIG_TO_MIXAMO));
  } finally {
    disposeTree(...moves.scenes);
  }
}

/**
 * Loads a rigged chibi GLB and turns it into a live companion: anime cel shading, a 2D face sheet
 * on the head bone, its own clips plus the retargeted shared moves, mood-driven animation and
 * text or audio lip sync.
 */
export async function loadCompanion({
  spec,
  signal,
  movesUrl = SHARED_MOVES_URL,
  random,
  tuning
}: CompanionOptions) {
  const gltf = await fetchGltf(spec.url, signal);
  const scene = gltf.scene;
  const cleanup: (() => void)[] = [() => disposeTree(...gltf.scenes)];
  try {
    const own = gltf.animations.map((clip) => adaptClip(clip, scene));
    const shared = await sharedClips(movesUrl, scene, signal);
    signal.throwIfAborted();
    if (!hasUsableClip([...own, ...shared], REQUIRED_CLIP)) throw new Error("The companion has no usable idle clip.");
    const face = createFaceRig({
      root: scene,
      style: FACE_STYLES[spec.face],
      fit: spec.fit,
      ...(random ? { random } : {}),
      ...(tuning ? { tuning } : {})
    });
    cleanup.unshift(face.dispose);
    const toon = applyAnimeToon(scene, spec.toon);
    cleanup.unshift(toon.dispose);
    const { body, width } = normalizeModel(scene);
    scene.traverse((part) => {
      if (part instanceof Mesh && (part.userData.face === true || part.name === "Cel · Ink"))
        part.castShadow = part.receiveShadow = false;
    });
    const clips: AnimationClip[] = [...own, ...shared];
    const animator = createAnimator(scene, clips, random);
    cleanup.unshift(animator.dispose);
    animator.setMood("idle");
    const text = createTextLipSync();
    let audio: LipSource | null = null;
    return {
      body,
      width,
      face,
      animator,
      clips: clips.map((clip) => clip.name),
      say(chunk: string) {
        text.push(chunk);
      },
      hush() {
        text.clear();
      },
      listen(analyser: Analyser | null) {
        audio = analyser ? createAudioLipSync(analyser) : null;
      },
      update(dt: number, input: CompanionInput) {
        if (input.reduced) text.clear();
        const spoken = text.update(dt);
        const heard = audio?.update(dt) ?? null;
        const { speaking, speech } = mixSpeech(spoken, heard, text.pending, input.reduced);
        const mood = speakingMood(input.mood, speaking);
        animator.setMood(mood);
        animator.update(dt, { x: input.lookX, y: input.lookY }, input.reduced);
        face.update(dt, { mood, lookX: input.lookX, lookY: input.lookY, reduced: input.reduced, speech });
      },
      dispose() {
        for (const step of cleanup) step();
      }
    };
  } catch (error) {
    for (const step of cleanup) step();
    throw error;
  }
}

export type Companion = Awaited<ReturnType<typeof loadCompanion>>;
