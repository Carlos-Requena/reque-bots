export const SPEECH_RATE = 16_000;

/** Linear resampling to 16 kHz mono, the input whisper.cpp expects. */
export function resample(samples: Float32Array, rate: number, target = SPEECH_RATE): Float32Array {
  if (rate === target) return samples;
  const length = Math.max(1, Math.round((samples.length * target) / rate));
  const out = new Float32Array(length);
  const step = rate / target;
  for (let i = 0; i < length; i++) {
    const at = i * step;
    const left = Math.floor(at);
    const right = Math.min(samples.length - 1, left + 1);
    const t = at - left;
    out[i] = (samples[left] ?? 0) * (1 - t) + (samples[right] ?? 0) * t;
  }
  return out;
}

/** 16-bit PCM mono WAV. */
export function encodeWav(samples: Float32Array, rate = SPEECH_RATE): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const text = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) bytes[offset + i] = value.charCodeAt(i);
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, i) => view.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, sample)) * 32767), true));
  return bytes;
}

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function rms(frame: Float32Array): number {
  let sum = 0;
  for (const sample of frame) sum += sample * sample;
  return Math.sqrt(sum / Math.max(1, frame.length));
}

export const PEAK_SECONDS = 0.1;
const LOUD = 0.22;

function peaksOf(samples: Float32Array, rate: number): number[] {
  const size = Math.max(1, Math.round(rate * PEAK_SECONDS));
  return Array.from({ length: Math.ceil(samples.length / size) }, (_, i) =>
    Math.min(1, rms(samples.subarray(i * size, (i + 1) * size)) / LOUD));
}

export interface Waveform {
  readonly seconds: number;
  readonly peaks: readonly number[];
}

export function waveform(samples: Float32Array, rate: number): Waveform {
  return { seconds: samples.length / rate, peaks: peaksOf(samples, rate) };
}

/** Length and volume of a 16-bit PCM WAV, or null for any other bytes. */
export function wavWaveform(wav: Uint8Array): Waveform | null {
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const tag = (offset: number) => String.fromCharCode(...wav.subarray(offset, offset + 4));
  if (wav.byteLength < 44 || tag(0) !== "RIFF" || tag(8) !== "WAVE") return null;
  let rate = 0;
  let channels = 1;
  let bits = 0;
  for (let offset = 12; offset + 8 <= wav.byteLength;) {
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (tag(offset) === "fmt " && body + 16 <= wav.byteLength) {
      channels = view.getUint16(body + 2, true);
      rate = view.getUint32(body + 4, true);
      bits = view.getUint16(body + 14, true);
    } else if (tag(offset) === "data") {
      if (bits !== 16 || !rate || !channels) return null;
      const frames = Math.floor(Math.min(size, wav.byteLength - body) / (2 * channels));
      const samples = new Float32Array(frames);
      for (let i = 0; i < frames; i++) samples[i] = view.getInt16(body + i * 2 * channels, true) / 32768;
      return waveform(samples, rate);
    }
    offset = body + size + (size % 2);
  }
  return null;
}

export interface VadOptions {
  startMs: number;
  endMs: number;
  minSpeechMs: number;
  maxSpeechMs: number;
  ratio: number;
  floor: number;
}

export const DEFAULT_VAD: VadOptions = {
  startMs: 120,
  endMs: 750,
  minSpeechMs: 350,
  maxSpeechMs: 30_000,
  ratio: 3,
  floor: 0.008
};

export type VadEvent = { type: "start" } | { type: "end"; samples: Float32Array } | { type: "discard" };

/**
 * Energy voice-activity detector with an adaptive noise floor. Feed mono frames; it reports when an
 * utterance starts and returns its samples (with a short pre-roll) when it ends after `endMs` of quiet.
 */
export function createVad(rate: number, options: VadOptions = DEFAULT_VAD) {
  let noise = options.floor;
  let speaking = false;
  let loud = 0;
  let quiet = 0;
  let length = 0;
  let total = 0;
  const preroll: Float32Array[] = [];
  let chunks: Float32Array[] = [];
  const ms = (samples: number) => (samples / rate) * 1000;
  function finish(): VadEvent {
    const samples = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
    let offset = 0;
    for (const chunk of chunks) {
      samples.set(chunk, offset);
      offset += chunk.length;
    }
    const voiced = length;
    speaking = false;
    chunks = [];
    length = 0;
    total = 0;
    quiet = 0;
    loud = 0;
    return ms(voiced) >= options.minSpeechMs ? { type: "end", samples } : { type: "discard" };
  }
  return {
    get speaking() {
      return speaking;
    },
    get noise() {
      return noise;
    },
    push(frame: Float32Array): VadEvent | null {
      const level = rms(frame);
      const threshold = Math.max(options.floor, noise * options.ratio);
      const voiced = level > threshold;
      if (!speaking) {
        preroll.push(frame);
        while (preroll.length > 8) preroll.shift();
        if (!voiced) noise = noise * 0.95 + level * 0.05;
        loud = voiced ? loud + frame.length : 0;
        if (ms(loud) >= options.startMs) {
          speaking = true;
          chunks = [...preroll];
          total = chunks.reduce((n, c) => n + c.length, 0);
          preroll.length = 0;
          length = loud;
          quiet = 0;
          return { type: "start" };
        }
        return null;
      }
      chunks.push(frame);
      total += frame.length;
      if (voiced) {
        length += frame.length;
        quiet = 0;
      } else quiet += frame.length;
      if (ms(quiet) >= options.endMs || ms(total) >= options.maxSpeechMs) return finish();
      return null;
    },
    flush(): VadEvent | null {
      return speaking ? finish() : null;
    },
    reset() {
      speaking = false;
      chunks = [];
      preroll.length = 0;
      length = quiet = loud = total = 0;
    }
  };
}
