import type { CSSProperties, ReactNode } from "react";
import { VIDEO_CHARACTERS, type VideoCharacterId } from "../avatar/manifest.js";

/**
 * How a clip is cut. `ratio` is the width over the height of the part that is shown, measured from its
 * top edge, and `center` is where the character stands, as a share of that width.
 */
export interface Framing {
  ratio: number;
  center: number;
  width: number;
  sink: number;
  soft: string;
  tone: string;
  ceiling: string;
}

const FRAMING: Readonly<Record<VideoCharacterId, Framing>> = {
  azusa: { ratio: 982 / 1080, center: 0.487, width: 430, sink: 0, soft: "0% 14% 88% 100%", tone: "#6b4028", ceiling: "2.5%" },
  "azusa-sleepy": { ratio: 718 / 1080, center: 0.59, width: 300, sink: 0, soft: "0% 12% 90% 100%", tone: "#5f6f8d", ceiling: "5%" },
  mio: { ratio: 1192 / 1736, center: 0.4, width: 370, sink: 0, soft: "0% 12% 90% 100%", tone: "#7fb3ab", ceiling: "5%" },
  mihari: { ratio: 1780 / 1164, center: 0.505, width: 660, sink: 56, soft: "8% 20% 80% 92%", tone: "#efe4ea", ceiling: "2.5%" }
};

/** The room of the character, much wider than the clip, so that its edges never show. */
export function Wall({ character }: { character: VideoCharacterId }) {
  return <img className="stand-wall" src={VIDEO_CHARACTERS[character].basePath + "room.jpg"} alt="" decoding="async" />;
}

/** The numbers that place a clip and melt its borders, as CSS variables. */
export function framingStyle(character: VideoCharacterId) {
  const { ratio, center, width, sink, soft, tone, ceiling } = FRAMING[character];
  const [a, b, c, d] = soft.split(" ");
  return {
    "--ratio": ratio, "--center": center, "--stand": width + "px", "--sink": sink + "px", "--tone": tone, "--ceiling": ceiling,
    "--fade": `linear-gradient(90deg, #0000 ${a}, #000 ${b}, #000 ${c}, #0000 ${d})`
  } as CSSProperties;
}

/** The character in its own room, which fades into whatever is around it. */
export function Stand({ character, children, onTouch }: {
  character: VideoCharacterId; children: ReactNode; onTouch?: (() => void) | undefined;
}) {
  return (
    <div className="scene" data-character={character} onClick={onTouch} style={framingStyle(character)}>
      <div className="stand" key={character}>
        <Wall character={character} />
        <div className="stand-reel">{children}</div>
      </div>
    </div>
  );
}
