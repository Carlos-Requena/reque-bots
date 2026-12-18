import type { MouthDrive } from "./faceExpression.js";

export interface LipSource {
  update(dt: number): MouthDrive | null;
}

const vowels: Record<string, MouthDrive> = {
  a: { open: 1, round: 0 },
  á: { open: 1, round: 0 },
  e: { open: 0.62, round: 0 },
  é: { open: 0.62, round: 0 },
  i: { open: 0.4, round: 0 },
  í: { open: 0.4, round: 0 },
  y: { open: 0.35, round: 0 },
  o: { open: 0.72, round: 1 },
  ó: { open: 0.72, round: 1 },
  u: { open: 0.48, round: 1 },
  ú: { open: 0.48, round: 1 },
  ü: { open: 0.48, round: 1 },
  w: { open: 0.42, round: 0.9 }
};

/** Mouth shape for one character of streamed text: vowels open, lip consonants close, others stay small. */
export function viseme(char: string): MouthDrive {
  const lower = char.toLowerCase();
  const vowel = vowels[lower];
  if (vowel) return vowel;
  if ("mbp".includes(lower)) return { open: 0, round: 0 };
  if ("fv".includes(lower)) return { open: 0.12, round: 0 };
  if (/\p{L}|\p{N}/u.test(lower)) return { open: 0.3, round: 0.1 };
  return { open: 0, round: 0 };
}

/**
 * Lip sync from streamed text: `push` appends chunks as they arrive and `update` plays them back
 * at a speaking pace, holding pauses on punctuation. Returns null once everything is spoken.
 */
export function createTextLipSync(charsPerSecond = 15) {
  let queue = "";
  let timer = 0;
  let current: MouthDrive | null = null;
  return {
    push(text: string) {
      queue += text;
    },
    clear() {
      queue = "";
      current = null;
      timer = 0;
    },
    get pending() {
      return queue.length;
    },
    update(dt: number) {
      timer -= dt;
      while (timer <= 0) {
        const char = queue.charAt(0);
        if (!char) {
          current = null;
          timer = 0;
          break;
        }
        queue = queue.slice(1);
        current = viseme(char);
        timer += (/[.,;:!?…]/.test(char) ? 4 : char === " " ? 0.6 : 1) / charsPerSecond;
      }
      return current;
    }
  };
}

export interface Analyser {
  fftSize: number;
  getByteTimeDomainData(array: Uint8Array<ArrayBuffer>): void;
  getByteFrequencyData(array: Uint8Array<ArrayBuffer>): void;
}

/**
 * Lip sync from a Web Audio AnalyserNode: loudness opens the mouth, and a low spectral centroid
 * rounds it toward "o". Short gaps close the mouth; after `hold` seconds of silence it returns null
 * so the companion stops talking.
 */
export function createAudioLipSync(analyser: Analyser, gate = 0.02, hold = 0.3) {
  const wave = new Uint8Array(analyser.fftSize);
  const spectrum = new Uint8Array(analyser.fftSize / 2);
  let level = 0;
  let round = 0;
  let quiet = hold;
  return {
    update(dt: number): MouthDrive | null {
      analyser.getByteTimeDomainData(wave);
      let sum = 0;
      for (const sample of wave) sum += ((sample - 128) / 128) ** 2;
      const rms = Math.sqrt(sum / Math.max(1, wave.length));
      analyser.getByteFrequencyData(spectrum);
      let weight = 0;
      let moment = 0;
      spectrum.forEach((value, i) => {
        weight += value;
        moment += value * i;
      });
      const centroid = weight > 0 ? moment / weight / spectrum.length : 0.5;
      const k = 1 - Math.exp(-dt * 30);
      level += (Math.min(1, Math.max(0, (rms - gate) * 6)) - level) * k;
      round += ((centroid < 0.08 ? 1 : 0) - round) * k * 0.5;
      if (level >= 0.04) {
        quiet = 0;
        return { open: level, round };
      }
      quiet += dt;
      return quiet > hold ? null : { open: 0, round: 0 };
    }
  };
}
