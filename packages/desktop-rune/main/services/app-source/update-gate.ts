import { promises as fs } from "node:fs";
import path from "node:path";
import { DirectoryLinkError, linkDirectory, removeScratchDir } from "@stella/node-shared/app-source/dir-links.js";
import { git, gitRaw, run } from "@stella/node-shared/app-source/git.js";
import { classifyDepsStatic, inspectStagedPackages, type DepTarget } from "./dep-classify.js";
import { installs } from "./update-plan.js";

export type GateResult = { ok: true } | { ok: false; output: string };

type Log = (event: string, data: Record<string, unknown>) => void;

const BUILD_TIMEOUT_MS = 5 * 60_000;
const OUTPUT_LIMIT = 4_000;
// The check builds the host bundle of the version being checked, with Bun, the way the host
// builds itself at start (packages/desktop-rune/host/services/host-bundle.ts).
const RUNE_HOST_BUILDER = path.join("packages", "desktop-rune", "host", "services", "host-bundle-build.ts");
const RUNE_HOST_BUILD = path.join("packages", "desktop-rune", ".cache", "host", "current.json");

type ScratchOptions = { background?: boolean; signal?: AbortSignal };

// Strictly non-host trees (other apps, Rust engine, website, CI, docs) never read by host-bundle-build.ts.
// Their `packages/*/package.json` manifests are still checked out so workspace discovery sees every package.
const SCRATCH_SKIP_PREFIXES = [
  "packages/website/",
  "packages/stella-office/",
  "packages/mobile/",
  "packages/mobile-screenshots/",
  "packages/desktop-rune/engine/",
  "packages/desktop-rune/web/",
  "packages/desktop-rune/demo/",
  "packages/executor-cloud/",
  "workers/",
  "launcher/",
  "infra/",
  "packaging/",
  ".github/",
  ".agents/",
];

const keepInHostScratch = (file: string): boolean => {
  if (!file) return false;
  for (const prefix of SCRATCH_SKIP_PREFIXES) {
    if (file.startsWith(prefix)) {
      return file === `${prefix}package.json`;
    }
  }
  return true;
};

/** The commit's desktop-host build tree: optionally skips unrelated apps/assets to cut scratch disk & checkout time. */
const writeTree = async (
  cwd: string,
  commit: string,
  scratch: string,
  options: ScratchOptions & { filter?: boolean },
): Promise<{ skipped: number }> => {
  await removeScratchDir(scratch);
  await fs.mkdir(scratch, { recursive: true });
  const index = `${scratch}.index`;
  const env = { GIT_INDEX_FILE: index };
  const gitOptions = { env, background: options.background, signal: options.signal };
  try {
    await git(cwd, ["read-tree", commit], gitOptions);
    if (options.filter === false) {
      await git(cwd, ["checkout-index", "-a", "-f", `--prefix=${scratch}${path.sep}`], gitOptions);
      return { skipped: 0 };
    }
    const allFiles = (await git(cwd, ["ls-files", "-z"], gitOptions)).split("\0").filter(Boolean);
    const kept = allFiles.filter(keepInHostScratch);
    const skipped = allFiles.length - kept.length;
    if (kept.length > 0) {
      await git(cwd, ["checkout-index", "-f", "-z", "--stdin", `--prefix=${scratch}${path.sep}`], {
        ...gitOptions,
        input: `${kept.join("\0")}\0`,
      });
    }
    return { skipped };
  } finally {
    await fs.rm(index, { force: true });
  }
};

/** What `bun install` reads of a commit: root files, patches and every package.json. */
const writeManifests = async (cwd: string, commit: string, scratch: string, signal?: AbortSignal) => {
  await removeScratchDir(scratch);
  await fs.mkdir(scratch, { recursive: true });
  const index = `${scratch}.index`;
  const gitOptions = { env: { GIT_INDEX_FILE: index }, background: true, signal };
  try {
    await git(cwd, ["read-tree", commit], gitOptions);
    const files = (await git(cwd, ["ls-files", "-z"], gitOptions))
      .split("\0")
      .filter(
        (file) =>
          file &&
          (!file.includes("/") || file.startsWith("patches/") || path.posix.basename(file) === "package.json"),
      );
    await git(cwd, ["checkout-index", "-f", "-z", "--stdin", `--prefix=${scratch}${path.sep}`], {
      ...gitOptions,
      input: `${files.join("\0")}\0`,
    });
  } finally {
    await fs.rm(index, { force: true });
  }
};

