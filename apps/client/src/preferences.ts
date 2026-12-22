import { defaultCharacterSelection, resolveVideoCharacter, type CharacterSelection } from "./avatar/characterSchedule.js";
import { isVideoCharacterId, type VideoCharacterId } from "./avatar/manifest.js";
import { colors } from "./preview.js";
import {
  DEFAULT_RALSEI_APPEARANCE,
  RalseiAppearanceSchema,
  type RalseiAppearanceConfig
} from "@requena-bots/shared";
import { iosKeychain, pairingOrigin } from "./access.js";
import { daemonOrigin, localDaemon, type Connection } from "./daemonClient.js";
import { clampTuning, DEFAULT_FACE_TUNING, type FaceTuning } from "./scene/companion/faceStyles.js";

export const themes = ["System", "Light", "Dark"] as const;
export type Theme = (typeof themes)[number];

export function readTheme(storage: Pick<Storage, "getItem">): Theme {
  try {
    const value = storage.getItem("requena.theme");
    return themes.find((theme) => theme === value) ?? "System";
  } catch {
    return "System";
  }
}

export function resolveTheme(theme: Theme, dark: boolean) {
  return theme === "System" ? (dark ? "Dark" : "Light") : theme;
}

export function readConnection(storage: Pick<Storage, "getItem">): Connection {
  try {
    const value: unknown = JSON.parse(storage.getItem("requena.daemon") ?? "null");
    if (value && typeof value === "object" && "url" in value && typeof value.url === "string") {
      if ("paired" in value && value.paired === true)
        return iosKeychain() ? { url: pairingOrigin(value.url), paired: true, token: "" } : localDaemon;
      return {
        url: daemonOrigin(value.url),
        token: "token" in value && typeof value.token === "string" ? value.token : ""
      };
    }
  } catch {
    return localDaemon;
  }
  return localDaemon;
}

export function saveConnection(storage: Pick<Storage, "setItem">, connection: Connection, remember: boolean) {
  const saved = connection.paired
    ? connection.sessionOnly || !iosKeychain()
      ? localDaemon
      : { url: pairingOrigin(connection.url), paired: true }
    : { url: daemonOrigin(connection.url), token: remember ? connection.token : "" };
  storage.setItem("requena.daemon", JSON.stringify(saved));
}

export const avatarStyles = [
  "ralsei",
  "megumin",
  "azusa",
  "mio",
  "mihari",
  "mahiro",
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
  ["azusa", "azusa"], ["mihari", "mihari"], ["mio", "mio"]
]);

interface AvatarPreference {
  portrait?: boolean;
  variant: AvatarStyle;
  appearance: RalseiAppearanceConfig;
}

export function readAvatar(storage: Pick<Storage, "getItem">, id: string) {
  const fallback = { variant: specialistStyles.get(id) ?? "ralsei", appearance: undefined, portrait: specialistStyles.has(id) };
  try {
    const value: unknown = JSON.parse(storage.getItem("requena.avatar." + id) ?? "null");
    if (!value || typeof value !== "object" || !("variant" in value)) return fallback;
    const variant = avatarStyles.find((style) => style === value.variant);
    const appearance = RalseiAppearanceSchema.safeParse("appearance" in value ? value.appearance : null);
    if (!variant) return fallback;
    return { variant, appearance: appearance.data, portrait: "portrait" in value && value.portrait === true };
  } catch {
    return fallback;
  }
}

export function saveAvatar(storage: Pick<Storage, "setItem">, id: string, value: AvatarPreference) {
  storage.setItem("requena.avatar." + id, JSON.stringify(value));
}

type CharacterStorage = Pick<Storage, "getItem"> & Partial<Pick<Storage, "setItem">>;

export function readVideoCharacterSelection(storage: CharacterStorage, id: string): CharacterSelection {
  let selection = defaultCharacterSelection(id);
  try {
    const key = "requena.videoCharacter." + id;
    const saved = storage.getItem(key);
    if (saved === "azusa-auto" || isVideoCharacterId(saved)) return saved;
    const legacy = storage.getItem("requena.model." + id);
    if (isVideoCharacterId(legacy)) {
      selection = legacy === "azusa" ? "azusa-auto" : legacy;
      storage.setItem?.(key, selection);
    }
  } catch {
    return selection;
  }
  return selection;
}

