import {
  CatmullRomCurve3,
  TubeGeometry,
  Vector3,
  Color,
  Float32BufferAttribute,
  Shape,
  type Group,
  type MeshStandardMaterial
} from "three";
import { ball, group, line, loft, mesh } from "./shapes.js";
import { clay, panel, relief, sides, type Palette } from "./clay.js";

export function zigzag(
  parent: Group,
  mat: MeshStandardMaterial,
  y: number,
  width: number,
  depth: number,
  delta: number,
  height: number,
  count: number
) {
  function point(index: number): [number, number, number] {
    const angle = (Math.PI * index) / count;
    const high = index % 2 === 0;
    return [
      (width - (high ? delta : 0)) * Math.sin(angle),
      y + (high ? height : 0),
      (depth - (high ? delta * 0.8 : 0)) * Math.cos(angle)
    ];
  }
  const knots = Array.from({ length: 2 * count }, (_, i) => new Vector3(...point(i)));
  const path = new CatmullRomCurve3(knots, true, "catmullrom", 0.16);
  mesh(parent, new TubeGeometry(path, count * 16, 0.02, 8, true), mat);
}

export function wizardHat(head: Group, m: Palette) {
  const hat = group(head, 0, 0.695, 0);
  loft(
    hat,
    m.prop,
    [
      [-0.079, 0, 0],
      [-0.062, 1.36, 1.19],
      [-0.029, 1.64, 1.32],
      [0.021, 1.649, 1.334],
      [0.112, 1.212, 1.041],
      [0.151, 0, 0]
    ],
    0,
    0.047
  );
  loft(
    hat,
    m.accent,
    [
      [-0.059, 1.593, 1.302],
      [-0.038, 1.676, 1.353],
      [-0.007, 1.671, 1.351],
      [0.004, 1.615, 1.292]
    ],
    0,
    0.047
  );
  loft(hat, m.prop, [
    [0, 1.112, 1.011],
    [0.277, 0.986, 0.886],
    [0.561, 0.766, 0.701],
    [0.888, 0.472, 0.464, -0.063],
    [1.098, 0.298, 0.306, -0.162],
    [1.197, 0.126, 0.128, -0.273],
    [1.229, 0, 0, -0.303]
  ]);
  const tip = group(hat, -0.132, 0.966, 0);
  tip.rotation.z = 2.044;
  loft(tip, m.prop, [
    [-0.166, 0, 0],
    [0.008, 0.236, 0.234],
    [0.269, 0.217, 0.204, -0.061],
    [0.652, 0.121, 0.113, 0.002],
    [1.007, 0.031, 0.039, 0.127],
    [1.067, 0, 0, 0.167]
  ]);
  const tassel = group(tip, 0.167, 1.057, 0);
  tassel.rotation.z = -2.044;
  ball(tassel, m.accent, 0, 0, 0, 0.063);
  for (const s of sides)
    loft(tassel, m.accent, [
      [-0.343, 0, 0, 0.097 * s],
      [-0.231, 0.051, 0.041, 0.067 * s],
      [-0.104, 0.056, 0.046, 0.039 * s],
      [0, 0, 0]
    ]);
  loft(hat, m.iris, [
    [0.13, 1.057, 0.969],
    [0.157, 1.09, 0.994],
    [0.449, 0.875, 0.803],
    [0.471, 0.831, 0.769]
  ]);
  loft(hat, m.accent, [
    [0.158, 1.078, 0.987],
    [0.181, 1.085, 0.992],
    [0.412, 0.913, 0.835],
    [0.438, 0.891, 0.813]
  ]);
  zigzag(hat, m.iris, 0.169, 1.105, 1.01, 0.209, 0.266, 11);
  for (const s of sides) {
    const badge = group(hat, s * 0.461, 0.596, 0.526);
    badge.rotation.set(-0.587, s * 0.671, s * 0.184);
    ball(badge, m.iris, 0, 0, 0, 0.188, 0.181, 0.052);
    for (const n of sides) panel(badge, m.accent, 0, 0, 0.052, 0.247, 0.023, 0.009).rotation.z = n * 0.806;
  }
  return { hat, tassel };
}

