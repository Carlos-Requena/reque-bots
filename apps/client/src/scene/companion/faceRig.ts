import {
  CanvasTexture,
  FrontSide,
  LinearMipmapLinearFilter,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  type Object3D,
  PlaneGeometry,
  SRGBColorSpace,
  Vector3
} from "three";
import { drawFace, FACE_SIZE } from "./faceDraw.js";
import { createFaceController, type FaceInput } from "./faceExpression.js";
import { DEFAULT_FACE_TUNING, tuneStyle, type FaceStyle, type FaceTuning } from "./faceStyles.js";
import { bakeMeshes, createFaceProbe, measureHead, rigidizeFace, type Bounds } from "./faceSurface.js";
import { eraseBakedFace } from "./faceErase.js";

export interface FaceFit {
  offsetY: number;
  offsetZ: number;
  scale: number;
  curvature: number;
  conform: boolean;
  erase: boolean;
  eraseMargin: number;
}

/** Placement relative to the head: `offsetY` and `scale` are fractions of head height above the head bone, `offsetZ` adds gap. */
export const DEFAULT_FACE_FIT: FaceFit = {
  offsetY: 0.34,
  offsetZ: 0,
  scale: 0.62,
  curvature: 0.18,
  conform: true,
  erase: true,
  eraseMargin: 1.35
};

export interface HumanoidLike {
  humanoid?: { getNormalizedBoneNode(name: "head"): Object3D | null };
}

const headNames = ["mixamorig:Head", "mixamorigHead", "mixamorig_Head", "Head", "J_Bip_C_Head", "head"];

export function findHeadBone(root: Object3D, vrm?: HumanoidLike) {
  const normalized = vrm?.humanoid?.getNormalizedBoneNode("head");
  if (normalized) return normalized;
  for (const name of headNames) {
    const found = root.getObjectByName(name);
    if (found) return found;
  }
  return undefined;
}

export interface Zone {
  x: number;
  y: number;
  rx: number;
  ry: number;
}

/** Sheet areas (512 px units) where the face paints features; baked paint is erased only inside them. */
export function featureZones(style: FaceStyle, margin = 1.35): Zone[] {
  const { eye, brow, mouth, blush } = style;
  const zones: Zone[] = [];
  for (const s of [-1, 1]) {
    const x = FACE_SIZE / 2 + (s * style.spacing) / 2;
    zones.push({ x, y: style.eyeY + eye.height * 0.04, rx: (eye.width / 2) * margin * 1.15, ry: (eye.height / 2) * margin * 1.12 });
    zones.push({ x, y: brow.y, rx: (brow.length / 2) * margin, ry: 26 * margin });
    zones.push({
      x: FACE_SIZE / 2 + s * style.spacing * blush.x,
      y: style.eyeY + blush.y * eye.height,
      rx: eye.width * 0.36 * margin,
      ry: eye.height * 0.16 * margin
    });
  }
  zones.push({ x: FACE_SIZE / 2, y: mouth.y + mouth.depth * 0.35, rx: (mouth.width / 2) * margin * 1.2, ry: mouth.depth * margin });
  return zones;
}

/** Sheet points that are bare skin on an anime face (lower cheeks and chin), used to pick the skin colour. */
export function skinProbes(style: FaceStyle) {
  const points: [number, number][] = [];
  const anchors: [number, number][] = [
    [FACE_SIZE / 2 - style.spacing * 0.42, style.eyeY + style.eye.height * 0.98],
    [FACE_SIZE / 2 + style.spacing * 0.42, style.eyeY + style.eye.height * 0.98],
    [FACE_SIZE / 2 - style.spacing * 0.2, style.mouth.y + style.mouth.depth * 0.2],
    [FACE_SIZE / 2 + style.spacing * 0.2, style.mouth.y + style.mouth.depth * 0.2],
    [FACE_SIZE / 2, style.mouth.y + style.mouth.depth * 1.5]
  ];
  for (const [x, y] of anchors) for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) points.push([x + dx * 6, y + dy * 6]);
  return points;
}

export function insideZones(zones: readonly Zone[], x: number, y: number) {
  return zones.some((z) => ((x - z.x) / z.rx) ** 2 + ((y - z.y) / z.ry) ** 2 <= 1);
}

export interface FaceCanvas {
  width: number;
  height: number;
  getContext(kind: "2d"): CanvasRenderingContext2D | null;
}

export interface FaceRigOptions {
  root: Object3D;
  style: FaceStyle;
  tuning?: FaceTuning;
  fit?: Partial<FaceFit>;
  head?: Object3D;
  vrm?: HumanoidLike;
  canvas?: FaceCanvas;
  eyeImage?: CanvasImageSource;
  random?: () => number;
}

