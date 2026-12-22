import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { Doll, type DollId } from "./cast.js";
import { calm, clamp } from "./motion.js";

const STEP = 0.34;
const FAR = 0.92;

/** The doll walks to the flag while the bot works. Each new step moves it on, but only the answer reaches the flag. */
export function Walk({ doll, step, tint }: { doll: DollId; step: string; tint?: CSSProperties | undefined }) {
  const [walked, advance] = useState(0.06);
  const seen = useRef(step);
  useEffect(() => {
    if (seen.current === step) return;
    seen.current = step;
    advance((far) => far + (FAR - far) * STEP);
  }, [step]);
  useEffect(() => {
    const timer = window.setInterval(() => advance((far) => far + (FAR - far) * 0.045), 900);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="walk" role="status" style={{ ...tint, "--far": walked } as CSSProperties}>
      <span className="walk-track" aria-hidden="true">
        <i /><Doll id={doll} mood="walk" size={36} /><b />
      </span>
      <span className="walk-step" key={step}>{step}</span>
    </div>
  );
}

/** Reveals a growing text at a steady pace, so that uneven chunks read as one hand writing. */
export function useWriting(text: string) {
  const [length, setLength] = useState(() => calm() ? text.length : 0);
  const target = useRef(text.length);
  target.current = text.length;
  const waiting = length < text.length;
  useEffect(() => {
    if (!waiting) return;
    if (calm() || typeof requestAnimationFrame !== "function") {
      setLength(target.current);
      return;
    }
    let frame = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const seconds = clamp((now - last) / 1000, 0, 0.1);
      last = now;
      setLength((shown) => {
        const left = target.current - shown;
        return Math.min(target.current, shown + Math.max(1, Math.round(left * seconds * 5 + 55 * seconds)));
      });
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [waiting]);
  if (length > text.length) setLength(text.length);
  const end = Math.min(length, text.length);
  return text.slice(0, end).replace(/[\uD800-\uDBFF]$/, "");
}

function endOfText(node: Node): DOMRect | undefined {
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  let last: Text | undefined;
  while (walker.nextNode()) {
    if (walker.currentNode instanceof Text && walker.currentNode.data.trim()) last = walker.currentNode;
  }
  if (!last) return undefined;
  const range = document.createRange();
  range.setStart(last, Math.max(0, last.data.trimEnd().length - 1));
  range.setEnd(last, last.data.trimEnd().length);
  return Array.from(range.getClientRects()).at(-1);
}

/** The doll that runs along the line and leaves the text behind it. */
export function Scribe({ doll, body, text }: { doll: DollId; body: RefObject<HTMLElement | null>; text: string }) {
  const hand = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const box = body.current;
    const node = hand.current;
    if (!box || !node || typeof NodeFilter === "undefined") return;
    const tip = endOfText(box);
    const frame = node.offsetParent?.getBoundingClientRect();
    if (!tip || !frame) return;
    node.style.transform = `translate(${tip.right - frame.left + 1}px, ${tip.bottom - frame.top - 23}px)`;
    node.dataset.placed = "true";
  }, [body, text]);
  return <span className="scribe" ref={hand}><Doll id={doll} mood="write" size={30} /></span>;
}
