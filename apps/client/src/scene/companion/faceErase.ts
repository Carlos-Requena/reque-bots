import { CanvasTexture, type Material, type Mesh, type Texture } from "three";
import type { BakedMesh, FaceTriangle } from "./faceSurface.js";

interface MappedMaterial extends Material {
  map: Texture | null;
}

function hasMap(material: Material): material is MappedMaterial {
  return "map" in material && (material.map === null || (material.map as Texture | undefined)?.isTexture === true);
}

function imageSize(image: unknown) {
  if (image && typeof image === "object" && "width" in image && "height" in image) {
    const { width, height } = image as { width: unknown; height: unknown };
    if (typeof width === "number" && typeof height === "number" && width > 0 && height > 0) return { width, height };
  }
  return null;
}

/** Most common colour among `samples` (ignoring pixels darker than `minLuma`) after 5-bit quantisation, averaged inside its bucket. */
export function dominantColor(data: ArrayLike<number>, samples: readonly number[], minLuma = 0) {
  const buckets = new Map<number, [number, number, number, number]>();
  for (const offset of samples) {
    const r = data[offset] ?? 0;
    const g = data[offset + 1] ?? 0;
    const b = data[offset + 2] ?? 0;
    if (0.299 * r + 0.587 * g + 0.114 * b < minLuma) continue;
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    const bucket = buckets.get(key) ?? [0, 0, 0, 0];
    bucket[0] += r;
    bucket[1] += g;
    bucket[2] += b;
    bucket[3]++;
    buckets.set(key, bucket);
  }
  if (buckets.size === 0 && minLuma > 0) return dominantColor(data, samples, 0);
  let best: [number, number, number, number] = [0, 0, 0, 0];
  for (const bucket of buckets.values()) if (bucket[3] > best[3]) best = bucket;
  const n = Math.max(1, best[3]);
  return [Math.round(best[0] / n), Math.round(best[1] / n), Math.round(best[2] / n)] as const;
}

/**
 * Paints the skin colour over face triangles in a copy of each base-colour texture, so features
 * baked by the modelling tool never show behind the animated face sheet.
 */
export function eraseBakedFace(
  triangles: readonly FaceTriangle[],
  skinSamples: readonly FaceTriangle[],
  baked: readonly BakedMesh[]
) {
  const replaced: Texture[] = [];
  const uvs = new Map<Mesh, ArrayLike<number>>();
  for (const item of baked) if (item.uv) uvs.set(item.mesh, item.uv);
  const byMaterial = new Map<MappedMaterial, FaceTriangle[]>();
  for (const triangle of triangles) {
    const material: Material | Material[] = triangle.mesh.material;
    const first = Array.isArray(material) ? material[0] : material;
    if (!first || !hasMap(first) || !first.map || !uvs.has(triangle.mesh)) continue;
    const list = byMaterial.get(first) ?? [];
    list.push(triangle);
    byMaterial.set(first, list);
  }
  for (const [material, list] of byMaterial) {
    const original = material.map;
    const size = imageSize(original?.image);
    if (!original || !size || typeof document === "undefined") continue;
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) continue;
    context.drawImage(original.image as CanvasImageSource, 0, 0);
    const uvOf = (mesh: Mesh, vertex: number) => {
      const uv = uvs.get(mesh) ?? [];
      const u = uv[vertex * 2] ?? 0;
      const v = uv[vertex * 2 + 1] ?? 0;
      return original.flipY ? ([u, 1 - v] as const) : ([u, v] as const);
    };
    const texel = ([u, v]: readonly [number, number]) =>
      [
        Math.min(size.width - 1, Math.max(0, Math.floor(u * size.width))),
        Math.min(size.height - 1, Math.max(0, Math.floor(v * size.height)))
      ] as const;
    const points: (readonly [number, number])[] = [];
    const reference = skinSamples.filter(
      (t) => t.mesh.material === material || (Array.isArray(t.mesh.material) && t.mesh.material[0] === material)
    );
    for (const t of reference.length > 8 ? reference : list) {
      const a = uvOf(t.mesh, t.a);
      const b = uvOf(t.mesh, t.b);
      const c = uvOf(t.mesh, t.c);
      points.push(texel([(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3]), texel(a), texel(b), texel(c));
    }
    if (points.length === 0) continue;
    const left = Math.min(...points.map((p) => p[0]));
    const top = Math.min(...points.map((p) => p[1]));
    const across = Math.max(...points.map((p) => p[0])) - left + 1;
    const down = Math.max(...points.map((p) => p[1])) - top + 1;
    const pixels = context.getImageData(left, top, across, down).data;
    const samples = points.map(([x, y]) => ((y - top) * across + (x - left)) * 4);
    const [r, g, b] = dominantColor(pixels, samples, 90);
    const skin = `rgb(${r},${g},${b})`;
    context.fillStyle = skin;
    context.strokeStyle = skin;
    context.lineWidth = 2;
    context.lineJoin = "round";
    for (const t of list) {
      const points = [uvOf(t.mesh, t.a), uvOf(t.mesh, t.b), uvOf(t.mesh, t.c)];
      context.beginPath();
      points.forEach(([u, v], i) => {
        if (i === 0) context.moveTo(u * size.width, v * size.height);
        else context.lineTo(u * size.width, v * size.height);
      });
      context.closePath();
      context.fill();
      context.stroke();
    }
    const texture = new CanvasTexture(canvas);
    texture.flipY = original.flipY;
    texture.colorSpace = original.colorSpace;
    texture.wrapS = original.wrapS;
    texture.wrapT = original.wrapT;
    texture.magFilter = original.magFilter;
    texture.minFilter = original.minFilter;
    texture.anisotropy = original.anisotropy;
    texture.channel = original.channel;
    material.map = texture;
    material.needsUpdate = true;
    original.dispose();
    const image: unknown = original.image;
    if (typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap) image.close();
    replaced.push(texture);
  }
  return {
    count: replaced.length,
    dispose() {
      for (const texture of replaced) texture.dispose();
    }
  };
}
