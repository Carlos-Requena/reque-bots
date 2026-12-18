import {
  BackSide,
  Color,
  type ColorRepresentation,
  type InstancedMesh,
  Material,
  type Mesh as MeshType,
  Mesh,
  MeshToonMaterial,
  type MeshStandardMaterial,
  type Object3D,
  type ShaderMaterial,
  SkinnedMesh,
  Vector3
} from "three";

export interface AnimeToonOptions {
  lightDirection?: readonly [number, number, number];
  cameraLight?: boolean;
  threshold?: number;
  softness?: number;
  shadow?: number;
  rim?: number;
  normalDetail?: number;
  outline?: number;
  ink?: ColorRepresentation;
}

const defaults: Required<AnimeToonOptions> = {
  lightDirection: [-0.58, 0.44, 0.92],
  cameraLight: false,
  threshold: 0.11,
  softness: 0.032,
  shadow: 0.58,
  rim: 0.36,
  normalDetail: 0.1,
  outline: 2.2,
  ink: "#542f40"
};

const celGLSL = `
uniform vec3 atLight;
uniform float atCamera, atCut, atSoft, atShadow, atRim, atDetail;
float atBand(float x, float cut, float width) {
  float aa = max(width, min(0.09, 0.6 * fwidth(x)) + 0.0001);
  return smoothstep(cut - aa, cut + aa, x);
}
vec3 atShade(vec3 base, vec3 geom, vec3 detail, vec3 V) {
  vec3 N = normalize(mix(geom, detail, atDetail));
  vec3 L = normalize(mix(mat3(viewMatrix) * atLight, atLight, atCamera));
  float nl = dot(N, L);
  float light = atBand(nl, atCut, atSoft);
  float bounce = atBand(nl, -0.52, 0.065);
  float luma = dot(base, vec3(0.2126, 0.7152, 0.0722));
  base = max(vec3(0.), mix(vec3(luma), base, 1.075));
  vec3 shade = vec3(1.) - atShadow * vec3(0.71, 1.0, 0.77);
  shade *= mix(1.0 - 0.39 * atShadow, 1.0, bounce);
  vec3 sun = vec3(1.07, 1.025, 1.00) * (0.935 + 0.095 * max(nl, 0.0));
  vec3 paint = base * mix(shade, sun, light);
  float edge = 1.0 - clamp(dot(geom, V), 0.0, 1.0);
  float glint = atBand(edge, 0.67, 0.055) * smoothstep(0.05, 0.61, nl);
  paint += atRim * glint * (vec3(0.34) + 0.66 * base) * vec3(1., 0.86, 0.76);
  return paint;
}
`;

function makeUniforms(p: Required<AnimeToonOptions>) {
  const dir = new Vector3(...p.lightDirection);
  if (dir.lengthSq() < 1e-8) dir.set(0, 0, 1);
  return {
    atLight: { value: dir.normalize() },
    atCamera: { value: Number(p.cameraLight) },
    atCut: { value: p.threshold },
    atSoft: { value: p.softness },
    atShadow: { value: p.shadow },
    atRim: { value: p.rim },
    atDetail: { value: p.normalDetail }
  };
}

export type CelUniforms = ReturnType<typeof makeUniforms>;
type MToon = ShaderMaterial & { isMToonMaterial: true; isOutline: boolean };
const isMToon = (m: Material): m is MToon => "isMToonMaterial" in m && m.isMToonMaterial === true;
const shade =
  "atShade(diffuseColor.rgb, nonPerturbedNormal, normal, isOrthographic ? vec3(0.,0.,1.) : normalize(vViewPosition))";

function isStandard(m: Material): m is MeshStandardMaterial {
  return "color" in m && m.color instanceof Color && !("isShaderMaterial" in m && m.isShaderMaterial === true);
}

function surface(source: MeshStandardMaterial, uniforms: CelUniforms) {
  const mat = new MeshToonMaterial();
  Material.prototype.copy.call(mat, source);
  mat.name = `${source.name} · Cel`;
  mat.toneMapped = false;
  mat.color.copy(source.color);
  mat.map = source.map;
  mat.alphaMap = source.alphaMap;
  mat.normalMap = source.normalMap;
  mat.normalScale.copy(source.normalScale);
  mat.normalMapType = source.normalMapType;
  mat.emissive.copy(source.emissive);
  mat.emissiveMap = source.emissiveMap;
  mat.emissiveIntensity = source.emissiveIntensity;
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, uniforms);
    const start = s.fragmentShader.indexOf("#include <lights_toon_fragment>");
    const end = s.fragmentShader.indexOf("#include <opaque_fragment>");
    if (start < 0 || end < start) throw new Error("AnimeToon: unsupported ShaderLib.toon.");
    s.fragmentShader =
      celGLSL +
      s.fragmentShader.slice(0, start) +
      `vec3 outgoingLight = ${shade} + totalEmissiveRadiance;\n` +
      s.fragmentShader.slice(end);
  };
  mat.customProgramCacheKey = () => "anime-surface-v1";
  return mat;
}

