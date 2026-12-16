import { RalseiAppearanceSchema, type RalseiAppearanceConfig } from "@requena-bots/shared";
import { daemonOrigin, localDaemon, type Connection } from "./daemonClient.js";

export const themes = ["System", "Light", "Dark"] as const;
export type Theme = (typeof themes)[number];

export function readTheme(storage: Pick<Storage, "getItem">) {
  const value = storage.getItem("requena.theme");
  return themes.find((theme) => theme === value) ?? "System";
}

export function resolveTheme(theme: Theme, dark: boolean) {
  return theme === "System" ? (dark ? "Dark" : "Light") : theme;
}

export function readConnection(storage: Pick<Storage, "getItem">): Connection {
  try {
    const value: unknown = JSON.parse(storage.getItem("requena.daemon") ?? "null");
    if (value && typeof value === "object" && "url" in value && typeof value.url === "string")
      return {
        url: daemonOrigin(value.url),
        token: "token" in value && typeof value.token === "string" ? value.token : ""
      };
  } catch {
    return localDaemon;
  }
  return localDaemon;
}

export function saveConnection(storage: Pick<Storage, "setItem">, connection: Connection, remember: boolean) {
  storage.setItem(
    "requena.daemon",
    JSON.stringify({ url: daemonOrigin(connection.url), token: remember ? connection.token : "" })
  );
}

export const avatarStyles = [
  "ralsei",
  "circle-pop",
  "squircle-hop",
  "teardrop-peek",
  "dome-squash",
  "capsule-rock",
  "clover-spin",
  "bean-grin",
  "oval-blink",
  "berry-pulse"
] as const;
export type AvatarStyle = (typeof avatarStyles)[number];

const specialistStyles = new Map<string, AvatarStyle>([
  ["code", "bean-grin"],
  ["design", "clover-spin"],
  ["ops", "squircle-hop"]
]);

interface AvatarPreference {
  variant: AvatarStyle;
  appearance: RalseiAppearanceConfig;
}

export function readAvatar(storage: Pick<Storage, "getItem">, id: string) {
  const fallback = { variant: specialistStyles.get(id) ?? "ralsei", appearance: undefined };
  try {
    const value: unknown = JSON.parse(storage.getItem("requena.avatar." + id) ?? "null");
    if (!value || typeof value !== "object" || !("variant" in value)) return fallback;
    const variant = avatarStyles.find((style) => style === value.variant);
    const appearance = RalseiAppearanceSchema.safeParse("appearance" in value ? value.appearance : null);
    return { variant: variant ?? fallback.variant, appearance: appearance.data };
  } catch {
    return fallback;
  }
}

export function saveAvatar(storage: Pick<Storage, "setItem">, id: string, value: AvatarPreference) {
  storage.setItem("requena.avatar." + id, JSON.stringify(value));
}
