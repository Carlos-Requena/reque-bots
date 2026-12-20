import { characterIconUrl } from "./avatar/characterSchedule.js";
import type { VideoCharacterId } from "./avatar/manifest.js";
import {
  DEFAULT_RALSEI_APPEARANCE,
  DEFAULT_SPECIALIST_FLEET,
  type BotVisualMood,
  type RalseiAppearanceConfig
} from "@requena-bots/shared";
import { isCharacter, type AvatarStyle, type Character } from "./preferences.js";

const silhouettes: Record<Character, string> = {
  megumin: "M11 23Q32 8 53 23L55 43L50 40L49 51L14 51L9 39L6 42Z",
  azusa: "M17 20C-4 9 10 42 1 54Q8 52 11 34L14 48H50L53 34Q56 52 63 54C54 42 68 9 47 20Z",
  mio: "M10 28C9 -1 55 -1 54 28L59 56L53 52L53 59L13 59L10 53L5 56Z",
  mihari: "M20 17C2 -3 8 34 1 46L7 43L9 50L15 34V46H49V34L55 50L57 43L63 46C56 34 62 -3 44 17Z",
  mahiro: "M14 18C-2 16 4 40 0 52L6 49L5 57L12 50L14 58L50 58L52 50L59 57L58 49L64 52C60 40 66 16 50 18Z"
};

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
} satisfies Record<Exclude<AvatarStyle, "ralsei" | Character>, [string, string]>;

function shadeHex(hex: string, factor: number) {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return hex;
  const channel = (offset: number) =>
    Math.max(0, Math.min(255, Math.round(parseInt(clean.slice(offset, offset + 2), 16) * factor)))
      .toString(16)
      .padStart(2, "0");
  return "#" + channel(0) + channel(2) + channel(4);
}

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

function Chibi({ variant, appearance: a }: { variant: Character; appearance: RalseiAppearanceConfig }) {
  const alternate = a.furVariant === "shadow";
  const hair = a.heartColor;
  const ribbon = a.scarfColor;
  const wizard = variant === "megumin";
  const lab = variant === "mihari";
  const home = variant === "mahiro";
  const outfit = wizard
    ? a.robeColor
    : lab
      ? alternate
        ? "#e2859b"
        : a.robeColor
      : alternate
        ? shadeHex(a.robeColor, 0.71)
        : a.robeColor;
  return (
    <g className="portrait" color="#342033">
      <path d={silhouettes[variant]} fill={hair} />
      <path d="M17 59Q19 47 32 47T47 59Q32 64 17 59" fill={outfit} />
      <path d="M32 54Q18 45 21 59L32 56Q46 64 43 50Z" fill={ribbon} />
      <circle cx="32" cy="55" r="3" fill={wizard ? a.scarfColor : ribbon} />
      <path d="M11 30C9 0 55 0 53 30L50 46Q32 55 14 46Z" fill={hair} />
      <ellipse cx="32" cy="34" rx="18.5" ry="17" fill="#ffe0cc" />
      <path d="M16 40h4m24 0h4" stroke="#f59d9c" strokeWidth="3" strokeLinecap="round" />
      <g transform="translate(0 11) scale(1 .76)">
        <Eyes spacing={8.5} />
      </g>
      <path d="M29 44Q32 47 35 44" fill="none" stroke="#9e5153" strokeWidth="1.8" strokeLinecap="round" />
      <path
        d={
          variant === "mio"
            ? "M12 41Q6 10 32 10T52 41Q46 23 34 15L37 26L30 17L25 27L25 21Q17 34 12 41"
            : "M13 44Q5 9 31 9Q58 9 51 45Q48 25 40 20L40 27L35 23L34 32Q26 26 25 20L22 28L21 23Q16 28 13 44"
        }
        fill={hair}
      />
      <path
        d="M18 18Q22 14 25 14M29 13h1"
        fill="none"
        stroke="white"
        opacity=".24"
        strokeWidth="3"
        strokeLinecap="round"
      />
      {wizard && a.wearingHat && (
        <>
          <path
            d="M2 25L14 19L23 10L11 12L33 2Q40 0 51 19L62 25Q32 21 2 25"
            fill={a.hatColor}
            stroke={ribbon}
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
          <path
            d="M15 19L20 13L26 18L32 12L38 18L44 13L50 19"
            fill={a.glassesColor}
            stroke={ribbon}
            strokeWidth="2.5"
          />
        </>
      )}
      {wizard && (
        <>
          <path d="M34 28H48V37L41 43L34 37Z" fill={a.glassesColor} stroke={ribbon} strokeWidth="1.5" />
          <path d="M41 30V39M37 33H45" stroke="#fff3cd" strokeWidth="2" />
        </>
      )}
      {home && a.wearingHat && (
        <path d="M31 11C25 1 36-4 40 3C41 6 37 8 35 5C34 2 30 4 33 10Z" fill={hair} />
      )}
      {home && <rect x="27" y="51" width="10" height="4" rx="1" fill={ribbon} />}
      {lab && (
        <>
          <path d="M6 17L15 12L12 24ZM58 17L49 12L52 24Z" fill={ribbon} />
          <rect
            x="32"
            y="13"
            width="12"
            height="6"
            rx="3"
            transform="rotate(-16 38 16)"
            stroke="#e5ba83"
            strokeWidth="2.6"
            fill="none"
          />
        </>
      )}
    </g>
  );
}

interface MarkProps {
  character?: VideoCharacterId | undefined;
  appearance: RalseiAppearanceConfig;
  variant?: AvatarStyle | undefined;
  botId?: string;
  mood?: BotVisualMood;
}

export function BotMark({ character, appearance, variant = "ralsei", botId, mood = "idle" }: MarkProps) {
  if (character) return (
    <span className="mark character-portrait" data-character={character} data-mood={mood}>
      <img src={characterIconUrl(character)} alt="" decoding="async" />
    </span>
  );
  const preset =
    DEFAULT_SPECIALIST_FLEET.find((b) => b.id === botId)?.appearance ?? DEFAULT_RALSEI_APPEARANCE;
  const shape = variant === "ralsei" || isCharacter(variant) ? null : shapes[variant];
  const color = shape && appearance.robeColor === preset.robeColor ? shape[0] : appearance.robeColor;
  const light =
    parseInt(color.slice(1, 3), 16) * 0.299 +
    parseInt(color.slice(3, 5), 16) * 0.587 +
    parseInt(color.slice(5, 7), 16) * 0.114;
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true" className={`mark ${variant}`} data-mood={mood}>
      <g className="temper">
        <g className="motion" style={{ animationName: variant }}>
          {isCharacter(variant) ? (
            <Chibi variant={variant} appearance={appearance} />
          ) : shape ? (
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