function createCanvas(): FaceCanvas {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = FACE_SIZE;
  return canvas;
}

/**
 * Builds the 2D face for a smooth 3D head: a light curved sheet parented to the head bone and
 * seated 2–3 mm in front of the skin, painted from a single 512×512 CanvasTexture that is only
 * re-uploaded when the expression changes.
 */
export function createFaceRig(options: FaceRigOptions) {
  const fit = { ...DEFAULT_FACE_FIT, ...options.fit };
  const { root, style } = options;
  const head = options.head ?? findHeadBone(root, options.vrm);
  if (!head) throw new Error("No head bone found.");
  root.updateMatrixWorld(true);
  const baked = bakeMeshes(root, head);
  const metrics = measureHead(baked, root, head);
  const size = fit.scale * metrics.height;
  const cx = metrics.bone.x;
  const cy = metrics.bone.y + fit.offsetY * metrics.height;
  const half = size / 2;
  const bounds: Bounds = { minX: cx - half * 1.3, maxX: cx + half * 1.3, minY: cy - half * 1.3, maxY: cy + half * 1.3 };
  const probe = createFaceProbe(baked, metrics, bounds);
  const anchor = probe.anchor(cx, cy);
  const baseZ = anchor?.z ?? metrics.box.max.z;
  const gap = metrics.height * (0.0055 + fit.offsetZ);
  const reach = half * 1.2;
  rigidizeFace(baked, head, (x, y, z) => {
    if (z < probe.center.z || Math.abs(x - cx) > reach || y > cy + reach) return 0;
    return Math.min(1, Math.max(0, (y - (cy - reach)) / (half * 0.45)));
  });
  const geometry = new PlaneGeometry(size, size, 24, 24);
  const position = geometry.getAttribute("position");
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i);
    const y = position.getY(i);
    const curve = baseZ + gap - fit.curvature * size * (x / half) ** 2;
    const surface = fit.conform ? probe.depth(cx + x, cy + y) : null;
    position.setXYZ(i, cx + x, cy + y, surface === null ? curve : surface + gap);
  }
  position.needsUpdate = true;
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  const zones = featureZones(style, fit.eraseMargin);
  const sheet = (p: Vector3) => [((p.x - cx) / size + 0.5) * FACE_SIZE, (0.5 - (p.y - cy) / size) * FACE_SIZE] as const;
  const tolerance = metrics.height * 0.02;
  const erased = fit.erase
    ? eraseBakedFace(
        probe.surfaceTriangles(tolerance, (p) => insideZones(zones, ...sheet(p))),
        skinProbes(style).flatMap(([x, y]) => {
          const found = probe.triangleAt(cx + (x / FACE_SIZE - 0.5) * size, cy + (0.5 - y / FACE_SIZE) * size);
          return found ? [found] : [];
        }),
        baked
      )
    : { count: 0, dispose() {} };
  const canvas = options.canvas ?? createCanvas();
  const context = canvas.getContext("2d");
  if (!context) throw new Error("2D canvas unavailable.");
  const texture = new CanvasTexture(canvas as HTMLCanvasElement);
  texture.colorSpace = SRGBColorSpace;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.anisotropy = 4;
  const material = new MeshBasicMaterial({
    map: texture,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    side: FrontSide,
    toneMapped: false
  });
  const mesh = new Mesh(geometry, material);
  mesh.name = "Face";
  mesh.userData.face = true;
  mesh.userData.toon = false;
  mesh.renderOrder = 2;
  mesh.raycast = () => {};
  mesh.matrixAutoUpdate = false;
  mesh.matrix.copy(new Matrix4().copy(root.matrixWorld).invert().multiply(head.matrixWorld).invert());
  head.add(mesh);
  const controller = createFaceController(options.random);
  let draws = 0;
  let tuned = tuneStyle(style, options.tuning ?? DEFAULT_FACE_TUNING);
  function redraw() {
    if (!context) return;
    drawFace(context, tuned, controller.state, options.eyeImage);
    texture.needsUpdate = true;
    draws++;
  }
  redraw();
  return {
    mesh,
    texture,
    head,
    metrics,
    anchor: anchor ?? new Vector3(cx, cy, baseZ),
    controller,
    get draws() {
      return draws;
    },
    update(dt: number, input: FaceInput) {
      if (controller.update(dt, input)) redraw();
    },
    redraw,
    get style() {
      return tuned;
    },
    setTuning(tuning: FaceTuning) {
      tuned = tuneStyle(style, tuning);
      redraw();
    },
    dispose() {
      mesh.removeFromParent();
      geometry.dispose();
      material.dispose();
      texture.dispose();
      erased.dispose();
    }
  };
}

export type FaceRig = ReturnType<typeof createFaceRig>;