export function explosionStaff(hand: Group, m: Palette) {
  const pole = group(hand, 0, 0, -0.016);
  pole.rotation.z = -0.308;
  const wood = clay("#ad6138");
  loft(pole, wood, [
    [-1.144, 0, 0],
    [-1.101, 0.039, 0.039],
    [0.721, 0.053, 0.053],
    [0.992, 0.125, 0.11],
    [1.165, 0.081, 0.083],
    [1.278, 0, 0]
  ]);
  for (let i = 0; i < 7; i++) {
    const y = -0.555 + i * 0.148;
    loft(pole, m.white, [
      [y, 0.052, 0.052],
      [y + 0.021, 0.06, 0.06],
      [y + 0.139, 0.06, 0.06],
      [y + 0.149, 0.054, 0.054]
    ]);
  }
  line(
    pole,
    wood,
    0.063,
    [0, 0.954, 0],
    [-0.047, 1.263, 0],
    [0.023, 1.507, 0],
    [0.238, 1.599, 0],
    [0.442, 1.516, 0],
    [0.514, 1.314, 0]
  );
  for (const h of [0.965, 1.102, 1.221]) {
    loft(pole, m.accent, [
      [h - 0.044, 0.098, 0.091, -0.019],
      [h - 0.034, 0.134, 0.114, -0.019],
      [h + 0.032, 0.134, 0.114, -0.019],
      [h + 0.046, 0.091, 0.092, -0.019]
    ]);
  }
  const cap = group(pole, 0.419, 1.535, 0);
  cap.rotation.z = -0.409;
  loft(cap, wood, [
    [-0.1, 0, 0],
    [0, 0.089, 0.073],
    [0.289, 0.147, 0.105],
    [0.344, 0.123, 0.093],
    [0.356, 0, 0]
  ]);
  const jewel = m.iris.clone();
  jewel.emissiveIntensity = 0.46;
  ball(pole, jewel, 0.241, 1.286, 0, 0.183);
  ball(pole, m.shine, 0.188, 1.354, 0.155, 0.037);
  return jewel;
}

export function tablet(parent: Group, m: Palette) {
  const slate = group(parent, 0.081, 1.221, 0.567);
  slate.rotation.set(-0.1, -0.097, 0.211);
  panel(slate, m.prop, 0, 0, 0, 0.596, 0.746, 0.052, 0.052);
  for (let i = 0; i < 3; i++)
    ball(slate, i === 0 ? m.dark : m.white, -0.243 + 0.063 * i, 0.322, 0.105, i === 0 ? 0.025 : 0.014);
  const mark = group(slate, 0, -0.036, 0.109);
  line(
    mark,
    m.white,
    0.018,
    [-0.032, 0.089, 0],
    [-0.033, 0.021, 0],
    [-0.089, -0.087, 0],
    [0.089, -0.087, 0],
    [0.033, 0.021, 0],
    [0.032, 0.089, 0]
  );
  line(mark, m.white, 0.016, [-0.057, 0.09, 0], [0.057, 0.09, 0]);
  ball(mark, m.accent, 0, -0.047, 0, 0.05, 0.024, 0.009);
  return slate;
}

