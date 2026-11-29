/// <reference path="./natives.d.ts" />
import { REGISTRY_PREFIX } from "./servers";

/** "pending" until a new install finishes or skips the first-run onboarding, then "done". Once per install, whichever server it uses. */
export const ONBOARDING_KEY = "stella-phone-onboarding";
export const ONBOARDING_PROGRESS_KEY = "stella-phone-onboarding-progress";

const NATIVE_ONLY = /^(stella-push-|stella-rune\.|stella\.lag\.|stella-phone-onboarding)/;

/** A key the UI wrote: its state, a server's (`srv.`), never the registry's or one the iOS side keeps for itself. */
const uiWrote = (key: string) => (key.startsWith("srv.") || /^stella[-_:.]/.test(key)) && !key.startsWith(REGISTRY_PREFIX) && !NATIVE_ONLY.test(key);

/**
 * Must run before anything seeds UI state on launch: an install that already has some is an
 * upgrade from a build without the onboarding, and never sees it.
 */
export function seedPhoneOnboarding(): void {
  if (__native.storageGet(ONBOARDING_KEY) !== null) return;
  const upgrade = __native.storageGet("stella-color-mode") !== null || __native.storageKeys().some(uiWrote);
  __native.storageSet(ONBOARDING_KEY, upgrade ? "done" : "pending");
}
