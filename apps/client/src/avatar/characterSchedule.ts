import { useEffect, useReducer } from "react";
import { VIDEO_CHARACTERS, type VideoCharacterId } from "./manifest.js";

export type CharacterSelection = VideoCharacterId | "azusa-auto";

export function isNightHour(date: Date): boolean {
  return date.getHours() >= 21 || date.getHours() < 6;
}

export function defaultCharacterSelection(botId: string): CharacterSelection {
  return botId === "mihari" || botId === "mio" ? botId : "azusa-auto";
}

export function resolveVideoCharacter(selection: CharacterSelection, now = new Date()): VideoCharacterId {
  return selection === "azusa-auto" ? (isNightHour(now) ? "azusa-sleepy" : "azusa") : selection;
}

export function characterIconUrl(characterId: VideoCharacterId): string {
  return VIDEO_CHARACTERS[characterId].basePath + "icon.png";
}

export function useResolvedCharacter(selection: CharacterSelection): VideoCharacterId {
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (selection !== "azusa-auto") return;
    let timer: ReturnType<typeof setTimeout>;
    function schedule() {
      const now = new Date();
      const next = new Date(now);
      next.setHours(now.getHours() < 6 ? 6 : now.getHours() < 21 ? 21 : 30, 0, 0, 0);
      timer = setTimeout(update, next.getTime() - now.getTime());
    }
    function update() {
      clearTimeout(timer);
      refresh();
      schedule();
    }
    schedule();
    document.addEventListener("visibilitychange", update);
    window.addEventListener("focus", update);
    window.addEventListener("pageshow", update);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("focus", update);
      window.removeEventListener("pageshow", update);
    };
  }, [selection]);
  return resolveVideoCharacter(selection);
}
