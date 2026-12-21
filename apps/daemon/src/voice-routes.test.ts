import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderRegistry, VoiceError, type VoiceEngines } from "@requena-bots/providers";
import {
  MAX_VOICE_AUDIO_BYTES,
  PairingClaimResponseSchema,
  PairingPollResponseSchema,
  PairingStartResponseSchema,
  SpeakResponseSchema,
  SwitchVoiceCharacterResponseSchema,
  VoiceCharactersResponseSchema,
  VoiceStatusSchema
} from "@requena-bots/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDaemonServer, type DaemonServer } from "./index.js";

const TOKEN = "voice-routes-owner-token";
let directory: string;
let daemon: DaemonServer | undefined;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "requena-voice-routes-"));
});

afterEach(async () => {
  await daemon?.close();
  daemon = undefined;
  rmSync(directory, { recursive: true, force: true });
});

function fakeVoice(calls: string[]): VoiceEngines {
  return {
    status: () => ({ transcription: { ready: true, detail: "Running" }, speech: { ready: false, detail: "VOICEVOX engine not found." }, converter: { ready: true, detail: "Running" }, activeCharacter: "azusa" }),
    characters: () => ({
      activeCharacter: "azusa",
      characters: [{ id: "azusa", displayName: "Azusa", rvcEnabled: true, fallbackDirectTtsEnabled: false, ready: true, detail: "Running" }]
    }),
    async switchCharacter(character) {
      calls.push(`switch:${character}`);
      if (character === "mio") throw new VoiceError("unavailable", "No voice character is called mio.");
      return { activeCharacter: character, converter: { ready: true, detail: "Running" } };
    },
    resolvePrompt: () => undefined,
    async transcribe(wav, language) {
      calls.push(`transcribe:${wav.byteLength}:${language}`);
      if (wav[0] !== 0x52) throw new VoiceError("invalid_audio", "Send a WAV file.");
      return { text: "hola", language, durationMs: 1200 };
    },
    async speak(text, voice, emotion) {
      calls.push(`speak:${text}:${voice}:${emotion}`);
      if (voice === "mahiro") throw new VoiceError("unavailable", "VOICEVOX engine not found.");
      return { wav: new Uint8Array([82, 73, 70, 70]), durationMs: 640 };
    },
    dispose: async () => {
      calls.push("dispose");
    }
  };
}

async function start(calls: string[]) {
  daemon = createDaemonServer({
    databasePath: join(directory, "daemon.sqlite"),
    config: { port: 0 },
    bearerToken: TOKEN,
    providers: new ProviderRegistry(),
    voice: fakeVoice(calls)
  });
  const { url } = await daemon.listen();
  return (path: string, body?: unknown, token = TOKEN) =>
    fetch(url + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) })
    });
}

