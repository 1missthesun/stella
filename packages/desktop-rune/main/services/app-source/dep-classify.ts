// Two-stage fail-closed dependency classifier for zero-restart `bun install`:
//   Stage 1 (static): diffs `bun.lock` (full tuple: spec + resolution + meta + integrity, plus
//     top-level policy keys & workspace declarations), changed `package.json` files (lifecycle
//     scripts, trusted/patched/overrides/resolutions/workspaces), and patch/config files.
//     Fails closed on any unexplained lockfile diff, opaque resolution, or policy/script change.
//   Stage 2 (filesystem): inspects EVERY changed target package inside a background-staged
//     `scratch/node_modules/.bun/` directory, verifying `package.json` `name` & `version` identity,
//     absence of lifecycle scripts, native build metadata/files/extensions, and ELF/Mach-O/PE magic
//     headers. Fails closed if any target package is missing or uninspected.

import { promises as fs } from "node:fs";
import path from "node:path";
import { gitRaw } from "@stella/node-shared/app-source/git.js";
import { KERNEL_PINNED_PACKAGES } from "../../../host/kernel/kernel-files.ts";

export type DepTarget = {
  key: string;
  spec: string;
  name: string;
  version: string;
  integrity: string;
};

export type StaticDepClassification =
  | {
      pureJs: true;
      targets: DepTarget[];
      removed: DepTarget[];
      requiresInstall: boolean;
    }
  | { pureJs: false; reason: string };

export type StagedDepInspection =
  | { pureJs: true; inspected: number }
  | { pureJs: false; reason: string };

type LockPkgEntry = {
  key: string;
  spec: string;
  name: string;
  version: string;
  resolution: unknown;
  meta: Record<string, unknown>;
  integrity: unknown;
  tupleLength: number;
  serialized: string;
};

type ParsedBunLock = {
  lockfileVersion?: unknown;
  configVersion?: unknown;
  workspaces?: Record<string, Record<string, unknown>>;
  trustedDependencies?: unknown;
  patchedDependencies?: unknown;
  overrides?: unknown;
  packages?: Record<string, unknown>;
};

const NATIVE_TOOL_RE = /(?:^|\/)(node-gyp|node-pre-gyp|prebuild-install|prebuild|cmake-js|napi-rs|@napi-rs\/|node-addon-api|nan)(?:$|@|\/)/i;

const NATIVE_FILE_EXTENSIONS = new Set([
  ".node",
  ".dll",
  ".dylib",
  ".so",
  ".exe",
  ".a",
  ".lib",
  ".o",
  ".obj",
  ".gyp",
  ".gypi",
]);

const NATIVE_FILENAMES = new Set([
  "binding.gyp",
  "cmakelists.txt",
  "wscript",
  "cargo.toml",
  "meson.build",
  "makefile",
  "gnumakefile",
]);

const KNOWN_TEXT_EXTENSIONS = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".mts",
  ".cts",
  ".jsx",
  ".tsx",
  ".json",
  ".jsonc",
  ".md",
  ".markdown",
  ".txt",
  ".map",
  ".css",
  ".scss",
  ".less",
  ".html",
  ".htm",
  ".svg",
  ".xml",
  ".yml",
  ".yaml",
  ".toml",
  ".flow",
  ".d",
]);

const LIFECYCLE_SCRIPT_KEYS = [
  "preinstall",
  "install",
  "postinstall",
  "prepare",
  "preprepare",
  "postprepare",
  "prepack",
  "postpack",
] as const;

const PKG_POLICY_KEYS = [
  "trustedDependencies",
  "patchedDependencies",
  "overrides",
  "resolutions",
  "workspaces",
] as const;

const PKG_DEP_KEYS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
  "peerDependenciesMeta",
  "bundleDependencies",
  "bundledDependencies",
] as const;

const OPAQUE_VERSION_PREFIXES = [
  "file:",
  "link:",
  "workspace:",
  "git:",
  "git+",
  "github:",
  "http:",
  "https:",
  "portal:",
  "patch:",
];

