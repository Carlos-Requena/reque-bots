import {
  AnimationClip,
  AnimationMixer,
  Bone,
  BoxGeometry,
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  MeshToonMaterial,
  Quaternion,
  QuaternionKeyframeTrack,
  Skeleton,
  SkinnedMesh,
  SphereGeometry,
  Uint16BufferAttribute,
  Vector3,
  VectorKeyframeTrack
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { describe, expect, it } from "vitest";
import { companionModels } from "../../preferences.js";
import { createAnimator } from "./animator.js";
import { COMPANIONS, hasUsableClip, mixSpeech, reachableSources, speakingMood } from "./companion.js";
import { createFaceRig, featureZones, insideZones } from "./faceRig.js";
import { DEFAULT_FACE_TUNING, FACE_STYLES } from "./faceStyles.js";
import { retargetClip, SMART_RIG_TO_MIXAMO } from "./retarget.js";
import { applyAnimeToon } from "./toon.js";

function fakeCanvas() {
  const noop = () => {};
  const context = new Proxy(
    { createLinearGradient: () => ({ addColorStop: noop }) },
    { get: (target, key: string) => (key in target ? target[key as keyof typeof target] : noop), set: () => true }
  );
  return { width: 512, height: 512, getContext: () => context as unknown as CanvasRenderingContext2D };
}

function skinnedHead() {
  const root = new Group();
  const hips = new Bone();
  hips.name = "mixamorigHips";
  const neck = new Bone();
  neck.name = "mixamorigNeck";
  neck.position.y = 0.8;
  const head = new Bone();
  head.name = "mixamorigHead";
  head.position.y = 0.2;
  hips.add(neck);
  neck.add(head);
  root.add(hips);
  const skull = new SphereGeometry(0.4, 48, 32).translate(0, 1.4, 0);
  const fringe = new BoxGeometry(0.1, 0.3, 0.04).translate(0, 1.36, 0.47);
  const geometry = mergeGeometries([skull.toNonIndexed(), fringe.toNonIndexed()]);
  const count = geometry.getAttribute("position").count;
  geometry.setAttribute("skinIndex", new Uint16BufferAttribute(new Array<number>(count * 4).fill(0).map((_, i) => (i % 4 === 0 ? 2 : 0)), 4));
  geometry.setAttribute("skinWeight", new Float32BufferAttribute(new Array<number>(count * 4).fill(0).map((_, i) => (i % 4 === 0 ? 1 : 0)), 4));
  const mesh = new SkinnedMesh(geometry, new MeshStandardMaterial());
  root.add(mesh);
  root.updateMatrixWorld(true);
  mesh.bind(new Skeleton([hips, neck, head]));
  return { root, head, mesh };
}

describe("2D face on a 3D head", () => {
  it("parents a curved sheet to the head bone, seated just in front of the skin behind the fringe", () => {
    const { root, head } = skinnedHead();
    const rig = createFaceRig({
      root,
      style: FACE_STYLES.mihari,
      fit: { offsetY: 0.4, scale: 0.6 },
      canvas: fakeCanvas()
    });
    expect(rig.mesh.parent).toBe(head);
    const material = rig.mesh.material;
    expect(material).toBeInstanceOf(MeshBasicMaterial);
    expect(material.transparent && !material.depthWrite && material.polygonOffset).toBe(true);
    expect(rig.mesh.userData.toon).toBe(false);
    const cy = 1 + 0.4 * rig.metrics.height;
    expect(rig.anchor.z).toBeCloseTo(Math.sqrt(0.16 - (cy - 1.4) ** 2), 2);
    const position = rig.mesh.geometry.getAttribute("position");
    const world = new Vector3();
    root.updateMatrixWorld(true);
    let seated = 0;
    for (let i = 0; i < position.count; i++) {
      world.fromBufferAttribute(position, i).applyMatrix4(rig.mesh.matrixWorld);
      const r2 = 0.16 - world.x ** 2 - (world.y - 1.4) ** 2;
      if (r2 <= 0.01) continue;
      const surface = Math.sqrt(r2);
      expect(world.z).toBeGreaterThan(surface);
      expect(world.z - surface).toBeLessThan(0.02);
      seated++;
    }
    expect(seated).toBeGreaterThan(300);
    head.rotation.y = 0.6;
    root.updateMatrixWorld(true);
    const turned = new Vector3().fromBufferAttribute(position, 312).applyMatrix4(rig.mesh.matrixWorld);
    expect(turned.x).toBeGreaterThan(0.05);
    rig.dispose();
    expect(rig.mesh.parent).toBeNull();
  });

  it("bakes a posed rig once, so the sheet still rests on the posed skin", () => {
    const { root, head } = skinnedHead();
    head.rotation.x = 0.35;
    root.updateMatrixWorld(true);
    const rig = createFaceRig({ root, style: FACE_STYLES.mahiro, fit: { offsetY: 0.4, scale: 0.5 }, canvas: fakeCanvas() });
    const center = new Vector3(0, 1.4, 0).applyMatrix4(head.matrixWorld.clone().multiply(head.matrix.clone().invert().multiply(head.matrix)));
    center.copy(new Vector3(0, 0.4, 0).applyMatrix4(head.matrixWorld));
    const position = rig.mesh.geometry.getAttribute("position");
    const world = new Vector3();
    let seated = 0;
    for (let i = 0; i < position.count; i++) {
      world.fromBufferAttribute(position, i).applyMatrix4(rig.mesh.matrixWorld);
      const gap = world.distanceTo(center) - 0.4;
      if (Math.abs(world.x) > 0.25) continue;
      if (gap < 0.03) {
        expect(gap).toBeGreaterThan(0);
        seated++;
      }
    }
    expect(seated).toBeGreaterThan(100);
    rig.dispose();
  });

  it("uploads the canvas only when the expression or tuning changes", () => {
    const { root } = skinnedHead();
    const rig = createFaceRig({ root, style: FACE_STYLES.azusa, canvas: fakeCanvas(), fit: { offsetY: 0.4 } });
    const still = { mood: "idle", lookX: 0, lookY: 0, reduced: true } as const;
    rig.update(1 / 60, still);
    const version = rig.texture.version;
    rig.update(1 / 60, still);
    expect(rig.texture.version).toBe(version);
    rig.update(1 / 60, { ...still, mood: "happy" });
    expect(rig.texture.version).toBeGreaterThan(version);
    rig.setTuning({ ...DEFAULT_FACE_TUNING, eyeScale: 0.8 });
    expect(rig.style.eye.width).toBeCloseTo(FACE_STYLES.azusa.eye.width * 0.8);
    rig.dispose();
  });

  it("erases baked paint only around the features it redraws", () => {
    const zones = featureZones(FACE_STYLES.mahiro);
    const { eyeY, spacing, mouth } = FACE_STYLES.mahiro;
    expect(insideZones(zones, 256 - spacing / 2, eyeY)).toBe(true);
    expect(insideZones(zones, 256, mouth.y)).toBe(true);
    expect(insideZones(zones, 256, 20)).toBe(false);
    expect(insideZones(zones, 10, 500)).toBe(false);
  });
});

function chain(names: string[], offsets: Vector3[], rests: Quaternion[] = []) {
  const bones = names.map((name, i) => {
    const bone = new Bone();
    bone.name = name;
    bone.position.copy(offsets[i] ?? new Vector3());
    bone.quaternion.copy(rests[i] ?? new Quaternion());
    return bone;
  });
  bones.forEach((bone, i) => {
    if (i > 0) bones[i - 1]?.add(bone);
  });
  return bones;
}

describe("retargeting", () => {
  it("copies world-space bone directions across rigs with different axes and rest poses", () => {
    const source = new Group();
    const turn = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -Math.PI / 2);
    const [hip] = chain(["Hip"], [new Vector3(0, 1, 0)]);
    const arm = chain(
      ["L_Upperarm", "L_Forearm", "L_Hand"],
      [new Vector3(0.2, 0.5, 0), new Vector3(0, 0.3, 0), new Vector3(0, 0.3, 0)],
      [turn]
    );
    if (!hip || !arm[0]) throw new Error("rig");
    hip.add(arm[0]);
    source.add(hip);
    const target = new Group();
    const [hips] = chain(["mixamorigHips"], [new Vector3(0, 0.5, 0)]);
    const down = new Vector3(1, -1, 0).normalize();
    const limb = chain(
      ["mixamorigLeftArm", "mixamorigLeftForeArm", "mixamorigLeftHand"],
      [new Vector3(0.1, 0.25, 0), down.clone().multiplyScalar(0.15), down.clone().multiplyScalar(0.15)]
    );
    if (!hips || !limb[0]) throw new Error("rig");
    hips.add(limb[0]);
    target.add(hips);
    const raise = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2).multiply(turn);
    const clip = new AnimationClip("lift", 1, [
      new QuaternionKeyframeTrack("L_Upperarm.quaternion", [0, 1], [...turn.toArray(), ...raise.toArray()])
    ]);
    const baked = retargetClip(clip, source, target, SMART_RIG_TO_MIXAMO, 10);
    expect(baked.tracks.map((t) => t.name)).toContain("mixamorigLeftArm.quaternion");
    const mixer = new AnimationMixer(target);
    mixer.clipAction(baked).play();
    const direction = (time: number) => {
      mixer.setTime(time);
      target.updateMatrixWorld(true);
      const a = new Vector3().setFromMatrixPosition(limb[0]?.matrixWorld ?? hips.matrixWorld);
      const b = new Vector3().setFromMatrixPosition(limb[1]?.matrixWorld ?? hips.matrixWorld);
      return b.sub(a).normalize();
    };
    expect(direction(0).x).toBeCloseTo(1, 3);
    expect(direction(0.999).y).toBeCloseTo(1, 2);
  });
});

