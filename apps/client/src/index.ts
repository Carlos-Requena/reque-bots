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

/**
 * Placeholder boundary entry point. Visual UI and the 3D Ralsei-Bot scene are
 * exclusively designed and implemented by GPT-6.3 Astra (high) starting in Step 2.
 */
export const INITIAL_CLIENT_SHELL: ClientShellDescriptor = {
  surface: "macos-tauri",
  daemonBaseUrl: "http://127.0.0.1:4781",
  defaultAvatar: DEFAULT_RALSEI_APPEARANCE,
  initialMood: "idle"
};