describe("voice routes", () => {
  it("transcribes, speaks and reports status for an authenticated caller", async () => {
    const calls: string[] = [];
    const call = await start(calls);
    expect(VoiceStatusSchema.parse(await (await call("/api/voice/status")).json()).speech.ready).toBe(false);
    const audio = Buffer.from("RIFF fake wav payload").toString("base64");
    const heard = await call("/api/voice/transcribe", { audio, language: "es" });
    expect(await heard.json()).toEqual({ text: "hola", language: "es", durationMs: 1200 });
    const spoken = SpeakResponseSchema.parse(await (await call("/api/voice/speak", { text: "はい", voice: "azusa", emotion: "happy" })).json());
    expect(Buffer.from(spoken.audio, "base64").toString()).toBe("RIFF");
    expect(calls).toEqual(["transcribe:21:es", "speak:はい:azusa:happy"]);
    expect((await call("/api/voice/status", undefined, "wrong")).status).toBe(401);
  });

  it("lists the characters and switches between them for an authenticated caller", async () => {
    const calls: string[] = [];
    const call = await start(calls);
    expect(VoiceStatusSchema.parse(await (await call("/api/voice/status")).json())).toMatchObject({
      converter: { ready: true },
      activeCharacter: "azusa"
    });
    const listed = VoiceCharactersResponseSchema.parse(await (await call("/api/voice/characters")).json());
    expect(listed.characters.map(({ id }) => id)).toEqual(["azusa"]);
    const switched = await call("/api/voice/character", { character: "mihari" });
    expect(SwitchVoiceCharacterResponseSchema.parse(await switched.json()).activeCharacter).toBe("mihari");
    expect((await call("/api/voice/character", { character: "mio" })).status).toBe(502);
    for (const body of [{ character: "../bad" }, {}, { character: "azusa", extra: 1 }])
      expect((await call("/api/voice/character", body)).status).toBe(400);
    expect((await call("/api/voice/characters", undefined, "wrong")).status).toBe(401);
    expect((await call("/api/voice/character", { character: "azusa" }, "wrong")).status).toBe(401);
    expect(calls).toEqual(["switch:mihari", "switch:mio"]);
  });

  it("serves every voice route to a paired phone with its own token", async () => {
    const calls: string[] = [];
    const call = await start(calls);
    const { ticket, id } = PairingStartResponseSchema.parse(await (await call("/api/pairing/start", {})).json());
    const { code, pollToken } = PairingClaimResponseSchema.parse(await (await call("/api/pairing/claim", { ticket, name: "iPhone" }, "")).json());
    expect((await call("/api/pairing/approve", { id, code })).status).toBe(200);
    const paired = PairingPollResponseSchema.parse(await (await call("/api/pairing/poll", { pollToken }, "")).json());
    if (paired.status !== "approved") throw new Error("The pairing was not approved.");
    expect(paired.token).not.toBe(TOKEN);
    expect((await call("/api/pairing", undefined, paired.token)).status).toBe(403);
    const phone = async (path: string, body?: unknown): Promise<unknown> => {
      const response = await call(path, body, paired.token);
      expect(response.status, path).toBe(200);
      return response.json();
    };
    const audio = Buffer.from("RIFF fake wav payload").toString("base64");
    expect(VoiceStatusSchema.parse(await phone("/api/voice/status")).activeCharacter).toBe("azusa");
    expect(VoiceCharactersResponseSchema.parse(await phone("/api/voice/characters")).characters).toHaveLength(1);
    expect(SwitchVoiceCharacterResponseSchema.parse(await phone("/api/voice/character", { character: "azusa" })).activeCharacter).toBe("azusa");
    expect(await phone("/api/voice/transcribe", { audio, language: "es" })).toMatchObject({ text: "hola" });
    expect(SpeakResponseSchema.parse(await phone("/api/voice/speak", { text: "はい", voice: "azusa" })).durationMs).toBe(640);
    expect(calls).toEqual(["switch:azusa", "transcribe:21:es", "speak:はい:azusa:neutral"]);
  });

  it("reports a broken characters.json as an engine error", async () => {
    daemon = createDaemonServer({
      databasePath: join(directory, "broken.sqlite"),
      config: { port: 0 },
      bearerToken: TOKEN,
      providers: new ProviderRegistry(),
      voice: {
        ...fakeVoice([]),
        characters: () => {
          throw new VoiceError("engine", "Could not read characters.json");
        }
      }
    });
    const { url } = await daemon.listen();
    const response = await fetch(url + "/api/voice/characters", { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(response.status).toBe(502);
    expect(await response.text()).toContain("characters.json");
  });

  it("maps engine errors and refuses bad or oversized audio", async () => {
    const calls: string[] = [];
    const call = await start(calls);
    expect((await call("/api/voice/transcribe", { audio: Buffer.from("OGG not wav").toString("base64") })).status).toBe(400);
    expect((await call("/api/voice/speak", { text: "はい", voice: "mahiro" })).status).toBe(502);
    expect((await call("/api/voice/speak", { text: "", voice: "azusa" })).status).toBe(400);
    const big = "A".repeat(Math.ceil((MAX_VOICE_AUDIO_BYTES + 3000) / 3) * 4);
    expect((await call("/api/voice/transcribe", JSON.stringify({ audio: big }))).status).toBeGreaterThanOrEqual(400);
    const allowed = "A".repeat(Math.floor(5.5 * 1024 * 1024));
    expect((await call("/api/voice/transcribe", { audio: allowed })).status).toBe(400);
    expect(calls.some((entry) => entry.startsWith(`transcribe:${(allowed.length / 4) * 3}`))).toBe(true);
  });

  it("admits a bounded amount of voice work per caller before reading the body", async () => {
    const calls: string[] = [];
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    daemon = createDaemonServer({
      databasePath: join(directory, "busy.sqlite"),
      config: { port: 0 },
      bearerToken: TOKEN,
      providers: new ProviderRegistry(),
      voice: {
        ...fakeVoice(calls),
        async transcribe(_wav, language) {
          calls.push("transcribe");
          await gate;
          return { text: "ok", language, durationMs: 1 };
        }
      }
    });
    const { url } = await daemon.listen();
    const post = () =>
      fetch(url + "/api/voice/transcribe", {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ audio: Buffer.from("RIFF fake wav payload").toString("base64") })
      });
    const first = post();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const second = await post();
    expect(second.status).toBe(429);
    release();
    expect((await first).status).toBe(200);
    expect((await post()).status).toBe(200);
    expect(calls.filter((entry) => entry === "transcribe")).toHaveLength(2);
  });

  it("stops the engines with the daemon", async () => {
    const calls: string[] = [];
    await start(calls);
    await daemon?.close();
    daemon = undefined;
    expect(calls).toContain("dispose");
  });
});
