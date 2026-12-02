// Two-stage dependency classifier for zero-restart `bun install`:
//   Stage 1 (static): diffs `bun.lock` and changed `package.json` files between `from` and `to`.
//     Rejects Kernel-pinned packages (`react`, `react-dom`, `react-reconciler`, `scheduler`),
//     `trustedDependencies` changes, OS/CPU/libc platform constraints, and native build toolchains.
//   Stage 2 (filesystem): inspects every added/updated package inside a background-staged
//     `scratch/node_modules/.bun/` directory for lifecycle scripts (`preinstall`/`install`/
//     `postinstall`/`prepare`), `gypfile`/`napi`/`binary` metadata, native build files, native
//     binary extensions (`.node`/`.dll`/`.dylib`/`.so`/`.exe`), and ELF/Mach-O/PE magic headers.

import { promises as fs } from "node:fs";
import path from "node:path";
import { gitRaw } from "@stella/node-shared/app-source/git.js";
import { KERNEL_PINNED_PACKAGES } from "../../../host/kernel/kernel-files.ts";

export type StaticDepClassification =
  | { pureJs: true; added: string[]; updated: string[]; removed: string[] }
  | { pureJs: false; reason: string };

export type StagedDepInspection =
  | { pureJs: true; inspected: number }
  | { pureJs: false; reason: string };

type LockPkgEntry = {
  spec: string;
  name: string;
  meta: Record<string, unknown>;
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
]);

const LIFECYCLE_SCRIPT_KEYS = ["preinstall", "install", "postinstall", "prepare"] as const;

/** Strips trailing commas from Bun's JSONC `bun.lock` format and parses JSON. */
function parseBunLock(text: string): { packages?: Record<string, unknown>; workspaces?: Record<string, unknown> } | null {
  if (!text.trim()) return null;
  try {
    return JSON.parse(text.replace(/,(\s*[}\]])/g, "$1")) as {
      packages?: Record<string, unknown>;
      workspaces?: Record<string, unknown>;
    };
  } catch {
    return null;
  }
}

/** Splits `"@scope/name@1.2.3"` or `"pkg@1.2.3"` into `{ name, version }`. */
function splitPkgSpec(spec: string): { name: string; version: string } | null {
  const at = spec.lastIndexOf("@");
  if (at <= 0) return null;
  return { name: spec.slice(0, at), version: spec.slice(at + 1) };
}

