export const VIDEO_CHARACTER_IDS = ["azusa", "azusa-sleepy", "mihari", "mio"] as const;
export type VideoCharacterId = (typeof VIDEO_CHARACTER_IDS)[number];

export function isVideoCharacterId(value: unknown): value is VideoCharacterId {
  return VIDEO_CHARACTER_IDS.some((id) => id === value);
}

export const OFFERING_CLIP = "Ofrecer.mp4";
export const THINKING_CLIP = "Pensando.mp4";
export const FALLBACK_IDLE_CLIP = "FrameCentral.mp4";
export const FALLBACK_TALKING_CLIP = "HablarNormal.mp4";

const normal = [FALLBACK_TALKING_CLIP, "HablarNormal2.mp4", "HablarNormal3.mp4"] as const;
const shared = [
  FALLBACK_IDLE_CLIP, OFFERING_CLIP, ...normal, "Felicidad.mp4", "MirarLado.mp4",
  "HablarEnfadado.mp4", "HablarFeliz.mp4", "HablarTimido.mp4"
];
const expressive = [THINKING_CLIP, "Sorpresa.mp4", "Triste.mp4"];

interface VideoCharacter {
  id: VideoCharacterId;
  name: string;
  basePath: string;
  availableClips: readonly string[];
  objectPosition: string;
  clipScales?: Readonly<Partial<Record<string, number>>>;
  aspectRatio: number;
}

export const VIDEO_CHARACTERS: Readonly<Record<VideoCharacterId, VideoCharacter>> = {
  azusa: {
    id: "azusa", name: "Azusa", basePath: "/avatars/azusa/",
    availableClips: [...shared, ...expressive], objectPosition: "50% 3%", aspectRatio: 1374 / 1510
  },
  "azusa-sleepy": {
    id: "azusa-sleepy", name: "Azusa Sleepy", basePath: "/avatars/azusa-sleepy/",
    availableClips: [...shared, "Asentir.mp4", "Enfadado.mp4"],
    objectPosition: "50% 18%", aspectRatio: 1174 / 1768
  },
  mihari: {
    id: "mihari", name: "Mihari", basePath: "/avatars/mihari/",
    availableClips: [...shared, "Asentir.mp4", "Enfadado.mp4", "Sorpresa.mp4"],
    objectPosition: "50% 25%", aspectRatio: 1780 / 1164
  },
  mio: {
    id: "mio", name: "Mio", basePath: "/avatars/mio/",
    availableClips: [...shared, ...expressive, "Enfadado.mp4"], objectPosition: "50% 22%", aspectRatio: 1194 / 1736
  }
};

export const AVATAR_EMOTIONS = [
  "neutral", "goodbye", "shrug", "explain", "nod", "bored", "happy", "thanks", "hello",
  "excited", "celebrate", "proud", "laugh", "cheer", "clap", "angry", "pout", "furious",
  "annoyed", "no", "shy", "love", "nervous", "confused", "curious", "idea", "sad", "sorry",
  "cry", "tired", "surprised", "shocked", "scared"
] as const;
export type AvatarEmotion = (typeof AVATAR_EMOTIONS)[number];
export type AvatarOverlay = "sparkles" | "anger-vein" | "hearts" | "sweatdrop" | "lightbulb" | "tear" | "impact-shadow";
export type AvatarEffect = "subtle-bounce" | "micro-shake";
type Clips = string | readonly string[];
export interface EmotionClipSpec {
  idle: Clips;
  talking: Clips;
  playbackRate?: number;
  overlay?: AvatarOverlay;
  effect?: AvatarEffect;
  scale?: number;
}

const neutral = { idle: FALLBACK_IDLE_CLIP, talking: normal };
const happy = { idle: "Felicidad.mp4", talking: "HablarFeliz.mp4" };
const excited = { ...happy, overlay: "sparkles" } as const;
const laugh = { ...happy, effect: "subtle-bounce" } as const;
const angry = { idle: "Enfadado.mp4", talking: "HablarEnfadado.mp4" };
const shy = { idle: "MirarLado.mp4", talking: "HablarTimido.mp4" };
const confused = { idle: THINKING_CLIP, talking: normal };
const sad = { idle: "Triste.mp4", talking: normal };
const surprised = { idle: "Sorpresa.mp4", talking: normal };
const shocked = { ...surprised, talking: shy.talking, overlay: "impact-shadow" } as const;

export const EMOTION_MAP: Readonly<Record<AvatarEmotion, EmotionClipSpec>> = {
  neutral, goodbye: neutral, shrug: neutral, explain: neutral,
  nod: { idle: "Asentir.mp4", talking: normal },
  bored: { ...neutral, playbackRate: 0.85 },
  happy, thanks: happy, hello: happy,
  excited, celebrate: excited, proud: excited,
  laugh, cheer: laugh, clap: laugh,
  angry, pout: angry, annoyed: angry, no: angry,
  furious: { ...angry, overlay: "anger-vein", effect: "micro-shake" },
  shy,
  love: { ...shy, talking: happy.talking, overlay: "hearts" },
  nervous: { ...shy, overlay: "sweatdrop" },
  confused, curious: confused,
  idea: { ...confused, talking: happy.talking, overlay: "lightbulb" },
  sad, sorry: sad,
  cry: { ...sad, overlay: "tear" },
  tired: { ...sad, playbackRate: 0.8 },
  surprised, shocked, scared: shocked
};

export function resolveClipPool(
  characterId: VideoCharacterId, clips: Clips, kind: "idle" | "talking", failedClips?: ReadonlySet<string>
): readonly string[] {
  const available = (clip: string) =>
    VIDEO_CHARACTERS[characterId].availableClips.includes(clip) && !failedClips?.has(clip);
  const pool = (typeof clips === "string" ? [clips] : clips).filter(available);
  if (pool.length) return pool;
  if (kind === "talking" && available(FALLBACK_TALKING_CLIP)) return [FALLBACK_TALKING_CLIP];
  return available(FALLBACK_IDLE_CLIP) ? [FALLBACK_IDLE_CLIP] : [];
}

export function clipUrl(characterId: VideoCharacterId, clip: string) {
  return VIDEO_CHARACTERS[characterId].basePath + clip;
}

export function resolveClipScale(characterId: VideoCharacterId, clip: string, specScale = 1) {
  return (VIDEO_CHARACTERS[characterId].clipScales?.[clip] ?? 1) * specScale;
}
