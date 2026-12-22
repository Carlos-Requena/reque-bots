function audioContextConstructor(): typeof AudioContext {
  const { AudioContext: standard, webkitAudioContext: prefixed } = globalThis as {
    readonly AudioContext?: typeof AudioContext;
    readonly webkitAudioContext?: typeof AudioContext;
  };
  const constructor = standard ?? prefixed;
  if (!constructor) throw new Error("Este navegador no puede grabar ni reproducir audio.");
  return constructor;
}

export interface Microphone {
  readonly rate: number;
  readonly level: number;
  stop(): void;
}

/** Opens the microphone with echo cancellation and streams mono frames at the device rate. */
export async function openMicrophone(onFrame: (frame: Float32Array) => void): Promise<Microphone> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }
  });
  let context: AudioContext | undefined;
  const release = () => {
    for (const track of stream.getTracks()) track.stop();
    void context?.close().catch(() => undefined);
  };
  try {
    context = new (audioContextConstructor())();
    const audio = context;
    const source = audio.createMediaStreamSource(stream);
    const processor = audio.createScriptProcessor(2048, 1, 1);
    const mute = audio.createGain();
    mute.gain.value = 0;
    let level = 0;
    processor.onaudioprocess = (event) => {
      const frame = new Float32Array(event.inputBuffer.getChannelData(0));
      let sum = 0;
      for (const sample of frame) sum += sample * sample;
      level = Math.sqrt(sum / frame.length);
      onFrame(frame);
    };
    source.connect(processor);
    processor.connect(mute);
    mute.connect(audio.destination);
    if (audio.state === "suspended") await audio.resume();
    return {
      rate: audio.sampleRate,
      get level() {
        return level;
      },
      stop() {
        processor.onaudioprocess = null;
        source.disconnect();
        processor.disconnect();
        release();
      }
    };
  } catch (error) {
    release();
    throw error;
  }
}

/**
 * `from` skips seconds at the start of the clip. `started` runs when the clip is heard, not when it is
 * queued, and `finished` when it reaches its end, which a stopped clip never does.
 */
export interface PlaybackCue {
  from?: number;
  started?: () => void;
  finished?: () => void;
}

export interface Player {
  readonly analyser: AnalyserNode | null;
  readonly playing: boolean;
  unlock?(): void;
  enqueue(wav: Uint8Array<ArrayBuffer>, cue?: PlaybackCue): Promise<void>;
  stop(): void;
  close(): void;
}

/**
 * Plays WAV clips back to back through an AnalyserNode, so the 3D companion can lip-sync to the
 * real voice. `onIdle` fires when the queue drains.
 * iOS keeps output suspended until a tap, so call `unlock` synchronously when one starts playback.
 */
export function createPlayer(onIdle: () => void = () => {}): Player {
  let context: AudioContext | null = null;
  let analyser: AnalyserNode | null = null;
  let endAt = 0;
  let epoch = 0;
  const sources = new Set<AudioBufferSourceNode>();
  const cues = new Set<ReturnType<typeof setTimeout>>();
  function ensure() {
    if (!context) {
      context = new (audioContextConstructor())();
      analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      analyser.connect(context.destination);
    }
    return { context, analyser: analyser as AnalyserNode };
  }
  return {
    get analyser() {
      return analyser;
    },
    get playing() {
      return sources.size > 0;
    },
    unlock() {
      const { context: audio } = ensure();
      if (audio.state === "running") return;
      void audio.resume().catch(() => undefined);
      try {
        const silence = audio.createBufferSource();
        silence.buffer = audio.createBuffer(1, 1, audio.sampleRate);
        silence.connect(audio.destination);
        silence.start();
      } catch {
        return;
      }
    },
    async enqueue(wav, { from = 0, started, finished } = {}) {
      const mine = epoch;
      const { context: audio, analyser: output } = ensure();
      if (audio.state === "suspended") await audio.resume();
      const buffer = await audio.decodeAudioData(wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength));
      if (mine !== epoch || context !== audio) return;
      const source = audio.createBufferSource();
      source.buffer = buffer;
      source.connect(output);
      const start = Math.max(audio.currentTime + 0.02, endAt);
      const skipped = Math.min(from, buffer.duration);
      endAt = start + buffer.duration - skipped;
      sources.add(source);
      source.onended = () => {
        sources.delete(source);
        finished?.();
        if (sources.size === 0) onIdle();
      };
      source.start(start, skipped);
      if (!started) return;
      const cue = setTimeout(() => {
        cues.delete(cue);
        started();
      }, Math.max(0, (start - audio.currentTime) * 1000));
      cues.add(cue);
    },
    stop() {
      epoch++;
      for (const source of sources) {
        source.onended = null;
        source.stop();
      }
      sources.clear();
      for (const cue of cues) clearTimeout(cue);
      cues.clear();
      endAt = 0;
    },
    close() {
      this.stop();
      void context?.close();
      context = null;
      analyser = null;
    }
  };
}
