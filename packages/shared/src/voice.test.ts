import { describe, expect, it } from "vitest";
import {
  createVoiceReplyParser,
  sanitizeSpoken,
  SendMessageRequestSchema,
  SpeakRequestSchema,
  TranscribeRequestSchema,
  VOICE_CHARACTERS,
  voiceReplyInstructions,
  voiceSubtitle,
  type VoiceReplyEvent
} from "./index.js";

const reply =
  "[EMOTION]: annoyed\n[JP]: もう、ちゃんと練習してくださいよ！またお茶ばっかり飲んで……。\n[ES]: ¡Vamos, practica en serio! Otra vez estás solo tomando té...";

function run(chunks: readonly string[]) {
  const parser = createVoiceReplyParser();
  const events: VoiceReplyEvent[] = [];
  for (const chunk of chunks) events.push(...parser.feed(chunk));
  events.push(...parser.end());
  return events;
}

function split(text: string, sizes: readonly number[]) {
  const out: string[] = [];
  let i = 0;
  let k = 0;
  while (i < text.length) {
    const size = sizes[k++ % sizes.length] ?? 1;
    out.push(text.slice(i, i + size));
    i += size;
  }
  return out;
}

describe("voice reply parser", () => {
  it.each([[[1]], [[3, 1, 7]], [[2, 11, 5]], [[1000]]])("parses the same events for chunk sizes %j", (sizes) => {
    const events = run(split(reply, sizes));
    expect(events.filter((e) => e.type === "emotion")).toEqual([{ type: "emotion", emotion: "annoyed" }]);
    expect(events.filter((e) => e.type === "say").map((e) => (e.type === "say" ? e.text : ""))).toEqual([
      "もう、ちゃんと練習してくださいよ！",
      "またお茶ばっかり飲んで……。"
    ]);
    expect(events.flatMap((e) => (e.type === "subtitle" ? [e.text] : [])).join("")).toBe(
      "¡Vamos, practica en serio! Otra vez estás solo tomando té..."
    );
  });

  it("speaks a sentence before the reply ends", () => {
    const parser = createVoiceReplyParser();
    parser.feed("[EMOTION]: happy\n[JP]: ありがとう");
    expect(parser.feed("ございます！それ")).toContainEqual({ type: "say", text: "ありがとうございます！" });
  });

  it("falls back to neutral and to subtitles when the bot ignores the format", () => {
    expect(run(["[EMOTION]: ecstatic\n[JP]: はい。"])).toEqual([
      { type: "emotion", emotion: "neutral" },
      { type: "say", text: "はい。" }
    ]);
    const plain = run(["Hola, ", "¿qué tal?"]);
    expect(plain.every((e) => e.type === "subtitle")).toBe(true);
    expect(plain.map((e) => (e.type === "subtitle" ? e.text : "")).join("")).toBe("Hola, ¿qué tal?");
  });

  it("recognises markers only at real line starts, however the stream is split", () => {
    const quoted = "[EMOTION]: neutral\n[JP]: はい。\n[ES]: Escribe la etiqueta [JP]: y luego el texto.";
    for (const sizes of [[1], [2, 3], [quoted.indexOf("[JP]: y") ], [4, 9, 1]]) {
      const events = run(split(quoted, sizes));
      expect(events.filter((e) => e.type === "say")).toEqual([{ type: "say", text: "はい。" }]);
      expect(events.flatMap((e) => (e.type === "subtitle" ? [e.text] : [])).join("")).toBe(
        "Escribe la etiqueta [JP]: y luego el texto."
      );
    }
  });

  it("never speaks or subtitles an action block", () => {
    const acting = '[EMOTION]: happy\n[JP]: 調べます。\n[ES]: Lo busco.\n```requena-action\n{"kind":"files.read","path":"[JP]: x"}\n```\n';
    for (const sizes of [[1], [5, 2], [1000]]) {
      const events = run(split(acting, sizes));
      expect(events.filter((e) => e.type === "say")).toEqual([{ type: "say", text: "調べます。" }]);
      expect(events.flatMap((e) => (e.type === "subtitle" ? [e.text] : [])).join("").trim()).toBe("Lo busco.");
    }
    expect(voiceReplyInstructions("mihari")).toContain("action block after the [ES] line");
  });

  it("strips stage directions, emoji and brackets before speech", () => {
    expect(sanitizeSpoken("*笑う* 「こんにちは」😊（小声で）ね【メモ】")).toBe("笑う こんにちはねメモ");
    expect(voiceSubtitle(reply)).toBe("¡Vamos, practica en serio! Otra vez estás solo tomando té...");
    expect(voiceSubtitle("plain")).toBe("plain");
  });
});

describe("voice contracts", () => {
  it("asks for the spoken format with the character persona", () => {
    const text = voiceReplyInstructions("azusa");
    expect(text).toContain(VOICE_CHARACTERS.azusa.name);
    expect(text).toContain("[EMOTION]:");
    expect(text).toContain("[JP]:");
    expect(text).toContain("[ES]:");
  });

  it("validates requests", () => {
    expect(SendMessageRequestSchema.parse({ content: "hola", voice: { character: "mahiro" } }).voice).toEqual({
      character: "mahiro"
    });
    expect(SendMessageRequestSchema.safeParse({ content: "hola", voice: { character: "ralsei" } }).success).toBe(false);
    expect(TranscribeRequestSchema.parse({ audio: "UklGRiQAAABXQVZFZm10" }).language).toBe("auto");
    expect(TranscribeRequestSchema.safeParse({ audio: "not base64!!" }).success).toBe(false);
    expect(SpeakRequestSchema.parse({ text: " はい ", voice: "azusa" })).toEqual({
      text: "はい",
      voice: "azusa",
      emotion: "neutral"
    });
    expect(SpeakRequestSchema.safeParse({ text: "あ".repeat(401), voice: "azusa" }).success).toBe(false);
  });

  it("maps every emotion of every character to a VOICEVOX style", () => {
    for (const character of Object.values(VOICE_CHARACTERS))
      for (const emotion of ["neutral", "happy", "shy", "annoyed"] as const)
        expect(Number.isInteger(character.styles[emotion])).toBe(true);
  });
});
