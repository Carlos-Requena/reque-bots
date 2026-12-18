import {
  Box3,
  type BufferGeometry,
  Group,
  Light,
  Line,
  LoadingManager,
  type Material,
  MathUtils,
  Mesh,
  MeshStandardMaterial,
  Points,
  PMREMGenerator,
  SkinnedMesh,
  Texture,
  Vector3,
  type Object3D,
  type WebGLRenderer
} from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { BotVisualMood } from "@requena-bots/shared";

export function studioLight(renderer: WebGLRenderer) {
  const room = new RoomEnvironment();
  const generator = new PMREMGenerator(renderer);
  try {
    return generator.fromScene(room, 0.04);
  } finally {
    room.dispose();
    generator.dispose();
  }
}

export function disposeTree(...roots: Object3D[]) {
  const geometries = new Set<BufferGeometry>();
  const materials = new Set<Material>();
  const textures = new Set<Texture>();
  for (const root of roots)
    root.traverse((part) => {
      if (part instanceof SkinnedMesh) part.skeleton.dispose();
      if (!(part instanceof Mesh || part instanceof Line || part instanceof Points)) return;
      geometries.add(part.geometry);
      const material: Material | Material[] = part.material;
      for (const item of Array.isArray(material) ? material : [material]) materials.add(item);
    });
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) {
    for (const value of Object.values(material)) if (value instanceof Texture) textures.add(value);
    material.dispose();
  }
  for (const texture of textures) {
    texture.dispose();
    const image: unknown = texture.image;
    if (typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap) image.close();
  }
}

export function normalizeModel(root: Group) {
  const bounds = new Box3().setFromObject(root, true);
  const size = bounds.getSize(new Vector3());
  if (!(size.y > 0) || !Number.isFinite(size.length()) || !Number.isFinite(1.68 / size.y))
    throw new Error("Invalid model size.");
  const center = bounds.getCenter(new Vector3());
  const body = new Group();
  root.position.sub(center.setY(bounds.min.y));
  body.add(root);
  body.scale.setScalar(1.68 / size.y);
  root.traverse((part) => {
    if (part instanceof Light) part.visible = false;
    if (!(part instanceof Mesh)) return;
    part.castShadow = part.receiveShadow = true;
    const material: Material | Material[] = part.material;
    for (const item of Array.isArray(material) ? material : [material]) {
      if (item instanceof MeshStandardMaterial) {
        item.metalness = Math.min(item.metalness, 0.08);
        item.roughness = MathUtils.clamp(item.roughness, 0.64, 0.93);
      }
    }
  });
  return { body, width: Math.max(size.x, size.z) * body.scale.x };
}

export async function fetchGltf(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal, redirect: "error" });
  if (!response.ok) throw new Error("Model unavailable.");
  const manager = new LoadingManager();
  manager.setURLModifier((resource) => {
    if (resource.startsWith("blob:") || resource.startsWith("data:")) return resource;
    throw new Error("Only embedded GLB resources are supported.");
  });
  const gltf = await new GLTFLoader(manager).parseAsync(await response.arrayBuffer(), "");
  if (signal.aborted) {
    disposeTree(...gltf.scenes);
    signal.throwIfAborted();
  }
  return gltf;
}

export async function loadModel(url: string, signal: AbortSignal) {
  const gltf = await fetchGltf(url, signal);
  try {
    return { ...normalizeModel(gltf.scene), dispose: () => disposeTree(...gltf.scenes) };
  } catch (error) {
    disposeTree(...gltf.scenes);
    throw error;
  }
}

export function sway(body: Group, t: number, dt: number, mood: BotVisualMood, reduced: boolean) {
  const beat = Math.sin(t * (mood === "working" ? 9 : 2.45));
  const hop = mood === "happy" ? Math.max(0, Math.sin(5.4 * t)) ** 1.4 : 0;
  const waiting = mood === "waiting_approval";
  const ease = (value: number, target: number) => (reduced ? target : MathUtils.damp(value, target, 12, dt));
  body.position.y = ease(body.position.y, 0.075 + 0.045 * beat + 0.34 * hop + (waiting ? 0.08 : 0));
  body.scale.y = ease(body.scale.y, 1 + 0.012 * beat + hop * 0.03);
  body.rotation.y = ease(
    body.rotation.y,
    mood === "error" ? 0.18 * Math.sin(14 * t) : 0.065 * Math.sin(1.4 * t)
  );
  body.rotation.x = ease(body.rotation.x, waiting ? -0.105 : mood === "working" ? 0.08 + beat * 0.06 : 0);
  body.rotation.z = ease(
    body.rotation.z,
    0.023 * Math.sin(1.8 * t) +
      (mood === "thinking" ? 0.12 : waiting ? -0.085 : mood === "happy" ? hop * -0.09 : 0)
  );
}
