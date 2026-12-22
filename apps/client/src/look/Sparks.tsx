import type { CSSProperties } from "react";
import type { VideoCharacterId } from "../avatar/manifest.js";

const NOTE = <path d="M9 17V5.5L19 3.5V15M9 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0ZM19 15a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z" />;
const FLOWER = <path d="M12 9.2a3.6 3.6 0 1 0-3.3-2.4 3.6 3.6 0 1 0 .3 5.7 3.6 3.6 0 1 0 6 0 3.6 3.6 0 1 0 .3-5.7A3.6 3.6 0 1 0 12 9.2Z" />;

/** What flies out when a character is touched: notes for the musicians and flowers for Mihari. */
export function Sparks({ character }: { character: VideoCharacterId }) {
  const flower = character === "mihari";
  return (
    <div className="sparks" aria-hidden="true">
      {[-2, -1, 0, 1, 2].map((at) => (
        <svg key={at} viewBox="0 0 24 24" data-flower={flower} style={{ "--at": at } as CSSProperties}>{flower ? FLOWER : NOTE}</svg>
      ))}
    </div>
  );
}
