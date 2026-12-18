import { isProcedural, type Model } from "../preferences.js";
import { createCharacter } from "./character.js";
import { COMPANIONS, isCompanion, loadCompanion, type Companion } from "./companion/companion.js";
import type { FaceTuning } from "./companion/faceStyles.js";
import {
  Color,
  DirectionalLight,
  Group,
  HemisphereLight,
  MathUtils,
  MeshBasicMaterial,
  OrthographicCamera,
  PCFShadowMap,
  PlaneGeometry,
  Scene,
  NeutralToneMapping,
  ShaderMaterial,
  WebGLRenderer
} from "three";
import type { RalseiAppearanceConfig, BotVisualMood } from "@requena-bots/shared";
import { disposeTree, loadModel, studioLight, sway } from "./glbModel.js";
import { createBot } from "./model.js";
import { motion } from "./motion.js";
import { ball, group, mesh } from "./shapes.js";

export type StageStatus = "ready" | "loading" | "offline" | "invalid";

export interface Speech {
  id: number;
  text: string;
}

export interface SceneState {
  model: Model;
  source: string | null;
  appearance: RalseiAppearanceConfig;
  mood: BotVisualMood;
  reset: number;
  paused: boolean;
  speech?: Speech | null;
  face?: FaceTuning | undefined;
  voice?: AnalyserNode | null;
}

