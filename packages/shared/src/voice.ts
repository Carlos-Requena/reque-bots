import { z } from "zod";

export const VoiceEmotionSchema = z.enum(["neutral", "happy", "shy", "annoyed"]);
export type VoiceEmotion = z.infer<typeof VoiceEmotionSchema>;

/** Emotion tags a voice reply may open with. Each one drives a companion clip and maps to one VOICEVOX style. */
export const AVATAR_EMOTIONS = [
  "neutral", "goodbye", "shrug", "explain", "nod", "bored", "happy", "thanks", "hello",
  "excited", "celebrate", "proud", "laugh", "cheer", "clap", "angry", "pout", "furious",
  "annoyed", "no", "shy", "love", "nervous", "confused", "curious", "idea", "sad", "sorry",
  "cry", "tired", "surprised", "shocked", "scared"
] as const;
export const AvatarEmotionSchema = z.enum(AVATAR_EMOTIONS);
export type AvatarEmotion = z.infer<typeof AvatarEmotionSchema>;

const VOICE_STYLE_OF: Readonly<Record<AvatarEmotion, VoiceEmotion>> = {
  neutral: "neutral", goodbye: "neutral", shrug: "neutral", explain: "neutral", nod: "neutral",
  bored: "neutral", confused: "neutral", curious: "neutral", surprised: "neutral",
  happy: "happy", thanks: "happy", hello: "happy", excited: "happy", celebrate: "happy", proud: "happy",
  laugh: "happy", cheer: "happy", clap: "happy", love: "happy", idea: "happy",
  angry: "annoyed", pout: "annoyed", furious: "annoyed", annoyed: "annoyed", no: "annoyed",
  shy: "shy", nervous: "shy", sad: "shy", sorry: "shy", cry: "shy", tired: "shy", shocked: "shy", scared: "shy"
};

/** The VOICEVOX style that speaks a line tagged with `emotion`. */
export function voiceStyleForEmotion(emotion: AvatarEmotion): VoiceEmotion {
  return VOICE_STYLE_OF[emotion];
}

export const VoiceCharacterIdSchema = z.enum(["azusa", "mihari", "mahiro"]);
export type VoiceCharacterId = z.infer<typeof VoiceCharacterIdSchema>;

export const TranscribeLanguageSchema = z.enum(["auto", "es", "en", "ja"]);
export type TranscribeLanguage = z.infer<typeof TranscribeLanguageSchema>;

/** Decoded audio is capped at 6 MiB: about 3 minutes of 16 kHz mono PCM16 WAV. */
export const MAX_VOICE_AUDIO_BYTES = 6 * 1024 * 1024;
export const MAX_VOICE_AUDIO_BASE64 = Math.ceil(MAX_VOICE_AUDIO_BYTES / 3) * 4;
export const MAX_SPOKEN_CHARS = 400;

const Base64Schema = z
  .string()
  .min(16)
  .max(MAX_VOICE_AUDIO_BASE64)
  .regex(/^[A-Za-z0-9+/]+={0,2}$/, "Send the audio as base64.");

export const TranscribeRequestSchema = z
  .object({ audio: Base64Schema, language: TranscribeLanguageSchema.default("auto") })
  .strict();
export type TranscribeRequest = z.infer<typeof TranscribeRequestSchema>;

export const TranscribeResponseSchema = z
  .object({ text: z.string(), language: z.string(), durationMs: z.number().int().nonnegative() })
  .strict();
export type TranscribeResponse = z.infer<typeof TranscribeResponseSchema>;

export const SpeakRequestSchema = z
  .object({
    text: z.string().trim().min(1).max(MAX_SPOKEN_CHARS),
    voice: VoiceCharacterIdSchema,
    emotion: VoiceEmotionSchema.default("neutral")
  })
  .strict();
export type SpeakRequest = z.infer<typeof SpeakRequestSchema>;

export const SpeakResponseSchema = z
  .object({ audio: z.string(), mimeType: z.literal("audio/wav"), durationMs: z.number().int().nonnegative() })
  .strict();
export type SpeakResponse = z.infer<typeof SpeakResponseSchema>;

const EngineStatusSchema = z
  .object({ ready: z.boolean(), detail: z.string().max(300) })
  .strict();

export const VoiceStatusSchema = z
  .object({ transcription: EngineStatusSchema, speech: EngineStatusSchema })
  .strict();
export type VoiceStatus = z.infer<typeof VoiceStatusSchema>;

/** Asks the bot to answer in the spoken `[EMOTION]` / `[JP]` / `[ES]` format for one character. */
export const VoiceReplyRequestSchema = z.object({ character: VoiceCharacterIdSchema }).strict();
export type VoiceReplyRequest = z.infer<typeof VoiceReplyRequestSchema>;

export interface VoiceCharacter {
  readonly id: VoiceCharacterId;
  readonly name: string;
  readonly persona: string;
  readonly styles: Readonly<Record<VoiceEmotion, number>>;
  readonly speed: number;
  readonly pitch: number;
  readonly intonation: number;
}