function patchMToon(m: MToon, uniforms: CelUniforms) {
  const compile = m.onBeforeCompile;
  const key = m.customProgramCacheKey;
  const tone = m.toneMapped;
  const marker = "col += totalEmissiveRadiance;";
  if (!m.fragmentShader.includes(marker) || !m.fragmentShader.includes("nonPerturbedNormal")) return () => {};
  const saved = new Map(Object.keys(uniforms).map((k) => [k, m.uniforms[k]]));
  Object.assign(m.uniforms, uniforms);
  m.toneMapped = false;
  m.onBeforeCompile = function (s, renderer) {
    compile.call(this, s, renderer);
    s.fragmentShader = celGLSL + s.fragmentShader.replace(marker, `col = ${shade};\n  ${marker}`);
  };
  m.customProgramCacheKey = () => key.call(m) + ":anime-mtoon-v1";
  m.needsUpdate = true;
  return () => {
    m.onBeforeCompile = compile;
    m.customProgramCacheKey = key;
    m.toneMapped = tone;
    saved.forEach((v, k) => {
      if (v === undefined) Reflect.deleteProperty(m.uniforms, k);
      else m.uniforms[k] = v;
    });
    m.needsUpdate = true;
  };
}

function outlineMaterial(src: Material, p: Required<AnimeToonOptions>) {
  const ink = new MeshToonMaterial({ side: BackSide, color: p.ink, toneMapped: false });
  ink.name = "Cel · Ink";
  ink.visible = src.visible && !src.transparent && src.depthWrite;
  ink.alphaTest = src.alphaTest;
  if (src.alphaTest > 0 && isStandard(src)) {
    ink.map = src.map;
    ink.alphaMap = src.alphaMap;
    ink.opacity = src.opacity;
  }
  ink.onBeforeCompile = (s) => {
    s.uniforms.atWidth = { value: p.outline / 1000 };
    s.vertexShader =
      "uniform float atWidth;\n" +
      s.vertexShader.replace(
        "#include <project_vertex>",
        `#include <project_vertex>
      vec2 atN = -normalize(transformedNormal).xy;
      atN.x *= projectionMatrix[0][0] / projectionMatrix[1][1];
      gl_Position.xy += 2.0 * atWidth * atN * gl_Position.w;`
      );
    s.fragmentShader = s.fragmentShader.replace(
      "#include <opaque_fragment>",
      `outgoingLight = diffuse;
      #include <opaque_fragment>`
    );
  };
  ink.customProgramCacheKey = () => "anime-ink-v1";
  return ink;
}

function addOutline(mesh: MeshType, material: Material | Material[]) {
  let line: MeshType;
  if (mesh instanceof SkinnedMesh) {
    const child = new SkinnedMesh(mesh.geometry, material);
    child.bindMode = mesh.bindMode;
    child.bind(mesh.skeleton, mesh.bindMatrix);
    line = child;
  } else line = new Mesh(mesh.geometry, material);
  line.name = "Cel · Ink";
  if (mesh.morphTargetInfluences) line.morphTargetInfluences = mesh.morphTargetInfluences;
  if (mesh.morphTargetDictionary) line.morphTargetDictionary = mesh.morphTargetDictionary;
  line.raycast = () => {};
  line.frustumCulled = false;
  line.castShadow = false;
  line.layers.mask = mesh.layers.mask;
  line.renderOrder = mesh.renderOrder + 0.01;
  mesh.add(line);
  return line;
}

/** Cel shading for GLTF standard and VRM MToon materials. Apply after loading; call dispose before reusing the root. */
export function applyAnimeToon(root: Object3D, options: AnimeToonOptions = {}) {
  const p = { ...defaults, ...options };
  const uniforms = makeUniforms(p);
  const surfaces = new Map<Material, Material>();
  const inks = new Map<Material, Material>();
  const undo: (() => void)[] = [];
  const meshes: MeshType[] = [];
  root.traverse((o) => {
    if (o instanceof Mesh && !(o.name === "Cel · Ink")) meshes.push(o);
  });
  function convert(m: Material): Material {
    const known = surfaces.get(m);
    if (known) return known;
    let result = m;
    if (isMToon(m)) {
      if (!m.isOutline) undo.push(patchMToon(m, uniforms));
    } else if (isStandard(m)) result = surface(m, uniforms);
    surfaces.set(m, result);
    return result;
  }
  function inkFor(m: Material) {
    const known = inks.get(m);
    if (known) return known;
    const ink = outlineMaterial(m, p);
    if (surfaces.get(m) === m && !isMToon(m)) ink.visible = false;
    inks.set(m, ink);
    return ink;
  }
  for (const mesh of meshes) {
    if (mesh.userData.toon === false) continue;
    const original: Material | Material[] = mesh.material;
    const list = Array.isArray(original) ? original : [original];
    const next = list.map(convert);
    if (list.some((m, i) => m !== next[i])) {
      const assigned = Array.isArray(original) ? next : (next[0] ?? original);
      mesh.material = assigned;
      undo.push(() => {
        if (mesh.material === assigned) mesh.material = original;
      });
    }
    if (
      p.outline <= 0 ||
      (mesh as Partial<InstancedMesh>).isInstancedMesh === true ||
      list.some((m) => isMToon(m) && m.isOutline)
    )
      continue;
    const ink = list.map(inkFor);
    if (ink.some((m) => m.visible)) {
      const line = addOutline(mesh, Array.isArray(original) ? ink : (ink[0] ?? []));
      undo.push(() => line.removeFromParent());
    }
  }
  return {
    uniforms,
    dispose() {
      while (undo.length) undo.pop()?.();
      surfaces.forEach((m, src) => {
        if (m !== src) m.dispose();
      });
      inks.forEach((m) => m.dispose());
      surfaces.clear();
      inks.clear();
    }
  };
}
