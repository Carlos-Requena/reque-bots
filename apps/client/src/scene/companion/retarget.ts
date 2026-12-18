import {
  AnimationClip,
  AnimationMixer,
  type KeyframeTrack,
  LoopOnce,
  Matrix3,
  Matrix4,
  type Object3D,
  Quaternion,
  QuaternionKeyframeTrack,
  Vector3,
  VectorKeyframeTrack
} from "three";

const sides = [
  ["L_", "Left"],
  ["R_", "Right"]
] as const;
const fingers = [
  ["Thumb", "Thumb"],
  ["Index", "Index"],
  ["Mid", "Middle"],
  ["Ring", "Ring"],
  ["Pinky", "Pinky"]
] as const;

function smartRigMap() {
  const map: Record<string, string> = {
    Hips: "Hip",
    Spine: "Waist",
    Spine1: "Spine01",
    Spine2: "Spine02",
    Neck: "NeckTwist01",
    Head: "Head"
  };
  for (const [s, side] of sides) {
    Object.assign(map, {
      [`${side}Shoulder`]: `${s}Clavicle`,
      [`${side}Arm`]: `${s}Upperarm`,
      [`${side}ForeArm`]: `${s}Forearm`,
      [`${side}Hand`]: `${s}Hand`,
      [`${side}UpLeg`]: `${s}Thigh`,
      [`${side}Leg`]: `${s}Calf`,
      [`${side}Foot`]: `${s}Foot`,
      [`${side}ToeBase`]: `${s}ToeBase`
    });
    for (const [src, dst] of fingers)
      for (const n of [1, 2, 3]) map[`${side}Hand${dst}${n}`] = `${s}${src}${n}`;
  }
  return map;
}

/** Humanoid bone names keyed by Mixamo name (without the `mixamorig` prefix), mapped to the Meshy "SmartRig" export. */
export const SMART_RIG_TO_MIXAMO: Readonly<Record<string, string>> = smartRigMap();

const childOf: Record<string, string> = {
  Hips: "Spine",
  Spine: "Spine1",
  Spine1: "Spine2",
  Spine2: "Neck",
  Neck: "Head"
};
for (const [, side] of sides) {
  Object.assign(childOf, {
    [`${side}Shoulder`]: `${side}Arm`,
    [`${side}Arm`]: `${side}ForeArm`,
    [`${side}ForeArm`]: `${side}Hand`,
    [`${side}Hand`]: `${side}HandMiddle1`,
    [`${side}UpLeg`]: `${side}Leg`,
    [`${side}Leg`]: `${side}Foot`,
    [`${side}Foot`]: `${side}ToeBase`
  });
  for (const [, f] of fingers) {
    childOf[`${side}Hand${f}1`] = `${side}Hand${f}2`;
    childOf[`${side}Hand${f}2`] = `${side}Hand${f}3`;
  }
}

/** Finds a humanoid bone by its Mixamo name across `mixamorig:`, `mixamorig` and bare spellings. */
export function findBone(root: Object3D, name: string): Object3D | undefined {
  for (const candidate of [`mixamorig${name}`, `mixamorig:${name}`, `mixamorig_${name}`, name]) {
    const found = root.getObjectByName(candidate);
    if (found) return found;
  }
  return undefined;
}

function relativeWorld(root: Object3D, node: Object3D, out = new Matrix4()) {
  return out.copy(root.matrixWorld).invert().multiply(node.matrixWorld);
}

interface Pair {
  name: string;
  source: Object3D;
  target: Object3D;
  sourceRest: Quaternion;
  align: Quaternion;
  targetRest: Quaternion;
}

/**
 * Bakes `clip` (animating `source`) onto the humanoid under `target`. Each mapped bone copies the
 * source bone's world-space rotation change after aligning both rest directions, so rigs with
 * different bone axes, proportions or A/T rest poses share animations. Hip translation is scaled
 * by hip height and kept vertical only.
 */