describe("animation director", () => {
  const clip = (name: string, duration = 1) =>
    new AnimationClip(name, duration, [new VectorKeyframeTrack("mixamorigHips.position", [0, duration], [0, 0, 0, 0, 0.01, 0])]);

  it("loops the mood clip, waves once while waiting and turns the head toward the pointer", () => {
    const { root, head } = skinnedHead();
    const animator = createAnimator(root, ["idle", "wave", "happy", "Duda_rascar"].map((name) => clip(name)), () => 0.5);
    animator.setMood("thinking");
    expect(animator.playing).toBe("Duda_rascar");
    animator.setMood("waiting_approval");
    expect(animator.playing).toBe("wave");
    for (let i = 0; i < 90; i++) animator.update(1 / 60, { x: 0, y: 0 }, false);
    expect(animator.playing).toBe("idle");
    animator.setMood("happy");
    expect(animator.playing).toBe("happy");
    for (let i = 0; i < 60; i++) animator.update(1 / 60, { x: 0, y: 0 }, false);
    animator.setMood("thinking");
    for (let i = 0; i < 6; i++) animator.update(1 / 60, { x: 0, y: 0 }, false);
    const partial = animator.weightOf("Duda_rascar");
    expect(partial).toBeGreaterThan(0.05);
    expect(partial).toBeLessThan(0.95);
    animator.setMood("idle");
    animator.update(1 / 60, { x: 0, y: 0 }, false);
    expect(animator.weightOf("Duda_rascar")).toBeLessThanOrEqual(partial + 1e-6);
    const sum = ["idle", "happy", "Duda_rascar"].reduce((total, name) => total + animator.weightOf(name), 0);
    expect(sum).toBeCloseTo(1, 5);
    animator.setMood("happy");
    animator.update(1 / 60, { x: 0, y: 0 }, true);
    expect(animator.weightOf("happy")).toBe(1);
    expect(animator.weightOf("idle")).toBe(0);
    for (let i = 0; i < 120; i++) animator.update(1 / 60, { x: 1, y: 0 }, false);
    const forward = new Vector3(0, 0, 1).applyQuaternion(head.getWorldQuaternion(new Quaternion()));
    expect(forward.x).toBeGreaterThan(0.3);
    animator.dispose();
  });
});

