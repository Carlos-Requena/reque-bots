import { describe, expect, it } from "vitest";
import {
  AVATAR_EMOTIONS,
  AvatarEmotionSchema,
  BOT_ACTION_FENCE,
  createVoiceReplyParser,
  sanitizeSpoken,
  SendMessageRequestSchema,
  SpeakRequestSchema,
  TranscribeRequestSchema,
  VOICE_CHARACTERS,
  voiceReplyInstructions,
  voiceStyleForEmotion,
  voiceSubtitle,
  VoiceEmotionSchema,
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

  it.each(AVATAR_EMOTIONS)("emits the %s tag as its own emotion", (tag) => {
    expect(run([`[EMOTION]: ${tag.toUpperCase()} \n[JP]: はい。`])[0]).toEqual({ type: "emotion", emotion: tag });
  });

  it("strips stage directions, emoji and brackets before speech", () => {
    expect(sanitizeSpoken("*笑う* 「こんにちは」😊（小声で）ね【メモ】")).toBe("笑う こんにちはねメモ");
    expect(voiceSubtitle(reply)).toBe("¡Vamos, practica en serio! Otra vez estás solo tomando té...");
    expect(voiceSubtitle("plain")).toBe("plain");
  });
});

describe("voice reply display text", () => {
  const spoken = "[EMOTION]: happy\n[JP]: はい。\n";
  const action = `\`\`\`${BOT_ACTION_FENCE}\n{"kind":"plan"}\n\`\`\``;
  const mermaid = "```mermaid\nflowchart LR\n    A --> B\n\n[JP]: --> C\n```";

  it("keeps every paragraph, list and diagram under [ES]", () => {
    const body = `Primer párrafo.\n\n- uno\n  - dos\n\n${mermaid}\n\nÚltimo párrafo.`;
    expect(voiceSubtitle(`${spoken}[ES]: ${body}\n\n`)).toBe(body);
    expect(voiceSubtitle(`${spoken}[ES]:\n\n${body}`)).toBe(body);
    expect(voiceSubtitle(`${spoken}[ES]: ${body}`.replaceAll("\n", "\r\n"))).toBe(body);
    expect(voiceSubtitle(`${spoken}[ES]:\n  ${mermaid}`)).toBe(`  ${mermaid}`);
  });

  it("drops action blocks wherever they are, but not one quoted in a longer fence", () => {
    expect(voiceSubtitle(`${spoken}[ES]: Lo busco.\n${action}\n`)).toBe("Lo busco.");
    expect(voiceSubtitle(`${action}\n\n${spoken}[ES]: Lo busco.`)).toBe("Lo busco.");
    expect(voiceSubtitle(`${spoken}[ES]: Uno.\n${action}\nDos.`)).toBe("Uno.\nDos.");
    const quoted = `\`\`\`\`md\n${action}\n[JP]: x\n\`\`\`\``;
    expect(voiceSubtitle(`${spoken}[ES]: Así:\n${quoted}\nFin.`)).toBe(`Así:\n${quoted}\nFin.`);
  });

  it("reads markers only at line starts outside fenced blocks", () => {
    const inline = "Escribe la etiqueta [JP]: y luego el texto.";
    expect(voiceSubtitle(`${spoken}[ES]: ${inline}`)).toBe(inline);
    for (const text of [inline, `Ejemplo:\n${mermaid}\n`, "~~~md\n[EMOTION]: happy\n[ES]: hola\n~~~", "  hola\n\n"])
      expect(voiceSubtitle(text)).toBe(text);
  });

  it("is empty when a voice reply has no [ES] text", () => {
    expect(voiceSubtitle("[EMOTION]: happy\n[JP]: はい。")).toBe("");
    expect(voiceSubtitle("[JP]: はい。\n続き。")).toBe("");
    expect(voiceSubtitle(`${spoken}[ES]:\n${action}`)).toBe("");
  });

  it("agrees with the streamed subtitles about fences, however the stream is split", () => {
    const quoted = `\`\`\`\`md\n${action}\n[JP]: 秘密。\n\`\`\`\``;
    const text = `${spoken}[ES]: Uno.\n${quoted}\n~~~sh\n[JP]: 秘密。\n~~~\nDos.`;
    for (const sizes of [[1], [2, 3], [7, 1, 4], [1000]]) {
      const events = run(split(text, sizes));
      expect(events.filter((e) => e.type === "say")).toEqual([{ type: "say", text: "はい。" }]);
      expect(events.flatMap((e) => (e.type === "subtitle" ? [e.text] : [])).join("")).toBe("Uno.\nDos.");
    }
  });
});

