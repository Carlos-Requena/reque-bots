import { useCallback, useState } from "react";
import { preferenceStorage } from "./useWorkspace.js";

const KEY = "requena.tea";

/** Tea time: the app keeps the notices to itself. It stays on until the owner ends it. */
export function useTea() {
  const [on, pour] = useState(() => {
    try {
      return preferenceStorage().getItem(KEY) === "true";
    } catch {
      return false;
    }
  });
  const change = useCallback((next: boolean) => {
    pour(next);
    try {
      localStorage.setItem(KEY, String(next));
    } catch {
      return;
    }
  }, []);
  return { on, change };
}

export type Tea = ReturnType<typeof useTea>;