describe("mood reversals", () => {
  it("keeps the playback time of a clip that is still fading out", () => {
    const { root } = skinnedHead();
    const hips = root.getObjectByName("mixamorigHips");
    if (!hips) throw new Error("rig");
    const rise = new AnimationClip("idle", 2, [new VectorKeyframeTrack("mixamorigHips.position", [0, 2], [0, 0, 0, 0, 2, 0])]);
    const still = new AnimationClip("happy", 2, [new VectorKeyframeTrack("mixamorigHips.position", [0, 2], [0, 1, 0, 0, 1, 0])]);
    const animator = createAnimator(root, [rise, still], () => 0.5);
    animator.setMood("idle");
    for (let i = 0; i < 60; i++) animator.update(1 / 60, { x: 0, y: 0 }, false);
    const before = hips.position.y;
    expect(before).toBeGreaterThan(0.9);
    animator.setMood("happy");
    animator.update(0, { x: 0, y: 0 }, false);
    animator.setMood("idle");
    animator.update(0, { x: 0, y: 0 }, false);
    expect(hips.position.y).toBeCloseTo(before, 5);
    animator.dispose();
  });
});

describe("one-shot reuse", () => {
  const lift = (name: string, from: number, to: number, duration = 1) =>
    new AnimationClip(name, duration, [new VectorKeyframeTrack("mixamorigHips.position", [0, duration], [0, from, 0, 0, to, 0])]);

  it("resumes a finished fidget when its mood loops it", () => {
    const { root } = skinnedHead();
    const hips = root.getObjectByName("mixamorigHips");
    if (!hips) throw new Error("rig");
    const animator = createAnimator(root, [lift("idle", 0, 0), lift("Duda_rascar", 5, 6)], () => 0.5);
    animator.setMood("idle");
    animator.play("Duda_rascar", { once: true });
    for (let i = 0; i < 70; i++) animator.update(1 / 60, { x: 0, y: 0 }, false);
    animator.setMood("thinking");
    for (let i = 0; i < 40; i++) animator.update(1 / 60, { x: 0, y: 0 }, false);
    const first = hips.position.y;
    for (let i = 0; i < 15; i++) animator.update(1 / 60, { x: 0, y: 0 }, false);
    expect(Math.abs(hips.position.y - first)).toBeGreaterThan(0.1);
    animator.dispose();
  });

  it("restarts a one-shot that is still fading without snapping the pose", () => {
    const { root } = skinnedHead();
    const hips = root.getObjectByName("mixamorigHips");
    if (!hips) throw new Error("rig");
    const animator = createAnimator(root, [lift("idle", 0, 0), lift("wave", 0, 3)], () => 0.5);
    animator.setMood("idle");
    animator.play("wave", { once: true });
    for (let i = 0; i < 36; i++) animator.update(1 / 60, { x: 0, y: 0 }, false);
    animator.play("idle");
    animator.update(1 / 60, { x: 0, y: 0 }, false);
    const before = hips.position.y;
    expect(before).toBeGreaterThan(1);
    animator.play("wave", { once: true });
    animator.update(0, { x: 0, y: 0 }, false);
    expect(Math.abs(hips.position.y - before)).toBeLessThan(0.05);
    animator.dispose();
  });

  it("never resets a copy that still carries weight, however fast the restarts come", () => {
    const { root } = skinnedHead();
    const hips = root.getObjectByName("mixamorigHips");
    if (!hips) throw new Error("rig");
    const animator = createAnimator(root, [lift("idle", 0, 0), lift("wave", 0, 3)], () => 0.5);
    animator.setMood("idle");
    const step = (frames: number) => {
      for (let i = 0; i < frames; i++) animator.update(1 / 60, { x: 0, y: 0 }, false);
    };
    const restart = () => {
      const before = hips.position.y;
      animator.play("wave", { once: true });
      animator.update(0, { x: 0, y: 0 }, false);
      expect(Math.abs(hips.position.y - before)).toBeLessThan(0.05);
    };
    restart();
    step(36);
    for (let round = 0; round < 12; round++) {
      animator.play("idle");
      step(1);
      restart();
      step(3);
    }
    animator.dispose();
  });
});

