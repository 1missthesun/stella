import { steadyNow } from "@stella/contracts/server-clock";
import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type FormEvent,
  type ReactNode,
  type SetStateAction,
} from "react";
import {
  applyAndVerifyAccountSessionToken,
  buildMagicLinkSendRequest,
} from "@/global/auth/services/account-connection";
import {
  claimSessionToken,
  generateClaimSecret,
  hashClaimSecret,
} from "@/global/auth/lib/claim-secret";
import { requireBackendUrl } from "@/platform/backend/backend-url";
import { useT, useTPlural } from "@/shared/i18n";
import { getPlatformChallengeToken } from "@/platform/auth/challenge-token";
import {
  fetchWithDeadline,
  REQUEST_BUDGET_MS,
} from "@stella/contracts/request-deadline";

type Status = "idle" | "sending" | "sent" | "verifying" | "error";

type MagicLinkError =
  | { kind: "key"; key: string }
  | { kind: "plural"; key: string; count: number }
  | { kind: "text"; text: string };

class MagicLinkKeyError extends Error {
  readonly key: string;
  constructor(key: string) {
    super(key);
    this.key = key;
  }
}

const toMagicLinkError = (err: unknown): MagicLinkError => {
  if (err instanceof MagicLinkKeyError) return { kind: "key", key: err.key };
  if (err instanceof Error) return { kind: "text", text: err.message };
  return { kind: "key", key: "global.auth.magicLinkFailed" };
};

const POLL_INTERVAL_MS = 2500;
const RESEND_COOLDOWN_MS = 30_000;

interface UseMagicLinkAuthResult {
  email: string;
  setEmail: Dispatch<SetStateAction<string>>;
  status: Status;
  sentToEmail: string | null;
  error: string | null;
  handleMagicLinkSubmit: (event: FormEvent) => Promise<void>;
  resend: () => Promise<void>;
  resendCooldownSeconds: number;
  isResending: boolean;
  reset: () => void;
}

type MagicLinkAuthState = Omit<UseMagicLinkAuthResult, "error"> & {
  errorState: MagicLinkError | null;
};

const MagicLinkAuthContext = createContext<MagicLinkAuthState | null>(null);

