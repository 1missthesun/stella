import { BackendClient } from "@stella/contracts/backend/client";
import { getAuthToken } from "@/global/auth/services/auth-token";
import { backendUrl } from "./backend-url";
import { createMainLiveTransport } from "./main-live-transport";
import { importLocalOwnerDrive, importLocalOwnerViews } from "./local-owner-import";
import {
  localOwnerHost,
  routeLiveTransport,
  socketLiveTransport,
} from "./local-owner-transport";

export { backendUrl };

if (!backendUrl) {
  console.warn(
    "VITE_STELLA_BACKEND_URL is not set; cloud-backed features remain unavailable until this build is configured.",
  );
}

export const backendSocketUrl = backendUrl.replace(/^http/, "ws");

const baseUrl = backendUrl || "http://127.0.0.1:8787";

let accountEpoch = 0;
let accountKey: string | null = null;
let accountSubject: string | null = null;

let localOwnerMode = false;
/** Signed out with this computer's own store, then on the way to an account: its views go along once it lands. */
let leftLocalOwner = false;

const getToken = (options?: { force?: boolean }) =>
  getAuthToken(options?.force ? { forceRefresh: true } : {});

// The account's live views go through Electron main when it carries them, else over this client's
// own socket. Rune attaches `stella.host` after the UI loads, so the local store is looked up per use.
const cloudLive =
  createMainLiveTransport(baseUrl, () => accountSubject) ??
  socketLiveTransport(new BackendClient({ baseUrl, getToken }));
const liveTransport = routeLiveTransport(localOwnerHost, cloudLive, () => localOwnerMode);

/**
 * The account's backend while signed in. With no one signed in, a computer that keeps its own store
 * (the Rune desktop: `stella.host.localOwner`) answers the same calls and views itself.
 */
export const backendClient = new BackendClient({
  baseUrl,
  getToken,
  fetch: (input: string, init: RequestInit) => {
    const owner = localOwnerMode ? localOwnerHost() : null;
    return owner ? owner.fetch(input, init) : fetch(input, init);
  },
  liveTransport,
});

if (typeof window !== "undefined") {
  window.addEventListener("online", () => backendClient.nudge());
}

const epochListeners = new Set<() => void>();

export const setBackendAccount = (
  key: string | null,
  subject: string | null,
  signedOut = false,
): void => {
  const local = signedOut && key === null && localOwnerHost() !== null;
  if (key === accountKey && local === localOwnerMode) return;
  if (local) leftLocalOwner = false;
  else if (localOwnerMode) leftLocalOwner = true;
  accountKey = key;
  accountSubject = subject;
  localOwnerMode = local;
  accountEpoch += 1;
  backendClient.reconnect();
  for (const listener of epochListeners) listener();
  const owner = localOwnerHost();
  if (leftLocalOwner && key && subject && owner) {
    leftLocalOwner = false;
    void importLocalOwnerViews(owner, backendClient, subject).catch((error: unknown) =>
      console.warn("[views] Views made while signed out didn't reach the account yet", error),
    );
    void importLocalOwnerDrive(owner, backendClient, subject).catch((error: unknown) =>
      console.warn("[drive] Drive files kept while signed out didn't reach the account yet", error),
    );
  }
};

export const subscribeBackendAccount = (listener: () => void): (() => void) => {
  epochListeners.add(listener);
  return () => epochListeners.delete(listener);
};

export const readBackendAccountEpoch = (): number => accountEpoch;

/** Whether the backend client reaches this computer's own store (no one is signed in). */
export const readLocalOwnerMode = (): boolean => localOwnerMode;
