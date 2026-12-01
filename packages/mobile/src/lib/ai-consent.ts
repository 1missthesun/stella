import * as SecureStore from "./secure-store";
import { isSelfHostedLaunch } from "./server-registry";

const CONSENT_KEY = isSelfHostedLaunch
  ? "stella-mobile_ai-data-consent-selfhosted-v2"
  : "stella-mobile_ai-data-consent-v5";

let cached: boolean | null = null;
/** What was waiting on consent (a send), done once it is given. */
let afterGrant: (() => void) | null = null;

type Listener = () => void;
const requestListeners = new Set<Listener>();

export async function loadAiConsent(): Promise<boolean> {
  if (cached !== null) return cached;
  const value = await SecureStore.getItemAsync(CONSENT_KEY);
  cached = value === "1";
  return cached;
}

export async function grantAiConsent(): Promise<void> {
  cached = true;
  await SecureStore.setItemAsync(CONSENT_KEY, "1");
  const next = afterGrant;
  afterGrant = null;
  next?.();
}

/** Consent was declined: what was waiting on it doesn't happen. */
export function declineAiConsent(): void {
  afterGrant = null;
}

export function hasAiConsent(): boolean {
  return cached === true;
}

/** Asks for consent; `then` runs once it is given (a declined or newer request drops it). */
export function requestAiConsent(then?: () => void): void {
  afterGrant = then ?? null;
  // Only the newest screen asking shows the sheet: a computer's chat opened over the account's
  // answers it alone, so no second sheet is left open underneath.
  [...requestListeners].at(-1)?.();
}

export function subscribeAiConsentRequested(listener: Listener): () => void {
  requestListeners.add(listener);
  return () => {
    requestListeners.delete(listener);
  };
}

export function clearAiConsent(): void {
  cached = false;
  afterGrant = null;
  void SecureStore.deleteItemAsync(CONSENT_KEY);
}
