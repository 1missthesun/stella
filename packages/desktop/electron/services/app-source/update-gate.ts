import { promises as fs } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DirectoryLinkError, linkDirectory, removeScratchDir } from "@stella/node-shared/app-source/dir-links.js";
import { git, gitRaw, run } from "@stella/node-shared/app-source/git.js";
import {
  RUNE_UPSTREAM_BRANCH,
  UPSTREAM_BRANCH_ENV,
  upstreamBranchFromEnv,
  LEGACY_UPSTREAM_BRANCH,
} from "@stella/contracts/app-source-channel";

export type GateResult = { ok: true } | { ok: false; output: string };

type Log = (event: string, data: Record<string, unknown>) => void;

const BUILD_TIMEOUT_MS = 5 * 60_000;
const OUTPUT_LIMIT = 4_000;
const RUNNER = "stella-update-gate.mjs";
const RUNNER_SOURCE = `import {
  ensureElectronBundlesFresh,
  requiredOutputsExist,
} from "./packages/desktop/scripts/dev-electron-build.mjs";

try {
  const result = await ensureElectronBundlesFresh({
    log: (message) => console.log(message),
  });
  if (!result.built || !requiredOutputsExist()) {
    console.error("The update check did not build Electron main and preload.");
    process.exit(1);
  }
} catch (error) {
  // esbuild's message is already the list of files and reasons; its thrown
  // object dumped whole is noise an agent would have to read past.
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
`;

// Under Rune (the Rune host sets STELLA_LAUNCHER_ENGINE) Electron's main and preload never run
// and its install has no esbuild: the check builds the Rune host's bundle instead, with Bun, the
// way the host builds itself at start (packages/desktop-rune/host/services/host-bundle.ts).
export const runsOnRune = () => process.env.STELLA_LAUNCHER_ENGINE === "rune";
const RUNE_HOST_BUILDER = path.join("packages", "desktop-rune", "host", "services", "host-bundle-build.ts");
const RUNE_HOST_BUILD = path.join("packages", "desktop-rune", ".cache", "host", "current.json");

// A version without the Electron app (app-source-channel.ts) runs only on Rune, and only a launcher
// that follows the rune branch starts it right: older ones may pick Electron for it, and fetch main
// beside it. Under any other launcher it waits until a newer launcher has taken over.
const ELECTRON_ENTRY = "packages/desktop/electron/start.mjs";
const runsOnlyOnRune = async (cwd: string, commit: string) =>
  (await gitRaw(cwd, ["cat-file", "-e", `${commit}:${ELECTRON_ENTRY}`])).code !== 0;
const launcherFollowsRune = () => upstreamBranchFromEnv(process.env, LEGACY_UPSTREAM_BRANCH) === RUNE_UPSTREAM_BRANCH;
export const NEEDS_NEWER_LAUNCHER =
  "This version of Stella needs a newer Stella launcher. It installs once Stella has restarted on the new launcher.";
// A launcher that names a branch and still keeps main: it can't start Stella's own engine here.
const CANNOT_RUN_HERE =
  "This version of Stella runs only on Stella's own engine, which can't start on this computer, so this computer stays on the current version.";
const refusalForRuneOnly = () => (process.env[UPSTREAM_BRANCH_ENV]?.trim() ? CANNOT_RUN_HERE : NEEDS_NEWER_LAUNCHER);

const BUILD_ROOTS = [
  "scripts/lib/",
  "packages/contracts/",
  "packages/desktop/",
  "packages/node-shared/",
  "packages/runtime/",
  "packages/desktop-ui/src/shared/i18n/",
];
const RESOLUTION_FILE = /(^|\/)(package\.json|tsconfig[^/]*\.json)$/;

const buildReads = (inputs: Set<string>) => {
  const dirs = [...new Set([...inputs].map((input) => `${path.posix.dirname(input)}/`))];
  return (file: string) =>
    !file.includes("/") ||
    RESOLUTION_FILE.test(file) ||
    BUILD_ROOTS.some((root) => file.startsWith(root)) ||
    dirs.some((dir) => file.startsWith(dir));
};

const DESKTOP_DIR = path.join("packages", "desktop");
const BUNDLE_OUTDIR = path.join(DESKTOP_DIR, "dist-electron");
const FINGERPRINT_FILE = ".dev-electron-bundle-fingerprint.json";

