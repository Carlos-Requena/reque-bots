import { DoubleSide, type Group, Vector3 } from "three";
import type { Character } from "../preferences.js";
import { ball, group, line, loft } from "./shapes.js";
import { bow, clay, panel, sides, type Palette } from "./clay.js";
import { zigzag } from "./props.js";

function legs(body: Group, m: Palette, mage: boolean) {
  const boots = clay("#be5f35");
  const cuff = clay("#f79844");
  return sides.map((s) => {
    const leg = group(body, s * 0.219, 0.933, 0);
    leg.rotation.z = s * (mage ? 0.177 : 0.073);
    ball(leg, m.skin, 0, -0.196, 0, 0.142, 0.283, 0.146);
    const sock = mage && s < 0 ? m.white : m.dark;
    loft(leg, sock, [
      [-0.875, 0, 0],
      [-0.786, 0.119, 0.133],
      [-0.532, 0.129, 0.135],
      [-0.391, 0.143, 0.152],
      [mage ? -0.123 : -0.338, 0.146, 0.149],
      [mage ? -0.082 : -0.328, 0, 0]
    ]);
    if (mage) {
      if (s === -1)
        for (let i = 0; i < 4; i++) {
          const y = -0.619 + i * 0.11;
          loft(
            leg,
            i % 2 === 0 ? m.white : m.metal,
            [
              [y, 0.134, 0.144],
              [y + 0.021, 0.147, 0.152],
              [y + 0.096, 0.15, 0.152],
              [y + 0.117, 0.136, 0.14]
            ],
            0,
            0.056
          );
        }
      loft(leg, boots, [
        [-0.889, 0, 0],
        [-0.812, 0.162, 0.178],
        [-0.651, 0.144, 0.146],
        [-0.56, 0.161, 0.163]
      ]);
      loft(
        leg,
        cuff,
        [
          [-0.666, 0.141, 0.161],
          [-0.648, 0.173, 0.181],
          [-0.549, 0.188, 0.181],
          [-0.535, 0.143, 0.139]
        ],
        0,
        0.091
      );
    }
    const foot = group(leg, 0, -0.811, 0.051);
    foot.rotation.set(0, s * 0.14, -leg.rotation.z);
    ball(foot, m.shoe, 0, -0.066, 0.022, 0.174, 0.059, 0.236);
    ball(foot, mage ? boots : m.shoe, 0, 0.005, 0.021, 0.177, 0.116, 0.239);
    if (!mage) ball(foot, m.shoe, 0, 0.046, 0.09, 0.181, 0.076, 0.083);
    return leg;
  });
}

function cloak(body: Group, m: Palette) {
  const cape = group(body, 0, 1.687, -0.205);
  const cloth = m.prop.clone();
  cloth.side = DoubleSide;
  const lining = m.lining;
  lining.side = DoubleSide;
  for (const [index, material] of [cloth, lining].entries()) {
    const layer = loft(
      cape,
      material,
      [
        [-1.226, 1.301, 0.904],
        [-1.124, 1.269, 0.875],
        [-0.703, 1.112, 0.784],
        [-0.276, 0.765, 0.551],
        [0, 0.398, 0.276]
      ],
      0.045,
      0.055
    );
    const pos = layer.geometry.getAttribute("position");
    for (let i = 0; i < pos.count; i++) {
      const t = (i % 64) / 63;
      const angle = -Math.PI * 0.083 + t * Math.PI * 1.166;
      const radius = Math.hypot(pos.getX(i), pos.getZ(i) / 0.7) - index * 0.021;
      pos.setXYZ(
        i,
        Math.cos(angle) * radius,
        pos.getY(i) + 0.074 * Math.cos(angle * 2),
        -Math.sin(angle) * radius * 0.7
      );
    }
    const indices = layer.geometry.getIndex();
    if (indices)
      layer.geometry.setIndex(Array.from(indices.array).filter((_, i) => Math.floor(i / 6) % 64 !== 63));
    layer.geometry.computeVertexNormals();
    if (index === 0) {
      const samples = (n: number, start: number, step: number) =>
        Array.from({ length: n }, (_, i): [number, number, number] => {
          const j = start + i * step;
          return [pos.getX(j), pos.getY(j), pos.getZ(j)];
        });
      line(cape, m.accent, 0.032, ...samples(64, 0, 1));
      for (const j of [0, 63]) line(cape, m.accent, 0.032, ...samples(pos.count / 64, j, 64));
    }
  }
  return { cape, cloth };
}

