import {
  DEFAULT_RALSEI_APPEARANCE,
  DEFAULT_SPECIALIST_FLEET,
  type BotVisualMood,
  type RalseiAppearanceConfig
} from "@requena-bots/shared";
import type { AvatarStyle } from "./preferences.js";

const shapes = {
  "circle-pop": ["#93663a", "M32 5a27 27 0 1 1 0 54 27 27 0 1 1 0-54"],
  "squircle-hop": ["#e73e43", "M32 5C53 5 59 11 59 32S53 59 32 59 5 53 5 32 11 5 32 5Z"],
  "teardrop-peek": ["#e96f2c", "M25 6Q32-2 39 6L53 23A25 25 0 1 1 11 23Z"],
  "dome-squash": ["#ef9b36", "M5 47C5 23 17 10 32 10S59 23 59 47Q59 53 55 54Q32 58 9 54Q5 53 5 47Z"],
  "capsule-rock": ["#59c477", "M22 12H42A20 20 0 0 1 42 52H22A20 20 0 0 1 22 12Z"],
  "clover-spin": ["#52b7a4", "M32 10C47-1 65 17 54 32C65 47 47 65 32 54C17 65-1 47 10 32C-1 17 17-1 32 10Z"],
  "bean-grin": ["#3b7ff4", "M9 16C9 1 55 1 55 16V48C55 63 9 63 9 48Z"],
  "oval-blink": ["#855af3", "M4 34C4 19 17 7 32 7S60 19 60 34C60 48 48 58 32 58S4 48 4 34Z"],
  "berry-pulse": ["#e84397", "M5 32C5 17 17 5 32 5S59 17 59 32 47 59 32 59 5 47 5 32Z"]
} satisfies Record<Exclude<AvatarStyle, "ralsei">, [string, string]>;

function Eyes({ spacing = 8 }: { spacing?: number }) {
  return (
    <g className="gaze">
      {[32 - spacing, 32 + spacing].map((x) => (
        <g key={x} transform={`translate(${x} 32)`}>
          <rect className="pupil" x="-3.3" y="-7.4" width="6.6" height="14.8" rx="3.3" fill="currentColor" />
          <path
            className="arch"
            d="M-4 1C-4-5 4-5 4 1"
            stroke="currentColor"
            strokeWidth="5.6"
            strokeLinecap="round"
            fill="none"
          />
        </g>
      ))}
    </g>
  );
}

function Ralsei({ appearance: a }: { appearance: RalseiAppearanceConfig }) {
  const shadow = a.furVariant === "shadow";
  const fur = shadow ? "#363441" : "#fffcf6";
  const ink = shadow ? "#fff" : "#292335";
  return (
    <g color={ink} transform={a.wearingHat ? "translate(1 7) scale(.97 .9)" : undefined}>
      <path d="M14 56Q16 46 32 46T50 56Q45 62 32 62T14 56" fill={a.robeColor} />
      <path d="M15 46Q32 50 49 46Q53 51 48 55Q32 61 16 55Q11 51 15 46" fill={a.scarfColor} />
      {!a.wearingHat && (
        <path fill="#fa92a4" d="M14 22Q9 11 22 3Q19 11 27 17ZM50 22Q55 11 42 3Q45 11 37 17Z" />
      )}
      <path
        fill={fur}
        stroke="#292335"
        strokeOpacity=".22"
        strokeWidth="1.25"
        d="M19 16Q24 14 29 8Q28 12 37 13L39 10L45 16C57 17 64 36 62 44Q59 53 51 44C44 55 20 55 13 44Q5 53 2 44C0 36 7 17 19 16Z"
      />
      {a.wearingHat && (
        <path
          fill={a.hatColor}
          d="M2 21Q2 18 13 15Q19 2 32-5Q38-8 47 0Q48 2 44 2L38 2Q46 8 51 15Q62 17 62 21Q62 24 48 23Q32 21 16 23Q2 24 2 21"
        />
      )}
      <g transform="translate(0 1)" stroke={a.glassesColor} strokeWidth="2.6" fill="none">
        <circle cx="22" cy="32" r="9" />
        <circle cx="42" cy="32" r="9" />
        <path d="M31 32h2" />
      </g>
      <g transform="translate(0 33) scale(1 .72) translate(0 -32)">
        <Eyes spacing={10} />
      </g>
      <path d="M28 44q2 3 4 0q2 3 4 0" fill="none" stroke={ink} strokeWidth="1.9" strokeLinecap="round" />
    </g>
  );
}

interface MarkProps {
  appearance: RalseiAppearanceConfig;
  variant?: AvatarStyle | undefined;
  botId?: string;
  mood?: BotVisualMood;
}

export function BotMark({ appearance, variant = "ralsei", botId, mood = "idle" }: MarkProps) {
  const preset =
    DEFAULT_SPECIALIST_FLEET.find((b) => b.id === botId)?.appearance ?? DEFAULT_RALSEI_APPEARANCE;
  const shape = variant === "ralsei" ? null : shapes[variant];
  const color = shape && appearance.robeColor === preset.robeColor ? shape[0] : appearance.robeColor;
  const light =
    parseInt(color.slice(1, 3), 16) * 0.299 +
    parseInt(color.slice(3, 5), 16) * 0.587 +
    parseInt(color.slice(5), 16) * 0.114;
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true" className={`mark ${variant}`} data-mood={mood}>
      <g className="temper">
        <g className="motion" style={{ animationName: variant }}>
          {shape ? (
            <g color={light < 88 ? "white" : "#1f1c20"}>
              <path d={shape[1]} fill={color} />
              <Eyes />
            </g>
          ) : (
            <Ralsei appearance={appearance} />
          )}
        </g>
      </g>
    </svg>
  );
}
