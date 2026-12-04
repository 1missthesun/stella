"use client";

import { createAuthClient } from "better-auth/react";
import { jwtClient, magicLinkClient } from "better-auth/client/plugins";
import { readBackendUrl } from "./backend-url";
import { SESSION_TOKEN_EVENT, SESSION_TOKEN_KEY } from "./desktop-bridge-auth";

let currentSessionToken: string | undefined;
let latestResponseJwt: string | null = null;
let storageListenerInstalled = false;

const installStorageSync = () => {
  if (storageListenerInstalled || typeof window === "undefined") return;
  storageListenerInstalled = true;
  window.addEventListener("storage", (event) => {
    if (event.key !== null && event.key !== SESSION_TOKEN_KEY) return;
    currentSessionToken = event.newValue?.trim() ?? "";
    latestResponseJwt = null;
  });
};

const readSessionToken = (): string => {
  installStorageSync();
  if (currentSessionToken === undefined) {
    try {
      currentSessionToken =
        window.localStorage.getItem(SESSION_TOKEN_KEY)?.trim() ?? "";
    } catch {
      currentSessionToken = "";
    }
  }
  return currentSessionToken;
};

export const writeSessionToken = (token: string | null): void => {
  installStorageSync();
  const next = token?.trim() ?? "";
  const changed = currentSessionToken !== next;
  currentSessionToken = next;
  if (!next) latestResponseJwt = null;
  try {
    if (next) window.localStorage.setItem(SESSION_TOKEN_KEY, next);
    else window.localStorage.removeItem(SESSION_TOKEN_KEY);
  } catch {
    // Ignore storage quota or private-browsing failures.
  }
  if (changed && typeof window !== "undefined") {
    window.dispatchEvent(new Event(SESSION_TOKEN_EVENT));
  }
};

export const hasSessionToken = (): boolean => readSessionToken() !== "";

export const consumeResponseJwt = (): string | null => {
  const jwt = latestResponseJwt;
  latestResponseJwt = null;
  return jwt;
};

export const clearResponseJwt = (): void => {
  latestResponseJwt = null;
};

const createPlugins = () => [magicLinkClient(), jwtClient()];

type WebAuthClient = ReturnType<
  typeof createAuthClient<{ plugins: ReturnType<typeof createPlugins> }>
>;

let _instance: WebAuthClient | null = null;

export const authClient = new Proxy({} as WebAuthClient, {
  get(_target, prop, receiver) {
    if (!_instance) {
      const baseURL = readBackendUrl();
      if (!baseURL) {
        throw new Error("NEXT_PUBLIC_STELLA_BACKEND_URL is not configured.");
      }
      _instance = createAuthClient({
        baseURL,
        plugins: createPlugins(),
        fetchOptions: {
          credentials: "omit",
          onRequest(context) {
            const token = readSessionToken();
            if (token) context.headers.set("Authorization", `Bearer ${token}`);
            return context;
          },
          onResponse(context) {
            const rotated = context.response.headers
              .get("set-auth-token")
              ?.trim();
            if (rotated) writeSessionToken(rotated);
            const jwt = context.response.headers.get("set-auth-jwt")?.trim();
            if (jwt && readSessionToken() !== "") {
              const url = String(
                typeof context.request === "string" ||
                  context.request instanceof URL
                  ? context.request
                  : context.request.url,
              );
              if (!url.includes("/sign-out")) {
                latestResponseJwt = jwt;
              }
            }
          },
        },
        sessionOptions: {
          refetchOnWindowFocus: false,
        },
      });
    }
    return Reflect.get(_instance, prop, receiver);
  },
});
