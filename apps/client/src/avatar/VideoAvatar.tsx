import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AvatarOverlays } from "./AvatarOverlays.js";
import {
  FALLBACK_IDLE_CLIP, VIDEO_CHARACTERS, clipUrl, posterUrl, resolveClipScale, type VideoCharacterId
} from "./manifest.js";
import {
  DEFAULT_IDLE_COOLDOWN_MS, pickNextClip, resolveAvatarTarget, resolvePlaybackRate,
  type AvatarSignal, type AvatarTarget
} from "./stateMachine.js";
import "./videoAvatar.css";

export interface AvatarPlaybackInfo extends Pick<AvatarTarget, "mode" | "overlay"> {
  clip: string;
  layer: "A" | "B";
  poolCount: number;
  playbackRate: number;
  cooldown: "off" | "running" | "elapsed";
}

export interface VideoAvatarProps extends Partial<AvatarSignal> {
  character: VideoCharacterId;
  emotion: AvatarSignal["emotion"];
  idleCooldownMs?: number;
  paused?: boolean;
  variant?: "dock" | "call" | "stage";
  containerStyle?: "framed" | "floating";
  hairClipSide?: "none" | "left" | "right" | "both";
  label?: string;
  onTelemetry?: ((info: AvatarPlaybackInfo) => void) | undefined;
}

const motionQuery = "(prefers-reduced-motion: reduce)";
function subscribeMotion(update: () => void) {
  const media = window.matchMedia(motionQuery);
  media.addEventListener("change", update);
  return () => media.removeEventListener("change", update);
}
const reducedMotion = () => window.matchMedia(motionQuery).matches;

interface Playing {
  character: VideoCharacterId;
  clip: string;
  slot: 0 | 1;
  target: AvatarTarget;
}

function play(video: HTMLVideoElement, paused: boolean) {
  video.autoplay = !paused;
  if (paused) video.pause();
  else void video.play().catch(() => {});
}

