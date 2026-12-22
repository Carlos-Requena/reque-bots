import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { BotProfile, BotVisualMood } from "@requena-bots/shared";
import { BotMark } from "../Avatar.js";
import { VIDEO_CHARACTERS, type VideoCharacterId } from "../avatar/manifest.js";
import type { Workspace } from "../useWorkspace.js";
import { roleOf, tintStyle } from "./cast.js";
import { calm } from "./motion.js";

const FACE_CLIPS = {
  idle: "idle", thinking: "think", working: "think", happy: "happy", waiting_approval: "talk", error: "idle"
} as const satisfies Record<BotVisualMood, string>;

export function facePoster(character: VideoCharacterId) {
  return VIDEO_CHARACTERS[character].basePath + "face.jpg";
}

function useOnScreen<T extends Element>() {
  const ref = useRef<T>(null);
  const [visible, show] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => show(entries.some((entry) => entry.isIntersecting)));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, visible] as const;
}

function FaceClip({ src, settle }: { src: string; settle: () => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [ready, play] = useState(false);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    video.muted = true;
    void video.play().catch(() => undefined);
    return () => video.pause();
  }, []);
  return <video ref={ref} src={src} muted loop playsInline autoPlay preload="auto" aria-hidden="true" data-ready={ready}
    onPlaying={() => { play(true); window.setTimeout(settle, 220); }} />;
}

function LiveFace({ character, mood }: { character: VideoCharacterId; mood: BotVisualMood }) {
  const [ref, visible] = useOnScreen<HTMLSpanElement>();
  const wanted = VIDEO_CHARACTERS[character].basePath + "face-" + FACE_CLIPS[mood] + ".mp4";
  const [clips, setClips] = useState([wanted]);
  if (clips.at(-1) !== wanted) setClips([...clips.filter((clip) => clip !== wanted).slice(-1), wanted]);
  return (
    <span ref={ref} className="face-frame">
      <img src={facePoster(character)} alt="" decoding="async" />
      {visible && !calm() && clips.map((clip) => (
        <FaceClip key={clip} src={clip} settle={() => setClips((old) => old.at(-1) === clip ? [clip] : old)} />
      ))}
    </span>
  );
}

/** The round portrait of a bot. Its clip follows what the bot is doing. */
export function Face({ w, bot, mood = "idle", size = 44, still = false }: {
  w: Workspace; bot: BotProfile; mood?: BotVisualMood; size?: number; still?: boolean;
}) {
  const character = w.portraitFor(bot.id);
  return (
    <span className="face" data-character={character} data-mood={mood}
      style={{ ...tintStyle(roleOf(bot)), "--size": size + "px" } as CSSProperties}>
      {!character ? <BotMark appearance={w.markAppearance(bot)} variant={w.variants.get(bot.id)} botId={bot.id} mood={mood} /> :
        still ? <span className="face-frame"><img src={facePoster(character)} alt="" decoding="async" /></span> :
          <LiveFace character={character} mood={mood} />}
    </span>
  );
}

export function Faces({ w, ids, size = 36 }: { w: Workspace; ids: readonly string[]; size?: number }) {
  return (
    <span className="face-pile">
      {ids.map((id) => {
        const bot = w.bots.find((item) => item.id === id);
        return bot && <Face key={id} w={w} bot={bot} size={size} still />;
      })}
    </span>
  );
}
