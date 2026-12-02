// The host bundle's build plugin (host-bundle-build.ts): packages inlined by their real path,
// native addons and React left external, zod and sucrase split out to load on first use, the
// browser pages (browser-pages.ts) prebuilt into the bundle, and every path a module names made
// an expression on the app folder the bundle runs from.

import type { BunPlugin } from "bun";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { atAppRoot, relocateModulePaths, MODULE_PATHS } from "../../../../scripts/lib/module-paths.mjs";
import { BROWSER_PAGES, browserPageFile, buildBrowserPage, type BrowserPageName } from "./browser-pages";
import { kernelModuleIdForAbsolute } from "../kernel/kernel-files";

const REPO_ROOT = path.resolve(import.meta.dir, "../../../..");
const BROWSER_PAGES_MODULE = path.resolve(import.meta.dir, "browser-pages.ts");

/**
 * In the host bundle a path is an expression on the app folder the bundle runs from
 * (`globalThis.__stellaAppPath`, set by host/main.tsx), not the folder it was built in: a first
 * install's app bundle carries a host bundle built elsewhere (scripts/build-app-bundle.mjs).
 */
const AT_APP = atAppRoot(REPO_ROOT);

/** React is one instance for the host's reconciler and the UI bundle, which requires it too. */
const SHARED_WITH_UI = /^(react|react-dom|react-reconciler|scheduler)(\/|$)/;
/**
 * zod's locale catalogs (~370 KB), which the host bundle would hold because it keeps all of zod's
 * API for the UI (services/host-modules.ts): each loads from the app's node_modules on first use.
 */
const ZOD_LOCALES = /[\\/]node_modules[\\/]zod[\\/]v4[\\/]locales[\\/]index\.js$/;
const ZOD_LOCALE = /^zod\/v4\/locales\/[\w-]+\.cjs$/;
const SUCRASE_LOADER = /[\\/]packages[\\/]views[\\/]src[\\/]sucrase-loader\.ts$/;
const LAZY_SUCRASE_SOURCE = `let _fn; export const loadSucraseTransform = () => (_fn ??= require(require("node:path").join(globalThis.__stellaHostBundleDir, "lazy-sucrase.js")).transform);`;
/** Lazy CJS facade for sibling `lazy-zod.js`: keeps ~300 KB of zod out of app.js + app.js.jsc and unparsed at boot. */
const LAZY_ZOD_SOURCE = `const _path = require("node:path");
let _z;
const _load = () => (_z ??= require(_path.join(globalThis.__stellaHostBundleDir, "lazy-zod.js")));
const _proxy = new Proxy({}, {
  get(_t, p, r) { return Reflect.get(_load(), p, r); },
  has(_t, p) { return Reflect.has(_load(), p); },
  ownKeys() { return Reflect.ownKeys(_load()); },
  // A proxy may only report a property it lacks as configurable (zod's __esModule isn't).
  getOwnPropertyDescriptor(_t, p) { const d = Reflect.getOwnPropertyDescriptor(_load(), p); if (d) d.configurable = true; return d; },
});
Object.defineProperty(exports, "__esModule", { value: true });
Object.defineProperty(exports, "z", { enumerable: true, get: () => _load().z });
Object.defineProperty(exports, "default", { enumerable: true, get: () => _load().default ?? _load() });
Object.defineProperty(exports, "__stellaLazyZod", { enumerable: false, value: _proxy });
`;
const lazyZodLocales = (file: string) =>
  [...readFileSync(file, "utf8").matchAll(/export \{ default as (\w+) \} from "\.\/([\w-]+)\.js";/g)]
    .map(([, name, locale]) => `export const ${name} = (...args) => require(${JSON.stringify(`zod/v4/locales/${locale}.cjs`)}).default(...args);`)
    .join("\n");

export function zodLazyLocalesPlugin(): BunPlugin {
  return {
    name: "stella-zod-lazy-locales",
    setup(build) {
      build.onResolve({ filter: ZOD_LOCALE }, (args) => ({ path: args.path, external: true }));
      build.onLoad({ filter: ZOD_LOCALES }, (args) => ({ contents: lazyZodLocales(args.path), loader: "js" }));
    },
  };
}
/**
 * A package as the importer's folder finds it, else from Bun's store hoist (`node_modules/.bun/
 * node_modules`, which holds every installed package). An update's check builds the new version
 * against the installed version's links (update-gate.ts), where a package the new version moved to
 * another workspace package is installed but not yet linked under it.
 */
