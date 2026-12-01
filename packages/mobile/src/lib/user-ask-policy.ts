import { useCallback, useEffect, useRef, useState } from "react";
import {
  DEFAULT_USER_ASK_ESCALATION_POLICY,
  normalizeUserAskEscalationPolicy,
  type UserAskEscalationPolicy,
} from "@stella/contracts/user-ask";
import { backendOrigin, getJson, HttpRequestError, putJson } from "./http";

const LOAD_RETRY_MS = 15_000;

const isMissingRoute = (error: unknown): boolean =>
  error instanceof HttpRequestError &&
  (error.status === 404 || error.status === 501 || error.status === 405);

const unwrap = (payload: unknown): unknown => {
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const source = payload as Record<string, unknown>;
    if (source.policy && typeof source.policy === "object") return source.policy;
  }
  return payload;
};

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type QuietHoursChange = Partial<Mutable<UserAskEscalationPolicy["quietHours"]>>;
type PolicyChange = Partial<
  Mutable<Omit<UserAskEscalationPolicy, "quietHours" | "schemaVersion" | "timeZone">>
> & { quietHours?: QuietHoursChange };

/** Only what the user changed: the server keeps every other field as the account has it. */
const changeFrom = (
  base: UserAskEscalationPolicy,
  next: UserAskEscalationPolicy,
): PolicyChange => {
  const change: PolicyChange = {};
  if (next.ceiling !== base.ceiling) change.ceiling = next.ceiling;
  if (next.soundEnabled !== base.soundEnabled) change.soundEnabled = next.soundEnabled;
  if (next.quietHoursCeiling !== base.quietHoursCeiling) {
    change.quietHoursCeiling = next.quietHoursCeiling;
  }
  if (next.maxPerHour !== base.maxPerHour) change.maxPerHour = next.maxPerHour;
  const quiet: QuietHoursChange = {};
  if (next.quietHours.enabled !== base.quietHours.enabled) quiet.enabled = next.quietHours.enabled;
  if (next.quietHours.startMinute !== base.quietHours.startMinute) {
    quiet.startMinute = next.quietHours.startMinute;
  }
  if (next.quietHours.endMinute !== base.quietHours.endMinute) {
    quiet.endMinute = next.quietHours.endMinute;
  }
  if (Object.keys(quiet).length > 0) change.quietHours = quiet;
  return change;
};

export type UserAskPolicyView = {
  policy: UserAskEscalationPolicy;
  loaded: boolean;
  /** The account's policy has been read, so a change can be saved against it. */
  ready: boolean;
  available: boolean;
  saving: boolean;
  failed: boolean;
  update: (next: UserAskEscalationPolicy) => void;
};

/**
 * The account's policy for asks that need the user. Until it has been read, the shown values are
 * only defaults: changes wait for the read, so a slow or failed load never saves defaults over the
 * user's settings. `ownerKey` is the signed-in account; another account starts over.
 */
export function useUserAskEscalationPolicy(
  enabled: boolean,
  active: boolean,
  ownerKey?: string | null,
): UserAskPolicyView {
  const [policy, setPolicy] = useState<UserAskEscalationPolicy>(
    DEFAULT_USER_ASK_ESCALATION_POLICY,
  );
  const [loaded, setLoaded] = useState(false);
  const [ready, setReady] = useState(false);
  const [available, setAvailable] = useState(true);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const serverPolicy = useRef<UserAskEscalationPolicy | null>(null);
  const owner = useRef(ownerKey);

  useEffect(() => {
    if (owner.current === ownerKey && enabled) return;
    owner.current = ownerKey;
    serverPolicy.current = null;
    setPolicy(DEFAULT_USER_ASK_ESCALATION_POLICY);
    setLoaded(false);
    setReady(false);
    setAvailable(true);
    setFailed(false);
  }, [enabled, ownerKey]);

  useEffect(() => {
    if (!enabled || !active) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    void getJson("/api/user-asks/policy", { origin: backendOrigin() })
      .then((payload) => {
        if (cancelled) return;
        const read = normalizeUserAskEscalationPolicy(unwrap(payload));
        serverPolicy.current = read;
        setPolicy(read);
        setAvailable(true);
        setLoaded(true);
        setReady(true);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoaded(true);
        if (isMissingRoute(error)) {
          setAvailable(false);
          return;
        }
        timer = setTimeout(() => setRetry((count) => count + 1), LOAD_RETRY_MS);
      });
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [active, enabled, ownerKey, retry]);

  const update = useCallback((next: UserAskEscalationPolicy) => {
    const base = serverPolicy.current;
    if (!base) return;
    const normalized = normalizeUserAskEscalationPolicy(next);
    const change = changeFrom(base, normalized);
    if (Object.keys(change).length === 0) return;
    const requestOwner = owner.current;
    serverPolicy.current = normalizeUserAskEscalationPolicy({
      ...base,
      ...change,
      quietHours: { ...base.quietHours, ...change.quietHours },
    });
    setPolicy(serverPolicy.current);
    setFailed(false);
    setSaving(true);
    void putJson("/api/user-asks/policy", change, {
      origin: backendOrigin(),
    })
      .then((payload) => {
        if (owner.current !== requestOwner) return;
        const saved = unwrap(payload);
        if (saved && typeof saved === "object") {
          serverPolicy.current = normalizeUserAskEscalationPolicy(saved);
          setPolicy(serverPolicy.current);
        }
        setSaving(false);
      })
      .catch((error: unknown) => {
        if (owner.current !== requestOwner) return;
        setSaving(false);
        serverPolicy.current = base;
        setPolicy(base);
        if (isMissingRoute(error)) {
          setAvailable(false);
          return;
        }
        setFailed(true);
      });
  }, []);

  return { policy, loaded, ready, available, saving, failed, update };
}
