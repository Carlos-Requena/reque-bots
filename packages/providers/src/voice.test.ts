import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { DEFAULT_VOICE_CHARACTERS_FILE, type VoiceCharacterConfig } from "@requena-bots/shared";
import { createVoiceEngines, defaultVoiceConfig, readWav, VoiceError, type VoiceEngineConfig } from "./voice.js";
import { assertLoopbackHttpUrl } from "./voice-providers.js";
import { VoiceCharacterRegistry } from "./voice-registry.js";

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
      speech: { ready: true, detail: "Starts on first use" },
      converter: { ready: true, detail: "Passthrough (RVC disabled)" },
      activeCharacter: "azusa"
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

interface Hit {
  readonly path: string;
  readonly query: URLSearchParams;
  readonly body: Buffer;
}

interface Answer {
  readonly status?: number;
  readonly body?: Uint8Array | string;
  readonly location?: string;
}

async function fakeServer(answer: (hit: Hit) => Answer | Promise<Answer>) {
  const hits: Hit[] = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const hit = { path: url.pathname, query: url.searchParams, body: Buffer.concat(chunks) };
      hits.push(hit);
      void Promise.resolve(answer(hit)).then(({ status = 200, body = "{}", location }) => {
        if (location) res.setHeader("location", location);
        res.statusCode = status;
        res.end(body);
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(() => server.close());
  return { hits, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

const servers: (() => void)[] = [];
afterAll(() => servers.forEach((close) => close()));

const baseWav = Buffer.from(fakeWav, "base64");
const rvcWav = wav(40000, 1);

describe("modular characters", () => {
  let folders = 0;
  const disposals: (() => Promise<void>)[] = [];
  afterAll(async () => {
    await Promise.all(disposals.map((dispose) => dispose()));
  });

  function folder() {
    const dir = join(root, `characters-${folders++}`);
    mkdirSync(join(dir, "prompts"), { recursive: true });
    for (const id of ["azusa", "mihari"]) {
      writeFileSync(join(dir, `${id}.pth`), "model");
      writeFileSync(join(dir, `${id}.index`), "index");
    }
    return { dir, file: join(dir, "characters.json") };
  }

  function character(id: "azusa" | "mihari", patch: Partial<VoiceCharacterConfig> = {}): VoiceCharacterConfig {
    const config = DEFAULT_VOICE_CHARACTERS_FILE.characters[id];
    if (!config) throw new Error("missing default");
    const rvc = { ...config.rvc, enabled: true, pth_path: `./${id}.pth`, index_path: `./${id}.index` };
    return { ...config, rvc, ...patch };
  }

  const directTts = (endpoint: string): Partial<VoiceCharacterConfig> => ({
    fallback_direct_tts: { enabled: true, engine: "gpt-sovits", endpoint, ref_audio_path: "./ref.wav", prompt_text: "ねえ", prompt_lang: "ja" }
  });

  function write(file: string, characters: Record<string, unknown>, active_character = "azusa") {
    writeFileSync(file, JSON.stringify({ active_character, characters }));
  }

  function open(file: string, extra: Partial<VoiceEngineConfig> = {}) {
    const engines = createVoiceEngines({
      whisperServer, whisperModel: model, voicevoxDir, startTimeoutMs: 15_000, requestTimeoutMs: 5_000, charactersFile: file, ...extra
    });
    disposals.push(() => engines.dispose());
    return engines;
  }

  const rvcAnswer = ({ path }: Hit) => ({ body: path === "/convert" ? rvcWav : "{}" });

  it("loads the model once and converts each VOICEVOX phrase with the configured parameters", async () => {
    const { dir, file } = folder();
    write(file, { azusa: character("azusa") });
    const rvc = await fakeServer(rvcAnswer);
    const engines = open(file, { rvcUrl: rvc.url + "/" });
    expect((await engines.speak("はい。", "azusa", "neutral")).durationMs).toBe(1000);
    const second = await engines.speak("もう。", "azusa", "shy");
    expect(Buffer.from(second.wav).equals(Buffer.from(rvcWav))).toBe(true);
    expect(rvc.hits.map(({ path }) => path)).toEqual(["/load", "/convert", "/convert"]);
    expect(JSON.parse(rvc.hits[0]?.body.toString() ?? "")).toEqual({
      character_id: "azusa", pth_path: join(dir, "azusa.pth"), index_path: join(dir, "azusa.index")
    });
    expect(rvc.hits[1]?.body.equals(baseWav)).toBe(true);
    expect(Object.fromEntries(rvc.hits[1]?.query ?? [])).toEqual({
      f0_method: "rmvpe", f0_up_key: "2", index_rate: "0.65", protect: "0.33", filter_radius: "3", rms_mix_rate: "0.25"
    });
    expect(engines.status()).toMatchObject({ converter: { ready: true }, activeCharacter: "azusa" });
  }, 20_000);

  it("reloads for another character and never overlaps concurrent work, even after a failure", async () => {
    const { file } = folder();
    write(file, { azusa: character("azusa"), mihari: character("mihari") });
    let running = 0;
    let peak = 0;
    let loaded = "";
    let fail = true;
    const mixed: string[] = [];
    const rvc = await fakeServer(async (hit) => {
      peak = Math.max(peak, ++running);
      await new Promise((resolve) => setTimeout(resolve, 15));
      running--;
      if (hit.path === "/load") {
        if (fail) {
          fail = false;
          return { status: 500 };
        }
        loaded = (JSON.parse(hit.body.toString()) as { character_id: string }).character_id;
      } else mixed.push(`${loaded}:${hit.query.get("f0_up_key")}`);
      return rvcAnswer(hit);
    });
    const engines = open(file, { rvcUrl: rvc.url });
    await expect(engines.switchCharacter("azusa")).rejects.toMatchObject({ kind: "engine" });
    expect(engines.status().converter).toMatchObject({ ready: false });
    expect(await engines.switchCharacter("azusa")).toMatchObject({ activeCharacter: "azusa", converter: { ready: true } });
    await Promise.all([
      engines.speak("一。", "azusa", "neutral"),
      engines.switchCharacter("mihari"),
      engines.speak("二。", "mihari", "neutral"),
      engines.speak("三。", "azusa", "neutral")
    ]);
    expect(peak).toBe(1);
    expect(new Set(mixed)).toEqual(new Set(["azusa:2", "mihari:0"]));
    expect(mixed).toHaveLength(3);
  }, 20_000);

  it("returns the VOICEVOX audio untouched while RVC is off", async () => {
    const { file } = folder();
    const azusa = character("azusa");
    write(file, { azusa: { ...azusa, rvc: { ...azusa.rvc, enabled: false } } });
    const rvc = await fakeServer(rvcAnswer);
    const engines = open(file, { rvcUrl: rvc.url });
    expect((await engines.switchCharacter("azusa")).converter).toEqual({ ready: true, detail: "Passthrough (RVC disabled)" });
    const spoken = await engines.speak("はい。", "azusa", "happy");
    expect(baseWav.equals(spoken.wav)).toBe(true);
    expect(rvc.hits).toEqual([]);
  }, 20_000);

  it("speaks directly through GPT-SoVITS without VOICEVOX or RVC", async () => {
    const { dir, file } = folder();
    const direct = await fakeServer(() => ({ body: rvcWav }));
    const rvc = await fakeServer(rvcAnswer);
    write(file, { azusa: character("azusa", directTts(direct.url)) });
    const engines = open(file, { rvcUrl: rvc.url, voicevoxDir: join(root, "nowhere") });
    expect((await engines.switchCharacter("azusa")).converter.ready).toBe(true);
    expect((await engines.speak("はい。", "azusa", "happy")).durationMs).toBe(1000);
    expect(direct.hits.map(({ path }) => path)).toEqual(["/tts"]);
    expect(JSON.parse(direct.hits[0]?.body.toString() ?? "")).toEqual({
      text: "はい。", text_lang: "ja", ref_audio_path: join(dir, "ref.wav"), prompt_text: "ねえ", prompt_lang: "ja"
    });
    expect(rvc.hits).toEqual([]);
    expect(engines.characters().characters[0]).toMatchObject({ fallbackDirectTtsEnabled: true, ready: true });
  });

  it("fails loudly when RVC fails, unless the owner allows the base voice", async () => {
    const { file } = folder();
    write(file, { azusa: character("azusa") });
    const broken = await fakeServer(({ path }) => (path === "/load" ? {} : { status: 500 }));
    const strict = open(file, { rvcUrl: broken.url });
    await expect(strict.speak("はい。", "azusa", "neutral")).rejects.toMatchObject({ kind: "engine", message: "RVC answered 500." });
    const garbled = await fakeServer(() => ({ body: "not a wav" }));
    await expect(open(file, { rvcUrl: garbled.url }).speak("はい。", "azusa", "neutral")).rejects.toMatchObject({ kind: "engine" });
    await expect(open(file).speak("はい。", "azusa", "neutral")).rejects.toMatchObject({ kind: "unavailable" });

    const lenient = open(file, { rvcUrl: broken.url, rvcFallbackToBase: true });
    const spoken = await lenient.speak("はい。", "azusa", "neutral");
    expect(baseWav.equals(spoken.wav)).toBe(true);
    expect(spoken.durationMs).toBe(500);
    expect(lenient.status().converter).toEqual({ ready: false, detail: "Playing the base voice without RVC: RVC answered 500." });
  }, 20_000);

  it("requires the model files before calling the worker", async () => {
    const { dir, file } = folder();
    write(file, { azusa: character("azusa") });
    rmSync(join(dir, "azusa.index"));
    const rvc = await fakeServer(rvcAnswer);
    const engines = open(file, { rvcUrl: rvc.url });
    await expect(engines.switchCharacter("azusa")).rejects.toMatchObject({ kind: "unavailable" });
    expect(engines.characters().characters[0]).toMatchObject({ ready: false, rvcEnabled: true });
    expect(rvc.hits).toEqual([]);
  });

  const readiness = (engines: ReturnType<typeof open>) =>
    Object.fromEntries(engines.characters().characters.map(({ id, ready }) => [id, ready]));

  it.each([false, true])("reports missing model files live and only for their character (fallback: %s)", async (rvcFallbackToBase) => {
    const { dir, file } = folder();
    write(file, { azusa: character("azusa"), mihari: character("mihari") });
    rmSync(join(dir, "azusa.pth"));
    const rvc = await fakeServer(rvcAnswer);
    const engines = open(file, { rvcUrl: rvc.url, rvcFallbackToBase });
    const spoken = engines.speak("はい。", "azusa", "neutral");
    if (rvcFallbackToBase) {
      expect(baseWav.equals((await spoken).wav)).toBe(true);
      expect(engines.status().converter?.detail).toMatch(/^Playing the base voice without RVC: RVC file of azusa not found/);
    } else await expect(spoken).rejects.toMatchObject({ kind: "unavailable" });
    expect(readiness(engines)).toEqual({ azusa: false, mihari: true });
    writeFileSync(join(dir, "azusa.pth"), "model");
    expect(readiness(engines)).toEqual({ azusa: true, mihari: true });
    expect(engines.status().converter).toMatchObject({ ready: true });
  }, 20_000);

  it("keeps a worker failure on its character until a switch succeeds, even to one without RVC", async () => {
    const { file } = folder();
    write(file, {
      azusa: character("azusa"), mihari: character("mihari"), mahiro: DEFAULT_VOICE_CHARACTERS_FILE.characters.mahiro
    });
    const rvc = await fakeServer(({ path }) => (path === "/load" ? {} : { status: 500 }));
    const engines = open(file, { rvcUrl: rvc.url });
    for (const next of ["mahiro", "mihari"]) {
      await expect(engines.speak("はい。", "azusa", "neutral")).rejects.toMatchObject({ kind: "engine" });
      expect(readiness(engines)).toEqual({ azusa: false, mihari: true, mahiro: true });
      await engines.switchCharacter(next);
      expect(readiness(engines)).toEqual({ azusa: true, mihari: true, mahiro: true });
    }
  }, 20_000);

  it("keeps the active character when a phrase in another voice fails", async () => {
    const { file } = folder();
    const direct = await fakeServer(() => ({ status: 500 }));
    write(file, {
      azusa: character("azusa"), mihari: character("mihari"), mahiro: character("mihari", directTts(direct.url))
    });
    const rvc = await fakeServer(({ path }) => (path === "/load" ? {} : { status: 500 }));
    const strict = open(file, { rvcUrl: rvc.url });
    await strict.switchCharacter("mihari");
    for (const voice of ["azusa", "mahiro"]) {
      await expect(strict.speak("はい。", voice, "neutral")).rejects.toMatchObject({ kind: "engine" });
      expect(strict.status().activeCharacter).toBe("mihari");
    }
    const lenient = open(file, { rvcUrl: rvc.url, rvcFallbackToBase: true });
    await lenient.switchCharacter("mihari");
    await lenient.speak("はい。", "azusa", "neutral");
    expect(lenient.status()).toMatchObject({ activeCharacter: "azusa", converter: { ready: false } });
  }, 20_000);

  it("refuses a folder as a model file", async () => {
    const { file } = folder();
    const azusa = character("azusa");
    const rvc = await fakeServer(rvcAnswer);
    for (const patch of [{ pth_path: "." }, { index_path: "./prompts" }]) {
      write(file, { azusa: { ...azusa, rvc: { ...azusa.rvc, ...patch } } });
      const engines = open(file, { rvcUrl: rvc.url });
      expect(readiness(engines)).toEqual({ azusa: false });
      await expect(engines.switchCharacter("azusa")).rejects.toThrow(/not a file/);
    }
    expect(rvc.hits).toEqual([]);
  });

  it("starts a managed worker, and loads the model again after it crashes", async () => {
    const { dir, file } = folder();
    write(file, { azusa: character("azusa") });
    const log = join(dir, "worker.log");
    const command = script(
      join(dir, "fake-rvc"),
      `${port}
let loaded = false;
require("node:http").createServer((req, res) => {
  req.resume().on("end", () => {
    const path = req.url.split("?")[0];
    if (path !== "/health") require("node:fs").appendFileSync(${JSON.stringify(log)}, path + "\\n");
    if (path === "/load") loaded = true;
    if (path === "/convert" && !loaded) res.statusCode = 409;
    res.end(path === "/convert" ? Buffer.from("${fakeWav}", "base64") : "{}");
  });
}).listen(port, "127.0.0.1");`
    );
    const engines = open(file, { rvcCommand: "./fake-rvc", rvcDir: dir });
    expect(engines.status().converter).toEqual({ ready: true, detail: "Starts on first use" });
    await engines.speak("一。", "azusa", "neutral");
    expect(engines.status().converter?.detail).toBe("Running");
    const { execFileSync } = await import("node:child_process");
    execFileSync("pkill", ["-KILL", "-f", command]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await engines.speak("二。", "azusa", "neutral");
    expect(readFileSync(log, "utf8").trim().split("\n")).toEqual(["/load", "/convert", "/load", "/convert"]);
  }, 30_000);

  it("loads the model again when a restarted external server answers 409, but only once per phrase", async () => {
    const { file } = folder();
    write(file, { azusa: character("azusa") });
    let loaded = false;
    let forgetful = false;
    const rvc = await fakeServer((hit) => {
      if (hit.path === "/load") loaded = !forgetful;
      return hit.path === "/convert" && !loaded ? { status: 409 } : rvcAnswer(hit);
    });
    const engines = open(file, { rvcUrl: rvc.url });
    await engines.speak("一。", "azusa", "neutral");
    loaded = false;
    expect(Buffer.from((await engines.speak("二。", "azusa", "neutral")).wav).equals(Buffer.from(rvcWav))).toBe(true);
    expect(rvc.hits.map(({ path }) => path)).toEqual(["/load", "/convert", "/convert", "/load", "/convert"]);
    expect(rvc.hits.at(-1)?.body.equals(baseWav)).toBe(true);
    expect(engines.status().converter).toMatchObject({ ready: true });
    loaded = false;
    forgetful = true;
    await expect(engines.speak("三。", "azusa", "neutral")).rejects.toThrow("RVC answered 409.");
    expect(rvc.hits.slice(5).map(({ path }) => path)).toEqual(["/convert", "/load", "/convert"]);
  }, 20_000);

  it("starts a managed direct speech worker on demand and stops it on dispose", async () => {
    const { dir, file } = folder();
    const log = join(dir, "tts.log");
    const command = script(
      join(dir, "fake-fish"),
      `${port}
require("node:http").createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    if (req.url === "/health") return res.end("{}");
    require("node:fs").appendFileSync(${JSON.stringify(log)}, req.url + " " + body + "\\n");
    res.end(Buffer.from("${fakeWav}", "base64"));
  });
}).listen(port, "127.0.0.1");`
    );
    write(file, {
      azusa: character("azusa", {
        fallback_direct_tts: { enabled: true, engine: "fish-speech-mlx", ref_audio_path: "./ref.wav", prompt_text: "ねえ", prompt_lang: "ja" }
      })
    });
    const engines = open(file, { directTtsCommand: "./fake-fish", directTtsDir: dir, voicevoxDir: join(root, "nowhere") });
    await expect(engines.speak("はい。", "azusa", "neutral")).rejects.toMatchObject({ kind: "unavailable" });
    expect(engines.status().speech.detail).toMatch(/^Reference audio of azusa not found/);
    writeFileSync(join(dir, "ref.wav"), baseWav);
    expect(open(file).status().speech).toMatchObject({ ready: false });
    expect(engines.status().speech).toEqual({ ready: true, detail: "Starts on first use" });
    expect(engines.characters().characters[0]).toMatchObject({ fallbackDirectTtsEnabled: true, ready: true });

    expect(baseWav.equals((await engines.speak("はい。", "azusa", "neutral")).wav)).toBe(true);
    expect(engines.status().speech).toEqual({ ready: true, detail: "Running" });
    const [path, body] = readFileSync(log, "utf8").trim().split(/ (.*)/s);
    expect(path).toBe("/tts");
    expect(JSON.parse(body ?? "")).toEqual({
      text: "はい。", text_lang: "ja", ref_audio_path: join(dir, "ref.wav"), prompt_text: "ねえ", prompt_lang: "ja"
    });
    const { spawnSync } = await import("node:child_process");
    expect(spawnSync("pgrep", ["-f", command]).status).toBe(0);
    await engines.dispose();
    expect(spawnSync("pgrep", ["-f", command]).status).toBe(1);
    await expect(engines.speak("はい。", "azusa", "neutral")).rejects.toMatchObject({ kind: "unavailable" });
  }, 30_000);

  it("refuses engines that are not on this Mac and redirects to other servers", async () => {
    expect(assertLoopbackHttpUrl("http://localhost:9876/api/", "RVC")).toBe("http://localhost:9876/api");
    expect(assertLoopbackHttpUrl("http://[::1]:9876", "RVC")).toBe("http://[::1]:9876");
    for (const url of ["http://192.168.1.4:9876", "https://127.0.0.1", "http://127.0.0.1.evil.test", "http://127.0.0.1@evil.test", "nope"])
      expect(() => assertLoopbackHttpUrl(url, "RVC")).toThrow(VoiceError);
    for (const url of ["http://user:pass@127.0.0.1:9876", "http://user@127.0.0.1", "http://:pass@127.0.0.1", "http://127.0.0.1:9876/?foo=bar", "http://127.0.0.1:9876/#baz"])
      expect(() => assertLoopbackHttpUrl(url, "RVC"), url).toThrow(/must not have a user, password, query or fragment/);
    const { file } = folder();
    write(file, { azusa: character("azusa"), mihari: character("mihari", directTts("http://example.com")) });
    const engines = open(file, { rvcUrl: "http://example.com" });
    expect(engines.status().converter).toMatchObject({ ready: false });
    await expect(engines.speak("はい。", "azusa", "neutral")).rejects.toThrow(/on this Mac/);
    await expect(engines.speak("はい。", "mihari", "neutral")).rejects.toThrow(/on this Mac/);
    expect(engines.characters().characters.map(({ ready }) => ready)).toEqual([false, false]);
    const other = await fakeServer(rvcAnswer);
    const redirecting = await fakeServer(({ path }) => ({ status: 307, location: other.url + path }));
    await expect(open(file, { rvcUrl: redirecting.url }).switchCharacter("azusa")).rejects.toMatchObject({ kind: "unavailable" });
    expect(other.hits).toEqual([]);
  }, 20_000);

  it("rejects paths that leave the characters folder", () => {
    const { dir, file } = folder();
    const outside = join(root, "outside.pth");
    writeFileSync(outside, "model");
    symlinkSync(outside, join(dir, "link.pth"));
    symlinkSync(root, join(dir, "up"));
    symlinkSync(join(root, "missing"), join(dir, "dangling"));
    const azusa = character("azusa");
    for (const pth_path of ["../outside.pth", outside, "./link.pth", "./up/not-yet.pth", "./dangling"]) {
      write(file, { azusa: { ...azusa, rvc: { ...azusa.rvc, pth_path } } });
      expect(() => new VoiceCharacterRegistry(file).load(), pth_path).toThrow(VoiceError);
    }
    write(file, { azusa: { ...azusa, system_prompt_file: "../secret.txt" } });
    expect(() => new VoiceCharacterRegistry(file).loadPrompt("azusa")).toThrow(/must stay inside/);
    write(file, { azusa: { ...azusa, rvc: { ...azusa.rvc, pth_path: join(dir, "..not-up", "a.pth") } } });
    expect(new VoiceCharacterRegistry(file).get("azusa")?.pthPath).toBe(join(dir, "..not-up", "a.pth"));
  });

  it("serves the built-in characters without a file but reports a broken one", async () => {
    const { file } = folder();
    const engines = open(file);
    expect(engines.characters()).toMatchObject({ activeCharacter: "azusa" });
    expect(engines.characters().characters.map(({ id, ready }) => [id, ready])).toEqual(
      ["azusa", "mihari", "mahiro", "mio"].map((id) => [id, true])
    );
    await expect(engines.speak("はい。", "constructor", "neutral")).rejects.toMatchObject({ kind: "unavailable" });
    for (const broken of ["{", JSON.stringify({ active_character: "azusa", characters: {} })]) {
      writeFileSync(file, broken);
      expect(() => engines.characters()).toThrow(VoiceError);
      await expect(engines.speak("はい。", "azusa", "neutral")).rejects.toMatchObject({ kind: "engine" });
      expect(engines.status()).toMatchObject({ transcription: { ready: true }, speech: { ready: false }, converter: { ready: false } });
    }
  });

  it("reports a dangling characters.json link instead of serving the built-in characters", () => {
    const { dir, file } = folder();
    symlinkSync(join(dir, "moved.json"), file);
    const engines = open(file);
    expect(() => engines.characters()).toThrow(/broken link/);
    expect(engines.status()).toMatchObject({ speech: { ready: false }, converter: { ready: false } });
    write(join(dir, "moved.json"), { azusa: character("azusa") });
    expect(engines.characters().characters.map(({ id }) => id)).toEqual(["azusa"]);
  });

  it("applies edits to characters.json and prompts without a restart", () => {
    const { dir, file } = folder();
    write(file, { azusa: character("azusa") });
    const engines = open(file);
    expect(engines.resolvePrompt("azusa")).toEqual({
      displayName: "Azusa Nakano (中野梓)",
      personaPrompt: DEFAULT_VOICE_CHARACTERS_FILE.characters.azusa?.persona
    });
    expect(engines.resolvePrompt("megumin")).toBeUndefined();
    const prompt = join(dir, "prompts", "azusa.txt");
    writeFileSync(prompt, "Primera.\n");
    expect(engines.resolvePrompt("azusa")?.personaPrompt).toBe("Primera.");
    writeFileSync(prompt, "Segunda.\n");
    expect(engines.resolvePrompt("azusa")?.personaPrompt).toBe("Segunda.");
    write(file, { azusa: character("azusa", { display_name: "Azu-nyan" }) });
    utimesSync(file, new Date(), new Date(Date.now() + 5_000));
    expect(engines.resolvePrompt("azusa")?.displayName).toBe("Azu-nyan");
  });

  it("reads its settings from the environment", () => {
    expect(defaultVoiceConfig({ HOME: "/home/x" })).toMatchObject({
      charactersFile: "/home/x/.requena-bots/voice/characters.json", rvcUrl: undefined, rvcFallbackToBase: false
    });
    expect(defaultVoiceConfig({
      REQUENA_VOICE_CHARACTERS_FILE: "/v/c.json", REQUENA_RVC_URL: "http://127.0.0.1:9876",
      REQUENA_RVC_COMMAND: "run", REQUENA_RVC_DIR: "/v/rvc", REQUENA_RVC_FALLBACK_TO_BASE: "1"
    })).toMatchObject({
      charactersFile: "/v/c.json", rvcUrl: "http://127.0.0.1:9876", rvcCommand: "run", rvcDir: "/v/rvc", rvcFallbackToBase: true
    });
  });

  it("finds the installed RVC and direct speech workers unless the environment names others", () => {
    const home = join(root, "home");
    const voice = join(home, ".requena-bots", "voice");
    const workers = (env = {}) => {
      const { rvcCommand, rvcDir, directTtsCommand, directTtsDir } = defaultVoiceConfig({ HOME: home, ...env });
      return [rvcCommand, rvcDir, directTtsCommand, directTtsDir];
    };
    expect(workers()).toEqual([undefined, undefined, undefined, undefined]);
    for (const name of ["rvc", "fish"]) {
      mkdirSync(join(voice, name), { recursive: true });
      script(join(voice, name, "run"), "");
    }
    expect(workers()).toEqual([join(voice, "rvc", "run"), join(voice, "rvc"), join(voice, "fish", "run"), join(voice, "fish")]);
    expect(workers({ REQUENA_RVC_COMMAND: "my-rvc", REQUENA_DIRECT_TTS_COMMAND: "./tts", REQUENA_DIRECT_TTS_DIR: "/v/tts" })).toEqual([
      "my-rvc", undefined, "./tts", "/v/tts"
    ]);
  });

  it.each(["directory", "file without execute permission"])("does not take a %s named run for an installed worker", (kind) => {
    const home = join(root, `home-${kind}`);
    for (const name of ["rvc", "fish"]) {
      const run = join(home, ".requena-bots", "voice", name, "run");
      mkdirSync(kind === "directory" ? run : join(run, ".."), { recursive: true });
      if (kind !== "directory") writeFileSync(run, "#!/bin/sh\n", { mode: 0o644 });
    }
    expect(defaultVoiceConfig({ HOME: home })).toMatchObject({
      rvcCommand: undefined, rvcDir: undefined, directTtsCommand: undefined, directTtsDir: undefined
    });
  });

  it("reports a directory given as a worker command as not ready", () => {
    const { dir, file } = folder();
    const command = join(dir, "run");
    mkdirSync(command);
    writeFileSync(join(dir, "ref.wav"), "clip");
    const { fallback_direct_tts } = directTts("");
    const managed = fallback_direct_tts && { ...fallback_direct_tts, endpoint: undefined };
    writeFileSync(file, JSON.stringify({
      active_character: "azusa",
      characters: { azusa: character("azusa"), mihari: character("mihari", { fallback_direct_tts: managed }) }
    }));
    const status = (rvcCommand: string, directTtsCommand: string) => {
      const engines = createVoiceEngines({
        whisperServer, whisperModel: model, voicevoxDir, startTimeoutMs: 1, requestTimeoutMs: 1,
        charactersFile: file, rvcCommand, directTtsCommand
      });
      disposals.push(() => engines.dispose());
      return engines.characters().characters.map(({ id, ready, detail }) => ({ id, ready, detail }));
    };
    expect(status(whisperServer, whisperServer).map(({ ready }) => ready)).toEqual([true, true]);
    expect(status(command, command)).toEqual([
      { id: "azusa", ready: false, detail: expect.stringContaining(`command not found at ${command}`) },
      { id: "mihari", ready: false, detail: expect.stringContaining(`command not found at ${command}`) }
    ]);
  });
});