function extractLockPackages(parsed: { packages?: Record<string, unknown> }): Map<string, LockPkgEntry> {
  const map = new Map<string, LockPkgEntry>();
  for (const [key, raw] of Object.entries(parsed.packages ?? {})) {
    if (!Array.isArray(raw) || raw.length === 0) continue;
    const spec = raw[0];
    if (typeof spec !== "string") continue;
    const split = splitPkgSpec(spec);
    if (!split) continue;
    // Third tuple element in bun.lock holds `{ dependencies, os, cpu, bin, ... }`.
    const meta = raw[2] && typeof raw[2] === "object" && !Array.isArray(raw[2]) ? (raw[2] as Record<string, unknown>) : {};
    map.set(key, { spec, name: split.name, meta });
  }
  return map;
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

/** Stage 1: fast static inspection of `bun.lock` and changed `package.json` diffs via `git show`. */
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

  // Check every changed package.json for `trustedDependencies` changes or lifecycle script changes.
  const pkgJsonFiles = changedPaths.filter((p) => p === "package.json" || p.endsWith("/package.json"));
  for (const file of pkgJsonFiles) {
    const [beforeRaw, afterRaw] = await Promise.all([showFile(from, file), showFile(to, file)]);
    const before = parseJsonSafe(beforeRaw);
    const after = parseJsonSafe(afterRaw);
    if (afterRaw.trim() && !after) {
      return { pureJs: false, reason: `Could not parse ${file} in target commit.` };
    }
    const beforeTrusted = JSON.stringify(before?.trustedDependencies ?? []);
    const afterTrusted = JSON.stringify(after?.trustedDependencies ?? []);
    if (beforeTrusted !== afterTrusted) {
      return { pureJs: false, reason: `${file} changed trustedDependencies (requires full install & restart).` };
    }
  }

  const [beforeLockRaw, afterLockRaw] = await Promise.all([
    showFile(from, "bun.lock"),
    showFile(to, "bun.lock"),
  ]);

  if (beforeLockRaw === afterLockRaw) {
    return { pureJs: true, added: [], updated: [], removed: [] };
  }

  const beforeLock = parseBunLock(beforeLockRaw);
  const afterLock = parseBunLock(afterLockRaw);
  if (!beforeLock || !afterLock) {
    return { pureJs: false, reason: "Could not parse bun.lock cleanly; falling back to restart." };
  }

  const beforePkgs = extractLockPackages(beforeLock);
  const afterPkgs = extractLockPackages(afterLock);

  const added: string[] = [];
  const updated: string[] = [];
  const removed: string[] = [];

  for (const [key, entry] of afterPkgs) {
    const prev = beforePkgs.get(key);
    if (prev && prev.spec === entry.spec) continue;

    if (KERNEL_PINNED_PACKAGES.has(entry.name)) {
      return { pureJs: false, reason: `Kernel-pinned package "${entry.name}" changed (${prev?.spec ?? "new"} -> ${entry.spec}).` };
    }
    if (NATIVE_TOOL_RE.test(entry.name)) {
      return { pureJs: false, reason: `Native build/addon package "${entry.spec}" requires restart.` };
    }
    if (entry.meta.os !== undefined || entry.meta.cpu !== undefined || entry.meta.libc !== undefined) {
      return { pureJs: false, reason: `Platform-specific package "${entry.spec}" declares os/cpu/libc constraints.` };
    }

    if (!prev) added.push(entry.spec);
    else updated.push(entry.spec);
  }

  for (const [key, entry] of beforePkgs) {
    if (afterPkgs.has(key)) continue;
    if (KERNEL_PINNED_PACKAGES.has(entry.name)) {
      return { pureJs: false, reason: `Kernel-pinned package "${entry.name}" was removed.` };
    }
    removed.push(entry.spec);
  }

  return { pureJs: true, added, updated, removed };
}