export function VideoAvatar({
  character, emotion, isThinking = false, isSpeaking = false, isSpeechPaused = false,
  isAwaitingConfirmation = false, idleCooldownMs = DEFAULT_IDLE_COOLDOWN_MS,
  paused = false, variant = "dock", containerStyle = "framed", hairClipSide = "none",
  label, onTelemetry
}: VideoAvatarProps) {
  const reduced = useSyncExternalStore(subscribeMotion, reducedMotion, () => false);
  const stopped = paused || reduced;
  const signal = useMemo(() => ({
    character, emotion, isThinking, isSpeaking, isSpeechPaused, isAwaitingConfirmation
  }), [character, emotion, isThinking, isSpeaking, isSpeechPaused, isAwaitingConfirmation]);
  const cooldownKey = useMemo(() => ({
    character, emotion, isThinking, isSpeaking, isAwaitingConfirmation
  }), [character, emotion, isThinking, isSpeaking, isAwaitingConfirmation]);
  const [cooled, setCooled] = useState<typeof cooldownKey>();
  const cooling = !isThinking && !isSpeaking && !isAwaitingConfirmation && emotion !== "neutral";
  const cooldown = !cooling ? "off" : cooled === cooldownKey ? "elapsed" : "running";
  useEffect(() => {
    if (!cooling) return;
    const timer = setTimeout(() => setCooled(cooldownKey), idleCooldownMs);
    return () => clearTimeout(timer);
  }, [cooldownKey, cooling, idleCooldownMs]);

  const first = useRef<HTMLVideoElement>(null);
  const second = useRef<HTMLVideoElement>(null);
  const active = useRef<Playing | null>(null);
  const lastSpeech = useRef<string | null>(null);
  const [failed, setFailed] = useState(new Map<VideoCharacterId, ReadonlySet<string>>());
  const [info, setInfo] = useState<AvatarPlaybackInfo>();
  useEffect(() => {
    if (info) onTelemetry?.(info);
  }, [info, onTelemetry]);
  useLayoutEffect(() => {
    lastSpeech.current = null;
  }, [character]);

  useLayoutEffect(() => {
    if (!first.current || !second.current) return;
    const slots = [first.current, second.current] as const;
    const previous = active.current;
    const target = resolveAvatarTarget(character, signal, {
      previous: previous?.target, cooldownElapsed: cooldown === "elapsed", failedClips: failed.get(character)
    });
    let epoch = 0;
    let frame = 0;
    let fade: ReturnType<typeof setTimeout> | undefined;
    let pending: HTMLVideoElement | undefined;

    function watchEnd() {
      const current = active.current;
      if (!current || stopped || target.pool.length < 2) return;
      const video = slots[current.slot];
      if (video.ended || (video.duration > 0 && video.duration - video.currentTime <= 0.2)) load(true);
      else frame = requestAnimationFrame(watchEnd);
    }

    function activate(next: Playing, rotation: boolean) {
      const incoming = slots[next.slot];
      const outgoing = slots[next.slot === 0 ? 1 : 0];
      const duration = reduced ? 0 : rotation ? 180 : target.crossfadeMs;
      const switched = active.current?.slot !== next.slot;
      incoming.loop = target.pool.length === 1;
      incoming.playbackRate = resolvePlaybackRate(target.playbackRate, rotation);
      incoming.style.objectPosition = VIDEO_CHARACTERS[character].objectPosition;
      incoming.style.setProperty("--clip-scale", String(resolveClipScale(character, next.clip, target.scale)));
      play(incoming, stopped);
      if (switched) {
        incoming.style.animation = "";
        incoming.style.animationDuration = active.current ? duration + "ms" : "0ms";
        incoming.dataset.layer = "front";
        outgoing.dataset.layer = "back";
        fade = setTimeout(() => {
          outgoing.pause();
          outgoing.dataset.layer = "hidden";
        }, duration);
      }
      active.current = next;
      if (target.clipKind === "talking") lastSpeech.current = next.clip;
      setInfo({
        clip: next.clip, layer: next.slot === 0 ? "A" : "B", poolCount: target.pool.length,
        mode: target.mode, playbackRate: incoming.playbackRate, overlay: target.overlay, cooldown
      });
      if (!stopped && target.pool.length > 1) frame = requestAnimationFrame(watchEnd);
    }

    function load(rotation: boolean) {
      const request = ++epoch;
      const slot = active.current?.slot === 0 ? 1 : 0;
      const incoming = slots[slot];
      const clip = pickNextClip(target.pool, target.clipKind === "talking" ? lastSpeech.current : active.current?.clip ?? null);
      pending = incoming;
      clearTimeout(fade);
      incoming.pause();
      incoming.dataset.layer = "hidden";
      incoming.autoplay = !stopped;
      incoming.muted = true;
      const { character: owner, clip: buffered } = incoming.dataset;
      incoming.dataset.character = character;
      if (owner === character && buffered === clip && incoming.readyState >= 2) incoming.currentTime = 0;
      else {
        incoming.dataset.clip = clip;
        incoming.src = clipUrl(character, clip);
      }
      function ready() {
        if (request !== epoch || incoming.readyState < 2 || pending !== incoming) return;
        pending = undefined;
        incoming.onloadeddata = incoming.oncanplay = null;
        activate({ slot, clip, character, target }, rotation);
      }
      incoming.onloadeddata = incoming.oncanplay = ready;
      ready();
    }

    if (previous && stopped) slots[previous.slot].pause();
    if (target.pool.length) {
      if (previous?.character === character && target.pool.includes(previous.clip) && !slots[previous.slot].ended) {
        activate({ ...previous, target }, false);
      } else load(false);
    }
    return () => {
      epoch++;
      if (frame) cancelAnimationFrame(frame);
      clearTimeout(fade);
      if (pending) {
        pending.onloadeddata = pending.oncanplay = null;
        pending.autoplay = false;
      }
      const shown = active.current;
      if (shown) slots[shown.slot].style.animation = "none";
      const back = slots[shown?.slot === 0 ? 1 : 0];
      back.pause();
      back.dataset.layer = "hidden";
    };
  }, [character, signal, cooldown, stopped, reduced, failed]);

  function fail(video: HTMLVideoElement) {
    const { clip, character: owner } = video.dataset;
    if (!clip || owner !== character) return;
    setFailed((prior) => {
      const clips = new Set(prior.get(character));
      if (clips.has(clip)) return prior;
      return new Map(prior).set(character, clips.add(clip));
    });
  }

  const posterFraming = {
    objectPosition: VIDEO_CHARACTERS[character].objectPosition,
    "--clip-scale": resolveClipScale(character, FALLBACK_IDLE_CLIP)
  };
  const displayed = info ?? resolveAvatarTarget(character, signal);
  return (
    <div className="video-avatar" data-variant={variant} data-style={containerStyle} data-hair={hairClipSide}
      data-character={character} data-mode={displayed.mode} role="img" aria-label={label ?? VIDEO_CHARACTERS[character].name}>
      <div className="avatar-motion" data-paused={stopped}>
        <img key={character} src={posterUrl(character)} alt="" decoding="sync" style={posterFraming} />
        {[first, second].map((ref, index) => (
          <video key={index} ref={ref} playsInline muted autoPlay preload="auto" aria-hidden="true"
            onError={(event) => fail(event.currentTarget)} />
        ))}
      </div>
      {displayed.overlay && <AvatarOverlays overlay={displayed.overlay} />}
    </div>
  );
}
