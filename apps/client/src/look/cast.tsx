import type { CSSProperties, ReactNode } from "react";
import type { BotProfile } from "@requena-bots/shared";
import type { AvatarStyle } from "../preferences.js";
import type { Workspace } from "../useWorkspace.js";

export const DOLL_IDS = ["azusa", "mio", "mihari", "mahiro", "megumin", "ralsei", "brote"] as const;
export type DollId = (typeof DOLL_IDS)[number];
export type DollMood = "idle" | "think" | "sleep" | "write" | "walk" | "happy";

interface Role {
  tint: string;
  glow: string;
}

const ROLES: Readonly<Record<string, Role>> = {
  azusa: { tint: "#c23b2e", glow: "#ff8a6b" },
  mio: { tint: "#0b7f83", glow: "#5fd9d0" },
  mihari: { tint: "#7a4fd0", glow: "#b99bff" }
};

export const ROOM_ROLE: Role = { tint: "#2f5fd0", glow: "#8fb0ff" };
export const YOU_GLOW = "#ffffff";

function channels(hex: string) {
  const clean = /^#[0-9a-f]{6}$/i.test(hex) ? hex.slice(1) : "5b6484";
  return [0, 2, 4].map((offset) => parseInt(clean.slice(offset, offset + 2), 16));
}

function toHex(values: number[]) {
  return "#" + values.map((value) => Math.round(Math.min(255, Math.max(0, value))).toString(16).padStart(2, "0")).join("");
}