/** Checks if the first 4 bytes of a file match ELF, Mach-O, fat Mach-O, or PE/MZ executable headers. */
async function hasNativeBinaryMagic(filePath: string): Promise<string | null> {
  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(filePath, "r");
    const buf = Buffer.alloc(4);
    const { bytesRead } = await handle.read(buf, 0, 4, 0);
    if (bytesRead < 2) return null;
    // PE / Windows DLL/EXE ("MZ")
    if (buf[0] === 0x4d && buf[1] === 0x5a) return "PE/MZ binary";
    if (bytesRead < 4) return null;
    // ELF ("\x7fELF")
    if (buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) return "ELF binary";
    // Mach-O (32/64 big/little endian + universal fat)
    const u32 = buf.readUInt32BE(0);
    if (
      u32 === 0xfeedface ||
      u32 === 0xfeedfacf ||
      u32 === 0xcefaedfe ||
      u32 === 0xcffaedfe ||
      u32 === 0xcafebabe
    ) {
      return "Mach-O binary";
    }
    return null;
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

/** Walks a single installed package directory checking for native artifacts or compiled executables. */
async function inspectPackageDir(pkgDir: string, spec: string): Promise<string | null> {
  // 1. Inspect package.json metadata & lifecycle scripts
  const manifestPath = path.join(pkgDir, "package.json");
  const manifestRaw = await fs.readFile(manifestPath, "utf8").catch(() => "");
  const manifest = parseJsonSafe(manifestRaw);
  if (manifest) {
    if (manifest.gypfile === true) return `${spec} declares gypfile: true`;
    if (manifest.binary !== undefined) return `${spec} declares native binary metadata`;
    if (manifest.napi !== undefined) return `${spec} declares N-API native addon metadata`;
    if (manifest.os !== undefined || manifest.cpu !== undefined || manifest.libc !== undefined) {
      return `${spec} declares os/cpu/libc platform constraints`;
    }
    const scripts = manifest.scripts && typeof manifest.scripts === "object" ? (manifest.scripts as Record<string, unknown>) : null;
    if (scripts) {
      for (const key of LIFECYCLE_SCRIPT_KEYS) {
        if (typeof scripts[key] === "string" && scripts[key]!.trim().length > 0) {
          return `${spec} has lifecycle script "${key}"`;
        }
      }
    }
  }

  // 2. Walk files inside the package (skip nested node_modules; each top-level .bun entry is inspected individually)
  const stack: string[] = [pkgDir];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name === "node_modules") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (!entry.isFile()) continue;
      const lower = entry.name.toLowerCase();
      if (NATIVE_FILENAMES.has(lower)) {
        return `${spec} contains native build file "${entry.name}"`;
      }
      const ext = path.extname(lower);
      if (NATIVE_FILE_EXTENSIONS.has(ext) || /\.so\.\d/.test(lower)) {
        return `${spec} contains native binary "${entry.name}"`;
      }
      // For extensionless files or files under bin/ / prebuilds/, check native executable magic bytes.
      if (!ext || dir.includes(`${path.sep}bin`) || dir.includes(`${path.sep}prebuild`)) {
        const magic = await hasNativeBinaryMagic(full);
        if (magic) return `${spec} contains ${magic} "${path.relative(pkgDir, full)}"`;
      }
    }
  }
  return null;
}

/**
 * Stage 2: inspects every added or updated package installed under `stagedDir/node_modules/.bun/`
 * to prove it is pure JS with no lifecycle scripts, native addons, or compiled binaries.
 */
export async function inspectStagedPackages(
  stagedDir: string,
  targetSpecs: string[],
): Promise<StagedDepInspection> {
  if (targetSpecs.length === 0) return { pureJs: true, inspected: 0 };
  const bunStore = path.join(stagedDir, "node_modules", ".bun");
  const storeEntries = await fs.readdir(bunStore, { withFileTypes: true }).catch(() => null);
  if (!storeEntries) {
    return { pureJs: false, reason: "Staged node_modules/.bun was not found after background install." };
  }

  let inspected = 0;
  for (const spec of targetSpecs) {
    const split = splitPkgSpec(spec);
    if (!split) return { pureJs: false, reason: `Malformed package spec "${spec}".` };
    // Bun stores `@scope/pkg@1.2.3` as `@scope+pkg@1.2.3[+hash]` under `node_modules/.bun/`.
    const normalizedPrefix = `${split.name.replace("/", "+")}@${split.version}`;
    const matchingDirs = storeEntries.filter(
      (e) => e.isDirectory() && (e.name === normalizedPrefix || e.name.startsWith(`${normalizedPrefix}+`)),
    );
    if (matchingDirs.length === 0) {
      // Could be an optional dependency skipped on this platform or workspace-only link; inspect node_modules/<name> fallback if present.
      const fallbackDir = path.join(stagedDir, "node_modules", ...split.name.split("/"));
      const exists = await fs.stat(fallbackDir).then((s) => s.isDirectory(), () => false);
      if (!exists) continue;
      const problem = await inspectPackageDir(fallbackDir, spec);
      if (problem) return { pureJs: false, reason: problem };
      inspected++;
      continue;
    }
    for (const dirEntry of matchingDirs) {
      const pkgDir = path.join(bunStore, dirEntry.name, "node_modules", ...split.name.split("/"));
      const problem = await inspectPackageDir(pkgDir, spec);
      if (problem) return { pureJs: false, reason: problem };
      inspected++;
    }
  }

  return { pureJs: true, inspected };
}
