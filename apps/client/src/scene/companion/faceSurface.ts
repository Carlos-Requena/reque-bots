import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  type Object3D,
  Raycaster,
  SkinnedMesh,
  Vector3
} from "three";

export interface BakedMesh {
  mesh: Mesh;
  positions: Float32Array;
  headWeight: Float32Array;
  index: ArrayLike<number>;
  uv: ArrayLike<number> | null;
}

function headInfluence(mesh: Mesh, vertex: number, chain: Set<Object3D>) {
  if (!(mesh instanceof SkinnedMesh)) return chain.has(mesh) ? 1 : 0;
  const index = mesh.geometry.getAttribute("skinIndex");
  const weight = mesh.geometry.getAttribute("skinWeight");
  let total = 0;
  for (let k = 0; k < 4; k++) {
    const bone = mesh.skeleton.bones[index.getComponent(vertex, k)];
    if (bone && chain.has(bone)) total += weight.getComponent(vertex, k);
  }
  return total;
}

/** Captures every mesh under `root` in root space at its current pose, with how much each vertex follows `head`. */
export function bakeMeshes(root: Object3D, head: Object3D): BakedMesh[] {
  root.updateMatrixWorld(true);
  const toRoot = new Matrix4().copy(root.matrixWorld).invert();
  const chain = new Set<Object3D>();
  head.traverse((o) => chain.add(o));
  const out: BakedMesh[] = [];
  const v = new Vector3();
  root.traverse((node) => {
    if (!(node instanceof Mesh) || node.userData.face === true || node.name === "Cel · Ink") return;
    const geometry = node.geometry as BufferGeometry;
    const position = geometry.getAttribute("position");
    if (node instanceof SkinnedMesh) node.skeleton.update();
    const matrix = new Matrix4().multiplyMatrices(toRoot, node.matrixWorld);
    const positions = new Float32Array(position.count * 3);
    const headWeight = new Float32Array(position.count);
    for (let i = 0; i < position.count; i++) {
      node.getVertexPosition(i, v);
      v.applyMatrix4(matrix).toArray(positions, i * 3);
      headWeight[i] = headInfluence(node, i, chain);
    }
    const indexAttr = geometry.getIndex();
    const index = indexAttr ? indexAttr.array : Uint32Array.from({ length: position.count }, (_, i) => i);
    const uv = geometry.getAttribute("uv");
    out.push({ mesh: node, positions, headWeight, index, uv: uv ? uv.array : null });
  });
  return out;
}

/**
 * Moves skin weight of front-of-face vertices onto `head`, fading out toward `fadeBottom`, so the
 * skin under the face sheet stays rigid with the head bone during neck-heavy animations.
 */
export function rigidizeFace(
  baked: readonly BakedMesh[],
  head: Object3D,
  inside: (x: number, y: number, z: number) => number
) {
  let changed = 0;
  for (const item of baked) {
    const mesh = item.mesh;
    if (!(mesh instanceof SkinnedMesh)) continue;
    const slot = mesh.skeleton.bones.indexOf(head as never);
    if (slot < 0) continue;
    const index = mesh.geometry.getAttribute("skinIndex");
    const weight = mesh.geometry.getAttribute("skinWeight");
    for (let i = 0; i < item.headWeight.length; i++) {
      const amount = inside(item.positions[i * 3] ?? 0, item.positions[i * 3 + 1] ?? 0, item.positions[i * 3 + 2] ?? 0);
      if (amount <= 0 || (item.headWeight[i] ?? 0) < 0.15) continue;
      let headSlot = -1;
      let weakest = 0;
      for (let k = 0; k < 4; k++) {
        if (index.getComponent(i, k) === slot) headSlot = k;
        if (weight.getComponent(i, k) < weight.getComponent(i, weakest)) weakest = k;
      }
      if (headSlot < 0) {
        headSlot = weakest;
        index.setComponent(i, headSlot, slot);
        weight.setComponent(i, headSlot, 0);
      }
      let moved = 0;
      for (let k = 0; k < 4; k++) {
        if (k === headSlot) continue;
        const w = weight.getComponent(i, k);
        weight.setComponent(i, k, w * (1 - amount));
        moved += w * amount;
      }
      weight.setComponent(i, headSlot, weight.getComponent(i, headSlot) + moved);
      changed++;
    }
    index.needsUpdate = true;
    weight.needsUpdate = true;
  }
  return changed;
}

