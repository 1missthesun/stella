// The phone's desktop-ui platform/auth/challenge-token.ts: the human check (Cloudflare Turnstile)
// an email sign-in link needs before the backend sends it. The desktop's version loads Turnstile's
// script into the page, which the phone's UI has no browser to run (the engine's DOM never loads a
// <script>, so the sign-in sat on "Sending…" for good), or opens it in an Electron window. The
// phone runs the same check the way the desktop app does: stella.sh's /challenge page in the
// system's web sign-in (ASWebAuthenticationSession on iOS, a Custom Tab on Android,
// `auth.webSession`), which hands the token back on the app's scheme
// (`stella-mobile://turnstile?token=…&state=…`). The backend verifies the token as it does every
// other client's.

import {
  AUTH_CAPTCHA_HEADER,
  AUTH_CHALLENGE_DEEP_LINK_HOST,
  AUTH_CHALLENGE_PAGE_PATH,
  AUTH_CHALLENGE_STATE_PARAM,
  AUTH_CHALLENGE_TOKEN_PARAM,
} from "@stella/contracts/auth-challenge";
import { phoneRequest, PhoneRequestError } from "../../../../../ui/native/app";
import { appIntegrityHeaders, forgetAppAttestKey, integrityErrorOf } from "../../../../../ui/native/app-integrity";

/** The scheme the phone app answers for its web sessions (iOS registers it with the session, Android in its manifest). */
const SCHEME = "stella-mobile";
const TOKEN_MAX_LENGTH = 4096;
const DEFAULT_SITE = "https://stella.sh";

const siteOrigin = (): string => {
  const configured = (import.meta.env.VITE_STELLA_WEB_URL as string | undefined)?.trim();
  try {
    return new URL(configured || DEFAULT_SITE).origin;
  } catch {
    return DEFAULT_SITE;
  }
};

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

export const getPlatformChallengeToken = async (): Promise<string | undefined> => {
  const siteKey = (import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined)?.trim();
  if (!siteKey) return undefined;

  const state = hex(__native.random(16));
  const page = new URL(AUTH_CHALLENGE_PAGE_PATH, siteOrigin());
  // `desktop` is the page's deep-link hand-back: it opens `<protocol>://turnstile?token&state`.
  page.searchParams.set("client", "desktop");
  page.searchParams.set("protocol", SCHEME);
  page.searchParams.set(AUTH_CHALLENGE_STATE_PARAM, state);

  let returned: string;
  try {
    returned = (await phoneRequest<{ url: string }>("auth.webSession", { url: page.toString(), callbackScheme: SCHEME, callbackHost: AUTH_CHALLENGE_DEEP_LINK_HOST })).url;
  } catch (error) {
    if (error instanceof PhoneRequestError && error.code === "canceled") {
      throw new Error("Human verification was closed before it finished.");
    }
    throw new Error("Human verification could not open. Please try again.", { cause: error });
  }

  let callback: URL;
  try {
    callback = new URL(returned);
  } catch {
    throw new Error("Human verification could not finish.");
  }
  const token = callback.searchParams.get(AUTH_CHALLENGE_TOKEN_PARAM)?.trim() ?? "";
  if (
    callback.protocol !== `${SCHEME}:` ||
    callback.hostname.toLowerCase() !== AUTH_CHALLENGE_DEEP_LINK_HOST ||
    callback.searchParams.get(AUTH_CHALLENGE_STATE_PARAM) !== state ||
    !token ||
    token.length > TOKEN_MAX_LENGTH
  ) {
    throw new Error("Human verification could not finish.");
  }
  return token;
};

export const captchaHeaders = (token: string | undefined): Record<string, string> =>
  token ? { [AUTH_CAPTCHA_HEADER]: token } : {};

/**
 * The email sign-in link's proof (desktop-ui's seam, useMagicLinkAuth): the store app on an
 * iPhone that supports App Attest sends an attestation (ui/native/app-integrity.ts), as the React
 * Native app did; a key the backend no longer knows is replaced and sent once more. Anywhere else,
 * or when the proof can't be made or isn't accepted, the human check above.
 */
export const sendWithAuthProof = async (
  send: (proofHeaders: Record<string, string>) => Promise<Response>,
): Promise<Response> => {
  const humanCheck = async () => await send(captchaHeaders(await getPlatformChallengeToken()));
  const proof = await appIntegrityHeaders("magic-link");
  if (!proof) return await humanCheck();
  const response = await send(proof);
  const refused = await integrityErrorOf(response);
  if (!refused) return response;
  if (refused === "integrity_key_unknown") {
    forgetAppAttestKey();
    const renewed = await appIntegrityHeaders("magic-link");
    if (renewed) {
      const again = await send(renewed);
      if (!(await integrityErrorOf(again))) return again;
    }
  }
  console.info(`[attest] the backend refused the proof (${refused}); using the human check`);
  return await humanCheck();
};
