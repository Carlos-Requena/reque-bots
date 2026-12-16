import {
  ExtrudeGeometry,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Shape,
  type Group,
  type Material
} from "three";
import { ball, group, loft, mesh } from "./shapes.js";
import type { Character } from "../preferences.js";

export const sides = [-1, 1];
export function clay(color: string, roughness = 0.73) {
  return new MeshStandardMaterial({ color, roughness });
}

export function materials(id: Character) {
  return {
    skin: clay("#ffdbc3"),
    blush: clay("#ff98a0"),
    ink: clay("#291d29", 0.44),
    mouth: clay("#712e46"),
    tongue: clay("#ff8898"),
    white: clay("#fffafd"),
    shine: new MeshBasicMaterial({ color: 0xffffff }),
    hair: clay("#ffffff", 0.65),
    iris: clay("#ffffff", 0.38),
    light: clay("#ffffff", 0.38),
    cloth: clay("#ffffff"),
    accent: clay("#ffffff", 0.56),
    prop: clay("#ffffff", 0.46),
    dark: clay("#343040"),
    shoe: clay("#482f32", 0.47),
    metal: clay("#d5d9e3", 0.32),
    gold: clay(id === "mihari" ? "#e5ba83" : "#f2c249", 0.38),
    skirt: clay(id === "mihari" ? "#5f5d66" : "#9aa4b8"),
    lining: clay("#6b5973")
  };
}
export type Palette = ReturnType<typeof materials>;

export function relief(parent: Group, material: Material, shape: Shape, depth = 0.028, bevel = 0.012) {
  return mesh(
    parent,
    new ExtrudeGeometry(shape, {
      depth,
      bevelSize: bevel,
      bevelThickness: bevel,
      bevelSegments: 4,
      curveSegments: 12
    }),
    material
  );
}

export function panel(
  parent: Group,
  material: Material,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  depth: number,
  bevel = 0.008
) {
  const shape = new Shape();
  shape.moveTo(-w / 2, -h / 2);
  shape.lineTo(w / 2, -h / 2);
  shape.lineTo(w / 2, h / 2);
  shape.lineTo(-w / 2, h / 2);
  shape.closePath();
  const part = relief(parent, material, shape, depth, bevel);
  part.position.set(x, y, z);
  return part;
}

export function bow(parent: Group, material: Material, x: number, y: number, z: number, size: number) {
  const knot = group(parent, x, y, z);
  knot.scale.setScalar(size);
  for (const s of sides) {
    const half = group(knot);
    half.rotation.z = s * 0.28;
    const loop = ball(half, material, s * 0.145, 0, 0, 0.146, 0.11, 0.08);
    loop.rotation.z = s * 0.12;
    loft(knot, material, [
      [-0.29, 0, 0, 0.21 * s],
      [-0.26, 0.068, 0.035, 0.16 * s],
      [-0.14, 0.058, 0.038, 0.106 * s],
      [0, 0.054, 0.04, 0.039 * s],
      [0.045, 0, 0]
    ]);
  }
  ball(knot, material, 0, 0, 0.052, 0.082, 0.087, 0.067);
  return knot;
}