type ScratchOptions = { background?: boolean; signal?: AbortSignal };

const writeTree = async (
  cwd: string,
  commit: string,
  scratch: string,
  whole: boolean,
  options: ScratchOptions,
) => {
  await removeScratchDir(scratch);
  await fs.mkdir(scratch, { recursive: true });
  const index = `${scratch}.index`;
  const env = { GIT_INDEX_FILE: index };
  const gitOptions = { env, ...options };
  try {
    await git(cwd, ["read-tree", commit], gitOptions);
    const prefix = `--prefix=${scratch}${path.sep}`;
    if (whole) {
      await git(cwd, ["checkout-index", "-a", "-f", prefix], gitOptions);
    } else {
      const reads = buildReads(await recordedBundleInputs(cwd));
      const files = (await git(cwd, ["ls-files", "-z"], gitOptions))
        .split("\0")
        .filter((file) => file && reads(file));
      await git(cwd, ["checkout-index", "-f", "-z", "--stdin", prefix], {
        ...gitOptions,
        input: `${files.join("\0")}\0`,
      });
    }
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
  await linkDirectory(path.join(cwd, "node_modules"), path.join(scratch, "node_modules"));
  const packages = await fs
    .readdir(path.join(scratch, "packages"), { withFileTypes: true })
    .catch(() => []);
  for (const entry of packages) {
    if (!entry.isDirectory()) continue;
    const from = path.join(cwd, "packages", entry.name, "node_modules");
    if (!(await fs.stat(from).catch(() => null))) continue;
    await linkDirectory(from, path.join(scratch, "packages", entry.name, "node_modules"));
  }
};

export const linkFailureOutput = (error: DirectoryLinkError) =>
  [
    "The build check couldn't run on this computer, because the app's packages could not be linked into the check's scratch folder:",
    error.message,
    "Nothing is known to be wrong with the change itself. Make it in a draft, link the draft's packages there (packages/desktop/scripts/draft-deps.ts), and check that Electron main and preload build.",
  ].join("\n");

export const copyEnvFiles = async (cwd: string, scratch: string) => {
  const dir = path.join("packages", "desktop-ui");
  const names = await fs.readdir(path.join(cwd, dir)).catch(() => [] as string[]);
  for (const name of names) {
    if (!name.startsWith(".env")) continue;
    const target = path.join(scratch, dir, name);
    if (await fs.stat(target).catch(() => null)) continue;
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.copyFile(path.join(cwd, dir, name), target).catch(() => undefined);
  }
};

/**
 * The files the Rune host's last bundle read: source-stamps.ts keys them by their path in the repo
 * (absolute only outside it, and bun.lock for anything in node_modules).
 */
const recordedHostInputs = async (cwd: string) => {
  try {
    const parsed = JSON.parse(await fs.readFile(path.join(cwd, RUNE_HOST_BUILD), "utf8")) as {
      stamps?: Record<string, unknown>;
    };
    const inputs = new Set<string>();
    for (const key of Object.keys(parsed.stamps ?? {})) {
      const relative = path.isAbsolute(key) ? path.relative(cwd, key) : key;
      if (relative && !relative.startsWith("..") && !path.isAbsolute(relative)) {
        inputs.add(relative.split(path.sep).join("/"));
      }
    }
    return inputs;
  } catch {
    return new Set<string>();
  }
};

const recordedBundleInputs = async (cwd: string) => {
  if (runsOnRune()) return await recordedHostInputs(cwd);
  try {
    const parsed = JSON.parse(
      await fs.readFile(path.join(cwd, DESKTOP_DIR, FINGERPRINT_FILE), "utf8"),
    ) as { inputs?: unknown };
    return new Set(
      Array.isArray(parsed.inputs)
        ? parsed.inputs.filter((input): input is string => typeof input === "string")
        : [],
    );
  } catch {
    return new Set<string>();
  }
};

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
      file.startsWith("packages/desktop-ui/src/shared/i18n/") ||
      file.startsWith("packages/desktop-ui/.env") ||
      (runsOnRune() && file.startsWith("packages/desktop-rune/host/")) ||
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
  keep?: string;
  background?: boolean;
  signal?: AbortSignal;
}): Promise<ScratchBuild> => {
  const { cwd, commit, scratch } = args;
  const startedAt = Date.now();
  const runeOnly = await runsOnlyOnRune(cwd, commit);
  if (runeOnly && !launcherFollowsRune()) return { ok: false, ms: 0, output: refusalForRuneOnly() };
  // A version that runs only on Rune is checked the way Rune builds it, with the launcher's Bun when
  // this Stella runs on Electron.
  const rune = runsOnRune() || runeOnly;
  const bun = runsOnRune() ? process.execPath : process.env.STELLA_BUN_PATH?.trim();
  if (rune && !bun) {
    return { ok: false, ms: 0, output: "This version of Stella runs only on the Rune engine, and the launcher named no Bun to check it with." };
  }
  // Kept Electron bundles are adopted at Electron's next start; the Rune host builds its own.
  const keep = rune ? undefined : args.keep;
  const options = { background: args.background, signal: args.signal };
  const attempt = async (whole: boolean) => {
    await writeTree(cwd, commit, scratch, whole, options);
    await linkNodeModules(cwd, scratch);
    await copyEnvFiles(cwd, scratch);
    if (rune) {
      const builder = path.join(scratch, RUNE_HOST_BUILDER);
      return await run(bun!, [builder], {
        cwd: path.dirname(builder),
        timeoutMs: BUILD_TIMEOUT_MS,
        ...options,
      });
    }
    await fs.writeFile(path.join(scratch, RUNNER), RUNNER_SOURCE);
    return await run(process.execPath, [path.join(scratch, RUNNER)], {
      cwd: scratch,
      env: { ELECTRON_RUN_AS_NODE: "1" },
      timeoutMs: BUILD_TIMEOUT_MS,
      ...options,
    });
  };
  try {
    let result;
    try {
      // The host reads most of the tree, so Rune checks it whole.
      result = await attempt(rune);
      if (result.code !== 0 && !rune) result = await attempt(true);
    } catch (error) {
      if (!(error instanceof DirectoryLinkError)) throw error;
      return { ok: false, ms: Date.now() - startedAt, output: linkFailureOutput(error) };
    }
    if (result.code !== 0) {
      const output = `${result.stdout}\n${result.stderr}`.trim();
      return { ok: false, ms: Date.now() - startedAt, output: output.slice(-OUTPUT_LIMIT) };
    }
    if (keep) {
      await fs.rm(keep, { recursive: true, force: true });
      await fs.mkdir(keep, { recursive: true });
      await fs.cp(path.join(scratch, BUNDLE_OUTDIR), path.join(keep, "dist-electron"), {
        recursive: true,
      });
      await fs.copyFile(
        path.join(scratch, DESKTOP_DIR, FINGERPRINT_FILE),
        path.join(keep, FINGERPRINT_FILE),
      );
    }
    return { ok: true, ms: Date.now() - startedAt };
  } finally {
    await removeScratchDir(scratch);
  }
};

