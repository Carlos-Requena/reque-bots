import { useCallback, useState, useSyncExternalStore } from "react";
import type { Workspace } from "./useWorkspace.js";

export function useScreen(query: string) {
  const match = typeof window === "undefined" ? null : window.matchMedia(query);
  return useSyncExternalStore(
    (callback) => {
      match?.addEventListener("change", callback);
      return () => match?.removeEventListener("change", callback);
    },
    () => match?.matches ?? false,
    () => false
  );
}

export function useCollapsedPreference(key: string, fallback: boolean, setError: Workspace["setError"]) {
  const [preference, save] = useState(() => {
    try {
      const value = localStorage.getItem(key);
      return value === "true" || value === "false" ? value === "true" : null;
    } catch {
      return null;
    }
  });
  const collapsed = preference ?? fallback;
  const toggle = useCallback(() => {
    save(!collapsed);
    try {
      localStorage.setItem(key, String(!collapsed));
    } catch {
      setError("Se recordará solo hasta que cierres la app.");
    }
  }, [collapsed, key, setError]);
  return [collapsed, toggle] as const;
}