const STORE_HOIST = path.join(REPO_ROOT, "node_modules", ".bun");
const resolvePackage = (specifier: string, from: string): string | undefined => {
  for (const dir of [from, STORE_HOIST]) {
    try {
      return Bun.resolveSync(specifier, dir);
    } catch {}
  }
  return undefined;
};
const LOADERS: Record<string, "ts" | "tsx" | "js" | "jsx"> = { ".ts": "ts", ".mts": "ts", ".cts": "ts", ".tsx": "tsx", ".js": "js", ".mjs": "js", ".cjs": "js", ".jsx": "jsx" };

/**
 * `@stella/*` packages of the tree being built, by name. An update's check builds the new version
 * on a scratch copy whose node_modules are links into the installed version, and the workspace
 * links inside them lead back to the installed (old) packages, so a new export there failed every
 * install's check ("This version of Stella would not start"). Resolving them here, through this
 * tree's own package.json exports, builds the version being checked; in the app itself it's the
 * same files the links lead to.
 */
type WorkspacePackage = { dir: string; exports?: Record<string, string | null> };
const WORKSPACE = new Map<string, WorkspacePackage>();
for (const entry of readdirSync(path.join(REPO_ROOT, "packages"), { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const dir = path.join(REPO_ROOT, "packages", entry.name);
  try {
    const manifest = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as { name?: unknown; exports?: unknown };
    if (typeof manifest.name !== "string" || !manifest.name.startsWith("@stella/")) continue;
    const exports = manifest.exports && typeof manifest.exports === "object" ? (manifest.exports as Record<string, string | null>) : undefined;
    WORKSPACE.set(manifest.name, { dir, exports });
  } catch {}
}
const WORKSPACE_SPECIFIER = /^(@stella\/[^/]+)(\/.*)?$/;
const exportTarget = (exports: Record<string, string | null>, subpath: string): string | null | undefined => {
  if (Object.hasOwn(exports, subpath)) return exports[subpath];
  let best: { key: string; target: string | null; star: string } | undefined;
  for (const [key, target] of Object.entries(exports)) {
    const star = key.indexOf("*");
    if (star < 0) continue;
    const prefix = key.slice(0, star);
    const suffix = key.slice(star + 1);
    if (!subpath.startsWith(prefix) || !subpath.endsWith(suffix) || subpath.length < prefix.length + suffix.length) continue;
    if (best && prefix.length <= best.key.indexOf("*")) continue;
    best = { key, target, star: subpath.slice(prefix.length, subpath.length - suffix.length) };
  }
  if (!best) return undefined;
  return typeof best.target === "string" ? best.target.split("*").join(best.star) : null;
};
const resolveWorkspace = (specifier: string): string | undefined => {
  const match = WORKSPACE_SPECIFIER.exec(specifier);
  const pkg = match ? WORKSPACE.get(match[1]!) : undefined;
  if (!match || !pkg) return undefined;
  const subpath = `.${match[2] ?? ""}`;
  const target = pkg.exports ? exportTarget(pkg.exports, subpath) : subpath;
  if (typeof target !== "string") return undefined;
  try {
    return Bun.resolveSync(target.startsWith(".") ? target : `./${target}`, pkg.dir);
  } catch {
    return undefined;
  }
};

/**
 * The host as one Bun bundle (host-bundle-build.ts). `pageInputs` collects the browser pages'
 * sources, `externals` the native addons and React. Every inlined file keeps its own
 * `import.meta` and `__dirname`, and no `import.meta` is left, since CJS bytecode refuses it.
 */
export async function hostBundlePlugin(externals: Set<string>, pageInputs: Set<string>): Promise<BunPlugin> {
  const pages: Record<string, string> = {};
  for (const name of Object.keys(BROWSER_PAGES) as BrowserPageName[]) pages[name] = await buildBrowserPage(browserPageFile(name), pageInputs);
  return {
    name: "stella-rune-host-bundle",
    setup(build) {
      build.onLoad({ filter: /[\\/]browser-pages\.ts$/ }, (args) => {
        if (path.resolve(args.path) !== BROWSER_PAGES_MODULE) return undefined;
        return {
          contents: `const TEXT = ${JSON.stringify(pages)};\nexport const BROWSER_PAGES = ${JSON.stringify(BROWSER_PAGES)};\nexport const browserPage = async (name) => TEXT[name];\n`,
          loader: "js",
        };
      });
      build.onResolve({ filter: /^zod$/ }, () => ({ path: "zod", namespace: "rune-lazy-zod" }));
      build.onLoad({ filter: /.*/, namespace: "rune-lazy-zod" }, () => ({ contents: LAZY_ZOD_SOURCE, loader: "js" }));
      build.onResolve({ filter: ZOD_LOCALE }, (args) => ({ path: args.path, external: true }));
      build.onLoad({ filter: ZOD_LOCALES }, (args) => ({ contents: lazyZodLocales(args.path), loader: "js" }));
      build.onLoad({ filter: SUCRASE_LOADER }, () => ({ contents: LAZY_SUCRASE_SOURCE, loader: "js" }));
      build.onResolve({ filter: WORKSPACE_SPECIFIER }, (args) => {
        const resolved = resolveWorkspace(args.path);
        return resolved ? { path: resolved } : undefined;
      });
      build.onResolve({ filter: /^[^./]/ }, (args) => {
        if (/^(bun|node):/.test(args.path) || !args.importer) return undefined;
        const resolved = resolvePackage(args.path, path.dirname(args.importer));
        if (!resolved) return undefined;
        if (!path.isAbsolute(resolved)) return undefined;
        const real = realpathSync(resolved);
        if (!/[\\/]node_modules[\\/]/.test(real)) return undefined;
        if (!/\.node$/.test(real) && !SHARED_WITH_UI.test(args.path)) return { path: real };
        externals.add(real);
        // By name: it resolves from the bundle's folder to the app's node_modules, wherever that is.
        return { path: args.path, external: true };
      });
      build.onLoad({ filter: /\.([cm]?[jt]sx?)$/ }, (args) => {
        const file = args.path;
        let source = readFileSync(file, "utf8");
        if (!MODULE_PATHS.test(source)) return undefined;
        source = relocateModulePaths(source, file, REPO_ROOT, AT_APP, { wrapImportMeta: true });
        return { contents: source, loader: LOADERS[path.extname(file)] ?? "js" };
      });
    },
  };
}

/**
 * Plugin for building the reloadable Host+Main generation (`host/services/host-runtime.ts`).
 * Externalizes all immutable Kernel modules as canonical `@stella-kernel/<rel>` IDs (so both
 * source boots and bytecode `.cache/host/app.js` boots share the exact live Kernel singletons),
 * externalizes React and `.node` native addons, and inlines all reloadable `host/`, `main/`,
 * `@stella/*` workspace packages, and pure-JS npm dependencies.
 */
export async function hostRuntimeBundlePlugin(options: {
  externals: Set<string>;
  pageInputs: Set<string>;
  lazyHostChunks?: boolean;
  repoRoot?: string;
}): Promise<BunPlugin> {
  const root = options.repoRoot ?? REPO_ROOT;
  const atApp = atAppRoot(root);
  const lazyChunks = options.lazyHostChunks ?? false;
  const pages: Record<string, string> = {};
  for (const name of Object.keys(BROWSER_PAGES) as BrowserPageName[]) {
    pages[name] = await buildBrowserPage(browserPageFile(name), options.pageInputs);
  }
  const storeHoist = path.join(root, "node_modules", ".bun");
  const resolvePkg = (specifier: string, from: string): string | undefined => {
    for (const dir of [from, storeHoist]) {
      try {
        return Bun.resolveSync(specifier, dir);
      } catch {}
    }
    return undefined;
  };
  // Re-scan workspace packages for `root` (important when building in a scratch checkout or after workspace edits).
  const workspaceMap = new Map<string, WorkspacePackage>();
  for (const entry of readdirSync(path.join(root, "packages"), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(root, "packages", entry.name);
    try {
      const manifest = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as { name?: unknown; exports?: unknown };
      if (typeof manifest.name !== "string" || !manifest.name.startsWith("@stella/")) continue;
      const exports = manifest.exports && typeof manifest.exports === "object" ? (manifest.exports as Record<string, string | null>) : undefined;
      workspaceMap.set(manifest.name, { dir, exports });
    } catch {}
  }
  const resolveWs = (specifier: string): string | undefined => {
    const match = WORKSPACE_SPECIFIER.exec(specifier);
    const pkg = match ? workspaceMap.get(match[1]!) : undefined;
    if (!match || !pkg) return undefined;
    const subpath = `.${match[2] ?? ""}`;
    const target = pkg.exports ? exportTarget(pkg.exports, subpath) : subpath;
    if (typeof target !== "string") return undefined;
    try {
      return Bun.resolveSync(target.startsWith(".") ? target : `./${target}`, pkg.dir);
    } catch {
      return undefined;
    }
  };

  return {
    name: "stella-rune-host-runtime-bundle",
    setup(build) {
      build.onLoad({ filter: /[\\/]browser-pages\.ts$/ }, (args) => {
        if (path.resolve(args.path) !== BROWSER_PAGES_MODULE) return undefined;
        return {
          contents: `const TEXT = ${JSON.stringify(pages)};\nexport const BROWSER_PAGES = ${JSON.stringify(BROWSER_PAGES)};\nexport const browserPage = async (name) => TEXT[name];\n`,
          loader: "js",
        };
      });

      if (lazyChunks) {
        build.onResolve({ filter: /^zod$/ }, () => ({ path: "zod", namespace: "rune-lazy-zod" }));
        build.onLoad({ filter: /.*/, namespace: "rune-lazy-zod" }, () => ({ contents: LAZY_ZOD_SOURCE, loader: "js" }));
        build.onLoad({ filter: SUCRASE_LOADER }, () => ({ contents: LAZY_SUCRASE_SOURCE, loader: "js" }));
      }
      build.onResolve({ filter: ZOD_LOCALE }, (args) => ({ path: args.path, external: true }));
      build.onLoad({ filter: ZOD_LOCALES }, (args) => ({ contents: lazyZodLocales(args.path), loader: "js" }));

      // Externalize any relative import that resolves to an immutable Kernel module!
      build.onResolve({ filter: /^\./ }, (args) => {
        if (!args.importer) return undefined;
        let resolved: string;
        try {
          resolved = Bun.resolveSync(args.path, path.dirname(args.importer));
        } catch {
          return undefined;
        }
        const kernelId = kernelModuleIdForAbsolute(resolved, root);
        if (kernelId) return { path: kernelId, external: true };
        return undefined;
      });

      build.onResolve({ filter: WORKSPACE_SPECIFIER }, (args) => {
        const resolved = resolveWs(args.path);
        if (!resolved) return undefined;
        const kernelId = kernelModuleIdForAbsolute(resolved, root);
        if (kernelId) return { path: kernelId, external: true };
        return { path: resolved };
      });

      build.onResolve({ filter: /^[^./]/ }, (args) => {
        if (/^(bun|node):/.test(args.path) || args.path.startsWith("@stella-kernel/") || !args.importer) return undefined;
        const resolved = resolvePkg(args.path, path.dirname(args.importer));
        if (!resolved || !path.isAbsolute(resolved)) return undefined;
        const real = realpathSync(resolved);
        if (!/[\\/]node_modules[\\/]/.test(real)) return undefined;
        if (!/\.node$/.test(real) && !SHARED_WITH_UI.test(args.path)) return { path: real };
        options.externals.add(real);
        return { path: args.path, external: true };
      });

      build.onLoad({ filter: /\.([cm]?[jt]sx?)$/ }, (args) => {
        const file = args.path;
        let source = readFileSync(file, "utf8");
        if (!MODULE_PATHS.test(source)) return undefined;
        source = relocateModulePaths(source, file, root, atApp, { wrapImportMeta: true });
        return { contents: source, loader: LOADERS[path.extname(file)] ?? "js" };
      });
    },
  };
}
