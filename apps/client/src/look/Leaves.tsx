import { useRef, useState, type CSSProperties, type ReactNode } from "react";
import { usePan } from "./motion.js";

/** Pages side by side. They follow the finger, and each one mounts the first time it is seen. */
export function Leaves<T extends string>({ names, active, select, children }: {
  names: readonly T[]; active: number; select: (index: number) => void; children: (name: T) => ReactNode;
}) {
  const track = useRef<HTMLDivElement>(null);
  const [opened, visit] = useState<ReadonlySet<number>>(() => new Set([active]));
  if (!opened.has(active)) visit(new Set(opened).add(active));
  const width = () => track.current?.clientWidth || 1;
  const at = (dx: number) => {
    const position = active - dx / width();
    if (position < 0) return position * 0.3;
    const last = names.length - 1;
    return position > last ? last + (position - last) * 0.3 : position;
  };
  usePan(track, {
    axis: "x",
    can: (_dx, _dy, event) => {
      for (let node = event.target instanceof Element ? event.target : null; node && node !== track.current; node = node.parentElement) {
        if (node.matches("input, textarea, select, [data-own-drag]") || node.scrollWidth > node.clientWidth + 4 && getComputedStyle(node).overflowX === "auto")
          return false;
      }
      return true;
    },
    start: () => visit((old) => {
      const next = new Set(old);
      for (const index of [active - 1, active + 1]) if (index >= 0 && index < names.length) next.add(index);
      return next;
    }),
    move: ({ dx }) => {
      if (!track.current) return;
      track.current.style.transition = "none";
      track.current.style.transform = `translate3d(${-at(dx) * 100}%,0,0)`;
    },
    end: ({ dx, speedX }) => {
      if (track.current) track.current.style.transition = track.current.style.transform = "";
      const goal = at(dx) - speedX / width() * 0.18;
      const next = Math.min(names.length - 1, Math.max(0, Math.abs(goal - active) < 0.25 ? active : goal > active ? active + 1 : active - 1));
      if (next !== active) select(next);
    }
  });
  return (
    <div className="leaves">
      <div className="leaves-track" ref={track} style={{ "--at": active } as CSSProperties}>
        {names.map((name, index) => (
          <section key={name} className="leaf" aria-label={name} inert={index !== active} data-active={index === active}>
            {opened.has(index) && children(name)}
          </section>
        ))}
      </div>
    </div>
  );
}
