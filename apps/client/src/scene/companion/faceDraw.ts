import type { EyeStyle, FaceStyle } from "./faceStyles.js";

export const FACE_SIZE = 512;

export interface FaceState {
  open: number;
  squint: number;
  gazeX: number;
  gazeY: number;
  pupil: number;
  browRaise: number;
  browTilt: number;
  mouthOpen: number;
  mouthWidth: number;
  mouthRound: number;
  blush: number;
}

export type Face2D = Pick<
  CanvasRenderingContext2D,
  | "save"
  | "restore"
  | "beginPath"
  | "closePath"
  | "moveTo"
  | "lineTo"
  | "ellipse"
  | "fill"
  | "stroke"
  | "clip"
  | "fillRect"
  | "clearRect"
  | "translate"
  | "scale"
  | "rotate"
  | "drawImage"
  | "createLinearGradient"
  | "fillStyle"
  | "strokeStyle"
  | "lineWidth"
  | "lineCap"
  | "lineJoin"
  | "globalAlpha"
>;

type Point = readonly [number, number];
type Curve = readonly [Point, Point, Point, Point];

function bezier([a, b, c, d]: Curve, t: number): Point {
  const u = 1 - t;
  const k0 = u * u * u;
  const k1 = 3 * u * u * t;
  const k2 = 3 * u * t * t;
  const k3 = t * t * t;
  return [k0 * a[0] + k1 * b[0] + k2 * c[0] + k3 * d[0], k0 * a[1] + k1 * b[1] + k2 * c[1] + k3 * d[1]];
}

