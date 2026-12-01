// What the host's part of Stella's AOT executable (node-shared/shared/stella-aot.ts) is built
// from, and whether it still matches: the size and mtime stamps of every file the host graph
// read (source-stamps.ts), and the UI boot bundle compiled in beside it. Shared by the builder
// (scripts/build-stella-aot.mjs) and the host's start (host-aot.ts).

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { currentBuild, stampAll, stampsMatch } from "./source-stamps";
import { UI_CACHE_DIR } from "./ui-cache";

const REPO_ROOT = path.resolve(import.meta.dir, "../../../..");

/** Where the UI boot bundle's compiled form goes: one folder per boot bundle folder. */
export const UI_AOT_DIR = path.resolve(import.meta.dir, "../../.cache/ui-aot");

/** Files whose change makes the host's part stale though the host graph doesn't import them. */
const BUILD_TOOLS = [
  "scripts/build-stella-aot.mjs",
  "packages/node-shared/shared/stella-aot.ts",
  "packages/node-shared/shared/bun-executable.ts",
  "packages/desktop-rune/host/services/host-aot-sources.ts",
  "packages/desktop-rune/host/services/host-aot.ts",
].map((file) => path.join(REPO_ROOT, file));

export type HostAotUi = { cache: string; file: string };
export type HostAotPart = { stamps: Record<string, string>; ui: HostAotUi | null; mode: "production" };

/**
 * The UI boot bundle the host would boot from now, when it is one the executable can hold: a
 * production bundle (the executable's React is production) in one file, not modules.
 */
export async function currentUiBootBundle(): Promise<string | null> {
  const build = await currentBuild(UI_CACHE_DIR).catch(() => null);
  if (!build || !existsSync(`${build.file}.jsc`)) return null;
  try {
    const key = JSON.parse(build.key) as { mode?: string; modules?: boolean };
    return key.mode === "production" && !key.modules ? build.file : null;
  } catch {
    return null;
  }
}

/**
 * The boot bundle as a module the compiler takes: the file is a CommonJS factory
 * `(function(exports, require, module, __filename, __dirname) {...})` between a `// @bun` header
 * and a sourceURL footer; its compiled form exports that factory, so the UI loader runs it exactly
 * as it runs the file.
 */
async function writeUiTwin(cache: string): Promise<string | null> {
  const file = path.join(UI_AOT_DIR, path.basename(path.dirname(cache)), "App.js");
  if (existsSync(file)) return file;
  const lines = readFileSync(cache, "utf8").split("\n");
  if (lines[0]?.startsWith("// @bun")) lines.shift();
  while (lines.length && (lines.at(-1)!.trim() === "" || lines.at(-1)!.startsWith("//# sourceURL="))) lines.pop();
  const body = lines.join("\n").trim();
  if (!body.startsWith("(function(")) return null;
  await mkdir(path.dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, `module.exports = ${body};\n`);
  renameSync(`${file}.tmp`, file);
  return file;
}

/** The host's part of a build from the host graph's `inputs`, the UI boot bundle with it when there is one. */
export async function hostAotSources(_root: string, inputs: string[]): Promise<HostAotPart | null> {
  const stamps = await stampAll(inputs, BUILD_TOOLS);
  if (!stamps) return null;
  const cache = await currentUiBootBundle();
  const file = cache ? await writeUiTwin(cache).catch(() => null) : null;
  return { stamps, ui: cache && file ? { cache, file } : null, mode: "production" };
}

/** Whether the host's part still matches the sources (and, unless `ignoreUi`, the UI boot bundle). */
export async function hostPartFresh(_root: string, build: { host: HostAotPart | null }, ignoreUi = false): Promise<boolean> {
  if (!build.host || !(await stampsMatch(build.host.stamps))) return false;
  if (ignoreUi) return true;
  const cache = await currentUiBootBundle();
  return !cache || build.host.ui?.cache === cache;
}