export interface HeadMetrics {
  bone: Vector3;
  box: Box3;
  height: number;
}

export function measureHead(baked: readonly BakedMesh[], root: Object3D, head: Object3D): HeadMetrics {
  root.updateMatrixWorld(true);
  const bone = new Vector3().setFromMatrixPosition(
    new Matrix4().copy(root.matrixWorld).invert().multiply(head.matrixWorld)
  );
  const box = new Box3();
  const v = new Vector3();
  for (const item of baked)
    for (let i = 0; i < item.headWeight.length; i++)
      if ((item.headWeight[i] ?? 0) >= 0.5) box.expandByPoint(v.fromArray(item.positions, i * 3));
  if (box.isEmpty()) throw new Error("The head bone has no skinned vertices.");
  return { bone, box, height: Math.max(1e-6, box.max.y - bone.y) };
}

export interface FaceTriangle {
  mesh: Mesh;
  a: number;
  b: number;
  c: number;
}

export interface Bounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/**
 * Front-of-head triangles bucketed on a 2D grid. `depth(x, y)` returns the skin depth seen from the
 * front: the last outward-facing surface before the head centre, so fringe strands in front of the
 * face are skipped. `anchor` runs a THREE.Raycaster from the front toward the head centre.
 */
export function createFaceProbe(baked: readonly BakedMesh[], metrics: HeadMetrics, bounds: Bounds) {
  const center = metrics.box.getCenter(new Vector3());
  const coords: number[] = [];
  const triangles: FaceTriangle[] = [];
  const a = new Vector3();
  const b = new Vector3();
  const c = new Vector3();
  for (const item of baked) {
    for (let t = 0; t + 2 < item.index.length; t += 3) {
      const ia = item.index[t] ?? 0;
      const ib = item.index[t + 1] ?? 0;
      const ic = item.index[t + 2] ?? 0;
      if (Math.min(item.headWeight[ia] ?? 0, item.headWeight[ib] ?? 0, item.headWeight[ic] ?? 0) < 0.3) continue;
      a.fromArray(item.positions, ia * 3);
      b.fromArray(item.positions, ib * 3);
      c.fromArray(item.positions, ic * 3);
      if (Math.max(a.z, b.z, c.z) < center.z) continue;
      if (Math.max(a.x, b.x, c.x) < bounds.minX || Math.min(a.x, b.x, c.x) > bounds.maxX) continue;
      if (Math.max(a.y, b.y, c.y) < bounds.minY || Math.min(a.y, b.y, c.y) > bounds.maxY) continue;
      coords.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
      triangles.push({ mesh: item.mesh, a: ia, b: ib, c: ic });
    }
  }
  const cells = 48;
  const cellW = (bounds.maxX - bounds.minX) / cells;
  const cellH = (bounds.maxY - bounds.minY) / cells;
  const grid: number[][] = Array.from({ length: cells * cells }, () => []);
  const cell = (value: number, min: number, size: number) =>
    Math.min(cells - 1, Math.max(0, Math.floor((value - min) / size)));
  for (let t = 0; t < triangles.length; t++) {
    const o = t * 9;
    const xs = [coords[o] ?? 0, coords[o + 3] ?? 0, coords[o + 6] ?? 0];
    const ys = [coords[o + 1] ?? 0, coords[o + 4] ?? 0, coords[o + 7] ?? 0];
    const x0 = cell(Math.min(...xs), bounds.minX, cellW);
    const x1 = cell(Math.max(...xs), bounds.minX, cellW);
    const y0 = cell(Math.min(...ys), bounds.minY, cellH);
    const y1 = cell(Math.max(...ys), bounds.minY, cellH);
    for (let gy = y0; gy <= y1; gy++) for (let gx = x0; gx <= x1; gx++) grid[gy * cells + gx]?.push(t);
  }

  function hits(x: number, y: number) {
    const list: { z: number; up: boolean; tri: number }[] = [];
    if (x < bounds.minX || x > bounds.maxX || y < bounds.minY || y > bounds.maxY) return list;
    for (const t of grid[cell(y, bounds.minY, cellH) * cells + cell(x, bounds.minX, cellW)] ?? []) {
      const o = t * 9;
      const ax = coords[o] ?? 0;
      const ay = coords[o + 1] ?? 0;
      const bx = coords[o + 3] ?? 0;
      const by = coords[o + 4] ?? 0;
      const cx = coords[o + 6] ?? 0;
      const cy = coords[o + 7] ?? 0;
      const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
      if (Math.abs(area) < 1e-12) continue;
      const u = ((bx - x) * (cy - y) - (cx - x) * (by - y)) / area;
      const v = ((cx - x) * (ay - y) - (ax - x) * (cy - y)) / area;
      const w = 1 - u - v;
      if (u < 0 || v < 0 || w < 0) continue;
      const z = u * (coords[o + 2] ?? 0) + v * (coords[o + 5] ?? 0) + w * (coords[o + 8] ?? 0);
      list.push({ z, up: area > 0, tri: t });
    }
    return list.sort((p, q) => q.z - p.z);
  }

  function skin(x: number, y: number) {
    let found: { z: number; tri: number } | null = null;
    for (const hit of hits(x, y)) {
      if (hit.z < center.z) break;
      if (hit.up) found = hit;
    }
    return found;
  }

  function anchor(x: number, y: number) {
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(new Float32Array(coords), 3));
    const material = new MeshBasicMaterial({ side: DoubleSide });
    const target = new Mesh(geometry, material);
    target.updateMatrixWorld(true);
    geometry.computeBoundingBox();
    const origin = new Vector3(x, y, (geometry.boundingBox?.max.z ?? center.z) + metrics.height);
    const raycaster = new Raycaster(origin, new Vector3(center.x, y, center.z).sub(origin).normalize());
    let point: Vector3 | null = null;
    for (const hit of raycaster.intersectObject(target, false)) {
      if (hit.point.z < center.z) break;
      if (hit.face && hit.face.normal.z > 0) point = hit.point.clone();
    }
    geometry.dispose();
    material.dispose();
    return point;
  }

  function centroid(t: number) {
    const o = t * 9;
    return new Vector3(
      ((coords[o] ?? 0) + (coords[o + 3] ?? 0) + (coords[o + 6] ?? 0)) / 3,
      ((coords[o + 1] ?? 0) + (coords[o + 4] ?? 0) + (coords[o + 7] ?? 0)) / 3,
      ((coords[o + 2] ?? 0) + (coords[o + 5] ?? 0) + (coords[o + 8] ?? 0)) / 3
    );
  }

  return {
    center,
    triangles,
    depth: (x: number, y: number) => skin(x, y)?.z ?? null,
    triangleAt(x: number, y: number) {
      const hit = skin(x, y);
      return hit ? (triangles[hit.tri] ?? null) : null;
    },
    anchor,
    surfaceTriangles(tolerance: number, area: (p: Vector3) => boolean) {
      const out: FaceTriangle[] = [];
      triangles.forEach((triangle, t) => {
        const p = centroid(t);
        if (!area(p)) return;
        const surface = skin(p.x, p.y);
        if (surface && Math.abs(surface.z - p.z) <= tolerance) out.push(triangle);
      });
      return out;
    }
  };
}

export type FaceProbe = ReturnType<typeof createFaceProbe>;
