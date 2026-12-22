import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { clamp, mix, Spring, usePan } from "./motion.js";

interface Box {
  x: number;
  y: number;
  size: number;
}

function boxOf(node: Element | null | undefined, frame: DOMRect): Box | null {
  const rect = node?.getBoundingClientRect();
  return rect && rect.width ? { x: rect.left - frame.left, y: rect.top - frame.top, size: rect.width } : null;
}

/**
 * Two screens on a phone: the list and, over it, the open chat. The face of the row flies to the
 * header of the chat. Dragging the chat to the right goes back, and the finger can change its mind.
 */
export function Stack({ open, rowId, home, chat, close, face, locked }: {
  open: boolean; rowId: string; home: ReactNode; chat: (settled: boolean) => ReactNode; close: () => void; face: ReactNode; locked: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const homeRef = useRef<HTMLDivElement>(null);
  const chatRef = useRef<HTMLDivElement>(null);
  const flyer = useRef<HTMLDivElement>(null);
  const shade = useRef<HTMLDivElement>(null);
  const path = useRef<{ from: Box; to: Box } | null>(null);
  const [present, keep] = useState(open);
  const [settled, settle] = useState(open);
  if (open && !present) keep(true);

  function measure() {
    const frame = root.current?.getBoundingClientRect();
    if (!frame) return;
    const row = Array.from(homeRef.current?.querySelectorAll<HTMLElement>("[data-row]") ?? [])
      .find((node) => node.dataset.row === rowId);
    const from = boxOf(row?.querySelector(".face"), frame);
    const slot = chatRef.current?.querySelector("[data-slot] .face");
    const rest = (node: Element | null) => (node?.getBoundingClientRect().left ?? frame.left) - frame.left;
    const to = boxOf(slot, frame);
    path.current = from && to ? {
      from: { ...from, x: from.x - rest(homeRef.current) }, to: { ...to, x: to.x - rest(chatRef.current) }
    } : null;
  }
  function draw(position: number) {
    const width = root.current?.clientWidth ?? 0;
    const flying = position > 0.001 && position < 0.999 && !!path.current;
    if (homeRef.current) {
      homeRef.current.style.transform = `translate3d(${-position * width * 0.27}px,0,0)`;
      homeRef.current.style.visibility = position > 0.999 ? "hidden" : "";
    }
    if (chatRef.current) chatRef.current.style.transform = position > 0.999 ? "" : `translate3d(${(1 - position) * width}px,0,0)`;
    if (shade.current) shade.current.style.opacity = String(clamp(position) * 0.26);
    if (root.current) root.current.dataset.flying = String(flying);
    if (!flyer.current || !path.current) return;
    const { from, to } = path.current;
    const share = clamp(position, 0, 1.04);
    const x = mix(from.x, to.x, share);
    const y = mix(from.y, to.y, share) - Math.sin(Math.PI * clamp(position)) * 16;
    flyer.current.style.transform = `translate3d(${x}px,${y}px,0) scale(${mix(from.size, to.size, share) / 62})`;
  }
  const latest = useRef({ draw, open });
  latest.current = { draw, open };
  const spring = useRef<Spring>(undefined);
  spring.current ??= new Spring(open ? 1 : 0, (position) => latest.current.draw(position), (position) => {
    settle(position === 1);
    if (position === 0 && !latest.current.open) keep(false);
  });
  useLayoutEffect(() => {
    const value = spring.current;
    if (!value) return;
    if (value.target === (open ? 1 : 0) && value.position === value.target) return draw(value.position);
    measure();
    settle(false);
    value.go(open ? 1 : 0);
  }, [open, present]);
  useEffect(() => () => spring.current?.stop(), []);
  usePan(chatRef, {
    axis: "x",
    can: (dx, _dy, event) => {
      if (dx <= 0 || locked || !open) return false;
      for (let node = event.target instanceof Element ? event.target : null; node && node !== chatRef.current; node = node.parentElement) {
        if (node.matches("input, textarea, [data-own-drag]") || node.scrollLeft > 0) return false;
      }
      return true;
    },
    start: () => { measure(); settle(false); },
    move: ({ dx }) => spring.current?.set(clamp(1 - dx / (root.current?.clientWidth || 1), 0, 1)),
    end: ({ speedX }) => {
      const value = spring.current;
      const speed = -speedX / (root.current?.clientWidth || 1);
      if (!value) return;
      if (value.position + speed * 0.16 < 0.58) {
        value.go(0, speed);
        close();
      } else value.go(1, speed);
    }
  });
  return (
    <div className="stack-screens" ref={root}>
      <div className="stack-home" ref={homeRef} inert={open}>{home}</div>
      <div className="stack-shade" ref={shade} aria-hidden="true" />
      {present && <div className="stack-chat" ref={chatRef} inert={!open}>{chat(settled)}</div>}
      {present && <div className="stack-flyer" ref={flyer} aria-hidden="true">{face}</div>}
    </div>
  );
}