describe("loops that do not end where they start", () => {
  it("cross-fades back to the start instead of snapping", () => {
    const { root } = skinnedHead();
    const hips = root.getObjectByName("mixamorigHips");
    if (!hips) throw new Error("rig");
    const turn = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2);
    const scratch = new AnimationClip("Duda_rascar", 1, [
      new QuaternionKeyframeTrack("mixamorigHips.quaternion", [0, 1], [0, 0, 0, 1, ...turn.toArray()])
    ]);
    const idle = new AnimationClip("idle", 1, [new QuaternionKeyframeTrack("mixamorigHips.quaternion", [0, 1], [0, 0, 0, 1, 0, 0, 0, 1])]);
    const animator = createAnimator(root, [idle, scratch], () => 0.5);
    animator.setMood("thinking");
    const previous = new Quaternion();
    let largest = 0;
    let turns = 0;
    for (let i = 0; i < 60 * 4; i++) {
      previous.copy(hips.quaternion);
      animator.update(1 / 60, { x: 0, y: 0 }, false);
      largest = Math.max(largest, previous.angleTo(hips.quaternion));
      if (hips.quaternion.angleTo(turn) < 0.2) turns++;
    }
    expect(turns).toBeGreaterThan(10);
    expect(largest).toBeLessThan((Math.PI / 2) * 0.12);
    expect(animator.playing).toBe("Duda_rascar");
    animator.dispose();
  });
});

