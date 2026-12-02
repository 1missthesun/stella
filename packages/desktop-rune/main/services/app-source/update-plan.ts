import { git, gitRaw } from "@stella/node-shared/app-source/git.js";
import {
  isChildBuildScriptPath,
  isKernelSourcePath,
  isReloadableHostMainPath,
  REQUIRES_RESTART_MARKER,
} from "../../../host/kernel/kernel-files.ts";
import { classifyDepsStatic, isHardRestartDepConfigPath, type DepTarget } from "./dep-classify.js";

export const isDepConfigPath = (file: string) => {
  const norm = file.replaceAll("\\", "/").replace(/^\.\//, "");
  return (
    norm === "bun.lock" ||
    norm === "package.json" ||
    norm.endsWith("/package.json") ||
    isHardRestartDepConfigPath(norm)
  );
};

export const installs = (paths: string[]) => paths.some(isDepConfigPath);

const RUNTIME_PREFIXES = [
  "packages/runtime/",
  "packages/contracts/",
  "packages/agent/",
  "packages/node-shared/",
];

const LAUNCHER_MANIFEST = "packages/desktop/launcher.json";

export const runtimeChange = (file: string) =>
  RUNTIME_PREFIXES.some((prefix) => file.startsWith(prefix));

export const restartsRuntime = (paths: string[]) =>
  paths.some((file) => file === LAUNCHER_MANIFEST || runtimeChange(file));

/** Files inside the immutable Kernel, Rust engine, or launcher manifest that truly require a real process restart. */
export const touchesKernel = (paths: string[]) =>
  paths.some((file) => file === LAUNCHER_MANIFEST || isKernelSourcePath(file));

/** Files in the reloadable Host+Main generation (`main/`, non-kernel `host/`, shared workspace packages). */
export const touchesHostOrMain = (paths: string[]) =>
  paths.some((file) => isReloadableHostMainPath(file));

/** Child-process build scripts reloaded automatically on the next builder spawn. */
export const touchesChildBuildScripts = (paths: string[]) =>
  paths.some((file) => isChildBuildScriptPath(file));

const INTERFACE_PREFIX = "packages/desktop-rune/ui/";
const PUBLIC_PREFIX = "packages/desktop-rune/public/";

export const touchesUi = (paths: string[]) =>
  paths.some((file) => file.startsWith(INTERFACE_PREFIX) || file.startsWith(PUBLIC_PREFIX));

/** Synchronous lower-bound restart check (Kernel/Engine/Launcher). Pure-JS deps & reloadable host/main can hot-swap. */
export const relaunches = (paths: string[]) => touchesKernel(paths);

export const interfaceOnly = (paths: string[]) =>
  paths.length > 0 && !installs(paths) && paths.every((file) => file.startsWith(INTERFACE_PREFIX));

export type ChangeSetClassification =
  | {
      mode: "restart";
      reason: string;
      hasDeps: boolean;
      hasUi: boolean;
      hasHostMain: boolean;
      hasRuntime: boolean;
    }
  | {
      mode: "host-swap";
      hasDeps: boolean;
      depTargets: DepTarget[];
      depRemovedCount: number;
      hasUi: boolean;
      hasHostMain: boolean;
      hasRuntime: boolean;
      hasBuildScripts: boolean;
    }
  | {
      mode: "ui-or-runtime";
      hasDeps: false;
      hasUi: boolean;
      hasHostMain: false;
      hasRuntime: boolean;
      hasBuildScripts: boolean;
    };

/** Detects an added `@stella-requires-restart` marker in the diff between `from` and `to`. */
async function hasRequiresRestartMarker(
  cwd: string,
  from: string,
  to: string,
  signal?: AbortSignal,
): Promise<boolean> {
  const res = await gitRaw(
    cwd,
    ["diff", "-U0", from, to, "-S", REQUIRES_RESTART_MARKER, "--", ".", ":!packages/desktop-rune/host/kernel/kernel-files.ts"],
    { signal },
  );
  if (res.code !== 0 || !res.stdout) return false;
  for (const line of res.stdout.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++") && line.includes(REQUIRES_RESTART_MARKER)) {
      return true;
    }
  }
  return false;
}

/**
 * Classifies a commit delta (`from..to`) into:
 *   - `"restart"`: hard OS/Kernel/Engine wall, native/pinned dep change, or `@stella-requires-restart` marker
 *   - `"host-swap"`: reloadable `host/`/`main/` code and/or Stage-1 pure-JS dependency changes
 *   - `"ui-or-runtime"`: UI-only, runtime-only, or child build script changes
 */
