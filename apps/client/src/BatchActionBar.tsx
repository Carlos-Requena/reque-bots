import { useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronUp, X } from "lucide-react";

export function Selection({ label, selected, disabled, toggle }: {
  label: string; selected: boolean; disabled: boolean; toggle: () => void;
}) {
  return <button type="button" className="selection" aria-pressed={selected} disabled={disabled} onClick={toggle}>
    {selected && <Check />}{label}
  </button>;
}

export function useSelection<T>() {
  const [selected, set] = useState(new Map<string, T>());
  function toggle(id: string, value: T) {
    set((current) => {
      const next = new Map(current);
      if (current.get(id) === value) next.delete(id);
      else next.set(id, value);
      return next;
    });
  }
  function clear(id?: string) {
    set((current) => {
      if (!id) return new Map();
      const next = new Map(current);
      next.delete(id);
      return next;
    });
  }
  return { selected, toggle, clear };
}

interface QueuedItem {
  id: string;
  label: string;
  send: () => Promise<boolean | "decided" | "stopped">;
}

export function BatchActionBar({ items, clear, disabled = false }: {
  items: QueuedItem[]; clear: (id?: string) => void; disabled?: boolean;
}) {
  const [options, show] = useState(false);
  const [running, wait] = useState(false);
  const [alert, setAlert] = useState("");
  const locked = useRef(false);
  const latest = useRef(items);
  useLayoutEffect(() => {
    latest.current = items;
    return () => { latest.current = []; };
  }, [items]);

  function pause(message: string) {
    setAlert(message);
    show(true);
  }

  async function send() {
    if (locked.current || disabled) return;
    locked.current = true;
    wait(true);
    setAlert("");
    show(false);
    try {
      for (const item of items) {
        if (!latest.current.some((row) => row.id === item.id && row.label === item.label))
          return pause("One selected item is no longer available. Review the remaining selection.");
        const result = await item.send();
        if (result === "stopped") return pause("Stopped — remaining approvals were not sent.");
        if (result !== true && result !== "decided") return;
        clear(item.id);
      }
    } finally {
      locked.current = false;
      wait(false);
    }
  }

  if (!items.length) return alert ? <div className="row">
    <small role="alert">{alert}</small>
    <button type="button" className="icon" aria-label="Dismiss status" onClick={() => {
      setAlert("");
      show(false);
      clear();
    }}><X /></button>
  </div> : null;
  const showIds = new Set(items.map((item) => item.label)).size < items.length;
  return <aside className="batch-bar" aria-label="Selected actions">
    <button type="button" className="icon" disabled={running} aria-label="Clear selection" onClick={() => clear()}><X /></button>
    <b aria-live="polite">{items.length} selected</b>
    <small>Review selections before sending</small>
    <button type="button" className="pill" disabled={running} aria-expanded={options}
      onClick={() => show(!options)}>Options <ChevronUp /></button>
    <div className="batch-options" hidden={!options} onKeyDown={(e) => {
      if (e.key === "Escape") { e.preventDefault(); show(false); }
    }}>
      {alert && <p role="alert">{alert}</p>}
      <ul aria-label="Selections to send">{items.map((item) => <li key={item.id}>
        {item.label}{showIds && " · " + item.id}
      </li>)}</ul>
      <label>Local scratch note (not sent)<textarea rows={2} maxLength={500} placeholder="For this review only" /></label>
    </div>
    <button type="button" className="primary" disabled={running || disabled} onClick={send}>
      {running ? "Sending…" : "Send"}
    </button>
  </aside>;
}