describe("voice reply fences", () => {
  const spoken = "[EMOTION]: happy\n[JP]: はい。\n";
  const said = (events: ReturnType<typeof run>) => events.flatMap((e) => (e.type === "say" ? [e.text] : []));
  const shown = (events: ReturnType<typeof run>) =>
    events.flatMap((e) => (e.type === "subtitle" ? [e.text] : [])).join("");

  it.each([
    ["```mermaid", "```"],
    ["~~~ mermaid ", "~~~"]
  ])("reads a fence that opens with %s on the [ES] line", (opener, closer) => {
    const body = `${opener}\nflowchart LR\n[JP]: 秘密。\n[ES]: --> B\n${closer}\nDos.\nTres.`;
    const text = `${spoken}[ES]: ${body}`;
    expect(voiceSubtitle(text)).toBe(body);
    for (const reply of [text, text.replaceAll("\n", "\r\n")])
      for (const sizes of [[1], [2, 3], [1000]]) {
        const events = run(split(reply, sizes));
        expect(said(events)).toEqual(["はい。"]);
        expect(shown(events).replaceAll("\r", "")).toBe("Dos.\nTres.");
      }
  });

  it("reads a fence that opens on the [JP] or [EMOTION] line", () => {
    const fence = "```md\n[JP]: 秘密。\n[ES]: no\n```\n";
    for (const text of [
      `[EMOTION]: happy\n[JP]: ${fence}はい。\n[ES]: Sí.`,
      `[EMOTION]: ${fence}[JP]: はい。\n[ES]: Sí.`
    ]) {
      expect(voiceSubtitle(text)).toBe("Sí.");
      for (const sizes of [[1], [1000]]) {
        const events = run(split(text, sizes));
        expect(events.filter((e) => e.type === "emotion")).toHaveLength(1);
        expect(said(events)).toEqual(["はい。"]);
        expect(shown(events)).toBe("Sí.");
      }
    }
  });

  it("drops an action block that opens on the [ES] line and keeps inline code there", () => {
    expect(voiceSubtitle(`${spoken}[ES]: \`\`\`${BOT_ACTION_FENCE}\n{}\n\`\`\`\nFin.`)).toBe("Fin.");
    const inline = "```a``` y `b`\nFin.";
    expect(voiceSubtitle(`${spoken}[ES]: ${inline}`)).toBe(inline);
    for (const sizes of [[1], [1000]]) expect(shown(run(split(`${spoken}[ES]: ${inline}`, sizes)))).toBe(inline);
  });

  it("does not treat a block indented by four spaces as fenced", () => {
    const indented = `Así:\n    \`\`\`${BOT_ACTION_FENCE}\n    {"kind":"plan"}\n    \`\`\`\nFin.`;
    expect(voiceSubtitle(`${spoken}[ES]: ${indented}`)).toBe(indented);
    for (const sizes of [[1], [1000]]) expect(shown(run(split(`${spoken}[ES]: ${indented}`, sizes)))).toBe(indented);
    const unclosed = "```md\nuno\n    ```\n[JP]: 秘密。\n```\nFin.";
    expect(voiceSubtitle(`${spoken}[ES]:\n${unclosed}`)).toBe(unclosed);
    expect(said(run(split(`${spoken}[ES]:\n${unclosed}`, [1])))).toEqual(["はい。"]);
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

  it("lists all 33 emotion tags in the instructions", () => {
    expect(AVATAR_EMOTIONS).toHaveLength(33);
    expect(new Set(AVATAR_EMOTIONS).size).toBe(33);
    const line = voiceReplyInstructions("mihari").split("\n").find((l) => l.startsWith("[EMOTION]:")) ?? "";
    expect(line.split(" | ")).toHaveLength(33);
    for (const tag of AVATAR_EMOTIONS) expect(line).toMatch(new RegExp(`\\b${tag}\\b`));
    expect(AvatarEmotionSchema.safeParse("ecstatic").success).toBe(false);
  });

  it("maps every emotion tag to one of the four VOICEVOX styles", () => {
    const groups = {
      happy: ["happy", "thanks", "hello", "excited", "celebrate", "proud", "laugh", "cheer", "clap", "love", "idea"],
      annoyed: ["angry", "pout", "furious", "annoyed", "no"],
      shy: ["shy", "nervous", "sad", "sorry", "cry", "tired", "shocked", "scared"],
      neutral: ["neutral", "goodbye", "shrug", "explain", "nod", "bored", "confused", "curious", "surprised"]
    } as const;
    const covered = Object.values(groups).flat();
    expect([...covered].sort()).toEqual([...AVATAR_EMOTIONS].sort());
    for (const [style, tags] of Object.entries(groups))
      for (const tag of tags) expect(voiceStyleForEmotion(tag)).toBe(style);
    for (const tag of AVATAR_EMOTIONS) expect(VoiceEmotionSchema.options).toContain(voiceStyleForEmotion(tag));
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
    expect(SpeakRequestSchema.safeParse({ text: "はい", voice: "azusa", emotion: "furious" }).success).toBe(false);
  });

  it("maps every emotion of every character to a VOICEVOX style", () => {
    for (const character of Object.values(VOICE_CHARACTERS))
      for (const emotion of ["neutral", "happy", "shy", "annoyed"] as const)
        expect(Number.isInteger(character.styles[emotion])).toBe(true);
  });
});
