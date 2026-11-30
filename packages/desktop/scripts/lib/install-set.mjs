// Which of the tree's packages an installed Stella puts in node_modules.
//
// The root package.json is the Electron app's (its `main` is Electron's start.mjs): its
// dependencies are what only Electron uses, the renderer build toolchain (rolldown, Tailwind,
// the TanStack route generator), the renderer's UI libraries, Electron itself and esbuild.
// Everything the Rune host, its UI and the runtime load is declared by the workspace that imports
// it (scripts/invariants/deps-electron-only.mjs keeps it so). An install for Rune therefore
// leaves the root package out (`bun install --filter '!./'`), and one for Electron installs it
// all, as a developer checkout does.
//
// Runs before node_modules exists (install-deps.mjs, tidy-packages.mjs), so node: builtins only.

import fs from "node:fs";
import path from "node:path";

/** bun install's arguments for the Rune set: every workspace except the root package. */
export const RUNE_INSTALL_FILTER = Object.freeze(["--filter", "!./"]);

/** The launcher's folder (the one with launcher.lock) above an installed app, or null. */
export const launcherRootOf = (appRoot) => {
  let dir = path.resolve(appRoot);
  for (let up = 0; up < 3; up += 1) {
    dir = path.dirname(dir);
    if (fs.existsSync(path.join(dir, "launcher.lock"))) return dir;
  }
  return null;
};

/** `<launcher root>/electron-engine`: Electron chosen by hand (packages/desktop-rune/DISTRIBUTION.md). */
export const electronEngineRequested = (appRoot) => {
  const root = launcherRootOf(appRoot);
  return Boolean(root && fs.existsSync(path.join(root, "electron-engine")));
};

/**
 * Whether this install is for Rune: the launcher says so (STELLA_LAUNCHER_ENGINE=rune for the
 * installs it runs, and the Rune host keeps it set for its own), and nobody asked for Electron.
 */
export const installsForRune = (appRoot, env = process.env) =>
  env.STELLA_LAUNCHER_ENGINE === "rune" && !electronEngineRequested(appRoot);

/** The `bun install` arguments after "install" for this app's engine. */
export const installSetArgs = (appRoot, env = process.env) =>
  installsForRune(appRoot, env) ? [...RUNE_INSTALL_FILTER] : [];