describe("anime cel shading", () => {
  it("swaps standard materials for toon, adds an ink shell, leaves the face alone and restores on dispose", () => {
    const root = new Group();
    const body = new Mesh(new BufferGeometry().setAttribute("position", new Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3)), new MeshStandardMaterial());
    const face = new Mesh(body.geometry, new MeshBasicMaterial());
    face.userData.toon = false;
    root.add(body, face);
    const original = body.material;
    const look = applyAnimeToon(root, { outline: 2 });
    expect(body.material).toBeInstanceOf(MeshToonMaterial);
    expect(body.children.some((child) => child.name === "Cel · Ink")).toBe(true);
    expect(face.material).toBeInstanceOf(MeshBasicMaterial);
    expect(face.children).toHaveLength(0);
    look.dispose();
    expect(body.material).toBe(original);
    expect(body.children).toHaveLength(0);
  });
});

describe("companion registry", () => {
  it("ships a GLB, a face design and a calibration for every 3D companion", () => {
    expect(Object.keys(COMPANIONS).sort()).toEqual([...companionModels].sort());
    for (const spec of Object.values(COMPANIONS)) {
      expect(spec.url).toMatch(/^\/models\/[a-z]+\.glb$/);
      expect(FACE_STYLES[spec.face]).toBeDefined();
    }
    expect(speakingMood("idle", true)).toBe("talking");
    expect(speakingMood("waiting_approval", true)).toBe("waiting_approval");
    expect(speakingMood("thinking", false)).toBe("thinking");
    const open = { open: 0.8, round: 0 };
    expect(mixSpeech(null, null, 0, false)).toEqual({ speaking: false, speech: null });
    expect(mixSpeech(open, { open: 0, round: 0 }, 3, false)).toEqual({ speaking: true, speech: { open: 0, round: 0 } });
    expect(mixSpeech(null, null, 4, false).speaking).toBe(true);
    expect(mixSpeech(open, null, 0, true)).toEqual({ speaking: true, speech: null });
    const bones = ["Hips", "Spine", "Neck", "Head", "LeftArm"].map(
      (bone) => new QuaternionKeyframeTrack(`mixamorig${bone}.quaternion`, [0], [0, 0, 0, 1])
    );
    expect(hasUsableClip([new AnimationClip("idle", 1, bones)], "idle")).toBe(true);
    expect(hasUsableClip([new AnimationClip("idle", 1, [])], "idle")).toBe(false);
    expect(hasUsableClip([new AnimationClip("wave", 1, bones)], "idle")).toBe(false);
    const mapped = new Set(Object.values(SMART_RIG_TO_MIXAMO));
    const helpers = [1, 2, 3, 4, 5].map((n) => new QuaternionKeyframeTrack(`L_CalfTwist0${n}.quaternion`, [0], [0, 0, 0, 1]));
    const limbs = ["Hip", "Waist", "Spine01", "Head", "L_Upperarm"].map(
      (bone) => new QuaternionKeyframeTrack(`${bone}.quaternion`, [0], [0, 0, 0, 1])
    );
    expect(hasUsableClip([new AnimationClip("idle", 1, helpers)], "idle", mapped)).toBe(false);
    expect(hasUsableClip([new AnimationClip("idle", 1, limbs)], "idle", mapped)).toBe(true);
    const reachable = reachableSources(skinnedHead().root);
    expect(reachable.has("Head") && reachable.has("Hip")).toBe(true);
    expect(reachable.has("L_Pinky1")).toBe(false);
    const fingers = ["L_Pinky1", "L_Pinky2", "L_Pinky3", "L_Ring1", "L_Ring2"].map(
      (bone) => new QuaternionKeyframeTrack(`${bone}.quaternion`, [0], [0, 0, 0, 1])
    );
    expect(hasUsableClip([new AnimationClip("idle", 1, fingers)], "idle", reachable)).toBe(false);
  });
});
