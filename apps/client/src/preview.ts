import {
  CONTEXT_COMPACTION_DEFAULT_TOKENS,
  DEFAULT_SPECIALIST_FLEET,
  type BotVisualMood,
  type RalseiAppearanceConfig
} from "@requena-bots/shared";

export const fleet = [...DEFAULT_SPECIALIST_FLEET];
function specialist(id: string) {
  const match = fleet.find((bot) => bot.id === id);
  if (!match) throw new Error("Missing preview specialist.");
  return match;
}
export const primary = specialist("azusa");

export const moods = {
  idle: "Tranquila",
  thinking: "Pensando",
  working: "Trabajando",
  waiting_approval: "Pide permiso",
  happy: "Contenta",
  error: "Error"
} satisfies Record<BotVisualMood, string>;

export const colors = {
  hatColor: "Sombrero",
  scarfColor: "Bufanda",
  glassesColor: "Gafas",
  robeColor: "Túnica",
  heartColor: "Corazón",
  accentGlowColor: "Aura"
} satisfies Record<Exclude<keyof RalseiAppearanceConfig, "wearingHat" | "furVariant">, string>;

const contextLimit = CONTEXT_COMPACTION_DEFAULT_TOKENS;
export const initialTokens = 18_400;
export function tokenLabel(tokens: number) {
  return tokens < 1000 ? String(tokens) : Math.round(tokens / 100) / 10 + "K";
}
export function updateTokens(tokens: number, event: "compact" | "new" | number) {
  if (event === "new") return 0;
  if (event === "compact") return Math.floor(tokens * 0.25);
  const next = tokens + event;
  return next >= contextLimit ? Math.floor(contextLimit * 0.25) : next;
}
