export interface IrisBand {
  from: number;
  color: string;
}

export interface Dot {
  x: number;
  y: number;
  r: number;
  color: string;
}

export interface EyeStyle {
  width: number;
  height: number;
  innerY: number;
  outerY: number;
  peak: number;
  belly: number;
  ink: string;
  lash: number;
  flick: number;
  flickAngle: number;
  wrap: number;
  lowerEnd: number;
  lowerLash: number;
  lowerInk: string;
  crease: number;
  sclera: string;
  scleraShade: string;
  iris: { x: number; y: number; rx: number; ry: number; outline: number; bands: readonly IrisBand[]; blend: boolean };
  pupil: { x: number; y: number; rx: number; ry: number; color: string };
  dots: readonly Dot[];
  sparkle?: { color: string; y: number; width: number };
  image?: string;
}

export interface FaceStyle {
  eye: EyeStyle;
  eyeY: number;
  spacing: number;
  brow: { color: string; y: number; length: number; width: number; arch: number };
  mouth: { y: number; width: number; depth: number; ink: string; fill: string; tongue: string; teeth: boolean };
  blush: { color: string; x: number; y: number; marks: number; slant: number; soft: number };
}

const mihariInk = "#5c4558";
const mahiroInk = "#553d4a";

/** Eye and mouth designs measured from the reference portraits; canvas units are pixels on a 512 face sheet. */
export const FACE_STYLES = {
  mihari: {
    eyeY: 236,
    spacing: 200,
    eye: {
      width: 110,
      height: 138,
      innerY: 0.02,
      outerY: -0.12,
      peak: 0.6,
      belly: 0.62,
      ink: mihariInk,
      lash: 0.13,
      flick: 0.07,
      flickAngle: 1.1,
      wrap: 0.32,
      lowerEnd: 0.72,
      lowerLash: 0.05,
      lowerInk: mihariInk,
      crease: 0,
      sclera: "#fffffd",
      scleraShade: "#ebe3ef",
      iris: {
        x: -0.08,
        y: 0.05,
        rx: 0.39,
        ry: 0.47,
        outline: 0.04,
        blend: false,
        bands: [
          { from: 0, color: "#a1625c" },
          { from: 0.31, color: "#c97969" },
          { from: 0.66, color: "#f4bb85" }
        ]
      },
      pupil: { x: 0.03, y: -0.04, rx: 0.12, ry: 0.24, color: "#f7e2d2" },
      dots: [
        { x: -0.2, y: -0.31, r: 0.075, color: "#ffffff" },
        { x: -0.08, y: -0.36, r: 0.035, color: "#ffffff" },
        { x: 0.4, y: 0.16, r: 0.05, color: "#e2efd6" }
      ]
    },
    brow: { color: mihariInk, y: 128, length: 78, width: 5, arch: 9 },
    mouth: { y: 334, width: 92, depth: 66, ink: mihariInk, fill: "#ef9a9b", tongue: "#f7c3bf", teeth: false },
    blush: { color: "#f19f9b", x: 0.58, y: 0.66, marks: 3, slant: 0.18, soft: 0.25 }
  },
  mahiro: {
    eyeY: 232,
    spacing: 206,
    eye: {
      width: 104,
      height: 134,
      innerY: 0.06,
      outerY: -0.06,
      peak: 0.62,
      belly: 0.64,
      ink: mahiroInk,
      lash: 0.12,
      flick: 0.3,
      flickAngle: 0.15,
      wrap: 0.12,
      lowerEnd: 0.62,
      lowerLash: 0.035,
      lowerInk: mahiroInk,
      crease: 0.035,
      sclera: "#ffffff",
      scleraShade: "#eee6ea",
      iris: {
        x: -0.03,
        y: 0.04,
        rx: 0.37,
        ry: 0.49,
        outline: 0.04,
        blend: false,
        bands: [
          { from: 0, color: "#a96f64" },
          { from: 0.36, color: "#c18a6d" },
          { from: 0.56, color: "#f7d095" }
        ]
      },
      pupil: { x: 0.0, y: -0.08, rx: 0.1, ry: 0.22, color: "#f3e2d8" },
      dots: [
        { x: -0.36, y: -0.36, r: 0.07, color: "#ffffff" },
        { x: 0.38, y: 0.3, r: 0.06, color: "#ffffff" }
      ]
    },
    brow: { color: mahiroInk, y: 122, length: 80, width: 5, arch: 10 },
    mouth: { y: 372, width: 96, depth: 62, ink: mahiroInk, fill: "#f0a19f", tongue: "#f7c6c0", teeth: false },
    blush: { color: "#ee9e9c", x: 0.6, y: 0.68, marks: 3, slant: 0.05, soft: 0.22 }
  },
  azusa: {
    eyeY: 238,
    spacing: 212,
    eye: {
      width: 106,
      height: 114,
      innerY: 0.1,
      outerY: -0.14,
      peak: 0.6,
      belly: 0.6,
      ink: "#0d0c0e",
      lash: 0.15,
      flick: 0.28,
      flickAngle: 0.35,
      wrap: 0.08,
      lowerEnd: 0.5,
      lowerLash: 0.025,
      lowerInk: "#5d5258",
      crease: 0,
      sclera: "#fbfbfb",
      scleraShade: "#cdd3de",
      iris: {
        x: -0.05,
        y: 0.07,
        rx: 0.41,
        ry: 0.46,
        outline: 0,
        blend: true,
        bands: [
          { from: 0, color: "#0f0b0a" },
          { from: 0.48, color: "#2a0d07" },
          { from: 1, color: "#5a2312" }
        ]
      },
      pupil: { x: 0.02, y: 0.02, rx: 0.14, ry: 0.2, color: "#0b0606" },
      dots: [
        { x: -0.17, y: -0.24, r: 0.15, color: "#ffffff" },
        { x: 0.08, y: -0.06, r: 0.04, color: "#e9c7b8" },
        { x: 0.21, y: 0.3, r: 0.06, color: "#ffffff" }
      ],
      sparkle: { color: "#c18678", y: 0.27, width: 0.42 }
    },
    brow: { color: "#1b1a20", y: 132, length: 82, width: 4.5, arch: 8 },
    mouth: { y: 366, width: 78, depth: 58, ink: "#3a1c1e", fill: "#a8474c", tongue: "#e08c8c", teeth: true },
    blush: { color: "#e39c86", x: 0.62, y: 0.7, marks: 2, slant: 0.55, soft: 0.14 }
  }
} as const satisfies Record<string, FaceStyle>;

