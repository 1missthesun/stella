"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

export const SESSION_TOKEN_KEY = "better-auth_session_token";
export const SESSION_TOKEN_EVENT = "stella:session-token-change";

export type DesktopBridgeUser = {
  id?: string;
  email?: string;
  name?: string;
  isAnonymous?: boolean | null;
};

type DesktopStoreBridge = {
  getAuthToken?: () => Promise<string | null>;
};

export const hasStoredSessionToken = (): boolean => {
  if (typeof window === "undefined") return false;
  try {
    return (window.localStorage.getItem(SESSION_TOKEN_KEY)?.trim() ?? "") !== "";
  } catch {
    return false;
  }
};

export const hasDesktopBridgeAuth = (): boolean => {
  if (typeof window === "undefined") return false;
  return Boolean(
    (window as Window & { stellaDesktopStore?: DesktopStoreBridge })
      .stellaDesktopStore?.getAuthToken,
  );
};

export const hasStoredAuth = (): boolean =>
  hasStoredSessionToken() || hasDesktopBridgeAuth();

export const subscribeStoredAuth = (onStoreChange: () => void): (() => void) => {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === SESSION_TOKEN_KEY) onStoreChange();
  };
  window.addEventListener(SESSION_TOKEN_EVENT, onStoreChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(SESSION_TOKEN_EVENT, onStoreChange);
    window.removeEventListener("storage", onStorage);
  };
};

const readServerStoredAuth = () => false;

export function useHasStoredAuth(): boolean {
  return useSyncExternalStore(
    subscribeStoredAuth,
    hasStoredAuth,
    readServerStoredAuth,
  );
}

const decodeJwtPayload = (token: string): Record<string, unknown> | null => {
  const payload = token.split(".")[1];
  if (!payload) return null;
  try {
    return JSON.parse(
      atob(payload.replace(/-/g, "+").replace(/_/g, "/")),
    ) as Record<string, unknown>;
  } catch {
    return null;
  }
};

const userFromToken = (token: string): DesktopBridgeUser | null => {
  const payload = decodeJwtPayload(token);
  if (!payload) return null;
  const id = typeof payload.sub === "string" ? payload.sub : undefined;
  const email = typeof payload.email === "string" ? payload.email : undefined;
  const name = typeof payload.name === "string" ? payload.name : undefined;
  const isAnonymous =
    typeof payload.isAnonymous === "boolean" ? payload.isAnonymous : null;
  if (!id && !email) return null;
  return { id, email, name, isAnonymous };
};

export function useDesktopBridgeAuthUser(): DesktopBridgeUser | null {
  const [user, setUser] = useState<DesktopBridgeUser | null>(null);

  useEffect(() => {
    let cancelled = false;
    const bridge = (
      window as Window & { stellaDesktopStore?: DesktopStoreBridge }
    ).stellaDesktopStore;
    if (!bridge?.getAuthToken) return;

    void bridge
      .getAuthToken()
      .then((token) => (token ? userFromToken(token) : null))
      .then((nextUser) => {
        if (cancelled) return;
        setUser(nextUser);
      })
      .catch(() => {
        if (!cancelled) setUser(null);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  return user;
}