export function readVideoCharacter(storage: CharacterStorage, id: string, now?: Date): VideoCharacterId {
  return resolveVideoCharacter(readVideoCharacterSelection(storage, id), now);
}

export function saveVideoCharacterSelection(storage: Pick<Storage, "setItem">, id: string, selection: CharacterSelection) {
  storage.setItem("requena.videoCharacter." + id, selection);
}

export const models = {
  "ralsei-classic": "Ralsei",
  megumin: "Megumin",
  azusa: "Azusa",
  mio: "Mio",
  mihari: "Mihari",
  mahiro: "Mahiro"
} as const;

export type Model = keyof typeof models;

export function isModel(value: string): value is Model {
  return Object.hasOwn(models, value);
}

export function readModel(storage: Pick<Storage, "getItem">, id: string): Model {
  try {
    const value = storage.getItem("requena.model." + id);
    if (value === "ralsei-3d") return "ralsei-classic";
    return value && isModel(value) ? value : "ralsei-classic";
  } catch {
    return "ralsei-classic";
  }
}

export function saveModel(storage: Pick<Storage, "setItem">, id: string, model: Model) {
  storage.setItem("requena.model." + id, model);
}

export async function validateGlb(file: File) {
  if (!/\.glb$/i.test(file.name)) throw new Error("Elige un archivo .glb.");
  if (file.size > 40 * 1024 * 1024) throw new Error("Elige un GLB de hasta 40 MB.");
  const header = new DataView(await file.slice(0, 20).arrayBuffer());
  if (
    header.byteLength !== 20 ||
    header.getUint32(0, true) !== 0x46546c67 ||
    header.getUint32(4, true) !== 2 ||
    header.getUint32(8, true) !== file.size ||
    header.getUint32(16, true) !== 0x4e4f534a ||
    header.getUint32(12, true) < 2 ||
    header.getUint32(12, true) > file.size - 20
  )
    throw new Error("Ese GLB no vale. Tiene que ser glTF 2.0 binario y completo.");
}

export type Character = Exclude<Model, "ralsei-classic">;
export type ProceduralCharacter = "megumin" | "mio";
export const characters: readonly Character[] = ["megumin", "azusa", "mio", "mihari", "mahiro"];

export function isCharacter(value: string): value is Character {
  return characters.some((character) => character === value);
}

export const companionModels = ["azusa", "mihari", "mahiro"] as const;
export type CompanionModel = (typeof companionModels)[number];

export function isCompanionModel(value: string): value is CompanionModel {
  return companionModels.some((model) => model === value);
}

export function isProcedural(value: Character): value is ProceduralCharacter {
  return value === "megumin" || value === "mio";
}

export function styleForModel(model: Model): AvatarStyle {
  return model === "ralsei-classic" ? "ralsei" : model;
}

export function modelForStyle(style: AvatarStyle): Model | null {
  if (style === "ralsei") return "ralsei-classic";
  return isCharacter(style) ? style : null;
}
const uniform = {
  furVariant: "light",
  wearingHat: true,
  robeColor: "#2c384b"
} as const;

