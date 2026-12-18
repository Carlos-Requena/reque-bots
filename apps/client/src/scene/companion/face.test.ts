import { describe, expect, it } from "vitest";
import { BotVisualMoodSchema } from "@requena-bots/shared";
import { MOOD_PLANS } from "./animator.js";
import { drawFace, type Face2D, type FaceState } from "./faceDraw.js";
import { createFaceController, EXPRESSIONS, MOUTHS } from "./faceExpression.js";
import { clampTuning, DEFAULT_FACE_TUNING, FACE_STYLES, tuneStyle } from "./faceStyles.js";
import { createAudioLipSync, createTextLipSync, viseme } from "./lipSync.js";

interface Call {
  name: string;
  args: unknown[];
}

function recorder() {
  const calls: Call[] = [];
  const props: Record<string, unknown> = {};
  const target = {
    calls,
    props,
    createLinearGradient: (...args: unknown[]) => {
      calls.push({ name: "createLinearGradient", args });
      return { addColorStop: (...stop: unknown[]) => calls.push({ name: "addColorStop", args: stop }) };
    }
  };
  const proxy = new Proxy(target, {
    get(obj, key: string) {
      if (key in obj) return obj[key as keyof typeof obj];
      if (key in props) return props[key];
      return (...args: unknown[]) => calls.push({ name: key, args });
    },
    set(_obj, key: string, value: unknown) {
      props[key] = value;
      calls.push({ name: `set:${key}`, args: [value] });
      return true;
    }
  });
  return { ctx: proxy as unknown as Face2D & CanvasRenderingContext2D, calls };
}

function stateFor(mood: keyof typeof EXPRESSIONS): FaceState {
  const e = EXPRESSIONS[mood];
  const m = MOUTHS[e.mouth];
  return {
    open: e.open,
    squint: e.squint,
    gazeX: e.gazeX,
    gazeY: e.gazeY,
    pupil: e.pupil,
    browRaise: e.browRaise,
    browTilt: e.browTilt,
    mouthOpen: m.open,
    mouthWidth: m.width,
    mouthRound: m.round,
    blush: e.blush
  };
}

const moods = [...BotVisualMoodSchema.options, "talking"] as const;
const styles = Object.keys(FACE_STYLES) as (keyof typeof FACE_STYLES)[];

describe("face sheet drawing", () => {
  it.each(styles)("paints %s in four finite layers for every expression", (id) => {
    for (const mood of moods) {
      const { ctx, calls } = recorder();
      drawFace(ctx, FACE_STYLES[id], stateFor(mood));
      expect(calls[0]?.name).toBe("clearRect");
      for (const call of calls)
        for (const arg of call.args) if (typeof arg === "number") expect(Number.isFinite(arg)).toBe(true);
      const eyes = calls.filter((c) => c.name === "translate" && c.args[1] === FACE_STYLES[id].eyeY);
      expect(eyes.map((c) => c.args[0])).toEqual([256 - FACE_STYLES[id].spacing / 2, 256 + FACE_STYLES[id].spacing / 2]);
      expect(calls.some((c) => c.name === "set:fillStyle" && c.args[0] === FACE_STYLES[id].mouth.fill) || mood !== "happy").toBe(
        true
      );
    }
  });

  it("hides the iris while the lid is closed and skips blush at zero", () => {
    const style = FACE_STYLES.mihari;
    const open = recorder();
    drawFace(open.ctx, style, stateFor("idle"));
    const closed = recorder();
    drawFace(closed.ctx, style, { ...stateFor("idle"), open: 0, blush: 0 });
    const iris = (calls: Call[]) => calls.filter((c) => c.name === "set:fillStyle" && c.args[0] === style.eye.pupil.color);
    expect(iris(open.calls)).toHaveLength(2);
    expect(iris(closed.calls)).toHaveLength(0);
    expect(closed.calls.some((c) => c.name === "set:fillStyle" && c.args[0] === style.blush.color)).toBe(false);
  });

  it("keeps highlights on the same screen side in both eyes", () => {
    const style = FACE_STYLES.azusa;
    const { ctx, calls } = recorder();
    drawFace(ctx, style, stateFor("idle"));
    const dot = style.eye.dots[0];
    const radius = (dot?.r ?? 0) * style.eye.width;
    const xs = calls.filter((c) => c.name === "ellipse" && c.args[2] === radius).map((c) => Number(c.args[0]));
    expect(xs).toHaveLength(2);
    expect(Math.sign(xs[0] ?? 0)).toBe(-Math.sign(xs[1] ?? 0));
  });
});