function trace(ctx: Face2D, curve: Curve, from = 0, to = 1, move = true, steps = 18) {
  for (let i = 0; i <= steps; i++) {
    const [x, y] = bezier(curve, from + ((to - from) * i) / steps);
    if (i === 0 && move) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function taper(ctx: Face2D, curve: Curve, from: number, to: number, start: number, end: number, steps = 14) {
  let [x, y] = bezier(curve, from);
  for (let i = 1; i <= steps; i++) {
    const k = i / steps;
    const [nx, ny] = bezier(curve, from + (to - from) * k);
    ctx.lineWidth = mix(start, end, k * k * (3 - 2 * k));
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(nx, ny);
    ctx.stroke();
    x = nx;
    y = ny;
  }
}
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

export function eyeCurves(eye: EyeStyle, open: number, squint: number) {
  const w = eye.width;
  const h = eye.height;
  const inner: Point = [-w / 2, eye.innerY * h];
  const outer: Point = [w / 2, eye.outerY * h];
  const lidY = mix(eye.belly * h * 0.86, -eye.peak * h, clamp01(open));
  const top: Curve = [inner, [-0.42 * w, lidY], [0.36 * w, lidY], outer];
  const lowY = eye.belly * h * (1 - 0.95 * clamp01(squint));
  const bottom: Curve = [outer, [0.5 * w, lowY], [-0.5 * w, lowY], inner];
  return { top, bottom };
}

function drawIris(ctx: Face2D, eye: EyeStyle, state: FaceState, flip: number) {
  const { iris, pupil } = eye;
  const w = eye.width;
  const h = eye.height;
  const cx = iris.x * w + state.gazeX * w * 0.1;
  const cy = iris.y * h + state.gazeY * h * 0.06;
  const rx = iris.rx * w * state.pupil;
  const ry = iris.ry * h * state.pupil;
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  ctx.clip();
  const top = cy - ry;
  if (iris.blend) {
    const gradient = ctx.createLinearGradient(0, top, 0, cy + ry);
    for (const band of iris.bands) gradient.addColorStop(clamp01(band.from), band.color);
    ctx.fillStyle = gradient;
    ctx.fillRect(cx - rx, top, rx * 2, ry * 2);
  } else {
    iris.bands.forEach((band, i) => {
      const next = iris.bands[i + 1]?.from ?? 1;
      ctx.fillStyle = band.color;
      ctx.fillRect(cx - rx, top + band.from * ry * 2, rx * 2, (next - band.from) * ry * 2 + 1);
    });
  }
  if (eye.sparkle) {
    const { sparkle } = eye;
    ctx.strokeStyle = sparkle.color;
    ctx.lineWidth = w * 0.028;
    ctx.lineCap = "round";
    const sy = cy + sparkle.y * h;
    const half = (sparkle.width * w) / 2;
    ctx.beginPath();
    for (let i = 0; i < 4; i++) {
      const x = cx - half + (i * 2 * half) / 3;
      ctx.moveTo(x - w * 0.04, sy + h * 0.035);
      ctx.lineTo(x + w * 0.04, sy - h * 0.035);
    }
    ctx.stroke();
  }
  ctx.fillStyle = pupil.color;
  ctx.beginPath();
  ctx.ellipse(cx + flip * pupil.x * w, cy + pupil.y * h, pupil.rx * w, pupil.ry * h, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  if (iris.outline > 0) {
    ctx.strokeStyle = eye.ink;
    ctx.lineWidth = iris.outline * w;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  for (const dot of eye.dots) {
    ctx.fillStyle = dot.color;
    ctx.beginPath();
    ctx.ellipse(cx + flip * dot.x * w, cy + dot.y * h, dot.r * w, dot.r * w, 0, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawEye(ctx: Face2D, eye: EyeStyle, state: FaceState, flip: number, image?: CanvasImageSource) {
  const w = eye.width;
  const h = eye.height;
  const { top, bottom } = eyeCurves(eye, state.open, state.squint);
  const visible = state.open > 0.08;
  if (visible) {
    ctx.save();
    ctx.beginPath();
    trace(ctx, top);
    trace(ctx, bottom, 0, 1, false);
    ctx.closePath();
    ctx.clip();
    if (image) ctx.drawImage(image, -w / 2, -h / 2, w, h);
    else {
      ctx.fillStyle = eye.sclera;
      ctx.fillRect(-w, -h, w * 2, h * 2);
      ctx.strokeStyle = eye.scleraShade;
      ctx.lineWidth = h * 0.24;
      ctx.beginPath();
      trace(ctx, top);
      ctx.stroke();
      drawIris(ctx, eye, state, flip);
    }
    ctx.restore();
  }
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const lash = eye.lash * h * mix(0.6, 1, clamp01(state.open));
  const lower = eye.lowerLash * h * (1 + state.squint);
  if (visible && eye.lowerLash > 0) {
    ctx.strokeStyle = eye.lowerInk;
    ctx.lineWidth = lower;
    ctx.beginPath();
    trace(ctx, bottom, eye.wrap * 0.9, state.squint > 0.1 ? 0.92 : eye.lowerEnd);
    ctx.stroke();
  }
  ctx.strokeStyle = eye.ink;
  ctx.fillStyle = eye.ink;
  taper(ctx, top, 0.05, 1, lash * 0.5, lash);
  if (visible && eye.wrap > 0) taper(ctx, bottom, 0, eye.wrap, lash * 0.85, Math.max(lower, lash * 0.3));
  const [ox, oy] = top[3];
  const [px, py] = bezier(top, 0.78);
  const flick = eye.flick * w;
  const angle = eye.flickAngle;
  ctx.beginPath();
  ctx.moveTo(px, py - lash * 0.45);
  ctx.lineTo(ox + flick * Math.cos(angle), oy + flick * Math.sin(angle));
  ctx.lineTo(ox - w * 0.03, oy + lash * 0.7);
  ctx.closePath();
  ctx.fill();
  if (eye.crease > 0 && state.open > 0.4) {
    ctx.lineWidth = eye.crease * h;
    ctx.beginPath();
    const lift = h * 0.12;
    const [ax, ay] = bezier(top, 0.3);
    const [bx, by] = bezier(top, 0.86);
    ctx.moveTo(ax, ay - lift);
    ctx.lineTo((ax + bx) / 2, Math.min(ay, by) - lift * 1.25);
    ctx.lineTo(bx + w * 0.04, by - lift * 0.7);
    ctx.stroke();
  }
}

function drawBlush(ctx: Face2D, style: FaceStyle, amount: number) {
  if (amount <= 0.01) return;
  const { blush, eye } = style;
  for (const s of [-1, 1]) {
    const x = FACE_SIZE / 2 + s * style.spacing * blush.x;
    const y = style.eyeY + blush.y * eye.height;
    ctx.globalAlpha = blush.soft * amount;
    ctx.fillStyle = blush.color;
    ctx.beginPath();
    ctx.ellipse(x, y, eye.width * 0.3, eye.height * 0.11, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = Math.min(1, amount * 1.2);
    ctx.strokeStyle = blush.color;
    ctx.lineWidth = 5;
    ctx.lineCap = "round";
    const step = eye.width * 0.11;
    const half = eye.height * 0.055;
    ctx.beginPath();
    for (let i = 0; i < blush.marks; i++) {
      const mx = x + (i - (blush.marks - 1) / 2) * step;
      const lean = s * blush.slant * half * 2;
      ctx.moveTo(mx + lean * 0.5, y - half);
      ctx.lineTo(mx - lean * 0.5, y + half);
    }
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

function drawBrows(ctx: Face2D, style: FaceStyle, state: FaceState) {
  const { brow } = style;
  ctx.strokeStyle = brow.color;
  ctx.lineWidth = brow.width;
  ctx.lineCap = "round";
  for (const s of [-1, 1]) {
    const cx = FACE_SIZE / 2 + (s * style.spacing) / 2;
    const y = brow.y - state.browRaise * 16;
    const inner: Point = [cx - (s * brow.length) / 2, y - state.browTilt * 12];
    const outer: Point = [cx + (s * brow.length) / 2, y + state.browTilt * 5 + 4];
    const peak = Math.max(1, brow.arch * (1 - 0.6 * Math.abs(state.browTilt)));
    ctx.beginPath();
    trace(ctx, [inner, [mix(inner[0], outer[0], 0.33), y - peak], [mix(inner[0], outer[0], 0.7), y - peak], outer]);
    ctx.stroke();
  }
}

function drawMouth(ctx: Face2D, style: FaceStyle, state: FaceState) {
  const { mouth } = style;
  const width = mouth.width * state.mouthWidth;
  const depth = mouth.depth * state.mouthOpen;
  ctx.save();
  ctx.translate(FACE_SIZE / 2, mouth.y);
  ctx.strokeStyle = mouth.ink;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (depth < 4) {
    ctx.lineWidth = 4;
    ctx.beginPath();
    trace(ctx, [
      [-width * 0.3, -2],
      [-width * 0.12, width * 0.12],
      [width * 0.12, width * 0.12],
      [width * 0.3, -2]
    ]);
    ctx.stroke();
    ctx.restore();
    return;
  }
  const round = clamp01(state.mouthRound);
  const corner = depth * 0.42 * round;
  const left: Point = [-width / 2, corner];
  const right: Point = [width / 2, corner];
  const lid = corner - depth * 0.7 * round + depth * 0.06;
  const chin = corner + depth * (1.28 - 0.55 * round);
  const top: Curve = [left, [-width * 0.3, lid], [width * 0.3, lid], right];
  const bottom: Curve = [right, [width * 0.44, chin], [-width * 0.44, chin], left];
  const outline = () => {
    ctx.beginPath();
    trace(ctx, top);
    trace(ctx, bottom, 0, 1, false);
    ctx.closePath();
  };
  ctx.fillStyle = mouth.fill;
  outline();
  ctx.fill();
  ctx.save();
  outline();
  ctx.clip();
  ctx.fillStyle = mouth.tongue;
  ctx.beginPath();
  ctx.ellipse(0, corner + depth * 1.02, width * 0.3, depth * 0.42, 0, 0, Math.PI * 2);
  ctx.fill();
  if (mouth.teeth) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(-width / 2, lid - depth, width, depth * 1.18 - (lid - corner) * 0.2);
  }
  ctx.restore();
  ctx.lineWidth = 5;
  outline();
  ctx.stroke();
  ctx.restore();
}

/** Paints the four face layers (blush, eyes, brows, mouth) into a transparent 512×512 sheet. */
export function drawFace(ctx: Face2D, style: FaceStyle, state: FaceState, eyeImage?: CanvasImageSource) {
  ctx.clearRect(0, 0, FACE_SIZE, FACE_SIZE);
  drawBlush(ctx, style, state.blush);
  for (const s of [-1, 1]) {
    ctx.save();
    ctx.translate(FACE_SIZE / 2 + (s * style.spacing) / 2, style.eyeY);
    ctx.scale(s, 1);
    drawEye(ctx, style.eye, { ...state, gazeX: state.gazeX * s }, s, eyeImage);
    ctx.restore();
  }
  drawBrows(ctx, style, state);
  drawMouth(ctx, style, state);
}
