import {
  BufferGeometry,
  CatmullRomCurve3,
  Float32BufferAttribute,
  Group,
  Mesh,
  SphereGeometry,
  TubeGeometry,
  Vector3,
  type Material,
  type Object3D
} from "three";

type Point = [number, number, number];
type Section = [y: number, width: number, depth: number, x?: number, z?: number];

export function group(parent: Object3D, x = 0, y = 0, z = 0) {
  const part = new Group();
  part.position.set(x, y, z);
  parent.add(part);
  return part;
}

export function mesh(parent: Object3D, geometry: BufferGeometry, material: Material, x = 0, y = 0, z = 0) {
  const part = new Mesh(geometry, material);
  part.position.set(x, y, z);
  part.castShadow = part.receiveShadow = !material.transparent;
  parent.add(part);
  return part;
}

export function ball(
  parent: Object3D,
  material: Material,
  x: number,
  y: number,
  z: number,
  width: number,
  height = width,
  depth = width
) {
  const part = mesh(parent, new SphereGeometry(1, 32, 24), material, x, y, z);
  part.scale.set(width, height, depth);
  return part;
}

export function line(parent: Object3D, material: Material, radius: number, ...points: Point[]) {
  const curve = new CatmullRomCurve3(points.map((p) => new Vector3(...p)));
  return mesh(parent, new TubeGeometry(curve, 32, radius, 10), material);
}

export function loft(parent: Object3D, material: Material, sections: Section[], folds = 0, wave = 0) {
  const centers = new CatmullRomCurve3(
    sections.map(([y, , , x, z]) => new Vector3(x ?? 0, y, z ?? 0)),
    false,
    "catmullrom"
  );
  const sizes = new CatmullRomCurve3(
    sections.map(([, w, d]) => new Vector3(w, d, 0)),
    false,
    "catmullrom"
  );
  const xyz: number[] = [];
  const faces: number[] = [];
  const steps = sections.length * 5;
  const sides = 64;
  for (let i = 0; i <= steps; i++) {
    const center = centers.getPoint(i / steps);
    const size = sizes.getPoint(i / steps);
    for (let j = 0; j < sides; j++) {
      const t = (j / sides) * Math.PI * 2;
      const r = 1 + folds * Math.cos(t * 8) * (1 - i / steps);
      xyz.push(
        center.x + Math.max(0.001, size.x) * Math.cos(t) * r,
        center.y + wave * size.x * Math.sin(2 * t + 0.5),
        center.z + Math.max(0.001, size.y) * Math.sin(t) * r
      );
      if (i === 0) continue;
      const a = i * sides + j;
      const b = i * sides + ((j + 1) % sides);
      faces.push(a - sides, a, b, b, b - sides, a - sides);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(xyz, 3));
  geometry.setIndex(faces);
  geometry.computeVertexNormals();
  return mesh(parent, geometry, material);
}