function tunic(body: Group, m: Palette) {
  loft(body, m.cloth, [
    [0.632, 0, 0],
    [0.651, 0.578, 0.473],
    [0.697, 0.634, 0.512],
    [0.814, 0.578, 0.472],
    [1.098, 0.415, 0.349],
    [1.485, 0.447, 0.336],
    [1.713, 0.332, 0.264],
    [1.785, 0, 0]
  ]);
  loft(body, m.accent, [
    [0.651, 0.577, 0.468],
    [0.67, 0.644, 0.522],
    [0.708, 0.649, 0.527],
    [0.729, 0.625, 0.512]
  ]);
  zigzag(body, m.accent, 0.709, 0.651, 0.528, 0.088, 0.154, 14);
  loft(body, m.shoe, [
    [0.972, 0.461, 0.384],
    [0.996, 0.497, 0.412],
    [1.137, 0.447, 0.386],
    [1.162, 0.406, 0.33]
  ]);
  const buckle = group(body, 0.129, 1.061, 0.394);
  buckle.rotation.y = 0.183;
  panel(buckle, m.accent, 0, 0, 0, 0.192, 0.155, 0.029, 0.016);
  panel(buckle, m.shoe, 0, 0, 0.039, 0.127, 0.089, 0.009);
  for (const s of sides) {
    for (let i = 0; i < 3; i++) {
      const y = 1.214 + i * 0.071;
      line(body, m.shoe, 0.014, [s * 0.058, y, 0.361], [-s * 0.058, y + 0.071, 0.361]);
      ball(body, m.accent, s * 0.058, y, 0.351, 0.02);
    }
    const lapel = group(body, s * 0.255, 1.585, 0.145);
    lapel.rotation.set(-0.22, s * 0.34, -s * 0.46);
    ball(lapel, m.accent, 0, -0.022, 0.008, 0.215, 0.056, 0.148);
    ball(lapel, m.prop, 0, 0.012, 0.004, 0.205, 0.052, 0.142);
  }
  ball(body, m.accent, 0, 1.54, 0.383, 0.103, 0.119, 0.043);
  ball(body, m.iris, 0, 1.54, 0.412, 0.07, 0.084, 0.043);
  return cloak(body, m);
}

