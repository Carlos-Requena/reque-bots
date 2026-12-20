import {
  BotProfileSchema,
  DEFAULT_SANDBOX_IDLE_HIBERNATE_SECONDS,
  type BotProfile,
  type SandboxZoneSpec
} from "@requena-bots/shared";
import { canonicalJson } from "./canonical.js";

/** The audit summary of the first start, which seeds the default fleet into an empty database. */
export const DEFAULT_FLEET_SEED_AUDIT = "Seeded the default specialist fleet.";

/** The five generic bots that releases before the character agents seeded. */
export const LEGACY_DEFAULT_FLEET: readonly BotProfile[] = [
  BotProfileSchema.parse({
    id: "research",
    name: "Research Bot",
    roleTitle: "Research & analysis",
    provider: "claude",
    securityZoneId: "zone-research",
    appearance: { accentGlowColor: "#69eabc" }
  }),
  BotProfileSchema.parse({
    id: "copy",
    name: "Copy Bot",
    roleTitle: "Writing & editing",
    provider: "antigravity",
    securityZoneId: "zone-copy",
    appearance: {
      wearingHat: true,
      furVariant: "shadow",
      hatColor: "#9474e9",
      glassesColor: "#decaff",
      robeColor: "#8e75dd",
      scarfColor: "#ffae85",
      accentGlowColor: "#b896ff"
    }
  }),
  BotProfileSchema.parse({
    id: "code",
    name: "Code Bot",
    roleTitle: "Software development",
    provider: "codex",
    securityZoneId: "zone-code",
    appearance: {
      robeColor: "#568ff5",
      glassesColor: "#4266bc",
      scarfColor: "#67dce3",
      accentGlowColor: "#74baff"
    }
  }),
  BotProfileSchema.parse({
    id: "design",
    name: "Design Bot",
    roleTitle: "Visual design",
    provider: "codex",
    modelHint: "gpt-6.3-astra",
    securityZoneId: "zone-design",
    appearance: {
      wearingHat: true,
      hatColor: "#ed819d",
      robeColor: "#dd6c95",
      glassesColor: "#bf477d",
      scarfColor: "#ffb660",
      accentGlowColor: "#ff9aba"
    }
  }),
  BotProfileSchema.parse({
    id: "ops",
    name: "Ops Bot",
    roleTitle: "Operations",
    provider: "codex",
    securityZoneId: "zone-ops",
    appearance: {
      furVariant: "shadow",
      glassesColor: "#ffd083",
      robeColor: "#de843e",
      scarfColor: "#71d9b8",
      accentGlowColor: "#ffb661"
    }
  })
];

const LEGACY_ZONE_LABELS: Readonly<Record<string, string>> = {
  "zone-research": "Research Bot",
  "zone-copy": "Copy Bot",
  "zone-code": "Code Bot",
  "zone-design": "Design Bot",
  "zone-ops": "Ops Bot"
};

/** Tells whether these bots are exactly the five generic bots of the first releases, unchanged. */
export function isUntouchedLegacyFleet(bots: readonly BotProfile[]): boolean {
  return (
    bots.length === LEGACY_DEFAULT_FLEET.length &&
    LEGACY_DEFAULT_FLEET.every((legacy) => {
      const bot = bots.find(({ id }) => id === legacy.id);
      return bot !== undefined && canonicalJson(bot) === canonicalJson(legacy);
    })
  );
}

/** Tells whether a zone is one of the five legacy zones with its default deny-all policy. */
export function isUntouchedLegacyZone(zone: SandboxZoneSpec): boolean {
  return (
    LEGACY_ZONE_LABELS[zone.zoneId] === zone.label &&
    zone.networkPolicy === "deny_all" &&
    zone.allowedHosts.length === 0 &&
    zone.idleHibernateSeconds === DEFAULT_SANDBOX_IDLE_HIBERNATE_SECONDS
  );
}
