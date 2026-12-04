// The phone's AI data-sharing consent (App Review 5.1.2(i), Google Play User Data): nothing goes to
// an AI service until the person has read who receives what and agreed. Asked at the first chat
// send, dictation, live Voice or View AI request; declining sends nothing. Kept per account (or
// per device while signed out) in the server's own storage, so another account or server asks
// again, and asked again whenever the disclosure's text changes.

import { useSyncExternalStore } from "react";
import { AI_DATA_SHARING } from "@stella/contracts/legal-text";
import { getAuthSessionSnapshot, subscribeAuthSession } from "@/global/auth/services/auth-session";
import { isSelfHostedLaunch } from "../../../js/servers";

export const AI_CONSENT_RECIPIENTS = isSelfHostedLaunch ? AI_DATA_SHARING.selfHostedRecipients : AI_DATA_SHARING.hostedRecipients;

const disclosureVersion = (() => {
  const text = [AI_DATA_SHARING.intro, AI_DATA_SHARING.data, AI_CONSENT_RECIPIENTS, AI_DATA_SHARING.handling].join("\n");
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
})();

const accountKey = (): string => {
  const data = getAuthSessionSnapshot().data as { user?: { id?: string | null; isAnonymous?: boolean | null } | null } | null;
  const user = data?.user;
  return user?.id && user.isAnonymous !== true ? `account.${user.id}` : "device";
};

const storageKey = () => `stella-ai-consent.${disclosureVersion}.${accountKey()}`;

const agreedThisRun = new Set<string>();

const stored = (): boolean => {
  const key = storageKey();
  if (agreedThisRun.has(key)) return true;
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
};

// The prompt belongs to the account (or signed-out device) that asked: agreeing records consent for
// that one, and a sign-out or account switch while it's open declines it, so a request started under
// one account is never sent under another's agreement.
/** Where the waiting content goes, for the sheet's wording: through Stella's cloud, or straight to a paired computer. */
export type AiConsentRoute = "cloud" | "computer";
type Asking = { key: string; route: AiConsentRoute; resolve: (agreed: boolean) => void; promise: Promise<boolean> };
let asking: Asking | null = null;
const listeners = new Set<() => void>();
const emit = () => {
  for (const listener of listeners) listener();
};

export const hasAiConsent = (): boolean => stored();

const settle = (agreed: boolean) => {
  const current = asking;
  if (!current) return;
  if (agreed) {
    agreedThisRun.add(current.key);
    try {
      localStorage.setItem(current.key, "1");
    } catch {}
  }
  asking = null;
  emit();
  current.resolve(agreed);
};

subscribeAuthSession(() => {
  if (asking && !getAuthSessionSnapshot().isPending && asking.key !== storageKey()) settle(false);
  emit();
});

export const requestAiConsent = (options: { route?: AiConsentRoute } = {}): Promise<boolean> => {
  if (stored()) return Promise.resolve(true);
  const key = storageKey();
  const route = options.route ?? "cloud";
  if (asking?.key === key) {
    if (asking.route !== route) {
      asking = { ...asking, route };
      emit();
    }
    return asking.promise;
  }
  if (asking) settle(false);
  let resolve!: (agreed: boolean) => void;
  const promise = new Promise<boolean>((done) => {
    resolve = done;
  });
  asking = { key, route, resolve, promise };
  emit();
  return promise;
};

export const aiConsent = {
  agree: () => settle(true),
  decline: () => settle(false),
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const readAsking = () => asking !== null;

export const useAiConsentAsking = (): boolean => useSyncExternalStore(subscribe, readAsking, readAsking);

const readRoute = (): AiConsentRoute => asking?.route ?? "cloud";
export const useAiConsentRoute = (): AiConsentRoute => useSyncExternalStore(subscribe, readRoute, readRoute);
