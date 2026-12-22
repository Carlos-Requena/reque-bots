import { useEffect, useRef, type RefObject } from "react";
import type { CallState } from "../voice/call.js";
import { PEAK_SECONDS } from "../voice/audio.js";
import { endOf } from "../voice/timeline.js";
import { clamp } from "./motion.js";

const HEIGHT = 56;
const MIDDLE = 36;
const LEFT = 16;
const GAP = 5;
const ROOM = 14;

export const now = () => performance.now() / 1000;

/** Where the call is heard now, in seconds of what was said. */
export function headAt(state: Pick<CallState, "beats" | "playing" | "replay">, clock = now()) {
  const end = endOf(state.beats);
  if (state.replay) return Math.min(end, state.replay.from + clock - state.replay.since);
  const beat = state.playing && state.beats.find((item) => item.id === state.playing?.beat);
  return beat && state.playing ? Math.min(beat.at + beat.seconds, beat.at + clock - state.playing.since) : end;
}

export interface WaveColors {
  you: string;
  bot: string;
  guest: string;
}

/** The whole call as one wave that always fits: it gets tighter as the call goes on. */
export function Wave({ state, colors, guestLines, onScale }: {
  state: RefObject<CallState>; colors: WaveColors; guestLines: ReadonlySet<number>; onScale: (pixels: number) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const latest = useRef({ colors, guestLines, onScale });
  latest.current = { colors, guestLines, onScale };
  useEffect(() => {
    const node = canvas.current;
    const context = node?.getContext("2d");
    if (!node || !context) return;
    let frame = 0;
    let scale = 0;
    let told = 0;
    const bar = (x: number, height: number, width = 3) => {
      context.beginPath();
      context.roundRect(x, MIDDLE - height / 2, width, height, 1.5);
      context.fill();
    };
    const paint = () => {
      frame = requestAnimationFrame(paint);
      const width = node.clientWidth;
      if (!width) return;
      const ratio = Math.min(3, window.devicePixelRatio || 1);
      if (node.width !== Math.round(width * ratio)) {
        node.width = Math.round(width * ratio);
        node.height = HEIGHT * ratio;
      }
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, HEIGHT);
      const { beats, phase, muted, level, replay } = state.current;
      const { colors: tones, guestLines: guests } = latest.current;
      const end = endOf(beats);
      const goal = (width - 40) / Math.max(end + 1.6, ROOM);
      scale = scale ? scale + (goal - scale) * 0.14 : goal;
      if (Math.abs(scale - told) > 0.02) {
        told = scale;
        latest.current.onScale(scale);
      }
      const head = headAt(state.current);
      const clock = now();
      let index = 0;
      for (let x = 0; x < end * scale; x += GAP) {
        const time = x / scale;
        while (index < beats.length - 1 && time >= (beats[index + 1]?.at ?? Infinity)) index++;
        const beat = beats[index];
        const inside = beat && time < beat.at + beat.seconds;
        const quiet = !beat || beat.kind === "wait" || !inside;
        const peak = beat && inside ? beat.peaks[Math.floor((time - beat.at) / PEAK_SECONDS)] : undefined;
        const loud = quiet ? 0 : peak ?? 0.35 + 0.3 * Math.abs(Math.sin(time * 9.1) * Math.sin(time * 4.3 + 1));
        context.fillStyle = beat?.kind === "bot" ? (guests.has(beat.line) ? tones.guest : tones.bot) : tones.you;
        context.globalAlpha = time <= head ? (quiet ? 0.45 : 1) : 0.32;
        bar(LEFT + x, quiet ? 3 : 4 + loud * 34);
      }
      context.globalAlpha = 1;
      context.fillStyle = tones.you;
      const x = LEFT + head * scale;
      if (!replay && !muted && (phase === "listening" || phase === "hearing"))
        for (let i = 0; i < 4; i++) bar(x + 6 + i * 5, 5 + clamp(Math.sqrt(level / 0.2)) * 22 * (0.6 + 0.4 * Math.abs(Math.sin(clock * 8 + i * 1.3))));
      if (!replay && (phase === "thinking" || phase === "transcribing")) {
        context.fillStyle = tones.bot;
        for (let i = 0; i < 3; i++) {
          context.beginPath();
          context.arc(x + 9 + i * 8, MIDDLE - Math.max(0, Math.sin(clock * 6 - i * 0.7)) * 7, 2.6, 0, 7);
          context.fill();
        }
        context.fillStyle = tones.you;
      }
      context.beginPath();
      context.roundRect(x, 14, 3, 42, 1.5);
      context.fill();
    };
    frame = requestAnimationFrame(paint);
    return () => cancelAnimationFrame(frame);
  }, [state]);
  return <canvas ref={canvas} aria-hidden="true" />;
}
