import { useCallback, useSyncExternalStore } from "react";

const readDocumentVisible = () =>
  typeof document === "undefined" ? true : document.visibilityState !== "hidden";

/** Whether the window is showing (not minimized or hidden), focused or not. */
export function useDocumentVisible(): boolean {
  const subscribe = useCallback((onStoreChange: () => void) => {
    document.addEventListener("visibilitychange", onStoreChange);
    return () => document.removeEventListener("visibilitychange", onStoreChange);
  }, []);

  return useSyncExternalStore(subscribe, readDocumentVisible, () => true);
}
