export const AUTH_CAPTCHA_HEADER = "x-captcha-response" as const;

export const AUTH_CHALLENGE_PAGE_PATH = "/challenge" as const;

export type AuthChallengeClient = "desktop" | "web";
export const AUTH_CHALLENGE_DEEP_LINK_HOST = "turnstile" as const;
export const AUTH_CHALLENGE_TOKEN_PARAM = "token" as const;
export const AUTH_CHALLENGE_STATE_PARAM = "state" as const;


/**
 * `embed=1`: the page shows only the Turnstile widget on a transparent page,
 * for an app that draws the check inside its own sign-in dialog, and tells
 * the app what it is doing with `AuthChallengeEmbedMessage`s posted to its
 * parent. `theme` (`light` or `dark`) matches the widget to the app.
 */
export const AUTH_CHALLENGE_EMBED_PARAM = "embed" as const;
export const AUTH_CHALLENGE_THEME_PARAM = "theme" as const;

/** The scheme an embedded desktop check hands its token back on; the app's own webview answers it. */
export const AUTH_CHALLENGE_INLINE_PROTOCOL = "stella-check" as const;

export type AuthChallengeEmbedPhase = "ready" | "interactive" | "solved" | "retrying";

export type AuthChallengeEmbedMessage = {
  type: "stella-challenge";
  phase: AuthChallengeEmbedPhase;
};

export const isAuthChallengeEmbedMessage = (value: unknown): value is AuthChallengeEmbedMessage => {
  const message = value as Partial<AuthChallengeEmbedMessage> | null;
  return (
    Boolean(message) &&
    typeof message === "object" &&
    message!.type === "stella-challenge" &&
    (message!.phase === "ready" ||
      message!.phase === "interactive" ||
      message!.phase === "solved" ||
      message!.phase === "retrying")
  );
};
