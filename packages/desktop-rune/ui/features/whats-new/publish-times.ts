// When each release went live, from the backend's record of the moment its commit became a tip. A
// release's notes ship before it's published, so the newest one learns its own time here; the
// last answer is kept so What's New still shows it offline.

import { useEffect, useState } from "react";
import { APP_SOURCE_RELEASES_PATH, type AppSourceReleaseTimes } from "@stella/contracts/backend/app-source";
import { backendUrl } from "@/platform/backend/backend-url";
import { uiState } from "@/platform/ui-state";

const KEPT_KEY = "stella.whatsNew.publishTimes";

type Times = Record<string, string>;

const isTimes = (value: unknown): value is Times =>
  !!value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.values(value).every((at) => typeof at === "string");

const kept = (): Times | null => {
  try {
    const value = JSON.parse(uiState.getItem(KEPT_KEY) ?? "null") as unknown;
    return isTimes(value) ? value : null;
  } catch {
    return null;
  }
};

let fetched: Promise<Times | null> | null = null;

const fetchTimes = (): Promise<Times | null> => {
  if (!backendUrl) return Promise.resolve(null);
  fetched ??= fetch(`${backendUrl}${APP_SOURCE_RELEASES_PATH}`, { signal: AbortSignal.timeout(10_000) })
    .then(async (response) => {
      if (!response.ok) return null;
      const { releases } = (await response.json()) as Partial<AppSourceReleaseTimes>;
      if (!isTimes(releases)) return null;
      uiState.setItem(KEPT_KEY, JSON.stringify(releases));
      return releases;
    })
    .catch(() => null)
    .finally(() => {
      // Ask again next time What's New opens: a release may have gone live since.
      setTimeout(() => (fetched = null), 60_000);
    });
  return fetched;
};

/** Release number → publish time (UTC ISO): the last kept answer at once, then the backend's. */
export const usePublishTimes = (): Times | null => {
  const [times, setTimes] = useState(kept);
  useEffect(() => {
    let live = true;
    void fetchTimes().then((fresh) => {
      if (live && fresh) setTimes(fresh);
    });
    return () => {
      live = false;
    };
  }, []);
  return times;
};
