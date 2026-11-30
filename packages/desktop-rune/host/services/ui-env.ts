// The UI's VITE_* configuration (backend URL, Turnstile key, apps hosts; packages/desktop-rune/.env)
// in process.env, so the UI bundle's `import.meta.env` and main both see it.

import path from "node:path";
import { loadRendererEnv } from "@stella/node-shared/renderer/env";
import { uiBuildMode } from "./ui-mode";

const ENV_DIR = path.resolve(import.meta.dir, "../..");

export function applyUiEnv() {
  const env = loadRendererEnv(ENV_DIR, uiBuildMode());
  for (const [key, value] of Object.entries(env)) {
    if (key.startsWith("VITE_") && process.env[key] === undefined) process.env[key] = String(value);
  }
  process.env.VITE_TURNSTILE_SITE_KEY ??= "";
}