/** Spoken personas. `styles` are VOICEVOX style ids for each emotion. */
export const VOICE_CHARACTERS: Readonly<Record<VoiceCharacterId, VoiceCharacter>> = {
  azusa: {
    id: "azusa",
    name: "Azusa Nakano (中野梓)",
    persona:
      "Polite but close, a little serious when it matters and somewhat shy when praised. A dedicated guitarist who keeps the group practising.",
    styles: { neutral: 2, happy: 0, shy: 36, annoyed: 6 },
    speed: 1.05,
    pitch: 0.02,
    intonation: 1.15
  },
  mihari: {
    id: "mihari",
    name: "Mihari Oyama (緒山みはり)",
    persona:
      "A cheerful, quick-witted young scientist who teases kindly, explains things clearly and gets excited about experiments.",
    styles: { neutral: 16, happy: 15, shy: 19, annoyed: 18 },
    speed: 1.08,
    pitch: 0.03,
    intonation: 1.2
  },
  mahiro: {
    id: "mahiro",
    name: "Mahiro Oyama (緒山まひろ)",
    persona:
      "Laid-back and a bit lazy, honest about it, easily flustered, but genuinely helpful once engaged. Loves games.",
    styles: { neutral: 116, happy: 113, shy: 117, annoyed: 114 },
    speed: 1.0,
    pitch: 0.04,
    intonation: 1.1
  }
};

/** Prompt rules that make a bot reply in the spoken format for `character`. */
export function voiceReplyInstructions(character: VoiceCharacterId): string {
  const voice = VOICE_CHARACTERS[character];
  return [
    `This turn is a voice call. Speak as ${voice.name}. ${voice.persona}`,
    "The user may write in Spanish, English or Japanese. Your spoken line is always natural, conversational Japanese.",
    "Rules for the [JP] line: spoken dialogue only, with no emoji, kaomoji, asterisks, parentheses or stage directions. Write English words, brands and acronyms in katakana. Keep it to 1–3 short sentences with natural punctuation (、。！？……).",
    "Reply in exactly this format, one field per line:",
    "[EMOTION]: exactly one of " + AVATAR_EMOTIONS.join(" | "),
    "[JP]: the Japanese line to speak",
    "[ES]: a natural Spanish translation to show on screen",
    "If you also need an action, put its fenced action block after the [ES] line. It is never spoken or shown as a subtitle."
  ].join("\n");
}

export type VoiceReplyEvent =
  | { readonly type: "emotion"; readonly emotion: AvatarEmotion }
  | { readonly type: "say"; readonly text: string }
  | { readonly type: "subtitle"; readonly text: string };

const SENTENCE_END = /(?:……|[。！？!?\n])+/;

