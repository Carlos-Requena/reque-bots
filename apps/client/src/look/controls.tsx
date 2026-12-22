import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check } from "lucide-react";
import { buzz } from "./motion.js";

export const HOLD_MS = 650;

const RELEASES = ["pointerup", "pointercancel"] as const;

function swallowRelease() {
  if (typeof window.addEventListener !== "function") return;
  const swallow = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  const stop = () => {
    window.removeEventListener("click", swallow, true);
    window.removeEventListener("pointerdown", stop, true);
    window.removeEventListener("blur", stop);
    for (const type of RELEASES) window.removeEventListener(type, settle, true);
  };
  const settle = () => window.setTimeout(stop, 80);
  window.addEventListener("click", swallow, true);
  window.addEventListener("pointerdown", stop, true);
  window.addEventListener("blur", stop);
  for (const type of RELEASES) window.addEventListener(type, settle, true);
}

/**
 * Fills while it is held and acts when it is full. Letting go early does nothing. The finger is still
 * down when it acts, so the tap that ends the hold never reaches what appears under it.
 */
export function HoldButton({ children, disabled = false, onHeld }: {
  children: ReactNode; disabled?: boolean; onHeld: () => void;
}) {
  const [holding, hold] = useState(false);
  const timer = useRef<number>(undefined);
  const held = useRef(false);
  function release() {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    held.current = false;
    hold(false);
  }
  function press(byFinger: boolean) {
    if (disabled || held.current) return;
    hold(true);
    buzz(6);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      hold(false);
      held.current = true;
      buzz(16);
      if (byFinger) swallowRelease();
      onHeld();
    }, HOLD_MS);
  }
  useEffect(() => {
    if (disabled) release();
  }, [disabled]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <button type="button" className="hold" disabled={disabled} data-holding={holding}
      onPointerDown={(event) => { if (!event.button) press(true); }}
      onPointerUp={release} onPointerLeave={release} onPointerCancel={release}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        if (!event.repeat) press(false);
      }}
      onKeyUp={release} onBlur={release}
      onClick={(event) => { if (event.detail === 0 && !held.current && !timer.current) onHeld(); }}>
      <span className="hold-fill" aria-hidden="true" />
      <span>{children}</span>
    </button>
  );
}

/** A delicate button: the first tap splits it in two and asks in the same place. */
export function SplitButton({ children, question = "¿Seguro?", yes, no = "No", disabled = false, tone = "danger", onConfirm }: {
  children: ReactNode; question?: string; yes: string; no?: string; disabled?: boolean;
  tone?: "danger" | "plain"; onConfirm: () => void;
}) {
  const [asking, ask] = useState(false);
  const safe = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const refused = useRef(false);
  useEffect(() => {
    if (asking) safe.current?.focus({ preventScroll: true });
    else if (refused.current) trigger.current?.focus({ preventScroll: true });
    refused.current = false;
  }, [asking]);
  function refuse() {
    refused.current = true;
    ask(false);
  }
  if (!asking) return (
    <button type="button" ref={trigger} className="split" data-tone={tone} disabled={disabled} onClick={() => { buzz(); ask(true); }}>
      {children}
    </button>
  );
  return (
    <span className="split-pair" data-tone={tone} role="group" aria-label={question}
      onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); refuse(); } }}>
      <button type="button" ref={safe} onClick={refuse}>{no}</button>
      <button type="button" className="split-yes" disabled={disabled} onClick={() => {
        ask(false);
        buzz(14);
        onConfirm();
      }}>{yes}</button>
    </span>
  );
}

export function Switch({ label, detail, checked, disabled, change, icon }: {
  label: string; detail?: ReactNode; checked: boolean; disabled?: boolean | undefined; icon?: ReactNode;
  change: (on: boolean) => void;
}) {
  return (
    <label className="switch-row">
      {icon}
      <span><b>{label}</b>{detail && <small>{detail}</small>}</span>
      <input type="checkbox" role="switch" checked={checked} disabled={disabled}
        onChange={(event) => { buzz(); change(event.target.checked); }} />
    </label>
  );
}

export function Stamp({ tone, children }: { tone: "yes" | "no"; children: ReactNode }) {
  return <span className="stamp" data-tone={tone}>{tone === "yes" && <Check />}{children}</span>;
}
