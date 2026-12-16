import { z } from "zod";

export const HexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const BotVisualMoodSchema = z.enum([
  "idle",
  "thinking",
  "working",
  "waiting_approval",
  "happy",
  "error"
]);

export type BotVisualMood = z.infer<typeof BotVisualMoodSchema>;

export const RalseiAppearanceSchema = z
  .object({
    furVariant: z.enum(["light", "shadow"]).default("light"),
    wearingHat: z.boolean().default(false),
    hatColor: HexColorSchema.default("#2FA87A"),
    scarfColor: HexColorSchema.default("#E86A92"),
    glassesColor: HexColorSchema.default("#2FA87A"),
    robeColor: HexColorSchema.default("#2FA87A"),
    heartColor: HexColorSchema.default("#181A1F"),
    accentGlowColor: HexColorSchema.default("#5B8CFF")
  })
  .strict();

export type RalseiAppearanceConfig = z.infer<typeof RalseiAppearanceSchema>;

export const DEFAULT_RALSEI_APPEARANCE: RalseiAppearanceConfig = RalseiAppearanceSchema.parse({});