export type FaceStyleId = keyof typeof FACE_STYLES;

export interface FaceTuning {
  eyeScale: number;
  eyeSpacing: number;
  eyeY: number;
  browScale: number;
  browY: number;
  mouthScale: number;
  mouthY: number;
}

export const DEFAULT_FACE_TUNING: FaceTuning = {
  eyeScale: 1,
  eyeSpacing: 0,
  eyeY: 0,
  browScale: 1,
  browY: 0,
  mouthScale: 1,
  mouthY: 0
};

/** Slider limits: scales are multipliers, the rest are offsets in sheet pixels (positive = apart or down). */
export const FACE_TUNING_LIMITS: Readonly<Record<keyof FaceTuning, readonly [number, number, number]>> = {
  eyeScale: [0.6, 1.4, 0.02],
  eyeSpacing: [-60, 60, 2],
  eyeY: [-60, 60, 2],
  browScale: [0.5, 1.6, 0.05],
  browY: [-50, 50, 2],
  mouthScale: [0.5, 1.6, 0.05],
  mouthY: [-60, 60, 2]
};

export function clampTuning(value: Partial<Record<keyof FaceTuning, unknown>>): FaceTuning {
  const out = { ...DEFAULT_FACE_TUNING };
  for (const key of Object.keys(FACE_TUNING_LIMITS) as (keyof FaceTuning)[]) {
    const raw = value[key];
    const [min, max] = FACE_TUNING_LIMITS[key];
    if (typeof raw === "number" && Number.isFinite(raw)) out[key] = Math.min(max, Math.max(min, raw));
  }
  return out;
}

const SHEET = 512;
const EDGE = 6;
const within = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));

/** Applies per-bot tuning on top of a character's measured face design, keeping every layer on the sheet. */
export function tuneStyle(style: FaceStyle, tuning: FaceTuning): FaceStyle {
  const t = clampTuning(tuning);
  const width = style.eye.width * t.eyeScale;
  const height = style.eye.height * t.eyeScale;
  const reach = width * (0.5 + style.eye.flick) + height * style.eye.lash;
  const cheek = (SHEET / 2 - EDGE - width * 0.36) / style.blush.x;
  const spacing = within(style.spacing + t.eyeSpacing, width + 4, Math.min(2 * (SHEET / 2 - EDGE - reach), cheek));
  const low = Math.max(0.62, style.blush.y + 0.16);
  const depth = style.mouth.depth * t.mouthScale;
  const mouthFloor = SHEET - EDGE - depth * 1.46 - 3;
  const eyeY = within(style.eyeY + t.eyeY, EDGE + height * 0.62, Math.min(SHEET - EDGE - height * low, mouthFloor - height * 0.5));
  const arch = style.brow.arch * t.browScale;
  const browY = within(style.brow.y + t.browY + t.eyeY, EDGE + arch + 30, eyeY - height * 0.3);
  const mouthY = within(style.mouth.y + t.mouthY, eyeY + height * 0.5, mouthFloor);
  return {
    ...style,
    eyeY,
    spacing,
    eye: { ...style.eye, width, height },
    brow: { ...style.brow, y: browY, length: style.brow.length * t.browScale, width: style.brow.width * Math.sqrt(t.browScale), arch },
    mouth: { ...style.mouth, y: mouthY, width: style.mouth.width * t.mouthScale, depth }
  };
}