function extents(id: keyof typeof FACE_STYLES, tuning: Parameters<typeof tuneStyle>[1], mood: (typeof moods)[number]) {
  const { ctx, calls } = recorder();
  drawFace(ctx, tuneStyle(FACE_STYLES[id], tuning), { ...stateFor(mood), browRaise: 1, browTilt: 1, mouthOpen: 1, mouthRound: 0 });
  const stack: [number, number, number, number][] = [];
  let m: [number, number, number, number] = [1, 1, 0, 0];
  const xs: number[] = [];
  const ys: number[] = [];
  const put = (x: number, y: number) => {
    xs.push(m[0] * x + m[2]);
    ys.push(m[1] * y + m[3]);
  };
  for (const { name, args } of calls) {
    const n = args.map(Number);
    if (name === "save") stack.push([...m]);
    else if (name === "restore") m = stack.pop() ?? [1, 1, 0, 0];
    else if (name === "translate") m = [m[0], m[1], m[2] + m[0] * (n[0] ?? 0), m[3] + m[1] * (n[1] ?? 0)];
    else if (name === "scale") m = [m[0] * (n[0] ?? 1), m[1] * (n[1] ?? 1), m[2], m[3]];
    else if (name === "moveTo" || name === "lineTo") put(n[0] ?? 0, n[1] ?? 0);
    else if (name === "ellipse") {
      put((n[0] ?? 0) - (n[2] ?? 0), (n[1] ?? 0) - (n[3] ?? 0));
      put((n[0] ?? 0) + (n[2] ?? 0), (n[1] ?? 0) + (n[3] ?? 0));
    }
  }
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
}

describe("face tuning", () => {
  it.each(styles)("keeps %s on the sheet at every slider extreme", (id) => {
    const corners = [
      { eyeScale: 1.4, eyeSpacing: 60, eyeY: 60, browScale: 1.6, browY: 50, mouthScale: 1.6, mouthY: 60 },
      { eyeScale: 1.4, eyeSpacing: 60, eyeY: -60, browScale: 1.6, browY: -50, mouthScale: 1.6, mouthY: -60 },
      { eyeScale: 0.6, eyeSpacing: -60, eyeY: -60, browScale: 0.5, browY: -50, mouthScale: 0.5, mouthY: 60 }
    ];
    for (const corner of corners)
      for (const mood of ["happy", "waiting_approval", "error"] as const) {
        const box = extents(id, { ...DEFAULT_FACE_TUNING, ...corner }, mood);
        expect(box.minX).toBeGreaterThanOrEqual(0);
        expect(box.minY).toBeGreaterThanOrEqual(0);
        expect(box.maxX).toBeLessThanOrEqual(512);
        expect(box.maxY).toBeLessThanOrEqual(512);
      }
  });

  it("moves and scales eyes, brows and mouth inside the slider limits", () => {
    const base = FACE_STYLES.mahiro;
    const tuned = tuneStyle(base, { ...DEFAULT_FACE_TUNING, eyeScale: 0.8, eyeSpacing: 10, eyeY: -6, mouthY: 12, browScale: 1.2 });
    expect(tuned.eye.width).toBeCloseTo(base.eye.width * 0.8);
    expect(tuned.spacing).toBe(base.spacing + 10);
    expect(tuned.eyeY).toBe(base.eyeY - 6);
    expect(tuned.brow.y).toBe(base.brow.y - 6);
    expect(tuned.mouth.y).toBe(base.mouth.y + 12);
    expect(tuned.brow.length).toBeCloseTo(base.brow.length * 1.2);
    expect(clampTuning({ eyeScale: 9, mouthY: -900, browY: Number.NaN })).toEqual({
      ...DEFAULT_FACE_TUNING,
      eyeScale: 1.4,
      mouthY: -60
    });
  });
});

