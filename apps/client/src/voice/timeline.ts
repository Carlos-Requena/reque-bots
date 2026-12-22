export type Speaker = "you" | "bot";

/** One stretch of the call: something said, or the wait while the bot thought. `line` is its subtitle. */
export interface Beat {
  readonly id: number;
  readonly kind: Speaker | "wait";
  readonly line: number;
  readonly at: number;
  readonly seconds: number;
  readonly peaks: readonly number[];
  readonly spoken: string;
}

export const WAIT_SECONDS = 0.8;
const BREATH = 0.25;

export function endOf(beats: readonly Beat[]) {
  const last = beats.at(-1);
  return last ? last.at + last.seconds : 0;
}

export function append(beats: readonly Beat[], beat: Omit<Beat, "at">): readonly Beat[] {
  const gap = beats.length && beats.at(-1)?.line !== beat.line ? BREATH : 0;
  return [...beats, { ...beat, at: endOf(beats) + gap }];
}

/** The stretch that is heard at `time`, or the last one before it. */
export function beatAt(beats: readonly Beat[], time: number): Beat | undefined {
  return beats.findLast((beat) => beat.kind !== "wait" && beat.at <= time + 0.001);
}

/** How much of the subtitle line has been said at `time`, from 0 to 1. */
export function progressAt(beats: readonly Beat[], line: number, time: number, total: number) {
  let said = 0;
  for (const beat of beats) {
    if (beat.line !== line || beat.kind !== "bot") continue;
    const share = beat.seconds ? Math.min(1, Math.max(0, (time - beat.at) / beat.seconds)) : 1;
    said += share * Math.max(1, beat.spoken.length);
  }
  return total > 0 ? Math.min(1, said / total) : 1;
}

/** Cuts a stretch that was interrupted at `time`. */
export function cutAt(beats: readonly Beat[], time: number): readonly Beat[] {
  return beats.flatMap((beat) => {
    if (beat.at >= time) return [];
    if (beat.at + beat.seconds <= time) return [beat];
    const seconds = time - beat.at;
    return [{ ...beat, seconds, peaks: beat.peaks.slice(0, Math.ceil(beat.peaks.length * (seconds / beat.seconds))) }];
  });
}

/** Keeps the audio of the call in memory, newest first, and forgets the oldest past the limit. */
export function createTape(limitSeconds = 600) {
  const clips = new Map<number, { wav: Uint8Array<ArrayBuffer>; seconds: number }>();
  let kept = 0;
  return {
    keep(id: number, wav: Uint8Array<ArrayBuffer>, seconds: number) {
      clips.set(id, { wav, seconds });
      kept += seconds;
      for (const [oldest, clip] of clips) {
        if (kept <= limitSeconds || oldest === id) break;
        clips.delete(oldest);
        kept -= clip.seconds;
      }
    },
    get: (id: number) => clips.get(id)?.wav,
    erase() {
      clips.clear();
      kept = 0;
    }
  };
}