export const linkNodeModules = async (cwd: string, scratch: string) => {
  const [, packages] = await Promise.all([
    linkDirectory(path.join(cwd, "node_modules"), path.join(scratch, "node_modules")),
    fs.readdir(path.join(scratch, "packages"), { withFileTypes: true }).catch(() => []),
  ]);
  await Promise.all(
    packages.map(async (entry) => {
      if (!entry.isDirectory()) return;
      const from = path.join(cwd, "packages", entry.name, "node_modules");
      if (!(await fs.stat(from).catch(() => null))) return;
      await linkDirectory(from, path.join(scratch, "packages", entry.name, "node_modules"));
    }),
  );
};

export const linkFailureOutput = (error: DirectoryLinkError) =>
  [
    "The build check couldn't run on this computer, because the app's packages could not be linked into the check's scratch folder:",
    error.message,
    "Nothing is known to be wrong with the change itself. Make it in a draft, link the draft's packages there (packages/desktop/scripts/draft-deps.ts), and check that the host bundle builds (packages/desktop-rune/host/services/host-bundle-build.ts).",
  ].join("\n");

export const copyEnvFiles = async (cwd: string, scratch: string) => {
  const dir = path.join("packages", "desktop-rune");
  const names = await fs.readdir(path.join(cwd, dir)).catch(() => [] as string[]);
  const envNames = names.filter((name) => name.startsWith(".env"));
  if (envNames.length === 0) return;
  await fs.mkdir(path.join(scratch, dir), { recursive: true });
  await Promise.all(
    envNames.map(async (name) => {
      const target = path.join(scratch, dir, name);
      if (await fs.stat(target).catch(() => null)) return;
      await fs.copyFile(path.join(cwd, dir, name), target).catch(() => undefined);
    }),
  );
};

let cachedHostInputs: { file: string; mtimeMs: number; size: number; inputs: Set<string> } | null = null;

/**
 * The files the Rune host's last bundle read: source-stamps.ts keys them by their path in the repo
 * (absolute only outside it, and bun.lock for anything in node_modules).
 */
const recordedHostInputs = async (cwd: string) => {
  const file = path.join(cwd, RUNE_HOST_BUILD);
  try {
    const stat = await fs.stat(file);
    if (
      cachedHostInputs &&
      cachedHostInputs.file === file &&
      cachedHostInputs.mtimeMs === stat.mtimeMs &&
      cachedHostInputs.size === stat.size
    ) {
      return cachedHostInputs.inputs;
    }
    const parsed = JSON.parse(await fs.readFile(file, "utf8")) as {
      stamps?: Record<string, unknown>;
    };
    const inputs = new Set<string>();
    for (const key of Object.keys(parsed.stamps ?? {})) {
      const relative = path.isAbsolute(key) ? path.relative(cwd, key) : key;
      if (relative && !relative.startsWith("..") && !path.isAbsolute(relative)) {
        inputs.add(relative.split(path.sep).join("/"));
      }
    }
    cachedHostInputs = { file, mtimeMs: stat.mtimeMs, size: stat.size, inputs };
    return inputs;
  } catch {
    return new Set<string>();
  }
};

const recordedBundleInputs = recordedHostInputs;

export const changesMainBundle = async (cwd: string, files: string[]) => {
  const recorded = await recordedBundleInputs(cwd);
  return files.some((file) => recorded.has(file));
};

export const touchesBundleInputs = async (cwd: string, files: string[]) => {
  const recorded = await recordedBundleInputs(cwd);
  return files.some(
    (file) =>
      recorded.has(file) ||
      !file.includes("/") ||
      file.startsWith("packages/contracts/") ||
      file.startsWith("packages/desktop/") ||
      file.startsWith("packages/node-shared/") ||
      file.startsWith("packages/runtime/") ||
      file.startsWith("packages/desktop-rune/ui/shared/i18n/") ||
      file.startsWith("packages/desktop-rune/.env") ||
      file.startsWith("packages/desktop-rune/host/") ||
      file.startsWith("packages/desktop-rune/main/") ||
      path.posix.basename(file) === "package.json" ||
      path.posix.basename(file).startsWith("tsconfig") ||
      path.posix.basename(file) === "bun.lock",
  );
};

const changedFiles = async (cwd: string, from: string, to: string) => {
  const changed = await gitRaw(cwd, ["diff", "--name-only", "-z", "--no-renames", from, to]);
  return changed.code === 0 ? changed.stdout.split("\0").filter(Boolean) : null;
};

export type ScratchBuild =
  | { ok: true; ms: number }
  | { ok: false; ms: number; output: string };