function luminance(values: number[]) {
  const [red = 0, green = 0, blue = 0] = values.map((value) => {
    const share = value / 255;
    return share <= 0.03928 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** Darkens a color until white text on it reaches a contrast of 4.5:1. */
export function legibleTint(hex: string) {
  let values = channels(hex);
  while (1.05 / (luminance(values) + 0.05) < 4.5) values = values.map((value) => value * 0.94 - 1);
  return toHex(values);
}

export function roleOf(bot: Pick<BotProfile, "id" | "appearance">): Role {
  const known = Object.hasOwn(ROLES, bot.id) ? ROLES[bot.id] : undefined;
  if (known) return known;
  const color = bot.appearance.robeColor;
  return { tint: legibleTint(color), glow: toHex(channels(color).map((value) => 150 + value * 0.41)) };
}

export function tintStyle({ tint, glow }: Role): CSSProperties {
  return { "--tint": tint, "--glow": glow } as CSSProperties;
}

export function dollFor(botId: string, variant: AvatarStyle | undefined): DollId {
  return DOLL_IDS.find((id) => id === variant) ?? DOLL_IDS.find((id) => id === botId) ?? "brote";
}

export const dollOf = (w: Pick<Workspace, "variants">, botId: string) => dollFor(botId, w.variants.get(botId));

function Eyes({ x = [16.2, 23.8], y = 18.5, small = false }: { x?: readonly number[]; y?: number; small?: boolean }) {
  const [rx, ry] = small ? [1.3, 1.9] : [1.7, 2.3];
  return (
    <>
      <g className={small ? "doll-eyes ink" : "doll-eyes"}>
        {x.map((cx) => <ellipse key={cx} cx={cx} cy={y} rx={rx} ry={ry} />)}
      </g>
      <g className={small ? "doll-lids ink" : "doll-lids"}>
        {x.map((cx) => <path key={cx} d={`M${cx - 1.9} ${y}q1.9 1.7 3.8 0`} />)}
      </g>
    </>
  );
}

const ART: Record<DollId, ReactNode> = {
  azusa: <>
    <path className="tail l" d="M12.5 15C5 15 1.5 22 3.5 31c5-1.5 9.5-5 11-10Z" />
    <path className="tail r" d="M27.5 15C35 15 38.5 22 36.5 31c-5-1.5-9.5-5-11-10Z" />
    <path className="ear l" d="M10 16 10.4 5q.2-1.9 1.8-1L17.8 9.4Z" />
    <path className="ear r" d="M30 16 29.6 5q-.2-1.9-1.8-1L22.2 9.4Z" />
    <ellipse cx="20" cy="17.5" rx="10.2" ry="9.3" />
    <Eyes />
  </>,
  mio: <>
    <path className="ahoge" d="M19.5 9C17.5 3.5 23 .5 27 4.5" />
    <path d="M9 17.5C9 11 14 7 20 7s11 4 11 10.5V29c-1.5 2-5 2-6 0l-1-4h-8l-1 4c-1 2-4.5 2-6 0Z" />
    <path className="skin" d="M13.5 19c2.5-.3 5-2 6.5-5 1.5 3 4 4.7 6.5 5 0 4-2.8 7-6.5 7s-6.5-3-6.5-7Z" />
    <Eyes x={[17, 23]} y={20.5} small />
  </>,
  mihari: <>
    <path className="tail l" d="M12 19c-6 1-8 6-6 12 4-.5 8-4 9-8Z" />
    <path className="tail r" d="M28 19c6 1 8 6 6 12-4-.5-8-4-9-8Z" />
    <ellipse cx="20" cy="16.5" rx="10.5" ry="9.5" />
    <Eyes y={17.8} />
    <g className="bloom">
      {[[29, 4.7], [32.5, 7.3], [31.2, 11.3], [26.8, 11.3], [25.5, 7.3]].map(([cx, cy]) =>
        <circle key={cx} cx={cx} cy={cy} r="2.5" />)}
      <circle className="pistil" cx="29" cy="8.2" r="1.8" />
    </g>
  </>,
  mahiro: <>
    <path className="ahoge" d="M20 8.5C16 5 18 .8 22 1.6c3.4.7 2.6 4.6-.4 4.2" />
    <path d="M8 18C8 11 13.5 7 20 7s12 4 12 11l1.5 12.5-5-1.7-2.5 2.2-6-2-6 2-2.5-2.2-5 1.7Z" />
    <path className="skin" d="M13 18.5c1.8.4 3.6-.6 4.3-3 1.6 2.6 5.8 3.6 9.7 2.7.3 4.3-2.7 7.8-7 7.8s-7-3.2-7-7.5Z" />
    <Eyes x={[16.7, 23.3]} y={20.7} small />
  </>,
  megumin: <>
    <path d="M9.5 16h21v7.5c0 4-4 6.5-10.5 6.5S9.5 27.5 9.5 23.5Z" />
    <path className="skin" d="M13 18.5h14c0 5-2.8 8.3-7 8.3s-7-3.3-7-8.3Z" />
    <Eyes x={[16.8, 23.2]} y={21.3} small />
    <path className="ear r" d="M11.5 14 21.8 2.3q1.7-1.7 3.7-.4l4.2 2.6-3.4 1.2L29.5 14Z" />
    <path d="M2.5 16.5Q20 8.5 37.5 16.5q-1.5 2.3-4 2-13.5-3-27 0-2.5.3-4-2Z" />
  </>,
  ralsei: <>
    <path className="tail l" d="M11.5 14C5 11.5 1 17 2.5 25.5c5 .8 8.5-3 10-8Z" />
    <path className="tail r" d="M28.5 14C35 11.5 39 17 37.5 25.5c-5 .8-8.5-3-10-8Z" />
    <path className="ear l" d="M13.5 11 11 4.3q-.4-1.8 1.2-1.2 4.3 1.7 5.8 5.7Z" />
    <path className="ear r" d="M26.5 11 29 4.3q.4-1.8-1.2-1.2-4.3 1.7-5.8 5.7Z" />
    <ellipse cx="20" cy="18.5" rx="10" ry="9.5" />
    <Eyes y={18} />
    <g className="specs"><circle cx="16.2" cy="18" r="3.9" /><circle cx="23.8" cy="18" r="3.9" /></g>
  </>,
  brote: <>
    <path className="ear l" d="M19.3 9C12.5 9 10.5 4.5 11.5 1.5c5-.3 8 2.5 8.5 7Z" />
    <path className="ear r" d="M20.7 9c0-5 3.3-7.5 7.8-7 .3 4.2-2.3 7-7.8 7Z" />
    <path d="M20 8c7 0 11.5 4.7 11.5 11.5S27 30 20 30 8.5 26.3 8.5 19.5 13 8 20 8Z" />
    <Eyes y={19} />
  </>
};

/** The small drawn character of a bot. It inherits `--tint` unless `tint` is given. */
export function Doll({ id, mood = "idle", tint, size = 36 }: {
  id: DollId; mood?: DollMood; tint?: string | undefined; size?: number;
}) {
  return (
    <span className="doll" data-doll={id} data-mood={mood} aria-hidden="true"
      style={{ width: size, height: size * 0.8, ...(tint ? { "--tint": tint } : {}) } as CSSProperties}>
      <svg viewBox="0 0 40 32"><g className="nod">{ART[id]}</g></svg>
    </span>
  );
}

const TURTLE_PLATES = "M24 7.5 21 25M37 7l3 18M15 15h31";

export function Turtle() {
  return (
    <svg className="turtle" viewBox="0 0 64 36" aria-hidden="true">
      <path className="fin back" d="M22 24c-6 1-10 5-11 9 6 0 12-3 15-7Z" />
      <path className="fin" d="M40 24c5 2 8 6 8 10-6-1-11-5-13-9Z" />
      <path d="M12 22c-3-1-6-1-8 1 3 2 6 2 9 1Z" />
      <ellipse cx="54" cy="19" rx="7" ry="5.5" />
      <path className="shell" d="M10 23C12 9 23 4 31 4s17 6 18 19c-9 5-30 5-39 0Z" />
      <path className="plates" d={TURTLE_PLATES} />
      <circle className="eye" cx="56" cy="17.5" r="1.3" />
    </svg>
  );
}
