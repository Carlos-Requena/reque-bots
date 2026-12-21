import { useState } from "react";
import { Maximize2, Minimize2 } from "lucide-react";
import { VIDEO_CHARACTERS } from "./avatar/manifest.js";
import { VideoAvatar } from "./avatar/VideoAvatar.js";
import { BotMark } from "./Avatar.js";
import type { Workspace } from "./useWorkspace.js";

const storageKey = "requena.chat.pipCollapsed";

export function Presence({ w, id }: { w: Workspace; id: string }) {
  const mood = w.selected === id ? w.mood : "idle";
  const waiting = mood === "waiting_approval" || w.approvals.some((a) => a.botId === id);
  const status = waiting ? "Awaiting approval" : mood === "thinking" ? "Thinking" :
    mood === "working" ? "Working" : mood === "error" ? "Error" : "Idle";
  return <small className="presence" data-status={status}><i />{status}</small>;
}

export function Companion({ w, paused, mobile = false }: { w: Workspace; paused: boolean; mobile?: boolean }) {
  const [collapsed, collapse] = useState(() => {
    try {
      return localStorage.getItem(storageKey) === "true";
    } catch {
      return false;
    }
  });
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