export const buildOnScratch = async (args: {
  cwd: string;
  commit: string;
  scratch: string;
  nodeModulesSource?: string;
  background?: boolean;
  signal?: AbortSignal;
}): Promise<ScratchBuild> => {
  const { cwd, commit, scratch } = args;
  const options = { background: args.background, signal: args.signal };
  const startedAt = Date.now();
  const runAttempt = async (filter: boolean) => {
    const { skipped } = await writeTree(cwd, commit, scratch, { ...options, filter });
    await linkNodeModules(args.nodeModulesSource ?? cwd, scratch);
    await copyEnvFiles(cwd, scratch);
    const builder = path.join(scratch, RUNE_HOST_BUILDER);
    const result = await run(process.execPath, [builder], {
      cwd: path.dirname(builder),
      timeoutMs: BUILD_TIMEOUT_MS,
      ...options,
    });
    return { result, skipped };
  };
  try {
    let attempt;
    try {
      attempt = await runAttempt(true);
      // If a valid self-edit imports from an excluded tree (e.g. desktop-rune/web), retry once on the full tree before rejecting.
      if (attempt.result.code !== 0 && attempt.skipped > 0 && !args.signal?.aborted) {
        attempt = await runAttempt(false);
      }
    } catch (error) {
      if (!(error instanceof DirectoryLinkError)) throw error;
      return { ok: false, ms: Date.now() - startedAt, output: linkFailureOutput(error) };
    }
    if (attempt.result.code !== 0) {
      const output = `${attempt.result.stdout}\n${attempt.result.stderr}`.trim();
      return { ok: false, ms: Date.now() - startedAt, output: output.slice(-OUTPUT_LIMIT) };
    }
    return { ok: true, ms: Date.now() - startedAt };
  } finally {
    await removeScratchDir(scratch);
  }
};

export type StagedDepResult =
  | { ok: true; pureJs: true; inspected: number; stagedDir: string; ms: number; cleanup: () => Promise<void> }
  | { ok: true; pureJs: false; reason: string; ms: number }
  | { ok: false; output: string; ms: number };

/**
 * Installs target manifests into a background scratch directory (`--frozen-lockfile --ignore-scripts`)
 * warming Bun's cache AND running Stage 2 filesystem inspection (native binaries / lifecycle scripts)
 * BEFORE the live checkout moves. Caller must call `result.cleanup()` when done if `pureJs === true`.
 */
export const stageAndClassifyDependencies = async (args: {
  cwd: string;
  to: string;
  scratch: string;
  targets: DepTarget[];
  allowEmptyForRemovalOnly?: boolean;
  log: Log;
  background?: boolean;
  signal?: AbortSignal;
}): Promise<StagedDepResult> => {
  const { cwd, to, scratch, targets, allowEmptyForRemovalOnly, log, background, signal } = args;
  const startedAt = Date.now();
  const cleanup = async () => {
    await removeScratchDir(scratch).catch(() => undefined);
  };
  try {
    await writeManifests(cwd, to, scratch, signal);
    const bun = process.env.STELLA_BUN_PATH?.trim() || "bun";
    const install = await run(
      bun,
      ["install", "--frozen-lockfile", "--ignore-scripts", "--no-summary", "--filter", "!./"],
      { cwd: scratch, timeoutMs: 10 * 60_000, background: background ?? true, signal },
    );
    if (install.code !== 0) {
      await cleanup();
      const output = `${install.stdout}\n${install.stderr}`.trim().slice(-OUTPUT_LIMIT);
      log("app-source.stage-deps-failed", { code: install.code, ms: Date.now() - startedAt });
      return { ok: false, output: output || `bun install exited with code ${install.code}`, ms: Date.now() - startedAt };
    }
    const inspected = await inspectStagedPackages(scratch, targets, { allowEmptyForRemovalOnly });
    const ms = Date.now() - startedAt;
    log("app-source.stage-deps", {
      code: 0,
      pureJs: inspected.pureJs,
      ...(inspected.pureJs ? { inspected: inspected.inspected } : { reason: inspected.reason }),
      ms,
    });
    if (!inspected.pureJs) {
      await cleanup();
      return { ok: true, pureJs: false, reason: inspected.reason, ms };
    }
    return { ok: true, pureJs: true, inspected: inspected.inspected, stagedDir: scratch, ms, cleanup };
  } catch (error) {
    await cleanup();
    return {
      ok: false,
      output: error instanceof Error ? error.message : String(error),
      ms: Date.now() - startedAt,
    };
  }
};