export function instrument(parent: Group, m: Palette, bass: boolean) {
  const pivot = group(parent, 0, 1.057, 0.686);
  const guitar = group(pivot);
  guitar.scale.x = bass ? -1 : 1;
  guitar.rotation.z = (bass ? -1 : 1) * 0.551;
  const wood = clay("#43292b", 0.45);
  const shell = new Shape();
  shell.moveTo(-0.889, -0.036);
  shell.bezierCurveTo(-0.904, 0.331, -0.598, 0.453, -0.381, 0.341);
  shell.bezierCurveTo(-0.162, 0.231, -0.158, 0.464, 0.151, 0.353);
  shell.bezierCurveTo(0.218, 0.308, 0.187, 0.246, 0.094, 0.236);
  shell.bezierCurveTo(-0.036, 0.212, -0.096, 0.093, 0.003, 0.035);
  shell.bezierCurveTo(-0.062, -0.083, -0.048, -0.142, 0.096, -0.192);
  shell.bezierCurveTo(0.177, -0.243, 0.086, -0.351, -0.071, -0.31);
  shell.bezierCurveTo(-0.35, -0.223, -0.32, -0.439, -0.612, -0.411);
  shell.bezierCurveTo(-0.789, -0.393, -0.882, -0.255, -0.889, -0.036);
  const body = relief(guitar, m.prop, shell, 0.102, 0.033);
  if (bass) {
    const geometry = body.geometry;
    const p = geometry.getAttribute("position");
    const shades = [];
    const color = new Color();
    const edge = new Color(0.19, 0.22, 0.33);
    for (let i = 0; i < p.count; i++) {
      const radius = Math.hypot((p.getX(i) + 0.421) * 1.87, p.getY(i) * 2.65);
      color.setRGB(3.47, 5.51, 4.1).lerp(edge, Math.min(1, Math.max(0, (radius - 0.44) * 1.64)));
      shades.push(color.r, color.g, color.b);
    }
    geometry.setAttribute("color", new Float32BufferAttribute(shades, 3));
    m.prop.vertexColors = true;
  }
  const guard = new Shape();
  guard.moveTo(-0.564, 0);
  guard.bezierCurveTo(-0.55, 0.241, -0.321, 0.243, -0.14, 0.274);
  guard.bezierCurveTo(0.064, 0.345, 0.013, 0.241, -0.056, 0.191);
  guard.bezierCurveTo(-0.195, 0.017, -0.082, -0.135, 0.002, -0.207);
  guard.bezierCurveTo(0.03, -0.263, -0.149, -0.186, -0.354, -0.222);
  guard.bezierCurveTo(-0.517, -0.233, -0.591, -0.168, -0.564, 0);
  relief(guitar, bass ? wood : m.white, guard, 0.008, 0.006).position.z = 0.138;
  panel(guitar, wood, 0.509, 0, 0.087, 1.306, 0.159, 0.059);
  panel(guitar, m.dark, 0.509, 0, 0.145, 1.306, 0.139, 0.014, 0.003);
  for (let i = 0; i < 18; i++) {
    const x = 1.142 - 1.955 * (1 - Math.pow(2, -i / 12));
    panel(guitar, m.metal, x, 0, 0.161, 0.006, 0.136, 0.003, 0.001);
    if ([3, 5, 7, 9, 12, 15].includes(i)) ball(guitar, m.white, x + 0.034, 0, 0.165, 0.011);
  }
  for (const x of [-0.431, -0.234])
    panel(guitar, m.ink, x, 0, 0.153, 0.049, 0.218, 0.019).rotation.z = bass ? 0 : -0.119;
  panel(guitar, m.metal, -0.638, 0, 0.136, 0.154, 0.227, 0.027);
  const plate = group(guitar, -0.466, -0.263, 0.137);
  plate.rotation.z = 0.312;
  panel(plate, m.metal, 0, 0, 0, 0.242, 0.077, 0.014, 0.013);
  for (const x of [-0.081, 0, 0.081]) ball(plate, m.ink, x, 0, 0.028, 0.029, 0.029, 0.021);
  const count = bass ? 4 : 6;
  for (let i = 0; i < count; i++) {
    const y = (i / (count - 1) - 0.5) * 0.117;
    line(guitar, m.metal, bass ? 0.005 : 0.003, [-0.687, y, 0.184], [1.171, y, 0.184]);
  }
  const stock = new Shape();
  stock.moveTo(1.132, 0.069);
  stock.lineTo(1.536, 0.151);
  stock.bezierCurveTo(1.72, 0.143, 1.672, -0.06, 1.548, -0.046);
  stock.bezierCurveTo(1.39, -0.029, 1.407, -0.17, 1.289, -0.117);
  stock.lineTo(1.132, -0.068);
  stock.closePath();
  relief(guitar, bass ? clay("#ffd593") : m.prop, stock, 0.081, 0.016).position.z = 0.064;
  for (let i = 0; i < count; i++) {
    const x = 1.208 + (i * 0.329) / (count - 1);
    const y = 0.083 + (x - 1.132) * 0.2;
    line(guitar, m.metal, 0.011, [x, y - 0.071, 0.163], [x, y + 0.043, 0.121]);
    ball(guitar, m.metal, x, y + 0.047, 0.121, bass ? 0.041 : 0.028, 0.029, 0.021);
    ball(guitar, m.metal, x, y - 0.066, 0.16, 0.022);
  }
  const strap = group(pivot);
  strap.scale.x = guitar.scale.x;
  line(
    strap,
    m.dark,
    0.047,
    [-0.645, -0.164, -0.04],
    [-0.497, 0.226, -0.339],
    [-0.32, 0.623, -0.577],
    [-0.319, 0.647, -0.911],
    [-0.173, 0.511, -1.029],
    [0.082, 0.272, -1.085],
    [0.324, 0.101, -1.003],
    [0.46, -0.064, -0.759],
    [0.121, -0.128, -0.046]
  );
  return pivot;
}