describe("face controller", () => {
  it("has an expression and an animation plan for every companion state", () => {
    for (const mood of moods) {
      expect(EXPRESSIONS[mood]).toBeDefined();
      expect(MOOD_PLANS[mood].loop.length).toBeGreaterThan(0);
    }
  });

  it("blinks every 2.5–5.5 s, sometimes twice, and redraws only on change", () => {
    let seed = 7;
    const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const face = createFaceController(random);
    const ends: number[] = [];
    let last = face.lastBlink;
    let redraws = 0;
    for (let i = 0; i < 60 * 300; i++) {
      if (face.update(1 / 60, { mood: "idle", lookX: 0, lookY: 0, reduced: false })) redraws++;
      if (face.lastBlink !== last) ends.push((last = face.lastBlink));
    }
    expect(ends.length).toBeGreaterThan(50);
    const gaps = ends.slice(1).map((end, i) => end - (ends[i] ?? 0));
    for (const gap of gaps) expect(gap > 0.2 && gap < 5.8).toBe(true);
    expect(gaps.some((gap) => gap < 0.5)).toBe(true);
    expect(redraws).toBeLessThan(60 * 300);
    const still = createFaceController(random);
    still.update(1 / 60, { mood: "idle", lookX: 0, lookY: 0, reduced: true });
    expect(still.update(1 / 60, { mood: "idle", lookX: 0, lookY: 0, reduced: true })).toBe(false);
    expect(still.update(1 / 60, { mood: "happy", lookX: 0, lookY: 0, reduced: true })).toBe(true);
    expect(still.state.squint).toBe(EXPRESSIONS.happy.squint);
  });

  it("lets lip sync drive the mouth and the pointer drive the pupils", () => {
    const face = createFaceController(() => 0.5);
    for (let i = 0; i < 30; i++)
      face.update(1 / 60, { mood: "talking", lookX: 1, lookY: 0, reduced: false, speech: { open: 1, round: 0 } });
    expect(face.state.mouthOpen).toBeGreaterThan(0.9);
    expect(face.state.gazeX).toBeGreaterThan(0.5);
    for (let i = 0; i < 30; i++)
      face.update(1 / 60, { mood: "talking", lookX: 0, lookY: 0, reduced: false, speech: { open: 0, round: 0 } });
    expect(face.state.mouthOpen).toBeLessThan(0.05);
  });
});

describe("lip sync", () => {
  it("maps vowels, lip consonants and pauses to mouth shapes", () => {
    expect(viseme("A")).toEqual({ open: 1, round: 0 });
    expect(viseme("o").round).toBe(1);
    expect(viseme("m").open).toBe(0);
    expect(viseme(" ").open).toBe(0);
    expect(viseme("t").open).toBeGreaterThan(0);
  });

  it("plays streamed text at a speaking pace and then rests", () => {
    const lips = createTextLipSync(10);
    lips.push("ho");
    lips.push("la.");
    const shapes = [];
    for (let i = 0; i < 24; i++) shapes.push(lips.update(0.05));
    expect(shapes[0]).toEqual(viseme("h"));
    expect(shapes[1]).toEqual(viseme("o"));
    expect(shapes.at(-1)).toBeNull();
    expect(lips.pending).toBe(0);
  });

  it("opens with audio loudness and closes on silence", () => {
    let amplitude = 0.6;
    const analyser = {
      fftSize: 64,
      getByteTimeDomainData(array: Uint8Array) {
        array.forEach((_, i) => (array[i] = 128 + Math.round(127 * amplitude * Math.sin(i))));
      },
      getByteFrequencyData(array: Uint8Array) {
        array.fill(0);
        array[2] = 200;
      }
    };
    const lips = createAudioLipSync(analyser);
    let shape = lips.update(0.1);
    for (let i = 0; i < 10; i++) shape = lips.update(0.1);
    expect(shape?.open).toBeGreaterThan(0.5);
    amplitude = 0;
    for (let i = 0; i < 10; i++) shape = lips.update(0.1);
    expect(shape).toBeNull();
  });

  it("closes the mouth during short gaps before going silent", () => {
    let amplitude = 0.6;
    const analyser = {
      fftSize: 64,
      getByteTimeDomainData(array: Uint8Array) {
        array.forEach((_, i) => (array[i] = 128 + Math.round(127 * amplitude * Math.sin(i))));
      },
      getByteFrequencyData(array: Uint8Array) {
        array.fill(10);
      }
    };
    const lips = createAudioLipSync(analyser, 0.02, 0.3);
    for (let i = 0; i < 5; i++) lips.update(0.05);
    amplitude = 0;
    const gap = [lips.update(0.05), lips.update(0.05), lips.update(0.05)];
    expect(gap.at(-1)).toEqual({ open: 0, round: 0 });
    for (let i = 0; i < 6; i++) lips.update(0.05);
    expect(lips.update(0.05)).toBeNull();
  });
});
