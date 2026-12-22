import { useCallback, useState } from "react";

/**
 * What the owner left half done with each bot or in each room. It outlives the chat screen, which a phone
 * removes on the way back, and the session, which a bot can get or change while a draft waits.
 */
export function useDesk() {
  const [drafts, setDrafts] = useState<ReadonlyMap<string, string>>(new Map());
  const [uploads, setUploads] = useState<ReadonlyMap<string, File[]>>(new Map());
  const [loved, setLoved] = useState<ReadonlySet<string>>(new Set());
  const clear = useCallback(() => {
    setDrafts(new Map());
    setUploads(new Map());
    setLoved(new Set());
  }, []);
  return { drafts, setDrafts, uploads, setUploads, loved, setLoved, clear };
}

export type Desk = ReturnType<typeof useDesk>;
