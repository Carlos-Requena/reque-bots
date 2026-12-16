import { Float32BufferAttribute, SphereGeometry, Shape, type Group } from "three";
import type { Character } from "../preferences.js";
import { ball, group, line, mesh } from "./shapes.js";
import { relief, sides, type Palette } from "./clay.js";

const expressions = {
  megumin: { spacing: 0.379, level: -0.286, width: 0.897, height: 0.831, lip: -0.718, smile: 0.9 },
  azusa: { spacing: 0.396, level: -0.283, width: 0.908, height: 0.875, lip: -0.722, smile: 0.929 },
  mio: { spacing: 0.385, level: -0.288, width: 0.875, height: 0.852, lip: -0.73, smile: 0.863 },
  mihari: { spacing: 0.394, level: -0.28, width: 0.895, height: 0.911, lip: -0.726, smile: 1.116 }
};

function surface(x: number, y: number) {
  return 0.034 + 0.916 * Math.sqrt(1 - (x / 1.05) ** 2 - ((y + 0.086) / 0.99) ** 2);
}

function complexion(head: Group, m: Palette, id: Character) {
  const shape = new SphereGeometry(1, 96, 72);
  shape.scale(1.05, 0.99, 0.916);
  const position = shape.getAttribute("position");
  const tint = [];
  for (let i = 0; i < position.count; i++) {
    const dx = (Math.abs(position.getX(i)) - 0.546) / 0.159;
    const dy = (position.getY(i) + 0.505) / 0.078;
    const warmth = position.getZ(i) > 0 ? Math.exp(-(dx * dx + dy * dy)) : 0;
    tint.push(1, 1 - 0.346 * warmth, 1 - 0.184 * warmth);
  }
  shape.setAttribute("color", new Float32BufferAttribute(tint, 3));
  const skin = m.skin.clone();
  skin.vertexColors = true;
  mesh(head, shape, skin, 0, -0.086, 0.034);
  for (const s of sides) {
    const marks = id === "mihari" ? 3 : 2;
    for (let i = 0; i < marks; i++) {
      const x = s * (0.518 + 0.05 * i);
      const y = -0.59 + i * 0.006;
      const stroke = ball(head, m.blush, x, y, surface(x, y) + 0.002, 0.009, 0.025, 0.006);
      stroke.rotation.set(0.653, s * 0.59, -0.309);
    }
  }
}

function patch(head: Group, m: Palette) {
  const frame = group(head, 0.39, -0.285, 0.878);
  frame.rotation.set(0.195, 0.345, -0.09);
  frame.scale.set(0.903, 0.889, 0.59);
  const shield = new Shape();
  shield.moveTo(-0.21, 0.183);
  shield.quadraticCurveTo(-0.27, 0.18, -0.245, -0.105);
  shield.quadraticCurveTo(-0.235, -0.19, 0, -0.268);
  shield.quadraticCurveTo(0.235, -0.19, 0.245, -0.105);
  shield.quadraticCurveTo(0.27, 0.18, 0.21, 0.183);
  shield.closePath();
  relief(frame, m.accent, shield, 0.026, 0.026);
  const inner = relief(frame, m.iris, shield, 0.016, 0.014);
  inner.scale.set(0.93, 0.92, 1);
  inner.position.z = 0.051;
  for (const a of [0, Math.PI / 2]) {
    const cross = group(frame, 0, -0.018, 0.084);
    cross.rotation.z = a;
    line(cross, m.white, 0.029, [-0.136, 0, 0], [0.136, 0, 0]);
  }
  line(
    head,
    m.shoe,
    0.023,
    [-0.74, 0.342, 0.724],
    [-0.28, 0.118, 0.924],
    [0.14, -0.11, 0.95],
    [0.31, -0.194, 0.921]
  );
  line(head, m.shoe, 0.023, [0.568, -0.129, 0.827], [0.765, -0.078, 0.691], [1, -0.005, 0.34]);
}

