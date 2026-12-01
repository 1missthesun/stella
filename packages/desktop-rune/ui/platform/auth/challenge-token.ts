import {
  AUTH_CAPTCHA_HEADER,
  AUTH_CHALLENGE_EMBED_PARAM,
  AUTH_CHALLENGE_INLINE_PROTOCOL,
  AUTH_CHALLENGE_PAGE_PATH,
  AUTH_CHALLENGE_STATE_PARAM,
  AUTH_CHALLENGE_THEME_PARAM,
  AUTH_CHALLENGE_TOKEN_PARAM,
  type AuthChallengeEmbedPhase,
} from "@stella/contracts/auth-challenge";

const TURNSTILE_SCRIPT_URL =
  "https://challenges.cloudflare.com/turnstile/v0/api.js";
const TURNSTILE_SCRIPT_ID = "stella-turnstile-script";
const CHALLENGE_TIMEOUT_MS = 90_000;

type TurnstileApi = {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      appearance: "interaction-only";
      theme: "auto";
      callback: (token: string) => void;
      "error-callback": () => void;
      "expired-callback": () => void;
    },
  ) => string;
  remove: (widgetId: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let scriptPromise: Promise<TurnstileApi> | null = null;

const loadTurnstile = async (): Promise<TurnstileApi> => {
  if (window.turnstile) return window.turnstile;
  if (scriptPromise) return await scriptPromise;

  scriptPromise = new Promise<TurnstileApi>((resolve, reject) => {
    const finishLoad = () => {
      if (window.turnstile) resolve(window.turnstile);
      else reject(new Error("Human verification could not load."));
    };
    const existing = document.getElementById(TURNSTILE_SCRIPT_ID);
    if (existing) {
      existing.addEventListener("load", finishLoad, { once: true });
      existing.addEventListener(
        "error",
        () => reject(new Error("Human verification could not load.")),
        { once: true },
      );
      return;
    }
    const script = document.createElement("script");
    script.id = TURNSTILE_SCRIPT_ID;
    script.src = TURNSTILE_SCRIPT_URL;
    script.async = true;
    script.defer = true;
    script.addEventListener("load", finishLoad, { once: true });
    script.addEventListener(
      "error",
      () => reject(new Error("Human verification could not load.")),
      { once: true },
    );
    document.head.appendChild(script);
  }).catch((error: unknown) => {
    scriptPromise = null;
    throw error;
  });
  return await scriptPromise;
};

const getInlineChallengeToken = async (siteKey: string): Promise<string> => {
  const turnstile = await loadTurnstile();
  const layer = document.createElement("div");
  layer.setAttribute("aria-live", "polite");
  Object.assign(layer.style, {
    position: "fixed",
    inset: "0",
    zIndex: "2147483647",
    display: "grid",
    placeItems: "center",
    pointerEvents: "none",
  });
  const container = document.createElement("div");
  container.style.pointerEvents = "auto";
  layer.appendChild(container);
  document.body.appendChild(layer);

  return await new Promise<string>((resolve, reject) => {
    let settled = false;
    let widgetId: string | null = null;
    const finish = (result: { token: string } | { error: Error }) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      if (widgetId) turnstile.remove(widgetId);
      layer.remove();
      if ("token" in result) resolve(result.token);
      else reject(result.error);
    };
    const timeoutId = window.setTimeout(() => {
      finish({
        error: new Error("Human verification timed out. Please try again."),
      });
    }, CHALLENGE_TIMEOUT_MS);
    widgetId = turnstile.render(container, {
      sitekey: siteKey,
      appearance: "interaction-only",
      theme: "auto",
      callback: (token) => finish({ token }),
      "error-callback": () =>
        finish({
          error: new Error("Human verification failed. Please try again."),
        }),
      "expired-callback": () =>
        finish({
          error: new Error("Human verification expired. Please try again."),
        }),
    });
  });
};

/**
 * A desktop check drawn inside the sign-in dialog: a webview of the website's
 * challenge page in embed mode, which hands its token back on a scheme the
 * webview answers. Only while a dialog has a slot for it (`InlineHumanCheck`).
 */
export type InlineChallenge = {
  state: string;
  url: string;
  phase: "loading" | AuthChallengeEmbedPhase;
};

const INLINE_READY_MS = 8_000;

let inline: InlineChallenge | null = null;
let inlineSettle: ((result: { token: string } | { error: Error } | { fallback: true }) => void) | null = null;
const inlineSlots: { dark: () => boolean }[] = [];
const inlineListeners = new Set<() => void>();