export const isHardRestartDepConfigPath = (file: string): boolean => {
  const norm = file.replaceAll("\\", "/").replace(/^\.\//, "");
  return (
    norm.startsWith("patches/") ||
    norm === "bunfig.toml" ||
    norm === ".npmrc" ||
    norm === "packages/desktop/scripts/postinstall-workspace.mjs"
  );
};

/** Strips trailing commas from Bun's JSONC `bun.lock` format and parses JSON. */
function parseBunLock(text: string): ParsedBunLock | null {
  if (!text.trim()) return null;
  try {
    const parsed = JSON.parse(text.replace(/,(\s*[}\]])/g, "$1"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as ParsedBunLock)
      : null;
  } catch {
    return null;
  }
}

/** Splits `"@scope/name@1.2.3"` or `"pkg@1.2.3"` into `{ name, version }`. */
function splitPkgSpec(spec: string): { name: string; version: string } | null {
  const at = spec.lastIndexOf("@");
  if (at <= 0 || at >= spec.length - 1) return null;
  return { name: spec.slice(0, at), version: spec.slice(at + 1) };
}

function parseJsonSafe(text: string): Record<string, unknown> | null {
  if (!text.trim()) return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function extractLockPackages(
  parsed: ParsedBunLock,
): { ok: true; map: Map<string, LockPkgEntry> } | { ok: false; reason: string } {
  const map = new Map<string, LockPkgEntry>();
  const packages = parsed.packages;
  if (packages !== undefined && (typeof packages !== "object" || packages === null || Array.isArray(packages))) {
    return { ok: false, reason: "bun.lock has a malformed packages section." };
  }
  for (const [key, raw] of Object.entries(packages ?? {})) {
    if (!Array.isArray(raw) || raw.length === 0 || typeof raw[0] !== "string") {
      return { ok: false, reason: `bun.lock has a malformed package entry for "${key}".` };
    }
    const spec = raw[0];
    const split = splitPkgSpec(spec);
    if (!split) {
      return { ok: false, reason: `bun.lock has a malformed package spec "${spec}" under "${key}".` };
    }
    const meta =
      raw[2] && typeof raw[2] === "object" && !Array.isArray(raw[2])
        ? (raw[2] as Record<string, unknown>)
        : {};
    map.set(key, {
      key,
      spec,
      name: split.name,
      version: split.version,
      resolution: raw[1],
      meta,
      integrity: raw[3],
      tupleLength: raw.length,
      serialized: JSON.stringify(raw),
    });
  }
  return { ok: true, map };
}

function validateRegistryPureJsCandidate(entry: LockPkgEntry, action: "changed" | "removed"): string | null {
  if (KERNEL_PINNED_PACKAGES.has(entry.name)) {
    return `Kernel-pinned package "${entry.name}" was ${action} (${entry.spec}).`;
  }
  if (NATIVE_TOOL_RE.test(entry.name)) {
    return `Native build/addon package "${entry.spec}" requires restart.`;
  }
  if (entry.meta.os !== undefined || entry.meta.cpu !== undefined || entry.meta.libc !== undefined) {
    return `Platform-specific package "${entry.spec}" declares os/cpu/libc constraints.`;
  }
  if (entry.tupleLength !== 4) {
    return `Non-registry package entry "${entry.spec}" (tuple length ${entry.tupleLength}) requires restart.`;
  }
  if (entry.resolution !== "") {
    return `Package "${entry.spec}" uses a non-default resolution and requires restart.`;
  }
  if (typeof entry.integrity !== "string" || !entry.integrity.startsWith("sha")) {
    return `Package "${entry.spec}" is missing a registry integrity hash and requires restart.`;
  }
  const lowerVersion = entry.version.toLowerCase();
  if (OPAQUE_VERSION_PREFIXES.some((prefix) => lowerVersion.startsWith(prefix))) {
    return `Package "${entry.spec}" uses an opaque/local resolution and requires restart.`;
  }
  return null;
}

function toTarget(entry: LockPkgEntry): DepTarget {
  return {
    key: entry.key,
    spec: entry.spec,
    name: entry.name,
    version: entry.version,
    integrity: String(entry.integrity ?? ""),
  };
}

/** Collects dependency names whose declaration was added or changed in non-root workspaces. */
function changedWorkspaceDepNames(beforeLock: ParsedBunLock, afterLock: ParsedBunLock): {
  changedNames: Set<string>;
  workspaceStructureChanged: boolean;
  anyWorkspaceDiff: boolean;
} {
  const beforeWs = beforeLock.workspaces ?? {};
  const afterWs = afterLock.workspaces ?? {};
  const anyWorkspaceDiff = JSON.stringify(beforeWs) !== JSON.stringify(afterWs);
  const beforeKeys = Object.keys(beforeWs).sort();
  const afterKeys = Object.keys(afterWs).sort();
  const workspaceStructureChanged = JSON.stringify(beforeKeys) !== JSON.stringify(afterKeys);
  const changedNames = new Set<string>();

  for (const wsPath of afterKeys) {
    if (wsPath === "") continue;
    const prev = beforeWs[wsPath] ?? {};
    const next = afterWs[wsPath] ?? {};
    for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"] as const) {
      const prevMap = (prev[field] && typeof prev[field] === "object" ? prev[field] : {}) as Record<string, unknown>;
      const nextMap = (next[field] && typeof next[field] === "object" ? next[field] : {}) as Record<string, unknown>;
      for (const [depName, depRange] of Object.entries(nextMap)) {
        if (JSON.stringify(prevMap[depName]) !== JSON.stringify(depRange)) {
          if (typeof depRange === "string" && depRange.startsWith("workspace:")) continue;
          changedNames.add(depName);
        }
      }
    }
  }
  return { changedNames, workspaceStructureChanged, anyWorkspaceDiff };
}

