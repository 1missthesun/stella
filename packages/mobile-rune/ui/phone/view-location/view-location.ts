// Where a View may learn the phone is: nothing is looked up until the person picks, per View, between
// an estimate from the internet address (sent to the services below), a place they type, or nothing.
import { useSyncExternalStore } from "react";

export type ViewLocation = { latitude: number; longitude: number; accuracy: number };

export type ViewLocationChoice =
  | { kind: "estimate" }
  | { kind: "place"; name: string; latitude: number; longitude: number }
  | { kind: "declined" };

export const IP_LOCATION_SERVICES = ["ipapi.co", "ipwho.is"] as const;
export const PLACE_SEARCH_SERVICE = "open-meteo.com";

const PLACE_ACCURACY_M = 10_000;
const storageKey = (viewId: string) => `stella-view-location.${viewId}`;

const isChoice = (value: unknown): value is Exclude<ViewLocationChoice, { kind: "declined" }> => {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  if (v.kind === "estimate") return true;
  return v.kind === "place" && typeof v.name === "string" && typeof v.latitude === "number" && typeof v.longitude === "number";
};

const remembered = (viewId: string): ViewLocationChoice | null => {
  try {
    const raw = localStorage.getItem(storageKey(viewId));
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return isChoice(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

export type ViewLocationAsk = { viewId: string; title: string };
type Asking = ViewLocationAsk & { resolve: (choice: ViewLocationChoice) => void; promise: Promise<ViewLocationChoice> };

let asking: Asking | null = null;
const listeners = new Set<() => void>();
const emit = () => {
  for (const listener of listeners) listener();
};

/** The View's remembered choice, or the person's answer to the sheet (a refusal isn't remembered). */
export const chooseViewLocation = (ask: ViewLocationAsk): Promise<ViewLocationChoice> => {
  const known = remembered(ask.viewId);
  if (known) return Promise.resolve(known);
  if (asking) return asking.viewId === ask.viewId ? asking.promise : Promise.resolve({ kind: "declined" });
  let resolve!: (choice: ViewLocationChoice) => void;
  const promise = new Promise<ViewLocationChoice>((done) => {
    resolve = done;
  });
  asking = { ...ask, resolve, promise };
  emit();
  return promise;
};

export const answerViewLocation = (choice: ViewLocationChoice): void => {
  const current = asking;
  if (!current) return;
  if (choice.kind !== "declined") {
    try {
      localStorage.setItem(storageKey(current.viewId), JSON.stringify(choice));
    } catch {}
  }
  asking = null;
  emit();
  current.resolve(choice);
};

/** A typed place's coordinates: only the text typed is sent, to the place search service. */
export async function searchPlace(query: string): Promise<{ name: string; latitude: number; longitude: number } | null> {
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query.trim())}&count=1&format=json`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Place search failed (${response.status})`);
  const body = (await response.json()) as { results?: Array<Record<string, unknown>> };
  const hit = body.results?.[0];
  if (!hit || typeof hit.latitude !== "number" || typeof hit.longitude !== "number") return null;
  const name = [hit.name, hit.admin1, hit.country].filter((part): part is string => typeof part === "string" && part.length > 0).join(", ");
  return { name: name || query.trim(), latitude: hit.latitude, longitude: hit.longitude };
}

export const placeLocation = (choice: { latitude: number; longitude: number }): ViewLocation => ({
  latitude: choice.latitude,
  longitude: choice.longitude,
  accuracy: PLACE_ACCURACY_M,
});

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const readAsking = (): ViewLocationAsk | null => asking;

export const useViewLocationAsk = (): ViewLocationAsk | null => useSyncExternalStore(subscribe, readAsking, readAsking);
