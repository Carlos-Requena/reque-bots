import type { LucideIcon } from "lucide-react";
import { useRef, type CSSProperties } from "react";
import { usePan } from "./motion.js";

export interface TabItem<T extends string> {
  id: T;
  label: string;
  Icon: LucideIcon;
  badge?: number;
}

/** Three icons and one pill that runs between them. The pill can also be dragged. */
export function TabBar<T extends string>({ items, active, select }: {
  items: readonly TabItem<T>[]; active: T; select: (id: T) => void;
}) {
  const bar = useRef<HTMLElement>(null);
  const pill = useRef<HTMLSpanElement>(null);
  const index = Math.max(0, items.findIndex((item) => item.id === active));
  const slot = () => (bar.current?.clientWidth ?? 0) / items.length || 1;
  const held = (dx: number) => Math.min(items.length - 1, Math.max(0, index + dx / slot()));
  usePan(bar, {
    axis: "x",
    move: ({ dx }) => {
      if (!pill.current) return;
      pill.current.style.transition = "none";
      pill.current.style.transform = `translateX(${held(dx) * 100}%) scale(1.06, .9)`;
    },
    end: ({ dx, speedX }) => {
      if (pill.current) pill.current.style.transition = pill.current.style.transform = "";
      const next = items[Math.round(Math.min(items.length - 1, Math.max(0, held(dx) + speedX / slot() * 0.08)))];
      if (next) select(next.id);
    }
  });
  return (
    <nav className="tab-bar" aria-label="Principal" ref={bar}>
      <span className="tab-pill" ref={pill} aria-hidden="true"
        style={{ width: `calc((100% - 12px) / ${items.length})`, "--at": index } as CSSProperties} />
      {items.map(({ id, label, Icon, badge = 0 }) => (
        <button type="button" key={id} aria-current={id === active ? "page" : undefined}
          aria-label={badge ? `${label}, ${badge} pendientes` : label} title={label} onClick={() => select(id)}>
          <Icon />{badge > 0 && <i>{badge > 9 ? "9+" : badge}</i>}
        </button>
      ))}
    </nav>
  );
}
