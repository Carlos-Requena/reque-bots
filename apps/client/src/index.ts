import {
  DEFAULT_RALSEI_APPEARANCE,
  type BotVisualMood,
  type ClientSurfaceTarget,
  type RalseiAppearanceConfig
} from "@requena-bots/shared";

export interface ClientShellDescriptor {
  readonly surface: ClientSurfaceTarget;
  readonly daemonBaseUrl: string;
  readonly defaultAvatar: RalseiAppearanceConfig;
  readonly initialMood: BotVisualMood;
}

export const INITIAL_CLIENT_SHELL: ClientShellDescriptor = {
  surface: "macos-tauri",
  daemonBaseUrl: "http://127.0.0.1:4781",
  defaultAvatar: DEFAULT_RALSEI_APPEARANCE,
  initialMood: "idle"
};
