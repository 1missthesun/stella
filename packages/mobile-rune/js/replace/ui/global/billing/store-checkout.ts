// iOS: the App Store storefront (StoreKit 2, ios/StellaRune/Store.swift) goes with every
// subscription checkout and billing-portal request, as the RN app's stella-storefront module sends
// it. Apple allows linking out to buy a plan only on the US storefront, and the backend refuses
// any other. The storefront can change under a running app (another Apple Account, a region
// change), so it is followed live (`phone.storefront` from `Storefront.updates`), asked again
// whenever the app comes back to the foreground, and asked once more at the moment of a checkout
// or portal action. Unknown counts as not US.

import { useEffect, useSyncExternalStore } from "react";
import { onPhoneEvent, phoneRequest } from "../../../../../ui/native/app";
import type { StoreCheckoutFields } from "../../../../../../desktop-rune/ui/global/billing/store-checkout";

export type { StoreCheckoutFields };

/** StoreKit's ISO 3166-1 alpha-3 code for the US storefront. */
export const US_STOREFRONT = "USA";

/** StoreKit can leave the lookup unanswered (no App Store account, mid sign-in): fail closed after 5 s, as the RN app does. */
const STOREFRONT_TIMEOUT_MS = 5_000;

/** `checking` until the first answer; after that the last answer, kept while a new one is asked. */
export type Storefront = { status: "checking" | "known"; country: string | null };

const ios = typeof __native !== "undefined" && __native.env.platform === "ios";

let state: Storefront = ios ? { status: "checking", country: null } : { status: "known", country: null };
const listeners = new Set<() => void>();
let asking: Promise<string | null> | null = null;
let following = false;
/** Counts `phone.storefront` events: a lookup that an event overtook keeps the event's answer. */
let changes = 0;

const normalize = (code: unknown): string | null => (typeof code === "string" && code.trim() ? code.trim().toUpperCase() : null);

const settle = (country: string | null) => {
  if (state.status === "known" && state.country === country) return;
  state = { status: "known", country };
  for (const l of listeners) l();
};

const follow = () => {
  if (following || !ios) return;
  following = true;
  onPhoneEvent<{ countryCode?: string | null }>("storefront", (e) => {
    changes += 1;
    settle(normalize(e.countryCode));
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "hidden") void refreshStorefront();
  });
};

/** Asks StoreKit for the storefront now (one question at a time) and keeps the answer. */
export function refreshStorefront(): Promise<string | null> {
  // StoreKit is iOS's; Android's app has no store lookup.
  if (!ios) return Promise.resolve(null);
  follow();
  return (asking ??= (async () => {
    const seen = changes;
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), STOREFRONT_TIMEOUT_MS));
    const lookup = phoneRequest<{ countryCode: string | null }>("storefront.country").then((r) => normalize(r.countryCode), () => null);
    const country = await Promise.race([lookup, timeout]);
    if (changes !== seen) return state.country;
    settle(country);
    return country;
  })().finally(() => {
    asking = null;
  }));
}

export const currentStorefront = (): Storefront => state;

export const isUsStorefront = (s: Storefront): boolean => s.status === "known" && s.country === US_STOREFRONT;

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
const read = () => state;

/** The storefront as it is now, following every change; asks StoreKit again when a screen opens on it. */
export function useStorefront(): Storefront {
  useEffect(() => {
    void refreshStorefront();
  }, []);
  return useSyncExternalStore(subscribe, read, read);
}

/** Kept for callers that only need the country: a fresh lookup. */
export const storefrontCountry = refreshStorefront;

export async function storeCheckoutFields(): Promise<StoreCheckoutFields> {
  const country = await refreshStorefront();
  return { source: "ios", ...(country ? { appStoreCountry: country } : {}) };
}
