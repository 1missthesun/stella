import { useSyncExternalStore } from "react";

const subscribe = (listener: () => void) => {
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
};
const read = () => document.visibilityState !== "hidden";

/** The app is in the foreground (the phone fires `visibilitychange` as it comes and goes). */
export const useAppVisible = () => useSyncExternalStore(subscribe, read, read);
