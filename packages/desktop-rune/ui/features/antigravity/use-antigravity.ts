import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { AntigravitySignInProgress, AntigravityStatus } from "@stella/contracts/antigravity";
import { createResourceStore, useResourceStore } from "@/shared/lib/resource-cache";

const KEY = "default" as const;

const statusStore = createResourceStore<typeof KEY, AntigravityStatus | null>({
  fetcher: async () => (await window.desktop?.system?.antigravityStatus?.()) ?? null,
  staleMs: 30_000,
});

export type AntigravitySignIn =
  | { state: "idle" }
  | { state: "running"; progress: AntigravitySignInProgress; submitting: boolean }
  | { state: "failed"; message: string };

const STATUS_RETRY_MS = 2_000;

const IDLE: AntigravitySignIn = { state: "idle" };
// @reloadable a sign-in under way in the host; a reload only loses this view of it
let current: AntigravitySignIn = IDLE;
const listeners = new Set<() => void>();
const set = (next: AntigravitySignIn) => {
  current = next;
  for (const listener of [...listeners]) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const messageOf = (error: unknown): string =>
  (error instanceof Error ? error.message : "").replace(/^Error invoking remote method '[^']*': (?:Error: )?/u, "");

export function useAntigravity() {
  const { data: status, error, refresh } = useResourceStore(statusStore, KEY);
  const signIn = useSyncExternalStore(subscribe, () => current, () => current);
  const available = Boolean(window.desktop?.system?.signInAntigravity);

  useEffect(() => {
    if (!error) return;
    const timer = window.setTimeout(() => void refresh(), STATUS_RETRY_MS);
    return () => window.clearTimeout(timer);
  }, [error, refresh]);

  useEffect(() => {
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);

  const start = useCallback(async (): Promise<boolean> => {
    const system = window.desktop?.system;
    if (!system?.signInAntigravity) return false;
    set({ state: "running", progress: { phase: "preparing" }, submitting: false });
    const stop = system.onAntigravitySignInProgress((progress) =>
      set({ state: "running", progress, submitting: false }),
    );
    try {
      statusStore.set(KEY, await system.signInAntigravity());
      set(IDLE);
      return true;
    } catch (error) {
      const message = messageOf(error);
      set(/cancel/iu.test(message) ? IDLE : { state: "failed", message });
      return false;
    } finally {
      stop();
    }
  }, []);

  const submit = useCallback(async (code: string): Promise<void> => {
    if (current.state !== "running" || current.progress.phase !== "code" || !code.trim()) return;
    const { progress } = current;
    set({ state: "running", progress, submitting: true });
    try {
      await window.desktop?.system?.answerAntigravitySignIn(progress.loginId, code);
    } catch (error) {
      set({ state: "running", progress, submitting: false });
      throw new Error(messageOf(error));
    }
  }, []);

  const cancel = useCallback(() => {
    set(IDLE);
    void window.desktop?.system?.cancelAntigravitySignIn();
  }, []);

  const signOut = useCallback(async () => {
    const next = await window.desktop?.system?.signOutAntigravity();
    if (next) statusStore.set(KEY, next);
  }, []);

  return { available, status: status ?? null, signIn, start, submit, cancel, signOut };
}

export type Antigravity = ReturnType<typeof useAntigravity>;
