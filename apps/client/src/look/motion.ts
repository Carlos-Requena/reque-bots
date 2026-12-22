import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

export const STIFFNESS = 330;
export const DAMPING = 25;

export const clamp = (value: number, low = 0, high = 1) => Math.min(high, Math.max(low, value));
export const mix = (from: number, to: number, amount: number) => from + (to - from) * amount;

export function calm() {
  return typeof window === "undefined" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Samples a damped spring into a CSS `linear()` easing and the time it takes to settle. */
export function springCurve(stiffness = STIFFNESS, damping = DAMPING) {
  const step = 1 / 240;
  const track: number[] = [];
  let position = 0;
  let speed = 0;
  let end = 0;
  for (let i = 0; i < 400; i++) {
    speed += (stiffness * (1 - position) - damping * speed) * step;
    position += speed * step;
    track.push(position);
    if (Math.abs(1 - position) > 0.004) end = i;
  }
  const stops = Array.from({ length: 33 }, (_, i) =>
    i === 32 ? 1 : i ? (track[Math.round((end * i) / 32)] ?? 1) : 0
  );
  return {
    easing: "linear(" + stops.map((stop) => stop.toFixed(3)).join(",") + ")",
    duration: Math.round(end * step * 1000)
  };
}

export const SPRING = springCurve();

/** Plays keyframes with the shared spring. Does nothing with reduced motion or without Web Animations. */
export function animate(node: Element | null | undefined, frames: Keyframe[], options: KeyframeAnimationOptions = {}) {
  if (!node || calm() || typeof node.animate !== "function") return undefined;
  try {
    return node.animate(frames, { ...SPRING, ...options });
  } catch {
    return node.animate(frames, { ...options, duration: SPRING.duration, easing: "cubic-bezier(.2,1.2,.3,1)" });
  }
}

export function buzz(ms = 10) {
  if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") navigator.vibrate(ms);
}

/** A value that follows its target like a spring, and can be held by a finger with `set`. */
export class Spring {
  position: number;
  target: number;
  speed = 0;
  private frame = 0;
  private last = 0;

  constructor(
    initial: number,
    private readonly draw: (position: number) => void,
    private readonly rest?: (position: number) => void,
    private readonly stiffness = STIFFNESS,
    private readonly damping = DAMPING
  ) {
    this.position = this.target = initial;
  }

  set(position: number) {
    this.stop();
    this.position = this.target = position;
    this.draw(position);
  }

  go(target: number, speed = this.speed) {
    this.target = target;
    this.speed = speed;
    if (calm()) {
      this.set(target);
      this.rest?.(target);
      return;
    }
    if (this.frame) return;
    this.last = performance.now();
    this.frame = requestAnimationFrame(this.tick);
  }

  stop() {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.speed = 0;
  }

  private readonly tick = (now: number) => {
    const elapsed = clamp((now - this.last) / 1000, 0.001, 0.034);
    this.last = now;
    const steps = Math.ceil(elapsed / 0.004);
    const step = elapsed / steps;
    for (let i = 0; i < steps; i++) {
      this.speed += (this.stiffness * (this.target - this.position) - this.damping * this.speed) * step;
      this.position += this.speed * step;
    }
    if (Math.abs(this.speed) < 0.004 && Math.abs(this.target - this.position) < 0.0008) {
      this.frame = 0;
      this.speed = 0;
      this.position = this.target;
      this.draw(this.position);
      this.rest?.(this.position);
      return;
    }
    this.draw(this.position);
    this.frame = requestAnimationFrame(this.tick);
  };
}

export interface Drag {
  dx: number;
  dy: number;
  speedX: number;
  speedY: number;
}

interface PanOptions {
  axis: "x" | "y";
  can?: (dx: number, dy: number, event: PointerEvent) => boolean;
  start?: () => void;
  move: (drag: Drag) => void;
  end: (drag: Drag) => void;
}

function listen(node: HTMLElement, latest: RefObject<PanOptions>) {
  let grip: { id: number; x: number; y: number; active: boolean; trail: [number, number, number][] } | null = null;
  const read = (event: PointerEvent, from: { x: number; y: number; trail: [number, number, number][] }): Drag => {
    const first = from.trail[0];
    const seconds = first ? (event.timeStamp - first[0]) / 1000 : 0;
    return {
      dx: event.clientX - from.x,
      dy: event.clientY - from.y,
      speedX: first && seconds > 0 ? (event.clientX - first[1]) / seconds : 0,
      speedY: first && seconds > 0 ? (event.clientY - first[2]) / seconds : 0
    };
  };
  const down = (event: PointerEvent) => {
    if (event.button || grip) return;
    grip = { id: event.pointerId, x: event.clientX, y: event.clientY, active: false, trail: [] };
  };
  const move = (event: PointerEvent) => {
    if (!grip || event.pointerId !== grip.id) return;
    const dx = event.clientX - grip.x;
    const dy = event.clientY - grip.y;
    if (!grip.active) {
      if (Math.hypot(dx, dy) < 8) return;
      const horizontal = Math.abs(dx) > Math.abs(dy);
      if (horizontal !== (latest.current.axis === "x") || latest.current.can?.(dx, dy, event) === false) {
        grip = null;
        return;
      }
      grip.active = true;
      grip.x = event.clientX;
      grip.y = event.clientY;
      node.setPointerCapture(grip.id);
      latest.current.start?.();
      return;
    }
    grip.trail.push([event.timeStamp, event.clientX, event.clientY]);
    while (grip.trail.length > 2 && event.timeStamp - (grip.trail[0]?.[0] ?? 0) > 90) grip.trail.shift();
    latest.current.move(read(event, grip));
  };
  const finish = (event: PointerEvent) => {
    if (!grip || event.pointerId !== grip.id) return;
    const held = grip;
    grip = null;
    if (!held.active) return;
    const swallow = (click: Event) => {
      click.stopPropagation();
      click.preventDefault();
    };
    node.addEventListener("click", swallow, { capture: true, once: true });
    window.setTimeout(() => node.removeEventListener("click", swallow, { capture: true }), 60);
    latest.current.end(read(event, held));
  };
  node.addEventListener("pointerdown", down);
  node.addEventListener("pointermove", move);
  node.addEventListener("pointerup", finish);
  node.addEventListener("pointercancel", finish);
  return () => {
    node.removeEventListener("pointerdown", down);
    node.removeEventListener("pointermove", move);
    node.removeEventListener("pointerup", finish);
    node.removeEventListener("pointercancel", finish);
  };
}

/**
 * One-finger drag locked to an axis. A drag swallows the click that would follow it.
 * The element may come and go between renders: the drag moves to the current one.
 */
export function usePan(ref: RefObject<HTMLElement | null>, options: PanOptions) {
  const latest = useRef(options);
  const bound = useRef<{ node: HTMLElement; release: () => void }>(undefined);
  useLayoutEffect(() => {
    latest.current = options;
  });
  useEffect(() => {
    const node = ref.current?.isConnected ? ref.current : undefined;
    if (bound.current?.node === node) return;
    bound.current?.release();
    bound.current = node && { node, release: listen(node, latest) };
  });
  useEffect(() => () => {
    bound.current?.release();
    bound.current = undefined;
  }, []);
}