/** Removes text a speech engine should not read: emoji, asterisks, brackets and stage directions. */
export function sanitizeSpoken(text: string): string {
  return text
    .replace(/[（(][^）)]*[）)]/g, "")
    .replace(/\p{Extended_Pictographic}/gu, "")
    .replace(/[*＊_~`#[\]【】「」『』<>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

type Field = "emotion" | "jp" | "es" | "none";

function fieldOf(line: string): { field: Field; rest: string } | null {
  const match = /^\s*\[(EMOTION|JP|ES)\]\s*[:：]?\s*/i.exec(line);
  if (!match) return null;
  const tag = (match[1] ?? "").toUpperCase();
  return { field: tag === "EMOTION" ? "emotion" : tag === "JP" ? "jp" : "es", rest: line.slice(match[0].length) };
}

const ACTION_FENCE_INFO = "requena-action";
const FENCE_START = /^ {0,3}(?:`{3}|~{3})/;
const FENCE_LINE = /^ {0,3}(`{3,}|~{3,})[ \t]*(.*?)[ \t]*\r?$/;

interface Fence {
  readonly marker: string;
  readonly info: string;
}

interface ScannedLine {
  readonly kind: "marker" | "fence" | "text";
  readonly field: Field;
  readonly text: string;
  readonly fence?: Fence;
}

function openingFence(line: string): Fence | undefined {
  const [, marker = "", info = ""] = FENCE_LINE.exec(line) ?? [];
  return marker === "" || (marker.startsWith("`") && info.includes("`")) ? undefined : { marker, info };
}

function createLineScanner() {
  let field: Field = "none";
  let open: Fence | undefined;
  return {
    get field(): Field {
      return field;
    },
    isFenced(line: string): boolean {
      return open !== undefined || openingFence(fieldOf(line)?.rest ?? line) !== undefined;
    },
    scan(line: string): ScannedLine {
      if (open) {
        const fence = open;
        const [, marker = "", info = ""] = FENCE_LINE.exec(line) ?? [];
        if (info === "" && marker.startsWith(fence.marker)) open = undefined;
        return { kind: "fence", field, text: line, fence };
      }
      open = openingFence(line);
      if (open) {
        if (field === "emotion") field = "none";
        return { kind: "fence", field, text: line, fence: open };
      }
      const marker = fieldOf(line);
      if (!marker) return { kind: "text", field, text: line };
      open = openingFence(marker.rest);
      field = open && marker.field === "emotion" ? "none" : marker.field;
      return { kind: "marker", field: marker.field, text: marker.rest, ...(open ? { fence: open } : {}) };
    }
  };
}

/**
 * Incremental parser for a streamed `[EMOTION]` / `[JP]` / `[ES]` reply. It yields the emotion once,
 * each Japanese sentence as soon as it ends (for chunked speech) and Spanish subtitle text as it
 * arrives. Text before any marker is treated as subtitles, so a bot that ignores the format still shows.
 */
export function createVoiceReplyParser() {
  let scanner = createLineScanner();
  let line = "";
  let spoken = "";
  let emotion = "";
  let sawMarker = false;

  function flushSentences(final: boolean): VoiceReplyEvent[] {
    const out: VoiceReplyEvent[] = [];
    for (;;) {
      const match = SENTENCE_END.exec(spoken);
      if (!match) break;
      const end = match.index + match[0].length;
      if (!final && end === spoken.length) break;
      const text = sanitizeSpoken(spoken.slice(0, end));
      spoken = spoken.slice(end);
      if (/[\p{L}\p{N}]/u.test(text)) out.push({ type: "say", text });
    }
    if (final) {
      const text = sanitizeSpoken(spoken);
      spoken = "";
      if (/[\p{L}\p{N}]/u.test(text)) out.push({ type: "say", text });
    }
    return out;
  }

  function closeField(field: Field): VoiceReplyEvent[] {
    if (field === "jp") return flushSentences(true);
    if (field !== "emotion") return [];
    const parsed = AvatarEmotionSchema.safeParse(emotion.trim().toLowerCase().split(/[\s|,]/)[0]);
    emotion = "";
    return [{ type: "emotion", emotion: parsed.success ? parsed.data : "neutral" }];
  }

  function consume(text: string): VoiceReplyEvent[] {
    if (!text) return [];
    const { field } = scanner;
    if (field === "emotion") emotion += text;
    else if (field === "jp") {
      spoken += text;
      return flushSentences(false);
    } else if (field === "es" || !sawMarker) return [{ type: "subtitle", text }];
    return [];
  }

  let atStart = true;
  const partialMarker = /^\s*(?:\[[A-Za-z]*\]?\s*[:：]?\s*|`{0,2}|~{0,2})$/;

  function takeLine(text: string, start: boolean): VoiceReplyEvent[] {
    if (!start) return consume(text);
    const previous = scanner.field;
    const scanned = scanner.scan(text);
    if (scanned.kind === "text") return consume(text);
    const out = closeField(previous);
    if (scanned.kind === "marker") {
      sawMarker = true;
      out.push(...(scanned.fence ? closeField(scanned.field) : consume(scanned.text)));
    }
    return out;
  }

  function isHeld(partial: string): boolean {
    const text = fieldOf(partial)?.rest ?? partial;
    return scanner.isFenced(partial) || FENCE_START.test(text) || partialMarker.test(text);
  }

  return {
    feed(delta: string): VoiceReplyEvent[] {
      const out: VoiceReplyEvent[] = [];
      line += delta;
      for (;;) {
        const newline = line.indexOf("\n");
        if (newline < 0) break;
        const complete = line.slice(0, newline);
        line = line.slice(newline + 1);
        const fenced = atStart && scanner.isFenced(complete);
        out.push(...takeLine(complete, atStart));
        atStart = true;
        if (fenced) continue;
        const { field } = scanner;
        if (field === "jp") out.push(...flushSentences(true));
        else if (field === "es" || !sawMarker) out.push({ type: "subtitle", text: "\n" });
      }
      if (!line) return out;
      if (atStart && isHeld(line)) return out;
      out.push(...takeLine(line, atStart));
      atStart = false;
      line = "";
      return out;
    },
    end(): VoiceReplyEvent[] {
      const out = line ? takeLine(line, atStart) : [];
      line = "";
      atStart = true;
      out.push(...closeField(scanner.field));
      scanner = createLineScanner();
      return out;
    }
  };
}

/**
 * The display text of a finished voice reply: everything under `[ES]` except action blocks, or an empty
 * string if the reply has no `[ES]`. Text that is not in the voice format comes back unchanged.
 */
export function voiceSubtitle(content: string): string {
  const scanner = createLineScanner();
  const body: string[] = [];
  let sawMarker = false;
  for (const line of content.split(/\r?\n/)) {
    const { kind, field, text, fence } = scanner.scan(line);
    if (kind === "marker") sawMarker = true;
    if (field === "es" && fence?.info !== ACTION_FENCE_INFO) body.push(text);
  }
  return sawMarker ? body.join("\n").replace(/^\s*\n/, "").trimEnd() : content;
}