export function retargetClip(
  clip: AnimationClip,
  source: Object3D,
  target: Object3D,
  map: Readonly<Record<string, string>>,
  fps = 30
) {
  source.updateMatrixWorld(true);
  target.updateMatrixWorld(true);
  const m = new Matrix4();
  const p = new Vector3();
  const q = new Quaternion();
  const s = new Vector3();
  const worldQ = (root: Object3D, node: Object3D, out = new Quaternion()) => {
    relativeWorld(root, node, m).decompose(p, out, s);
    return out;
  };
  const worldP = (root: Object3D, node: Object3D, out = new Vector3()) =>
    out.setFromMatrixPosition(relativeWorld(root, node, m));
  const restLocal = new Map<Object3D, Quaternion>();
  target.traverse((o) => restLocal.set(o, o.quaternion.clone()));
  const pairs: Pair[] = [];
  for (const [name, sourceName] of Object.entries(map)) {
    const t = findBone(target, name);
    const src = source.getObjectByName(sourceName);
    if (!t || !src) continue;
    const align = new Quaternion();
    const child = childOf[name];
    const tc = child ? findBone(target, child) : undefined;
    const sourceChildName = child ? map[child] : undefined;
    const sc = sourceChildName ? source.getObjectByName(sourceChildName) : undefined;
    if (tc && sc) {
      const dt = worldP(target, tc).sub(worldP(target, t)).normalize();
      const ds = worldP(source, sc).sub(worldP(source, src)).normalize();
      if (dt.lengthSq() > 0.5 && ds.lengthSq() > 0.5) align.setFromUnitVectors(dt, ds);
    }
    pairs.push({ name, source: src, target: t, sourceRest: worldQ(source, src), align, targetRest: worldQ(target, t) });
  }
  const hips = pairs.find((pair) => pair.name === "Hips");
  const sourceHip = hips ? worldP(source, hips.source) : new Vector3();
  const targetHip = hips ? worldP(target, hips.target) : new Vector3();
  const scale = sourceHip.y > 1e-6 ? targetHip.y / sourceHip.y : 1;
  const hipParent = hips?.target.parent;
  const toHipParent = new Matrix3().setFromMatrix4(
    hipParent && hipParent !== target ? relativeWorld(target, hipParent).invert() : new Matrix4()
  );
  const lift = new Vector3();
  const ordered: Object3D[] = [];
  target.traverse((o) => {
    if (o !== target) ordered.push(o);
  });
  const mapped = new Map(pairs.map((pair) => [pair.target, pair]));
  const frames = Math.max(2, Math.round(clip.duration * fps) + 1);
  const times = new Float32Array(frames);
  const rotations = new Map(pairs.map((pair) => [pair.target, new Float32Array(frames * 4)]));
  const hipPositions = new Float32Array(frames * 3);
  const mixer = new AnimationMixer(source);
  const action = mixer.clipAction(clip);
  action.setLoop(LoopOnce, 1);
  action.clampWhenFinished = true;
  action.play();
  const world = new Map<Object3D, Quaternion>();
  const delta = new Quaternion();
  const desired = new Quaternion();
  const parentInverse = new Quaternion();
  const targetRootQ = new Quaternion();
  for (let f = 0; f < frames; f++) {
    const time = (clip.duration * f) / (frames - 1);
    times[f] = time;
    mixer.setTime(time);
    source.updateMatrixWorld(true);
    world.clear();
    for (const node of ordered) {
      const parent = node.parent;
      const parentWorld = parent && parent !== target ? (world.get(parent) ?? targetRootQ) : targetRootQ;
      const pair = mapped.get(node);
      const local = (restLocal.get(node) ?? node.quaternion).clone();
      if (pair) {
        delta.copy(worldQ(source, pair.source, q)).multiply(pair.sourceRest.clone().invert());
        desired.copy(delta).multiply(pair.align).multiply(pair.targetRest);
        local.copy(parentInverse.copy(parentWorld).invert()).multiply(desired);
        world.set(node, desired.clone());
        local.normalize().toArray(rotations.get(node) ?? [], f * 4);
      } else world.set(node, parentWorld.clone().multiply(local));
    }
    if (hips) {
      const now = worldP(source, hips.source);
      lift.set(0, (now.y - sourceHip.y) * scale, 0).applyMatrix3(toHipParent).add(hips.target.position);
      lift.toArray(hipPositions, f * 3);
    }
  }
  mixer.stopAllAction();
  mixer.uncacheRoot(source);
  const tracks: KeyframeTrack[] = pairs.map(
    (pair) => new QuaternionKeyframeTrack(`${pair.target.name}.quaternion`, times, rotations.get(pair.target) ?? [])
  );
  if (hips) tracks.push(new VectorKeyframeTrack(`${hips.target.name}.position`, times, hipPositions));
  return new AnimationClip(clip.name, clip.duration, tracks);
}

/** Keeps only tracks whose bone exists under `root` and pins hip translation to the vertical axis. */
export function adaptClip(clip: AnimationClip, root: Object3D) {
  const hips = findBone(root, "Hips");
  const tracks = clip.tracks
    .filter((track) => {
      const node = track.name.slice(0, track.name.lastIndexOf("."));
      const found = root.getObjectByName(node);
      if (!found) return false;
      return !track.name.endsWith(".scale") && (found === hips || !track.name.endsWith(".position"));
    })
    .map((track) => {
      if (!hips || track.name !== `${hips.name}.position`) return track;
      const values = track.values.slice();
      for (let i = 0; i < values.length; i += 3) {
        values[i] = hips.position.x;
        values[i + 2] = hips.position.z;
      }
      return new VectorKeyframeTrack(track.name, track.times, values);
    });
  return new AnimationClip(clip.name, clip.duration, tracks);
}
