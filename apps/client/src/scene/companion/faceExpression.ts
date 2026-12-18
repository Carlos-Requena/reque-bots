import type { CompanionMood } from "./animator.js";
import type { FaceState } from "./faceDraw.js";

export type MouthShape = "closed" | "small" | "open" | "o";

export const MOUTHS: Readonly<Record<MouthShape, { open: number; width: number; round: number }>> = {
  closed: { open: 0, width: 0.7, round: 0 },
  small: { open: 0.34, width: 0.62, round: 0.15 },
  open: { open: 1, width: 1, round: 0.08 },
  o: { open: 0.62, width: 0.46, round: 1 }
};

export interface Expression {
  open: number;
  squint: number;
  gazeX: number;
  gazeY: number;
  pupil: number;
  browRaise: number;
  browTilt: number;
  mouth: MouthShape;
  blush: number;
}

/** Expression preset for every companion state. `talking` hands the mouth to lip sync. */
export const EXPRESSIONS: Readonly<Record<CompanionMood, Expression>> = {
  idle: { open: 1, squint: 0, gazeX: 0, gazeY: 0, pupil: 1, browRaise: 0, browTilt: 0, mouth: "small", blush: 0.6 },
  thinking: {
    open: 0.86,
    squint: 0.08,
    gazeX: -0.55,
    gazeY: -0.75,
    pupil: 0.96,
    browRaise: 0.25,
    browTilt: 0.45,
    mouth: "closed",
    blush: 0.35
  },
  working: {
    open: 0.82,
    squint: 0.12,
    gazeX: 0,
    gazeY: 0.45,
    pupil: 0.95,
    browRaise: -0.35,
    browTilt: -0.4,
    mouth: "closed",
    blush: 0.3
  },
  waiting_approval: {
    open: 1,
    squint: 0,
    gazeX: 0,
    gazeY: -0.1,
    pupil: 1.04,
    browRaise: 0.8,
    browTilt: 0.25,
    mouth: "o",
    blush: 0.45
  },
  talking: { open: 1, squint: 0, gazeX: 0, gazeY: 0, pupil: 1, browRaise: 0.2, browTilt: 0, mouth: "small", blush: 0.6 },
  happy: { open: 1, squint: 0.42, gazeX: 0, gazeY: 0, pupil: 1, browRaise: 0.55, browTilt: 0.1, mouth: "open", blush: 1 },
  error: {
    open: 0.92,
    squint: 0,
    gazeX: 0.2,
    gazeY: 0.35,
    pupil: 0.9,
    browRaise: 0.2,
    browTilt: 0.95,
    mouth: "small",
    blush: 0.15
  }
};

export interface MouthDrive {
  open: number;
  round: number;
}

export interface FaceInput {
  mood: CompanionMood;
  lookX: number;
  lookY: number;
  reduced: boolean;
  speech?: MouthDrive | null;
}

const damp = (value: number, target: number, rate: number, dt: number) =>
  target + (value - target) * Math.exp(-rate * dt);

export function stateKey(state: FaceState) {
  return Object.values(state)
    .map((v) => Math.round(v * 200))
    .join(",");
}

/**
 * Smooths expression presets, schedules natural blinks (2.5–5.5 s, sometimes doubled) and small
 * saccades, and mixes lip sync into the mouth. `update` returns true only when the drawn sheet changes.
 */
export function createFaceController(random: () => number = Math.random) {
  const idle = EXPRESSIONS.idle;
  const state: FaceState = {
    open: 1,
    squint: 0,
    gazeX: 0,
    gazeY: 0,
    pupil: 1,
    browRaise: 0,
    browTilt: 0,
    mouthOpen: MOUTHS[idle.mouth].open,
    mouthWidth: MOUTHS[idle.mouth].width,
    mouthRound: MOUTHS[idle.mouth].round,
    blush: idle.blush
  };
  let clock = 0;
  let blinkAt = 1.2 + random() * 2;
  let blinkEnd = -1;
  let saccadeAt = 1;
  let jitterX = 0;
  let jitterY = 0;
  let key = "";
  let lidOpen = 1;
  const blinkLength = 0.16;

  function blink() {
    if (clock < blinkAt) return 1;
    const phase = (clock - blinkAt) / blinkLength;
    if (phase >= 1) {
      blinkEnd = clock;
      blinkAt = clock + (random() < 0.15 ? 0.12 : 2.5 + random() * 3);
      return 1;
    }
    return Math.abs(phase * 2 - 1) ** 1.3;
  }

  return {
    state,
    get lastBlink() {
      return blinkEnd;
    },
    update(dt: number, input: FaceInput) {
      clock += dt;
      const target = EXPRESSIONS[input.mood];
      const ease = (value: number, goal: number, speed = 10) =>
        input.reduced ? goal : damp(value, goal, speed, dt);
      if (!input.reduced && clock >= saccadeAt) {
        saccadeAt = clock + 0.8 + random() * 2.2;
        jitterX = (random() - 0.5) * 0.18;
        jitterY = (random() - 0.5) * 0.12;
      }
      if (input.reduced) jitterX = jitterY = 0;
      const lid = input.reduced ? 1 : blink();
      lidOpen = ease(lidOpen, target.open, 14);
      state.open = lidOpen * lid;
      state.squint = ease(state.squint, target.squint);
      const lookX = target.gazeX + input.lookX * (input.mood === "thinking" ? 0.25 : 0.85) + jitterX;
      const lookY = target.gazeY - input.lookY * 0.7 + jitterY;
      state.gazeX = ease(state.gazeX, Math.max(-1, Math.min(1, lookX)), 16);
      state.gazeY = ease(state.gazeY, Math.max(-1, Math.min(1, lookY)), 16);
      state.pupil = ease(state.pupil, target.pupil);
      state.browRaise = ease(state.browRaise, target.browRaise, 8);
      state.browTilt = ease(state.browTilt, target.browTilt, 8);
      state.blush = ease(state.blush, target.blush, 4);
      const speech = input.speech;
      const shape = MOUTHS[target.mouth];
      const goal = speech
        ? { open: speech.open, width: 0.55 + 0.45 * speech.open - 0.25 * speech.round, round: speech.round }
        : shape;
      const fast = speech ? 28 : 12;
      state.mouthOpen = ease(state.mouthOpen, goal.open, fast);
      state.mouthWidth = ease(state.mouthWidth, goal.width, fast);
      state.mouthRound = ease(state.mouthRound, goal.round, fast);
      const next = stateKey(state);
      const changed = next !== key;
      key = next;
      return changed;
    }
  };
}

export type FaceController = ReturnType<typeof createFaceController>;