const setInline = (next: InlineChallenge | null) => {
  inline = next;
  for (const listener of [...inlineListeners]) listener();
};

export const subscribeInlineChallenge = (listener: () => void): (() => void) => {
  inlineListeners.add(listener);
  return () => inlineListeners.delete(listener);
};

export const readInlineChallenge = (): InlineChallenge | null => inline;

/** A mounted sign-in dialog offers its slot; the last one mounted draws the check, in the theme it has when the check starts. */
export const registerInlineChallengeSlot = (dark: () => boolean): (() => void) => {
  const slot = { dark };
  inlineSlots.push(slot);
  return () => {
    inlineSlots.splice(inlineSlots.indexOf(slot), 1);
    if (inlineSlots.length === 0) inlineSettle?.({ error: new Error("Human verification was closed before it finished.") });
  };
};

export const noteInlineChallengePhase = (state: string, phase: AuthChallengeEmbedPhase) => {
  if (!inline || inline.state !== state || inline.phase === phase) return;
  setInline({ ...inline, phase });
};

/** The page's hand-back (`stella-check://turnstile?token=…&state=…`); true when it was this check's. */
export const completeInlineChallenge = (url: string): boolean => {
  if (!inline) return false;
  try {
    const parsed = new URL(url);
    const token = parsed.searchParams.get(AUTH_CHALLENGE_TOKEN_PARAM)?.trim() ?? "";
    if (parsed.searchParams.get(AUTH_CHALLENGE_STATE_PARAM) !== inline.state || !token) return false;
    inlineSettle?.({ token });
    return true;
  } catch {
    return false;
  }
};

const challengeSiteOrigin = (): string => {
  try {
    return new URL(import.meta.env.VITE_STELLA_WEB_URL?.trim() || "https://stella.sh").origin;
  } catch {
    return "https://stella.sh";
  }
};

const getDesktopInlineChallengeToken = async (
  dark: boolean,
): Promise<string | { fallback: true }> => {
  inlineSettle?.({ error: new Error("Human verification restarted.") });
  const state = crypto.randomUUID();
  const url = new URL(AUTH_CHALLENGE_PAGE_PATH, challengeSiteOrigin());
  url.searchParams.set("client", "desktop");
  url.searchParams.set("protocol", AUTH_CHALLENGE_INLINE_PROTOCOL);
  url.searchParams.set(AUTH_CHALLENGE_STATE_PARAM, state);
  url.searchParams.set(AUTH_CHALLENGE_EMBED_PARAM, "1");
  url.searchParams.set(AUTH_CHALLENGE_THEME_PARAM, dark ? "dark" : "light");
  return await new Promise<string | { fallback: true }>((resolve, reject) => {
    const readyTimer = window.setTimeout(() => {
      if (inline?.state === state && inline.phase === "loading") settle({ fallback: true });
    }, INLINE_READY_MS);
    const timeoutTimer = window.setTimeout(() => {
      settle({ error: new Error("Human verification timed out. Try again.") });
    }, CHALLENGE_TIMEOUT_MS);
    const settle = (result: { token: string } | { error: Error } | { fallback: true }) => {
      if (inline?.state !== state) return;
      window.clearTimeout(readyTimer);
      window.clearTimeout(timeoutTimer);
      inlineSettle = null;
      setInline(null);
      if ("token" in result) resolve(result.token);
      else if ("error" in result) reject(result.error);
      else resolve(result);
    };
    inlineSettle = settle;
    setInline({ state, url: url.toString(), phase: "loading" });
  });
};

/** The engine draws a page inside the dialog holding it; an older one hides it under the dialog, so the check opens its own window there. */
const pagesInDialogs = () => (process.env.STELLA_RUNE_ENGINE_FEATURES ?? "").split(",").includes("layer-pages");

export const getPlatformChallengeToken = async (): Promise<
  string | undefined
> => {
  const siteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY?.trim();
  if (!siteKey) return undefined;
  if (window.desktop) {
    const slot = inlineSlots.at(-1);
    if (slot && pagesInDialogs()) {
      const result = await getDesktopInlineChallengeToken(slot.dark());
      if (typeof result === "string") return result;
    }
    return await window.desktop.system.getChallengeToken();
  }
  return await getInlineChallengeToken(siteKey);
};

export const captchaHeaders = (
  token: string | undefined,
): Record<string, string> => (token ? { [AUTH_CAPTCHA_HEADER]: token } : {});
