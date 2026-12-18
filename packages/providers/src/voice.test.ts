import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createVoiceEngines, readWav, VoiceError } from "./voice.js";

function wav(sampleRate: number, seconds: number, channels = 1) {
  const samples = Math.round(sampleRate * seconds);
  const data = samples * channels * 2;
  const bytes = new Uint8Array(44 + data);
  const view = new DataView(bytes.buffer);
  const text = (offset: number, value: string) => [...value].forEach((c, i) => (bytes[offset + i] = c.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + data, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, data, true);
  return bytes;
}

const root = mkdtempSync(join(tmpdir(), "requena-voice-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function script(path: string, body: string) {
  writeFileSync(path, `#!/usr/bin/env node\n${body}`);
  chmodSync(path, 0o755);
  return path;
}

const port = `const port = Number(process.argv[process.argv.indexOf("--port") + 1]);`;
const whisperServer = script(
  join(root, "fake-whisper-server"),
  `${port}
require("node:http").createServer((req, res) => {
  if (req.method === "GET") return res.end("<html>whisper.cpp server</html>");
  let body = "";
  req.on("data", (c) => (body += c.toString("latin1")));
  req.on("end", () => {
    const language = /name="language"\\r\\n\\r\\n([a-z]+)/.exec(body)?.[1];
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ text: " hola  mundo (" + language + ")\\n" }));
  });
}).listen(port, "127.0.0.1");`
);
const voicevoxDir = join(root, "voicevox");
mkdirSync(voicevoxDir);
const fakeWav = Buffer.from(wav(24000, 0.5)).toString("base64");
script(
  join(voicevoxDir, "run"),
  `${port}
require("node:http").createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/version") return res.end('"0.26.2"');
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    if (url.pathname === "/audio_query")
      return res.end(JSON.stringify({ accent_phrases: [], speedScale: 1, text: url.searchParams.get("text"), speaker: url.searchParams.get("speaker") }));
    const query = JSON.parse(body);
    if (url.pathname !== "/synthesis" || query.speedScale === 1 || query.speaker !== url.searchParams.get("speaker")) {
      res.statusCode = 422;
      return res.end("bad");
    }
    res.setHeader("content-type", "audio/wav");
    res.end(Buffer.from("${fakeWav}", "base64"));
  });
}).listen(port, "127.0.0.1");`
);
const model = join(root, "model.bin");
writeFileSync(model, "model");

describe("WAV header", () => {
  it("reads PCM WAV and rejects anything else", () => {
    expect(readWav(wav(16000, 1.5))).toEqual({ sampleRate: 16000, channels: 1, bitsPerSample: 16, durationMs: 1500 });
    expect(() => readWav(new TextEncoder().encode("not a wav file at all, definitely not a wav".repeat(2)))).toThrow(
      VoiceError
    );
    const whole = wav(16000, 1);
    expect(() => readWav(whole.subarray(0, whole.byteLength - 100))).toThrow(/truncated/);
    const odd = wav(16000, 1);
    new DataView(odd.buffer).setUint32(40, 31999, true);
    expect(() => readWav(odd)).toThrow(/whole frames/);
  });
});

describe("local voice engines", () => {
  const engines = createVoiceEngines({
    whisperServer,
    whisperModel: model,
    voicevoxDir,
    startTimeoutMs: 15_000,
    requestTimeoutMs: 5_000
  });
  afterAll(() => engines.dispose());


  it("reports readiness without starting anything", () => {
    expect(engines.status()).toEqual({
      transcription: { ready: true, detail: "Starts on first use" },
      speech: { ready: true, detail: "Starts on first use" }
    });
    const missing = createVoiceEngines({ whisperServer, whisperModel: join(root, "none.bin"), voicevoxDir: root, startTimeoutMs: 1, requestTimeoutMs: 1 });
    const status = missing.status();
    expect(status.transcription.ready || status.speech.ready).toBe(false);
  });

  it("starts whisper on demand and transcribes 16 kHz mono WAV only", async () => {
    await expect(engines.transcribe(wav(44100, 1), "es")).rejects.toMatchObject({ kind: "invalid_audio" });
    expect(await engines.transcribe(wav(16000, 2), "es")).toEqual({ text: "hola mundo (es)", language: "es", durationMs: 2000 });
    expect(engines.status().transcription.detail).toBe("Running");
  }, 20_000);

  it("synthesises with the character style and tuning", async () => {
    const result = await engines.speak("はい。", "azusa", "annoyed");
    expect(result.durationMs).toBe(500);
    expect(readWav(result.wav).sampleRate).toBe(24000);
  }, 20_000);

  it("restarts an engine that was killed by a signal", async () => {
    const restart = createVoiceEngines({ whisperServer, whisperModel: model, voicevoxDir, startTimeoutMs: 15_000, requestTimeoutMs: 5_000 });
    await restart.transcribe(wav(16000, 1), "es");
    const { execFileSync } = await import("node:child_process");
    execFileSync("pkill", ["-KILL", "-f", whisperServer]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(restart.status().transcription.detail).toBe("Starts on first use");
    expect((await restart.transcribe(wav(16000, 1), "en")).text).toBe("hola mundo (en)");
    await restart.dispose();
  }, 30_000);

  it("never leaves an engine running when disposed during start-up", async () => {
    const raceServer = join(root, "race-whisper-server");
    copyFileSync(whisperServer, raceServer);
    chmodSync(raceServer, 0o755);
    const racing = createVoiceEngines({ whisperServer: raceServer, whisperModel: model, voicevoxDir, startTimeoutMs: 15_000, requestTimeoutMs: 5_000 });
    const pending = racing.transcribe(wav(16000, 1), "es");
    await racing.dispose();
    await expect(pending).rejects.toMatchObject({ kind: "unavailable" });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const { spawnSync } = await import("node:child_process");
    expect(spawnSync("pgrep", ["-f", raceServer]).status).toBe(1);
    await expect(racing.transcribe(wav(16000, 1), "es")).rejects.toMatchObject({ kind: "unavailable" });
  }, 30_000);

  it("reports a missing executable as not ready", () => {
    const status = createVoiceEngines({ whisperServer: join(root, "no-such-server"), whisperModel: model, voicevoxDir, startTimeoutMs: 1, requestTimeoutMs: 1 }).status();
    expect(status.transcription).toMatchObject({ ready: false });
    expect(status.transcription.detail).toContain("not found");
  });

  it("fails clearly when an engine is not installed", async () => {
    const missing = createVoiceEngines({ whisperServer, whisperModel: join(root, "none.bin"), voicevoxDir: root, startTimeoutMs: 1, requestTimeoutMs: 1 });
    await expect(missing.transcribe(wav(16000, 1), "auto")).rejects.toMatchObject({ kind: "unavailable" });
    await expect(missing.speak("はい", "mihari", "happy")).rejects.toMatchObject({ kind: "unavailable" });
  });
});
