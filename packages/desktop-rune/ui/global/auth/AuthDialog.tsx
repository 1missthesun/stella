import { Dialog, DialogBody, DialogCloseButton, DialogContent, DialogDescription, DialogTitle, Press, T, tx, VisuallyHidden } from "../../kit/compat";
import { useAuthDialog } from "./AuthDialog.styles";
import { useCallback, useEffect, useRef, useState } from "react";
import { MagicLinkAuthFlow } from "./MagicLinkAuthFlow";
import { authClient } from "@/global/auth/lib/auth-client";
import { useAuthSessionState } from "@/global/auth/hooks/use-auth-session-state";
import { accountLabel, useAccountHint } from "@/global/auth/hooks/use-account-hint";
import { useAuthBootstrapState } from "@/global/auth/BackendAuthProvider";
import { RememberedAccountSignIn } from "./RememberedAccountSignIn";
import { dropAfterSignIn } from "@/global/auth/sign-in-then";
import { stageHeldSendForRedirect } from "@/features/chat/held-send";
import {
  applyAndVerifyAccountSessionToken,
  startBrowserGoogleSignIn,
} from "@/global/auth/services/account-connection";
import { refreshAuthSession } from "@/global/auth/services/auth-session";
import {
  generateClaimSecret,
  hashClaimSecret,
} from "@/global/auth/lib/claim-secret";
import {
  createSignInAttemptId,
  signInHandoffIo,
} from "@/global/auth/lib/sign-in-handoff-io";
import {
  readSignInHandoffStart,
  signInAttemptDeadline,
  watchSignInAttempts,
  type SignInAttempt,
} from "@stella/contracts/auth-handoff";
import { steadyNow } from "@stella/contracts/server-clock";
import { openExternalUrl } from "@/platform/desktop/open-external";
import { requireBackendUrl } from "@/platform/backend/backend-url";
import { useT } from "@/shared/i18n";
import {
  fetchWithDeadline,
  REQUEST_BUDGET_MS,
} from "@stella/contracts/request-deadline";

interface AuthDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type SocialSignInResult = {
  data?: {
    url?: string;
  } | null;
  error?: {
    message?: string;
    statusText?: string;
  } | null;
};

type Translate = ReturnType<typeof useT>;

const startDesktopSocialAuth = async (t: Translate) => {
  const backendUrl = requireBackendUrl();
  const claimSecret = generateClaimSecret();
  const attemptId = createSignInAttemptId();
  const response = await fetchWithDeadline(
    fetch,
    `${backendUrl}/api/auth/desktop-social/start`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: "google",
        claimHash: await hashClaimSecret(claimSecret),
        attemptId,
      }),
    },
    { label: "sign-in", timeoutMs: REQUEST_BUDGET_MS.call },
  );
  const data = (await response.json().catch(() => null)) as {
    callbackURL?: string;
    error?: string;
  } | null;
  const started = readSignInHandoffStart(data);
  if (!response.ok || !started || !data?.callbackURL) {
    throw new Error(data?.error || t("global.auth.googleStartFailed"));
  }
  return {
    backendUrl,
    callbackURL: data.callbackURL,
    // Waits as long as the server keeps the request (its time left, not a fixed local limit).
    attempt: {
      requestId: started.requestId,
      claimSecret,
      deadline: signInAttemptDeadline(started, steadyNow()),
    } satisfies SignInAttempt,
  };
};

const pollDesktopSocialAuth = async (
  backendUrl: string,
  attempt: SignInAttempt,
  signal: AbortSignal,
  t: Translate,
): Promise<boolean> => {
  let attempts = [attempt];
  const { io, dispose } = signInHandoffIo();
  try {
    const outcome = await watchSignInAttempts({
      io,
      backendUrl,
      attempts: () => attempts,
      dropAttempt: () => {
        attempts = [];
      },
      signal,
    });
    if (outcome.kind === "canceled") return false;
    if (outcome.kind === "token") {
      await applyAndVerifyAccountSessionToken(outcome.token);
      return true;
    }
    if (outcome.kind === "expired") throw new Error(t("global.auth.googleExpired"));
    throw new Error(t("global.auth.googleNoSession"));
  } finally {
    dispose();
  }
};

