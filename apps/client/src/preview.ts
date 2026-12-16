import {
  BotProfileSchema,
  isApprovalActionAllowed,
  CONTEXT_COMPACTION_DEFAULT_TOKENS,
  DEFAULT_RALSEI_APPEARANCE,
  type ApprovalUserAction,
  type BotVisualMood,
  type RalseiAppearanceConfig,
  type SubscriptionProvider
} from "@requena-bots/shared";

function specialist(
  id: string,
  name: string,
  roleTitle: string,
  provider: SubscriptionProvider,
  securityZoneId: string,
  appearance: Partial<RalseiAppearanceConfig>
) {
  return BotProfileSchema.parse({
    id,
    name,
    roleTitle,
    provider,
    securityZoneId,
    appearance: { ...DEFAULT_RALSEI_APPEARANCE, ...appearance }
  });
}

export const research = specialist("research", "Research Bot", "Research & analysis", "claude", "Web", {
  accentGlowColor: "#69eabc"
});
export const copy = specialist("copy", "Copy Bot", "Writing & editing", "antigravity", "Docs", {
  wearingHat: true,
  furVariant: "shadow",
  hatColor: "#9474e9",
  glassesColor: "#decaff",
  robeColor: "#8e75dd",
  scarfColor: "#ffae85",
  accentGlowColor: "#b896ff"
});
export const fleet = [
  research,
  copy,
  specialist("code", "Code Bot", "Software development", "codex", "Dev", {
    robeColor: "#568ff5",
    glassesColor: "#4266bc",
    scarfColor: "#67dce3",
    accentGlowColor: "#74baff"
  }),
  specialist("design", "Design Bot", "Visual design", "claude", "Studio", {
    wearingHat: true,
    hatColor: "#ed819d",
    robeColor: "#dd6c95",
    glassesColor: "#bf477d",
    scarfColor: "#ffb660",
    accentGlowColor: "#ff9aba"
  }),
  specialist("ops", "Ops Bot", "Operations", "codex", "Local", {
    furVariant: "shadow",
    glassesColor: "#ffd083",
    robeColor: "#de843e",
    scarfColor: "#71d9b8",
    accentGlowColor: "#ffb661"
  })
];

export const moods = {
  idle: { label: "Idle", speed: 1.1 },
  thinking: { label: "Thinking", speed: 0.73 },
  working: { label: "Working", speed: 0.36 },
  waiting_approval: { label: "Waiting for approval", speed: 0.9 },
  happy: { label: "Happy", speed: 0.45 },
  error: { label: "Error", speed: 1.45 }
} satisfies Record<BotVisualMood, { label: string; speed: number }>;

export const colors = {
  hatColor: "Hat",
  scarfColor: "Scarf",
  glassesColor: "Glasses",
  robeColor: "Robe",
  heartColor: "Heart",
  accentGlowColor: "Aura"
} satisfies Record<Exclude<keyof RalseiAppearanceConfig, "wearingHat" | "furVariant">, string>;

export const contextLimit = CONTEXT_COMPACTION_DEFAULT_TOKENS;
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

export const decisions = {
  allow_once: "Allowed once",
  always_allow: "Team chat cannot grant permanent access. Choose Allow once or Deny.",
  deny: "Denied. No file was written."
} satisfies Record<ApprovalUserAction, string>;

export const teamChat = { isGroupChat: true, isOriginatingUser: true } as const;

export function pending(decision: ApprovalUserAction | null) {
  return decision === null || !isApprovalActionAllowed(decision, teamChat);
}

export function effectiveMood(
  mood: BotVisualMood,
  botId: string,
  studio: boolean,
  thread: { demo: boolean; decision: ApprovalUserAction | null }
): BotVisualMood {
  return !studio && botId === copy.id && thread.demo && pending(thread.decision)
    ? "waiting_approval"
    : mood;
}

export function decide(current: ApprovalUserAction | null, action: ApprovalUserAction) {
  return pending(current) ? action : current;
}
