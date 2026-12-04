"use client";

import { noteFreshTokenTime } from "@stella/contracts/backend/client";
import { serverNow } from "@stella/contracts/server-clock";
import {
  authClient,
  clearResponseJwt,
  consumeResponseJwt,
  hasSessionToken,
} from "./auth-client";

let cachedToken: string | null = null;
let tokenExpiresAt = 0;
let inflightTokenPromise: Promise<string | null> | null = null;

const REFRESH_MARGIN_MS = 60_000;

const parseTokenExpiresAt = (token: string): number => {
  try {
    const payload = JSON.parse(
      atob((token.split(".")[1] ?? "").replace(/-/g, "+").replace(/_/g, "/")),
    );
    if (typeof payload.exp !== "number") {
      throw new Error("Missing exp claim");
    }
    return payload.exp * 1000 - REFRESH_MARGIN_MS;
  } catch {
    return serverNow() + 4 * 60 * 1000;
  }
};

const cacheJwt = (token: string): string => {
  cachedToken = token;
  noteFreshTokenTime(token);
  tokenExpiresAt = parseTokenExpiresAt(token);
  return token;
};

type GetAuthTokenOptions = {
  forceRefresh?: boolean;
};

export async function getAuthToken(
  options: GetAuthTokenOptions = {},
): Promise<string | null> {
  const forceRefresh = options.forceRefresh ?? false;

  if (!hasSessionToken()) {
    clearCachedToken();
    return null;
  }

  if (!forceRefresh && cachedToken && serverNow() < tokenExpiresAt) {
    return cachedToken;
  }

  if (!forceRefresh) {
    const seeded = consumeResponseJwt();
    if (seeded) {
      const expiresAt = parseTokenExpiresAt(seeded);
      if (serverNow() < expiresAt) {
        cachedToken = seeded;
        noteFreshTokenTime(seeded);
        tokenExpiresAt = expiresAt;
        return seeded;
      }
    }
  }

  if (inflightTokenPromise) {
    return inflightTokenPromise;
  }

  if (forceRefresh) {
    cachedToken = null;
    tokenExpiresAt = 0;
    clearResponseJwt();
  }

  inflightTokenPromise = (async () => {
    try {
      const result = await authClient.token();
      const token = result.data?.token;
      if (!token) {
        cachedToken = null;
        tokenExpiresAt = 0;
        return null;
      }

      return cacheJwt(token);
    } catch {
      cachedToken = null;
      tokenExpiresAt = 0;
      return null;
    } finally {
      inflightTokenPromise = null;
    }
  })();

  return inflightTokenPromise;
}

export function clearCachedToken(): void {
  cachedToken = null;
  tokenExpiresAt = 0;
  inflightTokenPromise = null;
  clearResponseJwt();
}