/** Stage 1: fail-closed static inspection of `bun.lock`, `package.json` diffs, and patch/config files. */
export async function classifyDepsStatic(
  cwd: string,
  from: string,
  to: string,
  changedPaths: string[],
  signal?: AbortSignal,
): Promise<StaticDepClassification> {
  const showFile = async (commit: string, file: string): Promise<string> => {
    const res = await gitRaw(cwd, ["show", `${commit}:${file}`], { signal });
    return res.code === 0 ? res.stdout : "";
  };

  // 1. Any patch file, Bun config, npmrc, or workspace postinstall script change requires full install + restart.
  for (const file of changedPaths) {
    if (isHardRestartDepConfigPath(file)) {
      return {
        pureJs: false,
        reason: `${file} changed (patch/config/postinstall changes require full install & restart).`,
      };
    }
  }

  // 2. Inspect EVERY changed package.json (root and workspace) for policy keys & lifecycle scripts.
  const pkgJsonFiles = changedPaths.filter((p) => {
    const norm = p.replaceAll("\\", "/").replace(/^\.\//, "");
    return norm === "package.json" || norm.endsWith("/package.json");
  });
  let anyPkgDepFieldChanged = false;
  for (const file of pkgJsonFiles) {
    const norm = file.replaceAll("\\", "/").replace(/^\.\//, "");
    const [beforeRaw, afterRaw] = await Promise.all([showFile(from, file), showFile(to, file)]);
    const before = parseJsonSafe(beforeRaw);
    const after = parseJsonSafe(afterRaw);
    if ((beforeRaw.trim() && !before) || (afterRaw.trim() && !after)) {
      return { pureJs: false, reason: `Could not parse ${file}; falling back to restart.` };
    }
    for (const key of PKG_POLICY_KEYS) {
      if (JSON.stringify(before?.[key] ?? null) !== JSON.stringify(after?.[key] ?? null)) {
        return { pureJs: false, reason: `${file} changed "${key}" (requires full install & restart).` };
      }
    }
    const beforeScripts =
      before?.scripts && typeof before.scripts === "object" && !Array.isArray(before.scripts)
        ? (before.scripts as Record<string, unknown>)
        : {};
    const afterScripts =
      after?.scripts && typeof after.scripts === "object" && !Array.isArray(after.scripts)
        ? (after.scripts as Record<string, unknown>)
        : {};
    for (const key of LIFECYCLE_SCRIPT_KEYS) {
      const prevVal = typeof beforeScripts[key] === "string" ? beforeScripts[key] : "";
      const nextVal = typeof afterScripts[key] === "string" ? afterScripts[key] : "";
      if (prevVal !== nextVal) {
        return {
          pureJs: false,
          reason: `${file} changed lifecycle script "${key}" (requires full install & restart).`,
        };
      }
      if (norm !== "package.json" && nextVal.trim().length > 0) {
        return {
          pureJs: false,
          reason: `Workspace ${file} declares lifecycle script "${key}" (requires full install & restart).`,
        };
      }
    }
    for (const key of PKG_DEP_KEYS) {
      if (JSON.stringify(before?.[key] ?? null) !== JSON.stringify(after?.[key] ?? null)) {
        anyPkgDepFieldChanged = true;
      }
    }
  }

  // 3. Compare bun.lock thoroughly.
  const [beforeLockRaw, afterLockRaw] = await Promise.all([
    showFile(from, "bun.lock"),
    showFile(to, "bun.lock"),
  ]);

  if (beforeLockRaw === afterLockRaw) {
    if (anyPkgDepFieldChanged) {
      return {
        pureJs: false,
        reason: "package.json dependency fields changed without a matching bun.lock update (requires full install & restart).",
      };
    }
    return { pureJs: true, targets: [], removed: [], requiresInstall: false };
  }

  const beforeLock = parseBunLock(beforeLockRaw);
  const afterLock = parseBunLock(afterLockRaw);
  if (!beforeLock || !afterLock) {
    return { pureJs: false, reason: "Could not parse bun.lock cleanly; falling back to restart." };
  }

  // Reject any lockfile version, trustedDependencies, patchedDependencies, or overrides changes.
  for (const key of [
    "lockfileVersion",
    "configVersion",
    "trustedDependencies",
    "patchedDependencies",
    "overrides",
  ] as const) {
    if (JSON.stringify(beforeLock[key] ?? null) !== JSON.stringify(afterLock[key] ?? null)) {
      return {
        pureJs: false,
        reason: `bun.lock changed "${key}" (requires full install & restart).`,
      };
    }
  }

  const beforeExtracted = extractLockPackages(beforeLock);
  if (!beforeExtracted.ok) return { pureJs: false, reason: beforeExtracted.reason };
  const afterExtracted = extractLockPackages(afterLock);
  if (!afterExtracted.ok) return { pureJs: false, reason: afterExtracted.reason };

  const beforePkgs = beforeExtracted.map;
  const afterPkgs = afterExtracted.map;

  const targetByKey = new Map<string, DepTarget>();
  const removed: DepTarget[] = [];

  for (const [key, entry] of afterPkgs) {
    const prev = beforePkgs.get(key);
    // Compare the ENTIRE serialized lock tuple (spec, resolution, meta, integrity) — never just `spec`!
    if (prev && prev.serialized === entry.serialized) continue;
    const problem = validateRegistryPureJsCandidate(entry, "changed");
    if (problem) return { pureJs: false, reason: problem };
    targetByKey.set(key, toTarget(entry));
  }

  for (const [key, entry] of beforePkgs) {
    if (afterPkgs.has(key)) continue;
    const problem = validateRegistryPureJsCandidate(entry, "removed");
    if (problem) return { pureJs: false, reason: problem };
    // Best-effort check of the currently installed copy of a removed package: if it had lifecycle
    // scripts or native binaries, removing it also requires a full restart.
    const existingProblem = await inspectExistingInstalledPackage(cwd, toTarget(entry));
    if (existingProblem) {
      return { pureJs: false, reason: `Removed package ${existingProblem} (requires restart).` };
    }
    removed.push(toTarget(entry));
  }

  // Check workspace dependency additions that may reuse an already-locked package (e.g. moving a
  // root-only devDependency into a non-root workspace so `--filter '!./'` newly installs it).
  const wsDiff = changedWorkspaceDepNames(beforeLock, afterLock);
  if (wsDiff.workspaceStructureChanged) {
    return { pureJs: false, reason: "Workspace list in bun.lock changed (requires full install & restart)." };
  }
  for (const depName of wsDiff.changedNames) {
    let matched = false;
    for (const [key, entry] of afterPkgs) {
      if (entry.name === depName || key === depName || key.endsWith(`/${depName}`)) {
        matched = true;
        const problem = validateRegistryPureJsCandidate(entry, "changed");
        if (problem) return { pureJs: false, reason: problem };
        targetByKey.set(key, toTarget(entry));
      }
    }
    if (!matched) {
      return {
        pureJs: false,
        reason: `Workspace dependency "${depName}" changed without a verifiable registry lock entry.`,
      };
    }
  }

  const targets = [...targetByKey.values()];

  // Fail closed on any unexplained bun.lock diff (never silently inspect zero packages!).
  if (targets.length === 0 && removed.length === 0) {
    return {
      pureJs: false,
      reason: "bun.lock changed without inspectable package additions, updates, or removals (failing closed to restart).",
    };
  }

  return { pureJs: true, targets, removed, requiresInstall: true };
}

/** Checks if the first 4 bytes of a file match ELF, Mach-O, fat Mach-O, or PE/MZ executable headers. */
async function hasNativeBinaryMagic(filePath: string): Promise<{ ok: true; magic: string | null } | { ok: false; error: string }> {
  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(filePath, "r");
    const buf = Buffer.alloc(4);
    const { bytesRead } = await handle.read(buf, 0, 4, 0);
    if (bytesRead < 2) return { ok: true, magic: null };
    // PE / Windows DLL/EXE ("MZ")
    if (buf[0] === 0x4d && buf[1] === 0x5a) return { ok: true, magic: "PE/MZ binary" };
    if (bytesRead < 4) return { ok: true, magic: null };
    // ELF ("\x7fELF")
    if (buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) return { ok: true, magic: "ELF binary" };
    // Mach-O (32/64 big/little endian + universal fat)
    const u32 = buf.readUInt32BE(0);
    if (
      u32 === 0xfeedface ||
      u32 === 0xfeedfacf ||
      u32 === 0xcefaedfe ||
      u32 === 0xcffaedfe ||
      u32 === 0xcafebabe
    ) {
      return { ok: true, magic: "Mach-O binary" };
    }
    return { ok: true, magic: null };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    await handle?.close().catch(() => {});
  }
}

/** Walks a single installed package directory verifying identity, scripts, and zero native binaries. */
async function inspectPackageDir(pkgDir: string, target: DepTarget): Promise<string | null> {
  const { spec, name, version } = target;
  // 1. package.json MUST exist, parse cleanly, and match the expected package name & version!
  const manifestPath = path.join(pkgDir, "package.json");
  let manifestRaw: string;
  try {
    manifestRaw = await fs.readFile(manifestPath, "utf8");
  } catch {
    return `${spec} is missing package.json at ${pkgDir}`;
  }
  const manifest = parseJsonSafe(manifestRaw);
  if (!manifest) {
    return `${spec} has an unreadable package.json`;
  }
  if (manifest.name !== name || manifest.version !== version) {
    return `${spec} identity mismatch on disk (found ${String(manifest.name)}@${String(manifest.version)})`;
  }
  if (manifest.gypfile === true) return `${spec} declares gypfile: true`;
  if (manifest.binary !== undefined) return `${spec} declares native binary metadata`;
  if (manifest.napi !== undefined) return `${spec} declares N-API native addon metadata`;
  if (manifest.os !== undefined || manifest.cpu !== undefined || manifest.libc !== undefined) {
    return `${spec} declares os/cpu/libc platform constraints`;
  }
  const scripts =
    manifest.scripts && typeof manifest.scripts === "object" && !Array.isArray(manifest.scripts)
      ? (manifest.scripts as Record<string, unknown>)
      : null;
  if (scripts) {
    for (const key of LIFECYCLE_SCRIPT_KEYS) {
      if (typeof scripts[key] === "string" && scripts[key]!.trim().length > 0) {
        return `${spec} has lifecycle script "${key}"`;
      }
    }
  }

  // 2. Walk every file inside the package (skip nested node_modules; each .bun entry is inspected individually).
  const stack: string[] = [pkgDir];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (error) {
      return `${spec} could not be read during inspection (${error instanceof Error ? error.message : String(error)})`;
    }
    for (const entry of entries) {
      if (entry.name === "node_modules") continue;
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        return `${spec} contains symlink "${path.relative(pkgDir, full)}"`;
      }
      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (!entry.isFile()) {
        return `${spec} contains non-regular file "${path.relative(pkgDir, full)}"`;
      }
      const lower = entry.name.toLowerCase();
      if (NATIVE_FILENAMES.has(lower)) {
        return `${spec} contains native build file "${entry.name}"`;
      }
      const ext = path.extname(lower);
      if (NATIVE_FILE_EXTENSIONS.has(ext) || /\.so\.\d/.test(lower)) {
        return `${spec} contains native binary "${entry.name}"`;
      }
      // Check native executable magic bytes on ANY file outside known text extensions (plus anything under bin/ or prebuild/).
      if (
        !ext ||
        !KNOWN_TEXT_EXTENSIONS.has(ext) ||
        dir.includes(`${path.sep}bin`) ||
        dir.includes(`${path.sep}prebuild`)
      ) {
        const res = await hasNativeBinaryMagic(full);
        if (!res.ok) {
          return `${spec} failed binary inspection on "${path.relative(pkgDir, full)}": ${res.error}`;
        }
        if (res.magic) {
          return `${spec} contains ${res.magic} "${path.relative(pkgDir, full)}"`;
        }
      }
    }
  }
  return null;
}

