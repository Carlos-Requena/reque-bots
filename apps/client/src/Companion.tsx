import { useState } from "react";
import { Maximize2, Minimize2 } from "lucide-react";
import { VideoAvatar } from "./avatar/VideoAvatar.js";
import { BotMark } from "./Avatar.js";
import type { Workspace } from "./useWorkspace.js";

const storageKey = "requena.chat.pipCollapsed";

export function Companion({ w, paused, mobile = false }: { w: Workspace; paused: boolean; mobile?: boolean }) {
  const [collapsed, collapse] = useState(() => {
    try {
      return localStorage.getItem(storageKey) === "true";
    } catch {
      return false;
    }
  });
  const video = (
    <VideoAvatar character={w.videoCharacter(w.selected)} paused={paused}
      emotion={w.mood === "happy" ? "happy" : w.mood === "error" ? "sad" : "neutral"}
      isThinking={w.mood === "thinking" || w.mood === "working"}
      isAwaitingConfirmation={w.pending.some((a) => a.botId === w.selected)} />
  );
  if (!mobile) return video;
  return (
    <button className="pip" aria-expanded={!collapsed} aria-label={collapsed ? "Expand avatar" : "Collapse avatar"}
      onClick={() => {
        collapse(!collapsed);
        try {
          localStorage.setItem(storageKey, String(!collapsed));
        } catch {
          w.setError("Avatar preference applies to this session only.");
        }
      }}>
      {collapsed ? <>
        <BotMark character={w.videoCharacter(w.selected)} appearance={w.markAppearance(w.bot)} mood={w.mood} />
        <Maximize2 />
      </> : <>{video}<Minimize2 /></>}
    </button>
  );
}