function atmosphere(scene: Scene) {
  const tint = new Color();
  const intensity = { value: 1 };
  const aura = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { tint: { value: tint }, intensity },
    vertexShader: `varying vec2 p;
      void main(){p=uv*2.-1.;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader: `varying vec2 p;
      uniform vec3 tint;
      uniform float intensity;
      void main(){
        float r=length(p);
        float ring=abs(r-.662);
        float glow=.46*exp(-ring*18.)+.38*exp(-r*r*5.);
        float aa=max(fwidth(r),.004);
        float edge=.71*exp(-ring*1.35/aa)+.23*exp(-abs(r-.795)*1.5/aa);
        float shade=.86*exp(-pow(length(p*vec2(4.,6.)),2.));
        gl_FragColor=vec4(mix(tint,vec3(0.),shade),max(shade,(edge+glow*intensity)));
        #include <colorspace_fragment>
      }`
  });
  const floor = mesh(scene, new PlaneGeometry(4.29, 4.29), aura);
  floor.rotation.x = -Math.PI / 2;
  const thought = group(scene, 1.206, 3.83, 0.65);
  const dots = new MeshBasicMaterial();
  for (let i = 0; i < 3; i++) ball(thought, dots, i * 0.175, 0.138 * Math.sin(i), 0, 0.049 + i * 0.011);
  return (time: number, mood: BotVisualMood, config: RalseiAppearanceConfig) => {
    tint.set(
      mood === "waiting_approval" ? "#ffb13e" : mood === "error" ? "#ff675e" : config.accentGlowColor
    );
    const pulse = Math.sin(time * (mood === "working" ? 9 : mood === "idle" ? 2 : 5));
    intensity.value = (mood === "idle" ? 0.55 : 1) + 0.26 * pulse;
    floor.scale.setScalar(1 + 0.016 * pulse + (mood === "happy" ? 0.1 : 0));
    thought.visible = mood === "thinking";
    thought.position.y = (config.wearingHat ? 4.12 : 3.64) + 0.094 * Math.cos(time * 2);
    thought.rotation.z = time * 0.71;
    dots.color.copy(tint);
  };
}

export function mountStage(
  canvas: HTMLCanvasElement,
  initial: SceneState,
  onStatus: (status: StageStatus) => void
) {
  const context = canvas.getContext("webgl2", { alpha: true, antialias: true });
  if (!context) return null;
  const renderer = new WebGLRenderer({ canvas, context, alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.toneMapping = NeutralToneMapping;
  renderer.toneMappingExposure = initial.source ? 0.84 : 1;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  const scene = new Scene();
  const camera = new OrthographicCamera(-3, 3, 3, -3, 0.1, 60);
  const rig = new Group();
  const companion = !initial.source && isCompanion(initial.model) ? COMPANIONS[initial.model] : null;
  const bot =
    initial.source || companion
      ? null
      : initial.model === "ralsei-classic"
        ? createBot()
        : isProcedural(initial.model)
          ? createCharacter(initial.model)
          : null;
  const controller = new AbortController();
  const figure = new Group();
  const stageScale = 3.95 / 1.68;
  const light = initial.source ? studioLight(renderer) : null;
  let loaded: Awaited<ReturnType<typeof loadModel>> | undefined;
  let live: Companion | undefined;
  scene.add(rig);
  if (bot) rig.add(bot.body);
  else if (light) {
    scene.environment = light.texture;
    scene.environmentIntensity = 0.36;
    rig.add(figure);
  } else rig.add(figure);
  const key = new DirectionalLight(0xfff0e2, 2.4);
  key.position.set(4, 7, 5);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.radius = 4;
  key.shadow.normalBias = 0.022;
  key.shadow.bias = -0.00045;
  Object.assign(key.shadow.camera, { left: -3, right: 3, bottom: -2, top: 5, near: 0.1, far: 16 });
  key.shadow.camera.updateProjectionMatrix();
  const rim = new DirectionalLight(0x9deaff, initial.source ? 2.45 : 3.5);
  rim.position.set(-4, 4, -3);
  scene.add(key, rim, new HemisphereLight(0xf3f4ff, 0xffd5ec, 1.47));
  if (bot && "pose" in bot) {
    const fill = new DirectionalLight(0xfff4ef, 1.31);
    fill.position.set(-2, 1.8, 6);
    scene.add(fill);
    rim.intensity = 2.67;
  }
  const animate = bot && motion(bot, initial.appearance.wearingHat);
  const glow = atmosphere(scene);
  let state = initial;
  bot?.paint(state.appearance);
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  let aspect = 1;
  let dirty = true;
  let yaw = -0.111;
  let pitch = 0.183;
  let lookX = 0;
  let lookY = 0;
  let drag: { id: number; x: number; y: number } | null = null;
  function fit() {
    const { clientWidth: w, clientHeight: h } = canvas;
    if (!w || !h) return;
    dirty = true;
    aspect = w / h;
    renderer.setSize(w, h, false);
  }
  fit();
  const resize = new ResizeObserver(fit);
  resize.observe(canvas);
  function reset() {
    dirty = true;
    yaw = -0.111;
    pitch = 0.183;
    lookX = lookY = 0;
  }
  function down(e: PointerEvent) {
    if (!e.isPrimary || e.button !== 0) return;
    canvas.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
    lookX = lookY = 0;
  }
  function move(e: PointerEvent) {
    if (drag && drag.id === e.pointerId) {
      dirty = true;
      yaw += ((e.clientX - drag.x) * Math.PI * 2) / canvas.clientWidth;
      pitch = MathUtils.clamp(pitch + (e.clientY - drag.y) * 0.005, 0.07, 0.63);
      drag.x = e.clientX;
      drag.y = e.clientY;
    } else if (!drag && !reduced.matches) {
      const rect = canvas.getBoundingClientRect();
      lookX = (2 * (e.clientX - rect.left)) / rect.width - 1;
      lookY = 1 - (2 * (e.clientY - rect.top)) / rect.height;
    }
  }
  function release() {
    drag = null;
  }
  function leave() {
    if (!companion) lookX = lookY = 0;
  }
  function follow(e: PointerEvent) {
    if (drag || reduced.matches || e.target === canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    lookX = MathUtils.clamp((2 * (e.clientX - rect.left)) / rect.width - 1, -1, 1);
    lookY = MathUtils.clamp(1 - (2 * (e.clientY - rect.top)) / rect.height, -1, 1);
  }
  function keyboard(e: KeyboardEvent) {
    if (e.key === "ArrowLeft") yaw -= 0.32;
    else if (e.key === "ArrowRight") yaw += 0.32;
    else if (e.key === "Home") reset();
    else return;
    dirty = true;
    e.preventDefault();
  }
  canvas.addEventListener("pointerdown", down);
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("lostpointercapture", release);
  canvas.addEventListener("pointerleave", leave);
  canvas.addEventListener("dblclick", reset);
  canvas.addEventListener("keydown", keyboard);
  if (companion) window.addEventListener("pointermove", follow);
  let time = 0;
  let last = performance.now();
  let elevation = pitch;
  const target = new Color();
  rig.rotation.y = yaw;
  rim.color.set(initial.appearance.accentGlowColor);
  function render(now: number) {
    if (reduced.matches && !dirty) return;
    dirty = false;
    const dt = MathUtils.clamp((now - last) / 1000, 0, 0.04);
    last = now;
    const { mood, appearance } = state;
    if (reduced.matches) lookX = lookY = 0;
    else time += dt;
    const t = reduced.matches ? 0 : time;
    const hat = animate?.(t, dt, mood, appearance.wearingHat, lookX, lookY, reduced.matches) ?? 0;
    if (loaded) sway(figure, t, dt, mood, reduced.matches);
    live?.update(reduced.matches ? 0 : dt, { mood, lookX, lookY, reduced: reduced.matches });
    glow(t, mood, appearance);
    rim.color.lerp(target.set(appearance.accentGlowColor), reduced.matches ? 1 : dt * 8);
    rig.rotation.y = reduced.matches ? yaw : MathUtils.damp(rig.rotation.y, yaw, 15, dt);
    elevation = reduced.matches ? pitch : MathUtils.damp(elevation, pitch, 15, dt);
    const cy = 1.952 + hat * 0.445;
    const height = Math.max(
      4.96 + hat * 0.898,
      Math.max(4.4, (loaded?.width ?? live?.width ?? 0) * stageScale * 1.2) / aspect
    );
    camera.position.set(0, cy + 12 * Math.sin(elevation), 12 * Math.cos(elevation));
    camera.lookAt(0, cy, 0);
    camera.top = height / 2;
    camera.bottom = -camera.top;
    camera.right = camera.top * aspect;
    camera.left = -camera.right;
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
  }
  function invalidate() {
    dirty = true;
  }
  function syncLoop() {
    if (state.paused) {
      renderer.setAnimationLoop(null);
      return;
    }
    last = performance.now();
    invalidate();
    render(last);
    renderer.setAnimationLoop(render);
  }
  reduced.addEventListener("change", invalidate);
  if (initial.source) {
    void loadModel(initial.source, controller.signal)
      .then((model) => {
        if (controller.signal.aborted) {
          model.dispose();
          return;
        }
        loaded = model;
        const frame = group(figure);
        frame.scale.setScalar(stageScale);
        frame.add(model.body);
        invalidate();
        onStatus("ready");
      })
      .catch(() => {
        if (!controller.signal.aborted) onStatus("invalid");
      });
  } else if (companion) {
    void loadCompanion({
      spec: companion,
      signal: controller.signal,
      ...(state.face ? { tuning: state.face } : {})
    })
      .then((model) => {
        if (controller.signal.aborted) {
          model.dispose();
          return;
        }
        live = model;
        const frame = group(figure);
        frame.scale.setScalar(stageScale);
        frame.add(model.body);
        if (state.face) model.face.setTuning(state.face);
        if (state.voice) model.listen(state.voice);
        invalidate();
        onStatus("ready");
      })
      .catch(() => {
        if (!controller.signal.aborted) onStatus("invalid");
      });
  } else onStatus("ready");
  syncLoop();
  return {
    update(next: SceneState) {
      dirty = true;
      const pauseChanged = state.paused !== next.paused;
      if (state.reset !== next.reset) reset();
      if (state.appearance !== next.appearance) bot?.paint(next.appearance);
      if (next.speech && next.speech.id !== state.speech?.id && !reduced.matches) {
        live?.hush();
        live?.say(next.speech.text);
      }
      if (next.face && next.face !== state.face) live?.face.setTuning(next.face);
      if (next.voice !== state.voice) live?.listen(next.voice ?? null);
      state = next;
      if (pauseChanged) syncLoop();
    },
    dispose() {
      renderer.setAnimationLoop(null);
      resize.disconnect();
      reduced.removeEventListener("change", invalidate);
      controller.abort();
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("lostpointercapture", release);
      canvas.removeEventListener("pointerleave", leave);
      canvas.removeEventListener("dblclick", reset);
      canvas.removeEventListener("keydown", keyboard);
      window.removeEventListener("pointermove", follow);
      live?.body.removeFromParent();
      live?.dispose();
      loaded?.body.removeFromParent();
      loaded?.dispose();
      light?.dispose();
      disposeTree(scene);
      key.shadow.dispose();
      renderer.dispose();
    }
  };
}