function useMagicLinkAuthState(): MagicLinkAuthState {
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState<MagicLinkError | null>(null);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [sentToEmail, setSentToEmail] = useState<string | null>(null);
  const [cooldownUntil, setCooldownUntil] = useState<number>(0);
  const claimSecretRef = useRef<string | null>(null);
  const [now, setNow] = useState(() => steadyNow());
  const [isResending, setIsResending] = useState(false);

  const sendMagicLink = async (
    targetEmail: string,
    mode: "initial" | "resend",
  ): Promise<boolean> => {
    setError(null);
    if (mode === "initial") setStatus("sending");
    else setIsResending(true);

    try {
      const backendUrl = requireBackendUrl();
      const turnstileToken = await getPlatformChallengeToken();
      const sendRequest = buildMagicLinkSendRequest(targetEmail, turnstileToken);
      const claimSecret = generateClaimSecret();
      claimSecretRef.current = claimSecret;
      const response = await fetchWithDeadline(
        fetch,
        `${backendUrl}/api/auth/link/send`,
        {
          method: "POST",
          headers: sendRequest.headers,
          body: JSON.stringify({
            ...sendRequest.body,
            claimHash: await hashClaimSecret(claimSecret),
          }),
        },
        { label: "sign-in link", timeoutMs: REQUEST_BUDGET_MS.call },
      );

      if (response.status === 429) {
        const retryAfterHeader = response.headers.get("Retry-After");
        const retryAfterSec = retryAfterHeader
          ? Math.max(1, parseInt(retryAfterHeader, 10) || 1)
          : 60;
        setCooldownUntil(steadyNow() + retryAfterSec * 1000);
        setError({
          kind: "plural",
          key: "global.auth.tooManyRequests",
          count: retryAfterSec,
        });
        if (mode === "initial") setStatus("error");
        return false;
      }

      const data = (await response.json()) as {
        requestId?: string;
        error?: string;
      };
      if (!response.ok || !data.requestId) {
        if (data.error) throw new Error(data.error);
        throw new MagicLinkKeyError("global.auth.sendFailed");
      }
      setRequestId(data.requestId);
      setSentToEmail(targetEmail);
      setStatus("sent");
      setCooldownUntil(steadyNow() + RESEND_COOLDOWN_MS);
      return true;
    } catch (err) {
      if (mode === "initial") setStatus("error");
      setError(toMagicLinkError(err));
      return false;
    } finally {
      if (mode === "resend") setIsResending(false);
    }
  };

  const handleMagicLinkSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = email.trim();

    if (!trimmed) {
      setError({ kind: "key", key: "global.auth.enterEmail" });
      return;
    }

    await sendMagicLink(trimmed, "initial");
  };

  const resend = async () => {
    const trimmed = email.trim();
    if (!trimmed) return;
    if (steadyNow() < cooldownUntil) return;
    if (isResending) return;
    await sendMagicLink(trimmed, "resend");
  };

  useEffect(() => {
    if (cooldownUntil <= steadyNow()) return;
    const id = setInterval(() => setNow(steadyNow()), 500);
    return () => clearInterval(id);
  }, [cooldownUntil]);

  const resendCooldownSeconds = Math.max(
    0,
    Math.ceil((cooldownUntil - now) / 1000),
  );

  useEffect(() => {
    if (status !== "sent" || !requestId) return;
    let cancelled = false;
    const backendUrl = requireBackendUrl();

    const poll = async () => {
      while (!cancelled) {
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
        if (cancelled) return;

        try {
          const res = await fetchWithDeadline(
            fetch,
            `${backendUrl}/api/auth/link/status?requestId=${encodeURIComponent(requestId)}`,
            {},
            { label: "sign-in status", timeoutMs: REQUEST_BUDGET_MS.lookup },
          );
          if (!res.ok) continue;
          const data = (await res.json()) as { status: string };

          if (data.status === "completed") {
            if (cancelled) return;
            setStatus("verifying");
            try {
              const secret = claimSecretRef.current;
              const token = secret
                ? await claimSessionToken(backendUrl, requestId, secret)
                : null;
              if (!token) {
                throw new Error("Handoff could not be claimed.");
              }
              claimSecretRef.current = null;
              await applyAndVerifyAccountSessionToken(token);
            } catch {
              setStatus("error");
              setError({ kind: "key", key: "global.auth.finishFailed" });
              setRequestId(null);
            }
            return;
          }

          if (data.status === "expired") {
            if (cancelled) return;
            setStatus("error");
            setError({ kind: "key", key: "global.auth.signInLinkExpired" });
            setRequestId(null);
            return;
          }
        } catch {}
      }
    };

    void poll();
    return () => {
      cancelled = true;
    };
  }, [status, requestId]);

  // An error belongs to the address it was about: editing the address clears it, so a new
  // attempt (or the dialog opened again later) never shows the last one's failure.
  const updateEmail: Dispatch<SetStateAction<string>> = (next) => {
    setEmail(next);
    setError(null);
    setStatus((current) => (current === "error" ? "idle" : current));
  };

  const reset = () => {
    setEmail("");
    setStatus("idle");
    setError(null);
    setRequestId(null);
    setSentToEmail(null);
    setCooldownUntil(0);
    setIsResending(false);
  };

  return {
    email,
    setEmail: updateEmail,
    status,
    sentToEmail,
    errorState: error,
    handleMagicLinkSubmit,
    resend,
    resendCooldownSeconds,
    isResending,
    reset,
  };
}

export function MagicLinkAuthProvider({ children }: { children: ReactNode }) {
  const value = useMagicLinkAuthState();
  return createElement(MagicLinkAuthContext.Provider, { value }, children);
}

export const useMagicLinkAuth = (): UseMagicLinkAuthResult => {
  const value = useContext(MagicLinkAuthContext);
  const t = useT();
  const tPlural = useTPlural();
  if (!value) {
    throw new Error(
      "useMagicLinkAuth must be used within MagicLinkAuthProvider",
    );
  }
  const { errorState, ...rest } = value;
  const error =
    errorState === null
      ? null
      : errorState.kind === "text"
        ? errorState.text
        : errorState.kind === "plural"
          ? tPlural(errorState.key, errorState.count)
          : t(errorState.key);
  return { ...rest, error };
};
