import { useCallback, useState, useSyncExternalStore } from "react";
import { Maximize2, Minimize2 } from "lucide-react";
import { VIDEO_CHARACTERS } from "./avatar/manifest.js";
import { VideoAvatar } from "./avatar/VideoAvatar.js";
import { BotMark } from "./Avatar.js";
import type { Workspace } from "./useWorkspace.js";

const storageKey = "requena.chat.pipCollapsed";

export function useScreen(query: string) {
  const match = typeof window === "undefined" ? null : window.matchMedia(query);
  return useSyncExternalStore(
    (callback) => {
      match?.addEventListener("change", callback);
      return () => match?.removeEventListener("change", callback);
    },
    () => match?.matches ?? false,
    () => false
  );
}

export function useCollapsedPreference(key: string, fallback: boolean, setError: Workspace["setError"]) {
  const [preference, save] = useState(() => {
    try {
      const value = localStorage.getItem(key);
      return value === "true" || value === "false" ? value === "true" : null;
    } catch {
      return null;
    }
  });
  const collapsed = preference ?? fallback;
  const toggle = useCallback(() => {
    save(!collapsed);
    try {
      localStorage.setItem(key, String(!collapsed));
    } catch {
      setError("Layout preference applies to this session only.");
    }
  }, [collapsed, key, setError]);
  return [collapsed, toggle] as const;
}

export function Presence({ w, id }: { w: Workspace; id: string }) {
  const mood = w.selected === id ? w.mood : "idle";
  const waiting = mood === "waiting_approval" || w.approvals.some((a) => a.botId === id);
  const status = waiting ? "Awaiting approval" : mood === "thinking" ? "Thinking" :
    mood === "working" ? "Working" : mood === "error" ? "Error" : "Idle";
  return <small className="presence" data-status={status}><i />{status}</small>;
}

export function Companion({ w, paused, mobile = false }: { w: Workspace; paused: boolean; mobile?: boolean }) {
  const compact = useScreen("(width < 440px)");
  const [collapsed, toggle] = useCollapsedPreference(storageKey, compact, w.setError);
  const character = w.videoCharacter(w.selected);
  const video = (
    <span className="portrait-frame">
      <img src={VIDEO_CHARACTERS[character].basePath + "icon.png"} alt="" />
      <VideoAvatar key={character} character={character} paused={paused}
        emotion={w.mood === "happy" ? "happy" : w.mood === "error" ? "sad" : "neutral"}
        isThinking={w.mood === "thinking" || w.mood === "working"}
        isAwaitingConfirmation={w.pending.some((a) => a.botId === w.selected)} />
    </span>
  );
  if (!mobile) return <>{video}<Presence w={w} id={w.selected} /></>;
  return (
    <button className="pip" aria-expanded={!collapsed} aria-label={collapsed ? "Expand avatar" : "Collapse avatar"}
      onClick={toggle}>
      {collapsed ? <BotMark character={character} appearance={w.markAppearance(w.bot)} mood={w.mood} /> : video}
      <Presence w={w} id={w.selected} />
      {collapsed ? <Maximize2 /> : <Minimize2 />}
    </button>
  );
}
