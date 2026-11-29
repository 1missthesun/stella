// Whether the app is on screen (the engine's app.visible, as document.visibilityState).
import { useSyncExternalStore } from "react";

const subscribe = (listener: () => void) => {
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
};
const visible = () => document.visibilityState !== "hidden";

export const useAppVisible = (): boolean => useSyncExternalStore(subscribe, visible, visible);