export const AuthDialog = ({ open, onOpenChange }: AuthDialogProps) => {
  const s = useAuthDialog();
  const t = useT();
  const { hasConnectedAccount } = useAuthSessionState();
  const bootstrapStatus = useAuthBootstrapState().status;
  const signedIn = hasConnectedAccount && bootstrapStatus === "ready";
  useEffect(() => {
    if (signedIn && open) onOpenChange(false);
  }, [signedIn, open, onOpenChange]);
  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (!next) dropAfterSignIn();
      onOpenChange(next);
    },
    [onOpenChange],
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent fit {...s.authDialogContent}>
        <VisuallyHidden asChild>
          <DialogTitle>{t("global.auth.welcomeTitle")}</DialogTitle>
        </VisuallyHidden>
        <VisuallyHidden asChild>
          <DialogDescription>
            {t("global.auth.welcomeDescription")}
          </DialogDescription>
        </VisuallyHidden>
        <DialogCloseButton {...s.authDialogClose} />
        <DialogBody {...s.authDialogBody}>
          <SignInChoices onDismiss={() => handleOpenChange(false)} />
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
};

function SignInChoices({ onDismiss }: { onDismiss: () => void }) {
  const hint = useAccountHint();
  const [showMethods, setShowMethods] = useState(false);
  if (hint === undefined) return null;
  const account = accountLabel(hint);
  if (hint?.signedOut && account && !showMethods) {
    return (
      <RememberedAccountSignIn hint={hint} account={account} onSignIn={() => setShowMethods(true)} onDismiss={onDismiss} />
    );
  }
  return <AuthMethods loginHint={hint?.signedOut ? hint.email : null} />;
}

export function AuthMethods({ loginHint }: { loginHint?: string | null } = {}) {
  const s = useAuthDialog();
  const t = useT();
  const { user } = useAuthSessionState();
  const bootstrapStatus = useAuthBootstrapState().status;
  const accountHint =
    loginHint ??
    (bootstrapStatus === "reauth_required" ? (user?.email ?? null) : null);
  return (
    <>
      <col {...s.authDialogHero}>
        <T {...tx(s.authDialogHero)} w="full" {...s.authDialogHeadline}>{t("global.auth.welcomeTitle")}</T>
        <T {...tx(s.authDialogHero)} w="full" {...s.authDialogSub}>{t("global.auth.welcomeSub")}</T>
      </col>
      <GoogleAuthButton loginHint={accountHint} />
      <PasskeyAuthButton />
      <row {...s.authDialogMethodDivider}>
        <box {...s.authDialogMethodDividerLine} />
        <T {...tx(s.authDialogMethodDivider)}>{t("global.auth.orUseEmail")}</T>
        <box {...s.authDialogMethodDividerLine} />
      </row>
      <MagicLinkAuthFlow hideEmailLabel inputVariant="normal" emailPlaceholder={t("global.auth.emailPlaceholder")} autoFocus buttonClassName="pill-btn pill-btn--primary pill-btn--lg auth-dialog-cta" buttonVariant="primary" buttonSize="large" submitLabel={t("common.continue")} sendingLabel={t("global.auth.sending")} resendLabel={t("global.auth.resendEmail")} sentMessage={t("global.auth.magicLinkSentDesktop")} openInboxClassName="pill-btn pill-btn--primary pill-btn--lg auth-dialog-open-inbox" styles={{ form: s.authDialogForm, button: s.authDialogCta, extras: s.authDialogExtras, extrasOpen: s.authDialogExtrasOpen, extrasInner: s.authDialogExtrasInner, sent: s.authDialogSent, openInbox: s.authDialogOpenInbox, error: s.authDialogError }} />
    </>
  );
}

