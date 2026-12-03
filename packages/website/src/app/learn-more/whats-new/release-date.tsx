"use client";

import { useSyncExternalStore } from "react";
import { releaseDateLabel, type StellaRelease } from "@stella/contracts/stella-releases";

const never = () => () => {};

/**
 * A release's date as the page was built with it (`label`), then, once in the browser, its publish
 * time in the reader's own time zone (the static page can't know the zone), so two releases on the
 * same day read apart.
 */
export function ReleaseDate({ label, date, at }: { label: string } & Pick<StellaRelease, "date" | "at">) {
  const inBrowser = useSyncExternalStore(never, () => true, () => false);
  if (!at) return <>{label}</>;
  return <time dateTime={at}>{inBrowser ? releaseDateLabel({ date, at }, "en-US") : label}</time>;
}