export async function classifyChangeSet(
  cwd: string,
  from: string,
  to: string,
  paths: string[],
  signal?: AbortSignal,
): Promise<ChangeSetClassification> {
  const hasDeps = installs(paths);
  const hasUi = touchesUi(paths);
  const hasHostMain = touchesHostOrMain(paths);
  const hasRuntime = restartsRuntime(paths);
  const hasBuildScripts = touchesChildBuildScripts(paths);

  if (touchesKernel(paths)) {
    return { mode: "restart", reason: "kernel-or-engine-change", hasDeps, hasUi, hasHostMain, hasRuntime };
  }
  if (await hasRequiresRestartMarker(cwd, from, to, signal)) {
    return { mode: "restart", reason: "requires-restart-marker", hasDeps, hasUi, hasHostMain, hasRuntime };
  }
  if (hasDeps) {
    const depCheck = await classifyDepsStatic(cwd, from, to, paths, signal);
    if (!depCheck.pureJs) {
      return { mode: "restart", reason: depCheck.reason, hasDeps: true, hasUi, hasHostMain, hasRuntime };
    }
    const depsChanged = depCheck.requiresInstall;
    return {
      mode: "host-swap",
      hasDeps: depsChanged,
      depTargets: depCheck.targets,
      depRemovedCount: depCheck.removed.length,
      hasUi: hasUi || depsChanged,
      hasHostMain: hasHostMain || depsChanged,
      hasRuntime: hasRuntime || depsChanged,
      hasBuildScripts,
    };
  }
  if (hasHostMain) {
    return {
      mode: "host-swap",
      hasDeps: false,
      depTargets: [],
      depRemovedCount: 0,
      hasUi,
      hasHostMain: true,
      hasRuntime,
      hasBuildScripts,
    };
  }
  return {
    mode: "ui-or-runtime",
    hasDeps: false,
    hasUi,
    hasHostMain: false,
    hasRuntime,
    hasBuildScripts,
  };
}

export type UpdatePlan =
  | { kind: "none" }
  | {
      kind: "fast-forward";
      tip: string;
      count: number;
      subject: string;
    }
  | {
      kind: "clean";
      tip: string;
      count: number;
      subject: string;
      base: string;
      tree: string;
      identical: boolean;
      localChanges: boolean;
    }
  | {
      kind: "conflict";
      tip: string;
      count: number;
      subject: string;
      base: string;
      conflicts: string[];
      localChanges: boolean;
    };

export const conflictedPaths = (stdout: string): string[] => {
  const [stages = ""] = stdout.split("\n\n");
  const paths: string[] = [];
  for (const line of stages.split("\n").slice(1)) {
    const p = line.split("\t")[1]?.trim();
    if (p && !paths.includes(p)) paths.push(p);
  }
  return paths;
};

export const classifyUpdate = async (
  cwd: string,
  head: string,
  ref: string,
): Promise<UpdatePlan> => {
  const found = await gitRaw(cwd, ["log", "-1", "--format=%H%x00%s", `${ref}^{commit}`, "--"]);
  const [tip = "", subject = ""] = found.code === 0 ? found.stdout.trim().split("\0") : [];
  if (!tip || tip === head) return { kind: "none" };
  const [ours = 0, count = 0] = (
    await git(cwd, ["rev-list", "--left-right", "--count", `${head}...${tip}`])
  )
    .split(/\s+/)
    .map(Number);
  if (count === 0) return { kind: "none" };
  if (ours === 0) return { kind: "fast-forward", tip, count, subject };
  const base = await git(cwd, ["merge-base", head, tip]);
  const localChanges =
    (await gitRaw(cwd, ["diff", "--quiet", base, head])).code !== 0;
  const merge = await gitRaw(cwd, ["merge-tree", "--write-tree", head, tip]);
  if (merge.code === 1) {
    return {
      kind: "conflict",
      tip,
      count,
      subject,
      base,
      conflicts: conflictedPaths(merge.stdout),
      localChanges,
    };
  }
  if (merge.code !== 0) {
    throw new Error(merge.stderr.trim() || "Could not work out the merge.");
  }
  const tree = merge.stdout.split("\n")[0]!.trim();
  const upstreamTree = await git(cwd, ["rev-parse", `${tip}^{tree}`]);
  return {
    kind: "clean",
    tip,
    count,
    subject,
    base,
    tree,
    identical: tree === upstreamTree,
    localChanges,
  };
};