export const presets: Record<Model, RalseiAppearanceConfig> = {
  "ralsei-classic": DEFAULT_RALSEI_APPEARANCE,
  megumin: {
    ...uniform,
    hatColor: "#44323b",
    scarfColor: "#f4b942",
    glassesColor: "#c22439",
    robeColor: "#c83232",
    heartColor: "#4a3235",
    accentGlowColor: "#ff9763"
  },
  azusa: {
    ...uniform,
    hatColor: "#b82534",
    scarfColor: "#a6323e",
    glassesColor: "#945036",
    heartColor: "#282932",
    accentGlowColor: "#fc859d"
  },
  mio: {
    ...uniform,
    hatColor: "#5a2a14",
    scarfColor: "#7aa9d6",
    glassesColor: "#53566b",
    heartColor: "#21232b",
    accentGlowColor: "#88bdff"
  },
  mihari: {
    ...uniform,
    hatColor: "#f2b8c6",
    scarfColor: "#eb7d8e",
    glassesColor: "#d9823b",
    robeColor: "#f6f7fb",
    heartColor: "#6b5450",
    accentGlowColor: "#c5a8e0"
  },
  mahiro: {
    ...uniform,
    hatColor: "#3f5a86",
    scarfColor: "#e2707e",
    glassesColor: "#e9a95a",
    robeColor: "#f4f6fb",
    heartColor: "#f2c4c2",
    accentGlowColor: "#ff9fb4"
  }
};

const uniformLabels = {
  robeColor: "Chaqueta",
  scarfColor: "Lazo",
  glassesColor: "Ojos",
  heartColor: "Pelo",
  accentGlowColor: "Aura"
};

export const controls = {
  "ralsei-classic": { variant: "Pelaje", light: "Claro", shadow: "Sombra", accessory: "Sombrero de mago", colors },
  megumin: {
    variant: "Capa",
    light: "Ocaso",
    shadow: "Brasa",
    accessory: "Sombrero de maga",
    colors: {
      ...uniformLabels,
      robeColor: "Túnica",
      hatColor: "Sombrero",
      scarfColor: "Ribete",
      glassesColor: "Rubí"
    }
  },
  azusa: {
    variant: "Uniforme",
    light: "Instituto",
    shadow: "Bis",
    accessory: "Guitarra",
    colors: { ...uniformLabels, hatColor: "Guitarra" }
  },
  mio: {
    variant: "Uniforme",
    light: "Instituto",
    shadow: "Jazz",
    accessory: "Bajo",
    colors: { ...uniformLabels, hatColor: "Bajo" }
  },
  mihari: {
    variant: "Ropa",
    light: "Laboratorio",
    shadow: "De calle",
    accessory: "Tableta",
    colors: { ...uniformLabels, robeColor: "Bata", hatColor: "Tableta", scarfColor: "Lazos" }
  },
  mahiro: {
    variant: "Ropa",
    light: "En casa",
    shadow: "Día vago",
    accessory: "Mechón",
    colors: { ...uniformLabels, robeColor: "Camiseta", hatColor: "Chándal", scarfColor: "Nombre" }
  }
};

function paletteKey(id: string, model: Character) {
  return "requena.palette." + model + "." + id;
}

export function readPalette(storage: Pick<Storage, "getItem">, id: string, model: Character) {
  try {
    const raw: unknown = JSON.parse(storage.getItem(paletteKey(id, model)) ?? "null");
    if (
      raw &&
      typeof raw === "object" &&
      Object.keys(presets[model]).every((key) => Object.hasOwn(raw, key))
    )
      return RalseiAppearanceSchema.safeParse(raw).data ?? presets[model];
  } catch {
    return presets[model];
  }
  return presets[model];
}

export function savePalette(
  storage: Pick<Storage, "setItem">,
  id: string,
  model: Character,
  appearance: RalseiAppearanceConfig
) {
  storage.setItem(paletteKey(id, model), JSON.stringify(appearance));
}

function faceKey(id: string, model: Model) {
  return "requena.face." + model + "." + id;
}

export function readFace(storage: Pick<Storage, "getItem">, id: string, model: Model): FaceTuning {
  try {
    const raw: unknown = JSON.parse(storage.getItem(faceKey(id, model)) ?? "null");
    return raw && typeof raw === "object" ? clampTuning(raw) : DEFAULT_FACE_TUNING;
  } catch {
    return DEFAULT_FACE_TUNING;
  }
}

export function saveFace(storage: Pick<Storage, "setItem">, id: string, model: Model, tuning: FaceTuning) {
  storage.setItem(faceKey(id, model), JSON.stringify(clampTuning(tuning)));
}