function GoogleAuthButton({ loginHint }: { loginHint?: string | null }) {
  const s = useAuthDialog();
  const t = useT();
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The wait ends when this button goes away (dialog closed, signed in or out elsewhere).
  const waitRef = useRef<AbortController | null>(null);
  useEffect(() => () => waitRef.current?.abort(), []);

  const handleSignIn = useCallback(async () => {
    setError(null);
    setIsSigningIn(true);
    waitRef.current?.abort();
    const wait = new AbortController();
    waitRef.current = wait;

    try {
      if (!window.desktop) {
        let result: SocialSignInResult | undefined;
        // Google's page replaces this one: a message waiting for the sign-in goes with the tab, to
        // send when it comes back signed in.
        stageHeldSendForRedirect();
        try {
          result = (await startBrowserGoogleSignIn()) as
            | SocialSignInResult
            | undefined;
        } catch {
          setError(t("global.auth.googleStartFailed"));
          return;
        }
        if (result?.error) {
          setError(
            result.error.message ||
              result.error.statusText ||
              t("global.auth.googleStartFailed"),
          );
        }
        return;
      }

      const { backendUrl, callbackURL, attempt } =
        await startDesktopSocialAuth(t);
      const result = (await authClient.signIn.social({
        provider: "google",
        callbackURL,
        disableRedirect: true,
        ...(loginHint ? { loginHint } : {}),
      })) as SocialSignInResult | undefined;
      const url = result?.data?.url;

      if (result?.error || !url) {
        setError(
          result?.error?.message ||
            result?.error?.statusText ||
            t("global.auth.googleStartFailed"),
        );
        return;
      }

      openExternalUrl(url);
      await pollDesktopSocialAuth(backendUrl, attempt, wait.signal, t);
    } catch (err) {
      if (wait.signal.aborted) return;
      setError(
        err instanceof Error ? err.message : t("global.auth.googleStartFailed"),
      );
    } finally {
      if (waitRef.current === wait) {
        waitRef.current = null;
        if (!wait.signal.aborted) setIsSigningIn(false);
      }
    }
  }, [loginHint, t]);

  return (
    <col {...s.authDialogGoogleWrap}>
      <Press {...s.authDialogGoogle} onPress={handleSignIn} disabled={isSigningIn} {...((isSigningIn) ? s.authDialogGoogleDisabled : null)}>
        <GoogleIcon />
        {isSigningIn
          ? t("global.auth.googleWaiting")
          : t("global.auth.googleContinue")}
      </Press>
      {error ? <T w="full" {...s.authDialogError}>{error}</T> : null}
    </col>
  );
}

/** Passkeys bind to the auth domain, so this only offers itself in the web shell. */
function PasskeyAuthButton() {
  const s = useAuthDialog();
  const t = useT();
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSignIn = useCallback(async () => {
    setError(null);
    setIsSigningIn(true);
    try {
      const result = await authClient.signIn.passkey();
      if (result.error) {
        setError(result.error.message || t("global.auth.passkeyFailed"));
        return;
      }
      await refreshAuthSession();
    } catch {
      setError(t("global.auth.passkeyFailed"));
    } finally {
      setIsSigningIn(false);
    }
  }, [t]);

  if (window.desktop) return null;

  return (
    <col {...s.authDialogGoogleWrap}>
      <Press {...s.authDialogGoogle} onPress={handleSignIn} disabled={isSigningIn} {...((isSigningIn) ? s.authDialogGoogleDisabled : null)}>
        {t("global.auth.passkeyContinue")}
      </Press>
      {error ? <T w="full" {...s.authDialogError}>{error}</T> : null}
    </col>
  );
}

const GOOGLE_G = '<path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.91c1.7-1.57 2.69-3.89 2.69-6.62Z"/><path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.95-2.18l-2.91-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.71H.96v2.33A9 9 0 0 0 9 18Z"/><path fill="#FBBC05" d="M3.97 10.71A5.41 5.41 0 0 1 3.69 9c0-.59.1-1.16.28-1.71V4.96H.96A9 9 0 0 0 0 9c0 1.45.35 2.82.96 4.04l3.01-2.33Z"/><path fill="#EA4335" d="M9 3.58c1.32 0 2.51.45 3.44 1.35l2.58-2.58C13.46.89 11.42 0 9 0A9 9 0 0 0 .96 4.96l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58Z"/>';

function GoogleIcon() {
  return <icon svg={GOOGLE_G} name="auth/google-g" view={18} size={18} inert />;
}
