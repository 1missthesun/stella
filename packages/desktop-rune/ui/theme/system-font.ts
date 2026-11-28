import { execFile, spawnSync } from "node:child_process";

const LINUX_STACK = ["Segoe UI", "Roboto", "Helvetica Neue", "Noto Sans", "Arial"];

/** Where the host leaves the family it looked up at launch: the UI bundle holds its own copy of this module. */
const PREFETCHED = Symbol.for("stella.rune.systemFontFamily");
type FontGlobal = { [PREFETCHED]?: string };

let resolved: string | null = null;

const run = (cmd: string, args: string[]) => spawnSync(cmd, args, { encoding: "utf8", env: process.env }).stdout ?? "";
const runAsync = (cmd: string, args: string[]) =>
  new Promise<string>((resolve) => execFile(cmd, args, { encoding: "utf8", env: process.env }, (_error, stdout) => resolve(stdout ?? "")));

/** The family fontconfig binds strongly to `family` after config substitution (aliases such as Roboto → Liberation Sans). */
const strongFamilies = (pattern: string): string[] => {
  const line = pattern.split("\n").find((l) => l.trim().startsWith("family:")) ?? "";
  return [...line.matchAll(/"([^"]+)"\(s\)/g)].map((m) => m[1]!);
};

/**
 * Looks the family up off the main thread's path at launch (the host calls it before the UI loads), so
 * the UI's first `systemFontFamily()` doesn't wait on a chain of fontconfig processes.
 */
export async function prefetchSystemFontFamily(): Promise<void> {
  if (process.platform !== "linux") return;
  const answers = await Promise.all(
    LINUX_STACK.map((family) => Promise.all([runAsync("fc-match", [family, "--format=%{family[0]}"]), runAsync("fc-pattern", ["-c", family, "family"])])),
  );
  const index = answers.findIndex(([matched, pattern]) => matched.trim() && strongFamilies(pattern).includes(matched.trim()));
  (globalThis as FontGlobal)[PREFETCHED] = index >= 0 ? answers[index]![0].trim() : "sans";
}

/**
 * The face Chromium picks for desktop-ui's body stack (`-apple-system, BlinkMacSystemFont, "Segoe UI",
 * Roboto, "Helvetica Neue", "Noto Sans", Arial, sans-serif`): what text in portalled dialogs that sets
 * no family of its own is drawn in. On Linux Skia takes fontconfig's match for the first family whose
 * match is that family or one of its strong aliases. On macOS Rune names the system UI font
 * "System Font" (SF with its `opsz` axis and `trak` table applied as Chromium does).
 */
export function systemFontFamily(): string {
  if (resolved) return resolved;
  if (process.platform === "darwin") return (resolved = "System Font");
  if (process.platform === "win32") return (resolved = "Segoe UI");
  const prefetched = (globalThis as FontGlobal)[PREFETCHED];
  if (prefetched) return (resolved = prefetched);
  for (const family of LINUX_STACK) {
    const matched = run("fc-match", [family, "--format=%{family[0]}"]).trim();
    if (matched && strongFamilies(run("fc-pattern", ["-c", family, "family"])).includes(matched)) return (resolved = matched);
  }
  return (resolved = "sans");
}