export const checkMergedUpdate = async (
  cwd: string,
  commit: string,
  scratch: string,
  log: Log,
  options: { background?: boolean; signal?: AbortSignal; nodeModulesSource?: string; files?: string[] } = {},
): Promise<GateResult> => {
  const files = options.files ?? (await changedFiles(cwd, "HEAD", commit));
  if (files && !(await touchesBundleInputs(cwd, files))) {
    log("app-source.update-gate", { code: 0, ms: 0, skipped: "no build inputs changed" });
    return { ok: true };
  }
  let stagedCleanup: (() => Promise<void>) | null = null;
  let nodeModulesSource = options.nodeModulesSource;
  try {
    const hasDepFiles = files ? installs(files) : false;
    if (!nodeModulesSource && hasDepFiles && files) {
      const staticCls = await classifyDepsStatic(cwd, "HEAD", commit, files, options.signal);
      if (staticCls.pureJs && staticCls.requiresInstall) {
        const staged = await stageAndClassifyDependencies({
          cwd,
          to: commit,
          scratch: `${scratch}-gate-deps`,
          targets: staticCls.targets,
          allowEmptyForRemovalOnly: staticCls.removed.length > 0,
          log,
          background: options.background,
          signal: options.signal,
        });
        if (!staged.ok) {
          return { ok: false, output: staged.output };
        }
        if (staged.pureJs) {
          nodeModulesSource = staged.stagedDir;
          stagedCleanup = staged.cleanup;
        }
      }
    }
    const result = await buildOnScratch({ cwd, commit, scratch, ...options, nodeModulesSource });
    log("app-source.update-gate", { code: result.ok ? 0 : 1, ms: result.ms });
    return result.ok ? { ok: true } : { ok: false, output: result.output };
  } finally {
    await stagedCleanup?.();
  }
};

export const prepareInstallAhead = async (cwd: string, log: Log): Promise<boolean> => {
  const startedAt = Date.now();
  const bun = process.env.STELLA_BUN_PATH?.trim() || "bun";
  try {
    const result = await run(
      bun,
      [path.join(cwd, "packages", "desktop", "scripts", "prepare-install.mjs")],
      { cwd, timeoutMs: 10 * 60_000 },
    );
    log("app-source.prepare-install", { code: result.code, ms: Date.now() - startedAt });
    return result.code === 0;
  } catch (error) {
    log("app-source.prepare-install", {
      code: -1,
      ms: Date.now() - startedAt,
      message: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
};

const lockedPackages = (text: string) => {
  const found = new Set<string>();
  try {
    const parsed = JSON.parse(text.replace(/,(\s*[}\]])/g, "$1")) as {
      packages?: Record<string, unknown>;
    };
    for (const entry of Object.values(parsed.packages ?? {})) {
      if (!Array.isArray(entry)) continue;
      const [spec, registry] = entry as unknown[];
      if (typeof spec !== "string" || registry !== "") continue;
      const at = spec.lastIndexOf("@");
      if (at <= 0 || !/^\d/.test(spec.slice(at + 1))) continue;
      found.add(spec);
    }
  } catch {}
  return found;
};

export const warmDependencies = async (args: {
  cwd: string;
  from: string;
  to: string;
  scratch: string;
  log: Log;
  signal?: AbortSignal;
}): Promise<void> => {
  const { cwd, from, to, scratch, log, signal } = args;
  const startedAt = Date.now();
  const lock = async (commit: string) =>
    (await gitRaw(cwd, ["show", `${commit}:bun.lock`], { signal })).stdout;
  try {
    const [beforeRaw, afterRaw] = await Promise.all([lock(from), lock(to)]);
    if (beforeRaw === afterRaw) return;
    const before = lockedPackages(beforeRaw);
    const added = [...lockedPackages(afterRaw)].filter((spec) => !before.has(spec));
    if (added.length === 0) return;
    const bun = process.env.STELLA_BUN_PATH?.trim() || "bun";
    // Only what the install will fetch (packages/desktop/scripts/lib/install-set.mjs): the
    // new commit's manifests installed the same way, into a throwaway folder.
    await writeManifests(cwd, to, scratch, signal);
    const install = await run(
      bun,
      ["install", "--frozen-lockfile", "--ignore-scripts", "--no-summary", "--filter", "!./"],
      { cwd: scratch, timeoutMs: 10 * 60_000, background: true, signal },
    );
    log("app-source.prepare-deps", { packages: added.length, code: install.code, ms: Date.now() - startedAt });
  } catch (error) {
    log("app-source.prepare-deps", {
      code: -1,
      ms: Date.now() - startedAt,
      message: error instanceof Error ? error.message : String(error),
    });
  } finally {
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => undefined);
  }
};
