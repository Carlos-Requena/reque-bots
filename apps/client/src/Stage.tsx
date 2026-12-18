import { styleForModel, type Model } from "./preferences.js";
import { useEffect, useRef, useState } from "react";
import { RotateCcw, MoveHorizontal } from "lucide-react";
import type { BotVisualMood, RalseiAppearanceConfig } from "@requena-bots/shared";
import { moods } from "./preview.js";
import type { SceneState, Speech, StageStatus, mountStage } from "./scene/stage.js";
import type { FaceTuning } from "./scene/companion/faceStyles.js";
import { BotMark } from "./Avatar.js";

function useScene(state: SceneState) {
  const ref = useRef<HTMLCanvasElement>(null);
  const scene = useRef<ReturnType<typeof mountStage>>(null);
  const latest = useRef(state);
  const [status, setStatus] = useState<StageStatus>("loading");
  useEffect(() => {
    latest.current = state;
    scene.current?.update(state);
  }, [state]);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let version = 0;
    function cleanup() {
      version++;
      scene.current?.dispose();
      scene.current = null;
    }
    function start() {
      const current = ++version;
      setStatus("loading");
      void import("./scene/stage.js")
        .then(({ mountStage }) => {
          if (!canvas || current !== version) return;
          scene.current = mountStage(canvas, latest.current, setStatus);
          if (!scene.current) setStatus("offline");
        })
        .catch(() => {
          if (current === version) setStatus("offline");
        });
    }
    function lost(event: Event) {
      event.preventDefault();
      cleanup();
      setStatus("offline");
    }
    canvas.addEventListener("webglcontextlost", lost);
    canvas.addEventListener("webglcontextrestored", start);
    start();
    return () => {
      canvas.removeEventListener("webglcontextlost", lost);
      canvas.removeEventListener("webglcontextrestored", start);
      cleanup();
    };
  }, [state.source, state.model]);
  return { ref, status };
}

export function Stage({
  source,
  model,
  label,
  appearance,
  paused,
  mood,
  face,
  speech = null,
  voice = null,
  onStatus
}: {
  model: Model;
  source: string | null;
  label: string;
  appearance: RalseiAppearanceConfig;
  paused: boolean;
  mood: BotVisualMood;
  face?: FaceTuning | undefined;
  speech?: Speech | null;
  voice?: AnalyserNode | null;
  onStatus?: (status: StageStatus) => void;
}) {
  const [reset, setReset] = useState(0);
  const { ref, status } = useScene({ model, source, appearance, reset, mood, paused, face, speech, voice });
  useEffect(() => onStatus?.(status), [onStatus, status]);
  return (
    <section className="stage" style={{ "--glow": appearance.accentGlowColor } as React.CSSProperties}>
      <canvas
        ref={ref}
        tabIndex={status === "ready" ? 0 : -1}
        aria-hidden={status !== "ready"}
        aria-label={label + ". Drag or use arrow keys to rotate. Double-click or press Home to reset."}
      />
      {status !== "ready" ? (
        <div className="fallback">
          <BotMark mood={mood} variant={styleForModel(model)} appearance={appearance} />
          {status === "invalid" ? (
            <span role="alert">
              {source
                ? "Cannot display this GLB. Choose a model with embedded textures."
                : "This 3D companion could not load. Showing the 2D avatar instead."}
            </span>
          ) : status === "offline" ? (
            "Enable WebGL 2 for 3D."
          ) : (
            "Loading companion…"
          )}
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
