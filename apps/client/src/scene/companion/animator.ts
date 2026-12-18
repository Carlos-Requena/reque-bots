import {
  type AnimationAction,
  type AnimationClip,
  AnimationMixer,
  Euler,
  LoopOnce,
  LoopRepeat,
  MathUtils,
  type Object3D,
  Quaternion,
  QuaternionKeyframeTrack
} from "three";
import type { BotVisualMood } from "@requena-bots/shared";
import { findBone } from "./retarget.js";

export type CompanionMood = BotVisualMood | "talking";

export interface MoodPlan {
  loop: readonly string[];
  enter?: readonly string[];
  repeat?: readonly string[];
  fidgets?: readonly string[];
  speed?: number;
}

/** Ordered clip preferences per mood. The first clip the character owns wins. */
export const MOOD_PLANS: Readonly<Record<CompanionMood, MoodPlan>> = {
  idle: { loop: ["idle"], fidgets: ["Duda_rascar", "Wave_One_Hand", "wave"] },
  thinking: { loop: ["Duda_rascar", "idle"] },
  working: { loop: ["idle"], speed: 1.35 },
  waiting_approval: { loop: ["idle"], enter: ["Wave_One_Hand", "wave"], repeat: ["Wave_One_Hand", "wave"] },
  happy: { loop: ["happy", "idle"] },
  error: { loop: ["idle"], speed: 0.7 },
  talking: { loop: ["idle"], speed: 1.1 }
};

const lookChain = [
  ["Spine2", 0.15],
  ["Neck", 0.35],
  ["Head", 0.5]
] as const;

export interface LookInput {
  x: number;
  y: number;
}

