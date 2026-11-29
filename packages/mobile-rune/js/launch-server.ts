/// <reference path="./natives.d.ts" />
// The first app module the bundle evaluates (boot-dom.ts imports it right after the polyfills): the
// server this run talks to. The phone's build reads `import.meta.env` from `__stellaViteEnv` at
// run time (desktop-rune host/vite-compat.ts, STELLA_RUNE_ENV_GLOBAL), so every module that reads
// the backend's address (backend-url.ts, the voice and model clients) gets a self-hosted
// server's when the person picked one, as packages/mobile's config/env does.

import { launchServer } from "./servers";

const built = import.meta.env as Record<string, unknown>;

const overrides: Record<string, string> = {};
if (launchServer.kind === "self-hosted") {
  const urls = launchServer.discovery?.urls;
  overrides.VITE_STELLA_BACKEND_URL = launchServer.origin;
  overrides.VITE_STELLA_SELF_HOSTED = "1";
  overrides.VITE_CANVAS_SHARE_BASE_URL = (urls?.canvasShare ?? launchServer.origin).replace(/\/+$/, "");
  if (urls?.appsHost) overrides.VITE_STELLA_APPS_HOST = urls.appsHost;
  if (urls?.appsAuthHost) overrides.VITE_STELLA_APPS_AUTH_HOST = urls.appsAuthHost;
}

(globalThis as { __stellaViteEnv?: Record<string, unknown> }).__stellaViteEnv = { ...built, ...overrides };

/** The backend Stella's own servers use (the build's), whichever server this run talks to. */
export const hostedBackendUrl = String(built.VITE_STELLA_BACKEND_URL ?? "").replace(/\/+$/, "");
