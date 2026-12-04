import * as SecureStore from "./secure-store";
import { isSelfHostedLaunch } from "./server-registry";

const CONSENT_KEY = isSelfHostedLaunch
  ? "stella-mobile_ai-data-consent-selfhosted-v2"
  : "stella-mobile_ai-data-consent-v5";

let cached: boolean | null = null;
/** What was waiting on consent (a send): `grant` once it is given, `drop` if it isn't. */
let afterGrant: { grant: () => void; drop: () => void } | null = null;

/** Ends what was waiting without doing it (declined, or a newer request took its place). */
const dropWaiting = () => {
  const waiting = afterGrant;
  afterGrant = null;
  waiting?.drop();
};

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
  next?.grant();
}

/** Consent was declined: what was waiting on it doesn't happen. */
export function declineAiConsent(): void {
  dropWaiting();
}

export function hasAiConsent(): boolean {
  return cached === true;
}

/**
 * Asks for consent; `then` runs once it is given. A decline or a newer request drops it instead,
 * and `dropped` says so, so a send waiting on it ends once, either sent or not.
 */
export function requestAiConsent(then?: () => void, dropped?: () => void): void {
  dropWaiting();
  afterGrant = then ? { grant: then, drop: dropped ?? (() => undefined) } : null;
  // Only the newest screen asking shows the sheet: a computer's chat opened over the account's
  // answers it alone, so no second sheet is left open underneath.
  [...requestListeners].at(-1)?.();
}

/**
 * Resolves true once consent is given (at once if it already was), false when it's declined or a
 * newer request takes its place. With no screen open to ask, it resolves false.
 */
export async function ensureAiConsent(): Promise<boolean> {
  if (await loadAiConsent()) return true;
  if (requestListeners.size === 0) return false;
  return await new Promise<boolean>((resolve) => {
    requestAiConsent(
      () => resolve(true),
      () => resolve(false),
    );
  });
}

export function subscribeAiConsentRequested(listener: Listener): () => void {
  requestListeners.add(listener);
  return () => {
    requestListeners.delete(listener);
  };
}

export function clearAiConsent(): void {
  cached = false;
  dropWaiting();
  void SecureStore.deleteItemAsync(CONSENT_KEY);
}