/** Cross-fades named clips, maps moods to loops with occasional fidgets and turns the head toward a look target. */
export function createAnimator(
  root: Object3D,
  clips: readonly AnimationClip[],
  random: () => number = Math.random
) {
  const mixer = new AnimationMixer(root);
  const actions = new Map<string, AnimationAction>();
  for (const clip of clips) actions.set(clip.name, mixer.clipAction(clip));
  const bones = lookChain.flatMap(([name, weight]) => {
    const bone = findBone(root, name);
    return bone ? [{ bone, weight, base: bone.quaternion.clone() }] : [];
  });
  let current: AnimationAction | undefined;
  let mood: CompanionMood | undefined;
  let base = "";
  let oneShot = false;
  let nextFidget = Infinity;
  let clock = 0;
  let yaw = 0;
  let pitch = 0;
  const parent = new Quaternion();
  const add = new Quaternion();
  const euler = new Euler();
  const rootInverse = new Quaternion();

  function pick(names: readonly string[] | undefined) {
    return names?.find((name) => actions.has(name));
  }

  const weights = new Map<AnimationAction, number>();
  let fadeTime = 0.35;

  const copies = new Map<string, AnimationAction[]>();
  const maxCopies = 12;
  const seams = new Map<string, boolean>();
  let relooping = "";
  let reloopSpeed = 1;

  function seamless(name: string) {
    const known = seams.get(name);
    if (known !== undefined) return known;
    const clip = actions.get(name)?.getClip();
    const first = new Quaternion();
    const last = new Quaternion();
    const smooth = !clip?.tracks.some((track) => {
      if (!(track instanceof QuaternionKeyframeTrack) || track.values.length < 8) return false;
      first.fromArray(track.values, 0);
      last.fromArray(track.values, track.values.length - 4);
      return first.angleTo(last) > 0.12;
    });
    seams.set(name, smooth);
    return smooth;
  }

  function slot(name: string, once: boolean) {
    const primary = actions.get(name);
    if (!primary) return undefined;
    const pool = copies.get(name) ?? [primary];
    copies.set(name, pool);
    if (!once) return pool.find((action) => weights.has(action)) ?? primary;
    const free = pool.find((action) => !weights.has(action));
    if (free) return free;
    if (pool.length < maxCopies) {
      const fresh = mixer.clipAction(primary.getClip().clone());
      pool.push(fresh);
      return fresh;
    }
    return pool.reduce((low, action) => ((weights.get(action) ?? 0) < (weights.get(low) ?? 0) ? action : low));
  }

  function play(name: string, { fade = 0.35, once = false, speed = 1 } = {}) {
    const restart = !once && !seamless(name);
    relooping = restart ? name : "";
    reloopSpeed = speed;
    const next = slot(name, once || restart);
    if (!next) return false;
    if (once || restart || !weights.has(next)) next.reset();
    next.enabled = true;
    next.paused = false;
    next.setLoop(once || restart ? LoopOnce : LoopRepeat, once || restart ? 1 : Infinity);
    next.clampWhenFinished = once || restart;
    next.setEffectiveTimeScale(speed);
    if (!weights.has(next)) weights.set(next, 0);
    next.play();
    current = next;
    oneShot = once;
    fadeTime = Math.max(0.01, fade);
    return true;
  }

  function blend(dt: number, reduced: boolean) {
    const k = reduced ? 1 : 1 - Math.exp((-4 * dt) / fadeTime);
    let total = 0;
    for (const [action, weight] of weights) {
      const next = weight + ((action === current ? 1 : 0) - weight) * k;
      weights.set(action, next);
      total += next;
    }
    for (const [action, weight] of weights) {
      if (action !== current && weight < 0.002) {
        action.stop();
        weights.delete(action);
      } else action.setEffectiveWeight(total > 0 ? weight / total : 1);
    }
  }

  function schedule() {
    const plan = mood ? MOOD_PLANS[mood] : undefined;
    nextFidget = plan?.repeat
      ? clock + 6 + random() * 4
      : plan?.fidgets
        ? clock + 9 + random() * 9
        : Infinity;
  }

  function returnToBase() {
    const plan = mood ? MOOD_PLANS[mood] : undefined;
    if (base) play(base, { fade: 0.45, speed: plan?.speed ?? 1 });
    schedule();
  }

  mixer.addEventListener("finished", (event) => {
    if (event.action !== current) return;
    if (oneShot) returnToBase();
    else if (relooping) play(relooping, { fade: 0.6, speed: reloopSpeed });
  });

  function setMood(next: CompanionMood) {
    if (next === mood) return;
    mood = next;
    const plan = MOOD_PLANS[next];
    base = pick(plan.loop) ?? "";
    const enter = pick(plan.enter);
    if (enter) play(enter, { once: true, fade: 0.3 });
    else if (base) play(base, { speed: plan.speed ?? 1 });
    schedule();
  }

  function fidget() {
    const plan = mood ? MOOD_PLANS[mood] : undefined;
    const pool = (plan?.repeat ?? plan?.fidgets ?? []).filter((name) => actions.has(name) && name !== base);
    const choice = pool[Math.floor(random() * pool.length)];
    if (choice) play(choice, { once: true, fade: 0.4 });
    else schedule();
  }

  function look(target: LookInput, dt: number, reduced: boolean) {
    const tx = reduced ? 0 : MathUtils.clamp(target.x, -1, 1) * 0.62;
    const ty = reduced ? 0 : MathUtils.clamp(target.y, -1, 1) * 0.32;
    yaw = reduced ? tx : MathUtils.damp(yaw, tx, 7, dt);
    pitch = reduced ? -ty : MathUtils.damp(pitch, -ty, 7, dt);
    root.getWorldQuaternion(rootInverse).invert();
    for (const { bone, weight, base } of bones) {
      const owner = bone.parent;
      base.copy(bone.quaternion);
      if (!owner) continue;
      owner.getWorldQuaternion(parent).premultiply(rootInverse);
      add.setFromEuler(euler.set(pitch * weight, yaw * weight, 0));
      bone.quaternion.premultiply(parent.clone().invert().multiply(add).multiply(parent));
      bone.updateMatrixWorld(true);
    }
  }

  return {
    mixer,
    names: [...actions.keys()],
    play,
    setMood,
    get mood() {
      return mood;
    },
    get playing() {
      return current?.getClip().name;
    },
    weightOf(name: string) {
      return (copies.get(name) ?? [actions.get(name)]).reduce(
        (total, action) => total + (action && weights.has(action) ? action.getEffectiveWeight() : 0),
        0
      );
    },
    update(dt: number, target: LookInput, reduced: boolean) {
      clock += dt;
      for (const { bone, base } of bones) bone.quaternion.copy(base);
      if (!reduced && !oneShot && clock >= nextFidget) fidget();
      blend(dt, reduced);
      mixer.update(reduced ? 0 : dt);
      root.updateMatrixWorld(true);
      look(target, dt, reduced);
    },
    dispose() {
      mixer.stopAllAction();
      mixer.uncacheRoot(root);
    }
  };
}

export type Animator = ReturnType<typeof createAnimator>;