export const checkMergedUpdate = async (
  cwd: string,
  commit: string,
  scratch: string,
  log: Log,
  options: { background?: boolean; signal?: AbortSignal; keep?: string } = {},
): Promise<GateResult> => {
  if (!launcherFollowsRune() && (await runsOnlyOnRune(cwd, commit))) {
    log("app-source.update-gate", { code: 1, ms: 0, refused: "needs a launcher that follows rune" });
    return { ok: false, output: refusalForRuneOnly() };
  }
  const files = await changedFiles(cwd, "HEAD", commit);
  const keep = runsOnRune() ? undefined : options.keep;
  if (files && !keep && !(await touchesBundleInputs(cwd, files))) {
    log("app-source.update-gate", { code: 0, ms: 0, skipped: "no build inputs changed" });
    return { ok: true };
  }
  const result = await buildOnScratch({ cwd, commit, scratch, ...options });
  log("app-source.update-gate", { code: result.ok ? 0 : 1, ms: result.ms });
  return result.ok ? { ok: true } : { ok: false, output: result.output };
};

export const prebuildElectronBundles = async (
  cwd: string,
  runner: string,
  log: Log,
  prepared?: string,
): Promise<void> => {
  // Nothing runs Electron's bundles under Rune, and its install has no esbuild to build them; a
  // version without the Electron app (applied from Electron, for the launcher to start on Rune) has none.
  if (runsOnRune()) return;
  if (!(await fs.stat(path.join(cwd, ELECTRON_ENTRY)).catch(() => null))) return;
  const startedAt = Date.now();
  try {
    const script = pathToFileURL(
      path.join(cwd, "packages", "desktop", "scripts", "dev-electron-build.mjs"),
    ).href;
    await fs.mkdir(path.dirname(runner), { recursive: true });
    await fs.writeFile(
      runner,
      `const build = await import(${JSON.stringify(script)});\n` +
        `const from = ${JSON.stringify(prepared ?? "")};\n` +
        `const adopted = from && build.adoptElectronBundles ? build.adoptElectronBundles(from).adopted : false;\n` +
        `if (!adopted) await build.ensureElectronBundlesFresh();\n` +
        `console.log(adopted ? "adopted" : "built");\n`,
    );
    const result = await run(process.execPath, [runner], {
      cwd,
      env: { ELECTRON_RUN_AS_NODE: "1" },
      timeoutMs: BUILD_TIMEOUT_MS,
    });
    log("app-source.prebuild", {
      code: result.code,
      ms: Date.now() - startedAt,
      how: result.stdout.trim().split("\n").at(-1) ?? "",
    });
  } catch (error) {
    log("app-source.prebuild", {
      code: -1,
      ms: Date.now() - startedAt,
      message: error instanceof Error ? error.message : String(error),
    });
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

const ELECTRON_WARM_SOURCE = `import { createRequire } from "node:module";
const require = createRequire(process.argv[2]);
const { version } = require("./package.json");
const { downloadArtifact } = require("@electron/get");
let checksums;
try { checksums = require("./checksums.json"); } catch {}
await downloadArtifact({
  version,
  artifactName: "electron",
  cacheRoot: process.env.electron_config_cache,
  checksums,
  platform: process.platform,
  arch: process.arch,
});
`;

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
    const before = lockedPackages(await lock(from));
    const added = [...lockedPackages(await lock(to))].filter((spec) => !before.has(spec));
    if (added.length === 0) return;
    const bun = process.env.STELLA_BUN_PATH?.trim() || "bun";
    // A version without Electron installs the Rune way even when this Stella runs on Electron.
    if (runsOnRune() || (await runsOnlyOnRune(cwd, to))) {
      // Only what the Rune install will fetch (packages/desktop/scripts/lib/install-set.mjs): the
      // new commit's manifests installed the same way, into a throwaway folder.
      await writeManifests(cwd, to, scratch, signal);
      const install = await run(
        bun,
        ["install", "--frozen-lockfile", "--ignore-scripts", "--no-summary", "--filter", "!./"],
        { cwd: scratch, timeoutMs: 10 * 60_000, background: true, signal },
      );
      log("app-source.prepare-deps", {
        packages: added.length,
        code: install.code,
        rune: true,
        ms: Date.now() - startedAt,
      });
      return;
    }
    const dependencies: Record<string, string> = {};
    for (const [index, spec] of added.entries()) {
      const at = spec.lastIndexOf("@");
      const name = spec.slice(0, at);
      const version = spec.slice(at + 1);
      dependencies[name in dependencies ? `stella-warm-${index}` : name] =
        name in dependencies ? `npm:${name}@${version}` : version;
    }
    await fs.rm(scratch, { recursive: true, force: true });
    await fs.mkdir(scratch, { recursive: true });
    await fs.writeFile(
      path.join(scratch, "package.json"),
      JSON.stringify({ name: "stella-update-warm", private: true, dependencies }),
    );
    const install = await run(bun, ["install", "--ignore-scripts", "--no-summary"], {
      cwd: scratch,
      timeoutMs: 10 * 60_000,
      background: true,
      signal,
    });
    let electron: number | null = null;
    const ownElectron =
      process.platform !== "darwin" ||
      process.execPath.includes(`${path.sep}node_modules${path.sep}`);
    if (install.code === 0 && "electron" in dependencies && ownElectron) {
      const runner = path.join(scratch, "warm-electron.mjs");
      await fs.writeFile(runner, ELECTRON_WARM_SOURCE);
      electron = (
        await run(
          process.execPath,
          [runner, path.join(scratch, "node_modules", "electron", "install.js")],
          {
            cwd: scratch,
            env: { ELECTRON_RUN_AS_NODE: "1" },
            timeoutMs: 10 * 60_000,
            background: true,
            signal,
          },
        )
      ).code;
    }
    log("app-source.prepare-deps", {
      packages: added.length,
      code: install.code,
      ...(electron !== null ? { electron } : {}),
      ms: Date.now() - startedAt,
    });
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
