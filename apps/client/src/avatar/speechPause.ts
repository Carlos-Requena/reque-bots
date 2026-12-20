import { useEffect, useState } from "react";

/**
 * Defaults: `enabled` true (turn off when cross-origin audio cannot be analysed), `silenceThreshold` 0.015 RMS,
 * `resumeThreshold` 0.025 RMS, `silenceDurationMs` 310 and `resumeDurationMs` 40.
 */
export interface SpeechPauseOptions {
  enabled?: boolean | undefined;
  silenceThreshold?: number | undefined;
  resumeThreshold?: number | undefined;
  silenceDurationMs?: number | undefined;
  resumeDurationMs?: number | undefined;
}

/** Hysteresis detector for pauses in synthesised speech, fed one RMS sample per frame. */
export function createSpeechPauseDetector({
  enabled = true, silenceThreshold = 0.015, resumeThreshold = 0.025,
  silenceDurationMs = 310, resumeDurationMs = 40
}: SpeechPauseOptions = {}) {
  let paused = false;
  let since: number | null = null;
  return {
    sample(rms: number, nowMs: number): boolean {
      if (!enabled) return false;
      const crossing = paused ? rms >= resumeThreshold : rms < silenceThreshold;
      if (!crossing) since = null;
      else {
        since ??= nowMs;
        if (nowMs - since >= (paused ? resumeDurationMs : silenceDurationMs)) {
          paused = !paused;
          since = null;
        }
      }
      return paused;
    },
    reset() {
      paused = false;
      since = null;
    }
  };
}

/** Root-mean-square level of the analyser's current time-domain frame, or `0` when it cannot be read. */
export function analyserRms(analyser: AnalyserNode, scratch: Float32Array<ArrayBuffer>): number {
  if (!scratch.length) return 0;
  try {
    analyser.getFloatTimeDomainData(scratch);
  } catch {
    return 0;
  }
  let sum = 0;
  for (const value of scratch) sum += value * value;
  return Math.sqrt(sum / scratch.length);
}

/** Whether the speech playing through `analyser` is in a pause, sampled every animation frame while `active`. */
export function useSpeechPause(
  analyser: AnalyserNode | null, active: boolean, options: SpeechPauseOptions = {}
): boolean {
  const [paused, setPaused] = useState(false);
  const {
    enabled = true, silenceThreshold, resumeThreshold, silenceDurationMs, resumeDurationMs
  } = options;
  const running = active && enabled && analyser !== null;
  useEffect(() => {
    if (!running || !analyser) return;
    const detector = createSpeechPauseDetector({
      silenceThreshold, resumeThreshold, silenceDurationMs, resumeDurationMs
    });
    const scratch = new Float32Array(analyser.fftSize);
    let frame = 0;
    const tick = (now: number) => {
      setPaused(detector.sample(analyserRms(analyser, scratch), now));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      setPaused(false);
    };
  }, [running, analyser, silenceThreshold, resumeThreshold, silenceDurationMs, resumeDurationMs]);
  return running && paused;
}