function uniform(body: Group, m: Palette, lab: boolean) {
  const pink = clay("#e2859b");
  const pleats = loft(
    body,
    m.skirt,
    [
      [0.624, 0, 0],
      [0.637, 0.548, 0.451],
      [0.667, 0.611, 0.479],
      [0.738, 0.591, 0.456],
      [0.94, 0.436, 0.326],
      [1.03, 0.333, 0.261],
      [1.081, 0, 0]
    ],
    0,
    0.015
  );
  const position = pleats.geometry.getAttribute("position");
  for (let i = 0; i < position.count; i++) {
    const scale = 1 + 0.061 * Math.cos((i * Math.PI) / 2) * Math.max(0, (0.994 - position.getY(i)) / 0.368);
    position.setX(i, position.getX(i) * scale);
    position.setZ(i, position.getZ(i) * scale);
  }
  pleats.geometry.computeVertexNormals();
  loft(body, lab ? pink : m.cloth, [
    [0.907, 0, 0],
    [0.923, 0.496, 0.398],
    [0.966, 0.52, 0.409],
    [1.281, 0.431, 0.344],
    [1.565, 0.451, 0.306],
    [1.732, 0.296, 0.219],
    [1.776, 0, 0]
  ]);
  const coat = group(body);
  if (lab)
    loft(coat, m.cloth, [
      [0.597, 0, 0, 0, -0.297],
      [0.61, 0.564, 0.224, 0, -0.286],
      [0.741, 0.601, 0.24, 0, -0.25],
      [1.17, 0.471, 0.222, 0, -0.206],
      [1.555, 0.463, 0.198, 0, -0.143],
      [1.723, 0, 0]
    ]);
  for (const s of sides) {
    const lapel = group(lab ? coat : body, s * 0.249, 1.444, 0.283);
    lapel.rotation.set(-0.157, s * 0.369, -s * 0.44);
    ball(lapel, m.cloth, 0, 0, 0, 0.106, 0.284, 0.062);
    if (lab) {
      loft(coat, m.cloth, [
        [0.596, 0, 0, 0.49 * s],
        [0.613, 0.237, 0.386, s * 0.467, -0.026],
        [0.761, 0.261, 0.415, s * 0.412, -0.011],
        [1.252, 0.231, 0.361, s * 0.292],
        [1.621, 0.242, 0.261, s * 0.25],
        [1.731, 0, 0, s * 0.219]
      ]);
      panel(coat, m.cloth, s * 0.439, 0.894, 0.359, 0.201, 0.147, 0.014, 0.016).rotation.y = s * 0.382;
    }
    ball(body, m.white, s * 0.108, 1.561, 0.31, 0.095, 0.173, 0.044).rotation.z = s * 0.577;
  }
  loft(body, lab ? pink : m.white, [
    [1.224, 0, 0, 0, 0.343],
    [1.442, 0.148, 0.055, 0, 0.316],
    [1.654, 0.172, 0.07, 0, 0.27],
    [1.71, 0, 0, 0, 0.253]
  ]);
  bow(body, m.accent, 0, 1.507, 0.399, 0.733);
  for (let i = 0; i < 2; i++) ball(body, lab ? m.white : m.gold, 0, 1.068 + i * 0.129, 0.377, 0.027);
  return coat;
}

export function outfit(body: Group, m: Palette, id: Character) {
  const mage = id === "megumin",
    lab = id === "mihari";
  const feet = legs(body, m, mage);
  const mantle = mage ? tunic(body, m) : undefined;
  const coat = mage ? undefined : uniform(body, m, lab);
  const hands = sides.map((s) => {
    const arm = group(body);
    const hand = group(arm);
    ball(hand, m.skin, 0, 0, 0, 0.132, 0.135, 0.116);
    ball(hand, m.skin, -s * 0.085, 0.055, 0.06, 0.068, 0.078, 0.062);
    const fretting = (id === "mio" && s === -1) || (id === "azusa" && s === 1);
    const rest = new Vector3(s * 0.655, 1.005, 0.245);
    const hold = mage
      ? new Vector3(s * 0.905, s === 1 ? 1.142 : 1.365, 0.595)
      : lab
        ? new Vector3(s * 0.304 + 0.066, 1.147 - s * 0.036, 0.715)
        : fretting
          ? new Vector3(s * 0.684, 1.443, 0.865)
          : new Vector3(s * 0.416, 0.943, 0.915);
    function pose(amount: number, lift: number, beat: number) {
      hand.position.lerpVectors(rest, hold, mage ? 1 : amount);
      hand.position.y += lift * (mage ? (s === 1 ? 0.146 : 0.325) : 0.297 - amount * 0.255) + beat * 0.025;
      hand.position.x += s * 0.139 * lift * (1 - amount);
      if (!mage && !lab && !fretting) hand.position.y += amount * beat * 0.089;
    }
    return { hand, pose };
  });
  return { hands, feet, coat, mantle };
}
