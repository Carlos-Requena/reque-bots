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
  send: () => Promise<boolean>;
}

export function BatchActionBar({ items, clear, disabled = false }: {
  items: QueuedItem[]; clear: (id?: string) => void; disabled?: boolean;
}) {
  const [options, show] = useState(false);
  const [running, wait] = useState(false);
  const latest = useRef(items);
  useLayoutEffect(() => {
    latest.current = items;
    return () => { latest.current = []; };
  }, [items]);

  async function send() {
    if (running || disabled) return;
    wait(true);
    show(false);
    try {
      for (const item of items) {
        if (!latest.current.some((row) => row.id === item.id && row.label === item.label)) break;
        if (!await item.send()) break;
        clear(item.id);
      }
    } finally {
      wait(false);
    }
  }

  return <aside className="batch-bar" aria-label="Selected actions">
    <button type="button" className="icon" disabled={running} aria-label="Clear selection" onClick={() => clear()}><X /></button>
    <b aria-live="polite">{items.length} selected</b>
    <small>Add details or send as-is</small>
    <button type="button" className="pill" disabled={running} aria-expanded={options}
      onClick={() => show(!options)}>Options <ChevronUp /></button>
    <div className="batch-options" hidden={!options} onKeyDown={(e) => {
      if (e.key === "Escape") { e.preventDefault(); show(false); }
    }}>
      <ul>{items.map((item) => <li key={item.id}>{item.label}</li>)}</ul>
      <label>Private note<textarea rows={2} maxLength={500} placeholder="For this review only" /></label>
      <small>Notes stay here and clear after sending or dismissing.</small>
    </div>
    <button type="button" className="primary" disabled={running || disabled} onClick={send}>
      {running ? "Sending…" : "Send"}
    </button>
  </aside>;
}
