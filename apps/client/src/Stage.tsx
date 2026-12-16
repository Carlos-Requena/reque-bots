import { useEffect, useRef, useState } from "react";
import {
  AudioLines,
  MessageCircle,
  Mic,
  MicOff,
  RotateCcw,
  Settings2,
  X,
  MoveHorizontal,
  CloudOff
} from "lucide-react";
import { BotVisualMoodSchema, type BotVisualMood, type BotProfile } from "@requena-bots/shared";
import { moods } from "./preview.js";
import type { SceneState, mountStage } from "./scene/stage.js";
import { Avatar } from "./Avatar.js";

function useScene(state: SceneState) {
  const ref = useRef<HTMLCanvasElement>(null);
  const scene = useRef<ReturnType<typeof mountStage>>(null);
  const latest = useRef(state);
  const [status, setStatus] = useState<"loading" | "ready" | "offline">("loading");
  useEffect(() => {
    latest.current = state;
    scene.current?.update(state);
  }, [state]);
  useEffect(() => {
    let mounted = true;
    const canvas = ref.current;
    if (!canvas) return;
    void import("./scene/stage.js")
      .then(({ mountStage }) => {
        if (!mounted) return;
        scene.current = mountStage(canvas, latest.current, setStatus);
        setStatus(scene.current ? "ready" : "offline");
      })
      .catch(() => {
        if (mounted) setStatus("offline");
      });
    return () => {
      mounted = false;
      scene.current?.dispose();
      scene.current = null;
    };
  }, []);
  return { ref, status };
}

export interface MoodProps {
  mood: BotVisualMood;
  onMood: (mood: BotVisualMood) => void;
}

interface Props extends MoodProps {
  bot: BotProfile;
  studio: boolean;
  paused: boolean;
  onChat: () => void;
  chatOpen: boolean;
}

function Activity({ bot, mood, onMood, onChat, chatOpen, studio }: Props) {
  const [muted, mute] = useState(true);
  const [stopped, stop] = useState(false);
  const [settings, show] = useState(false);
  if (studio) return null;
  if (stopped)
    return (
      <button className="resume" onClick={() => stop(false)}>
        <AudioLines /> Start activity
      </button>
    );
  return (
    <div className="activity-wrap">
      {settings && (
        <div className="activity-settings">
          <label>
            Activity mood
            <select value={mood} onChange={(e) => onMood(BotVisualMoodSchema.parse(e.target.value))}>
              {BotVisualMoodSchema.options.map((key) => (
                <option key={key} value={key}>
                  {moods[key].label}
                </option>
              ))}
            </select>
          </label>
          <small>Voice preview only. No audio is recorded.</small>
        </div>
      )}
      {!muted && !settings && <span className="voice-caption">Voice preview · No audio recorded</span>}
      <div className="activity">
        <Avatar appearance={bot.appearance} />
        <div className="wave" aria-hidden="true">
          {Array.from({ length: 19 }, (_, i) => (
            <i
              key={i}
              style={{
                height:
                  (muted ? 17 : 28) *
                    (0.26 + 0.74 * Math.abs(Math.sin(i * 0.65))) *
                    Math.sin(((i + 1) * Math.PI) / 20) +
                  3,
                animationDuration: moods[mood].speed + "s",
                animationDelay: -i * 0.135 + "s"
              }}
            />
          ))}
        </div>
        <button title="Activity settings" aria-expanded={settings} onClick={() => show(!settings)}>
          <Settings2 />
        </button>
        <button title="Toggle team chat" aria-pressed={chatOpen} onClick={onChat}>
          <MessageCircle />
        </button>
        <button
          title={muted ? "Start voice preview" : "Mute voice preview"}
          aria-pressed={!muted}
          onClick={() => mute(!muted)}
        >
          {muted ? <MicOff /> : <Mic />}
        </button>
        <button
          title="Stop activity"
          className="stop"
          onClick={() => {
            stop(true);
            show(false);
            mute(true);
            onMood("idle");
          }}
        >
          <X />
        </button>
      </div>
    </div>
  );
}

export function Stage(props: Props) {
  const { bot, paused, mood } = props;
  const [reset, setReset] = useState(0);
  const { ref, status } = useScene({ appearance: bot.appearance, reset, mood, paused });
  return (
    <section className="stage" style={{ "--glow": bot.appearance.accentGlowColor } as React.CSSProperties}>
      <div className="stars" aria-hidden="true">
        {Array.from({ length: 72 }, (_, i) => (
          <i
            key={i}
            style={{
              left: ((i * 81.6) % 100) + "%",
              top: ((i * i * 9.67) % 100) + "%",
              opacity: 0.12 + 0.44 * Math.abs(Math.sin(i)),
              animationDelay: -i * 0.7 + "s"
            }}
          />
        ))}
      </div>
      <div className="stage-heading">
        <div>
          <h1>{bot.name}</h1>
          <span className={"status " + mood}>
            <i />
            {moods[mood].label}
          </span>
        </div>
        <button title="Reset view" onClick={() => setReset((r) => r + 1)}>
          <RotateCcw />
        </button>
      </div>
      <div className="viewport">
        <canvas
          ref={ref}
          tabIndex={status === "ready" ? 0 : -1}
          aria-hidden={status !== "ready"}
          aria-label="Ralsei-Bot. Drag or use left and right arrows to rotate. Double-click or press Home to reset."
        />
        {status !== "ready" && (
          <div className="fallback">
            <Avatar appearance={bot.appearance} />
            {status === "offline" ? (
              <>
                <CloudOff />
                3D unavailable. Enable WebGL 2 to rotate your bot.
              </>
            ) : (
              "Loading companion…"
            )}
          </div>
        )}
      </div>
      <div className="stage-foot">
        {status === "ready" && (
          <span className="hint">
            <MoveHorizontal /> Drag to rotate
          </span>
        )}
        <Activity {...props} />
      </div>
    </section>
  );
}
