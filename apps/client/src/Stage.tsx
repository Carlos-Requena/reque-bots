import { useEffect, useRef, useState } from "react";
import { RotateCcw, MoveHorizontal } from "lucide-react";
import type { BotVisualMood, RalseiAppearanceConfig } from "@requena-bots/shared";
import { moods } from "./preview.js";
import type { SceneState, mountStage } from "./scene/stage.js";
import { BotMark } from "./Avatar.js";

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

export function Stage({
  appearance,
  paused,
  mood
}: {
  appearance: RalseiAppearanceConfig;
  paused: boolean;
  mood: BotVisualMood;
}) {
  const [reset, setReset] = useState(0);
  const { ref, status } = useScene({ appearance, reset, mood, paused });
  return (
    <section className="stage" style={{ "--glow": appearance.accentGlowColor } as React.CSSProperties}>
      <canvas
        ref={ref}
        tabIndex={status === "ready" ? 0 : -1}
        aria-hidden={status !== "ready"}
        aria-label="Ralsei-Bot. Drag or use arrow keys to rotate. Double-click or press Home to reset."
      />
      {status !== "ready" ? (
        <div className="fallback">
          <BotMark mood={mood} appearance={appearance} />
          {status === "offline" ? "Enable WebGL 2 for 3D." : "Loading companion…"}
        </div>
      ) : (
        <>
          <button type="button" className="icon" title="Reset view" onClick={() => setReset((r) => r + 1)}>
            <RotateCcw />
          </button>
          <small>
            <MoveHorizontal /> Drag to rotate
          </small>
        </>
      )}
      <span className="mood">{moods[mood]}</span>
    </section>
  );
}