async function inspectExistingInstalledPackage(cwd: string, target: DepTarget): Promise<string | null> {
  const bunStore = path.join(cwd, "node_modules", ".bun");
  const storeEntries = await fs.readdir(bunStore, { withFileTypes: true }).catch(() => null);
  if (!storeEntries) return null;
  const normalizedPrefix = `${target.name.replace("/", "+")}@${target.version}`;
  const matchingDirs = storeEntries.filter(
    (e) => e.isDirectory() && (e.name === normalizedPrefix || e.name.startsWith(`${normalizedPrefix}+`)),
  );
  for (const dirEntry of matchingDirs) {
    const pkgDir = path.join(bunStore, dirEntry.name, "node_modules", ...target.name.split("/"));
    const problem = await inspectPackageDir(pkgDir, target);
    if (problem) return problem;
  }
  return null;
}

/**
 * Stage 2 (fail-closed): inspects EVERY added or updated target package installed under
 * `stagedDir/node_modules/.bun/` to prove it exists on disk with matching name/version, zero
 * lifecycle scripts, and zero native addons or compiled binaries.
 */
export async function inspectStagedPackages(
  stagedDir: string,
  targets: DepTarget[],
  options: { allowEmptyForRemovalOnly?: boolean } = {},
): Promise<StagedDepInspection> {
  if (targets.length === 0) {
    if (options.allowEmptyForRemovalOnly) return { pureJs: true, inspected: 0 };
    return { pureJs: false, reason: "Dependency inspection received zero target packages (failing closed)." };
  }

  const bunStore = path.join(stagedDir, "node_modules", ".bun");
  const storeEntries = await fs.readdir(bunStore, { withFileTypes: true }).catch(() => null);
  if (!storeEntries) {
    return { pureJs: false, reason: "Staged node_modules/.bun was not found after background install." };
  }

  // Deduplicate targets by canonical `name@version` while preserving every distinct package version.
  const uniqueTargets = new Map<string, DepTarget>();
  for (const target of targets) {
    if (!target.name || !target.version) {
      return { pureJs: false, reason: `Malformed dependency target "${target.spec}".` };
    }
    uniqueTargets.set(`${target.name}@${target.version}`, target);
  }

  let inspected = 0;
  for (const target of uniqueTargets.values()) {
    const normalizedPrefix = `${target.name.replace("/", "+")}@${target.version}`;
    const matchingDirs = storeEntries.filter(
      (e) => e.isDirectory() && (e.name === normalizedPrefix || e.name.startsWith(`${normalizedPrefix}+`)),
    );
    if (matchingDirs.length === 0) {
      const fallbackDir = path.join(stagedDir, "node_modules", ...target.name.split("/"));
      const exists = await fs.stat(fallbackDir).then((s) => s.isDirectory(), () => false);
      if (!exists) {
        return {
          pureJs: false,
          reason: `Target package "${target.spec}" was not found in staged node_modules (failing closed to restart).`,
        };
      }
      const problem = await inspectPackageDir(fallbackDir, target);
      if (problem) return { pureJs: false, reason: problem };
      inspected++;
      continue;
    }
    let inspectedForTarget = 0;
    for (const dirEntry of matchingDirs) {
      const pkgDir = path.join(bunStore, dirEntry.name, "node_modules", ...target.name.split("/"));
      const exists = await fs.stat(pkgDir).then((s) => s.isDirectory(), () => false);
      if (!exists) {
        return {
          pureJs: false,
          reason: `Expected package directory missing for "${target.spec}" under .bun/${dirEntry.name}.`,
        };
      }
      const problem = await inspectPackageDir(pkgDir, target);
      if (problem) return { pureJs: false, reason: problem };
      inspectedForTarget++;
    }
    if (inspectedForTarget === 0) {
      return { pureJs: false, reason: `No package directory was inspected for "${target.spec}".` };
    }
    inspected++;
  }

  if (inspected < uniqueTargets.size) {
    return {
      pureJs: false,
      reason: `Only inspected ${inspected} of ${uniqueTargets.size} changed packages (failing closed).`,
    };
  }

  return { pureJs: true, inspected };
}