export function portrait(head: Group, m: Palette, id: Character) {
  const { spacing, level, width, height, lip, smile: size } = expressions[id];
  complexion(head, m, id);
  const eyes = sides.flatMap((s) => {
    ball(head, m.skin, s * 0.987, -0.317, 0.135, 0.145, 0.187, 0.136);
    if (id === "megumin" && s === 1) {
      patch(head, m);
      return [];
    }
    const frame = group(head, s * spacing, level, surface(spacing, level) - 0.009);
    frame.rotation.set(0.209, s * spacing * 0.884, id === "megumin" ? s * 0.135 : 0);
    frame.scale.set(width, height, 0.49);
    const pupil = group(frame);
    ball(pupil, m.white, 0, -0.004, 0, 0.236, 0.251, 0.053);
    const gaze = group(pupil, -s * 0.018, 0, 0.042);
    ball(gaze, m.ink, 0, 0, 0, 0.178, 0.244, 0.034);
    ball(gaze, m.iris, 0, -0.037, 0.018, 0.15, 0.198, 0.026);
    ball(gaze, m.light, 0, -0.13, 0.034, 0.122, 0.089, 0.014);
    if (id === "mihari") {
      ball(gaze, m.iris, 0, 0.032, 0.039, 0.107, 0.166, 0.015);
      ball(gaze, m.light, 0, 0.013, 0.056, 0.046, 0.09, 0.009);
    } else {
      ball(gaze, m.ink, 0, 0.033, 0.04, 0.123, id === "mio" ? 0.177 : 0.163, 0.021);
    }
    ball(gaze, m.shine, -0.071, 0.109, 0.061, 0.056, 0.06, 0.015);
    ball(gaze, m.shine, 0.094, -0.109, 0.054, 0.023);
    ball(gaze, m.shine, -0.012, -0.163, 0.051, 0.011);
    const slope = id === "megumin" ? 0.027 : 0;
    line(
      pupil,
      m.ink,
      0.026,
      [-s * 0.221, 0.103 - slope, 0.043],
      [-s * 0.119, 0.206 - slope, 0.071],
      [s * 0.048, 0.242, 0.067],
      [s * 0.185, 0.202 + slope, 0.049],
      [s * 0.249, 0.116 + slope, 0.006]
    );
    line(
      pupil,
      m.ink,
      0.016,
      [s * 0.157, 0.205 + slope, 0.05],
      [s * 0.227, 0.204 + slope, 0.018],
      [s * 0.278, 0.227 + slope, -0.009]
    );
    const happy = line(
      frame,
      m.ink,
      0.029,
      [-0.182, -0.046, 0.028],
      [0, 0.089, 0.049],
      [0.182, -0.046, 0.028]
    );
    const dizzy = group(frame);
    for (const n of sides)
      line(dizzy, m.ink, 0.03, [-0.126, n * 0.14, 0.021], [0, 0, 0.041], [0.126, -n * 0.14, 0.021]);
    const brow = group(head, s * spacing, 0.021, surface(spacing, 0.021) + 0.012);
    brow.rotation.set(-0.114, s * 0.362, 0);
    line(brow, m.hair, 0.012, [-0.119, 0, -0.008], [0, 0.035, 0], [0.119, 0.014, -0.01]);
    return [{ s, gaze, pupil, brow, happy, dizzy }];
  });
  const lips = group(head, 0, lip, surface(0, lip));
  lips.rotation.set(0.678, 0, id === "megumin" ? 0.13 : id === "mihari" ? 0.072 : 0);
  lips.scale.set(size, size, 0.56);
  const smile = line(
    lips,
    m.ink,
    0.014,
    [-0.121, 0.019, 0.007],
    [-0.044, -0.026, 0.012],
    [0.056, -0.023, 0.012],
    [0.12, 0.032, 0.006]
  );
  const open = group(lips);
  const mouth = new Shape();
  mouth.moveTo(-0.14, 0.049);
  mouth.bezierCurveTo(-0.138, -0.18, 0.138, -0.18, 0.14, 0.049);
  mouth.bezierCurveTo(0.134, 0.093, -0.134, 0.093, -0.14, 0.049);
  relief(open, m.mouth, mouth, 0.049, 0.012).position.z = -0.031;
  ball(open, m.tongue, 0, -0.061, 0.026, 0.096, 0.054, 0.015);
  if (id === "azusa" || id === "mio") ball(open, m.white, 0, 0.056, 0.03, 0.076, 0.014, 0.007);
  head.traverse((part) => {
    part.castShadow = false;
    part.receiveShadow = false;
  });
  return { eyes, smile, open };
}
