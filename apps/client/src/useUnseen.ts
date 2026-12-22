import { useEffect, useMemo, useState } from "react";
import type { SessionRecord } from "@requena-bots/shared";
import { preferenceStorage } from "./useWorkspace.js";

const KEY = "requena.seen";

function read(): Record<string, string> {
  try {
    const value: unknown = JSON.parse(preferenceStorage().getItem(KEY) ?? "null");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  } catch {
    return {};
  }
}

function write(value: Record<string, string>) {
  try {
    localStorage.setItem(KEY, JSON.stringify(value));
  } catch {
    return;
  }
}

/** Remembers on this device when each chat was last open, to mark the ones with something new. */
export function useUnseen(sessions: readonly SessionRecord[], open: SessionRecord | undefined) {
  const [seen, setSeen] = useState(read);
  const [since] = useState(() => new Date().toISOString());
  const openId = open?.id;
  const updated = open?.updatedAtIso;
  useEffect(() => {
    if (!openId || !updated) return;
    setSeen((old) => {
      if (old[openId] === updated) return old;
      const known = new Set(sessions.map((session) => session.id));
      const next = Object.fromEntries(Object.entries(old).filter(([id]) => known.has(id)));
      next[openId] = updated;
      write(next);
      return next;
    });
  }, [openId, updated, sessions]);
  return useMemo(() => ({
    has: (session: SessionRecord) => session.updatedAtIso > (seen[session.id] ?? since)
  }), [seen, since]);
}

export type Unseen = ReturnType<typeof useUnseen>;
