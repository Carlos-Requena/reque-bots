import { useState } from "react";
import { BotVisualMoodSchema, type RalseiAppearanceConfig } from "@requena-bots/shared";
import {
  Armchair,
  Brain,
  Zap,
  Smile,
  TriangleAlert,
  Clock3,
  SlidersHorizontal,
  RotateCcw,
  WandSparkles
} from "lucide-react";
import { colors, moods } from "./preview.js";
import type { MoodProps } from "./Stage.js";

const icons = {
  idle: Armchair,
  thinking: Brain,
  working: Zap,
  waiting_approval: Clock3,
  happy: Smile,
  error: TriangleAlert
};
interface Props extends MoodProps {
  appearance: RalseiAppearanceConfig;
  change: (patch: Partial<RalseiAppearanceConfig>) => void;
  restore: () => void;
}

export function Studio({ appearance, change, restore, mood, onMood }: Props) {
  const [tab, setTab] = useState("Style");
  return (
    <section className="studio pane">
      <div className="panel-title">
        <SlidersHorizontal />
        <h2>Customize</h2>
        <div className="segment studio-tabs">
          {["Style", "Colors", "Mood"].map((name) => (
            <button key={name} aria-pressed={tab === name} onClick={() => setTab(name)}>
              {name}
            </button>
          ))}
        </div>
        <button onClick={restore} title="Restore preset">
          <RotateCcw />
        </button>
      </div>
      <div className="controls" data-tab={tab}>
        <h3>Fur</h3>
        <div className="segment fur">
          {(["light", "shadow"] as const).map((f) => (
            <button
              key={f}
              onClick={() => change({ furVariant: f })}
              aria-pressed={appearance.furVariant === f}
            >
              <i className={f} />
              {f === "light" ? "Light" : "Shadow"}
            </button>
          ))}
        </div>
        <button
          className="hat"
          role="switch"
          aria-checked={appearance.wearingHat}
          onClick={() => change({ wearingHat: !appearance.wearingHat })}
        >
          <WandSparkles /> Wizard hat <i />
        </button>
        <h3>Colors</h3>
        <div className="colors">
          {(Object.keys(colors) as (keyof typeof colors)[]).map((key) => (
            <label key={key}>
              <i style={{ background: appearance[key] }} />
              {colors[key]}
              <input
                type="color"
                value={appearance[key]}
                onChange={(e) => change({ [key]: e.target.value })}
              />
            </label>
          ))}
        </div>
        <h3>Mood</h3>
        <div className="moods">
          {BotVisualMoodSchema.options.map((key) => {
            const Icon = icons[key];
            return (
              <button
                key={key}
                aria-pressed={mood === key}
                title={moods[key].label}
                onClick={() => onMood(key)}
              >
                <Icon />
                {key === "waiting_approval" ? "Approval" : moods[key].label}
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
