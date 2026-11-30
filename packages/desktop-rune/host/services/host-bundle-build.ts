// Builds the host bundle (host-bundle.ts) from the sources as they are and records it, unless a
// file it read changed while it built.

import { renameSync } from "node:fs";
import path from "node:path";
import { hostBundlePlugin, zodLazyLocalesPlugin } from "./host-bundle-plugin";
import { buildFolder, discardFolder, recordBuild, stampAll } from "./source-stamps";
import { HOST_CACHE_DIR, hostBundleKey } from "./host-bundle";

const VLQ = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const VLQ_DIGIT = new Map([...VLQ].map((c, i) => [c, i]));

/** Must stay in sync with `TRANSPARENT_FRAME` in ui-scope.ts (excluding native frames). */
const TRANSPARENT_SOURCE = /[/\\]host[/\\](dom[/\\]|services[/\\](ui-scope|renderer-api)\.|platform[/\\]ipc\.)|[/\\]contracts[/\\]desktop[/\\]electron-api\./;

/**
 * Extracts exact 1-based `[startCol, endCol]` column intervals per 1-based generated line for all
 * transparent host wrapper files. Writing this tiny table beside the bundle and moving `app.js.map`
 * to `app.js.map.offline` lets `ui-scope.ts` classify bundled frames without Bun parsing the full
 * sourcemap (~25+ MB resident RAM) at boot.
 */
function transparentColumnRanges(map: { sources?: string[]; mappings: string }): Record<number, Array<[number, number]>> {
  const transparentIdx = new Set<number>();
  (map.sources ?? []).forEach((s, i) => {
    if (TRANSPARENT_SOURCE.test(s)) transparentIdx.add(i);
  });
  const out: Record<number, Array<[number, number]>> = {};
  if (transparentIdx.size === 0) return out;
  let source = 0;
  const generatedLines = map.mappings.split(";");
  for (let lineIdx = 0; lineIdx < generatedLines.length; lineIdx++) {
    const generated = generatedLines[lineIdx]!;
    if (!generated) continue;
    let generatedColumn = 0;
    const segments: Array<{ col: number; isTrans: boolean }> = [];
    for (const segment of generated.split(",")) {
      if (!segment) continue;
      const fields: number[] = [];
      let value = 0, shift = 0;
      for (const char of segment) {
        const digit = VLQ_DIGIT.get(char)!;
        value += (digit & 31) << shift;
        if (digit & 32) shift += 5;
        else {
          fields.push(value & 1 ? -(value >>> 1) : value >>> 1);
          value = 0;
          shift = 0;
        }
      }
      generatedColumn += fields[0]!;
      if (fields.length >= 4) {
        source += fields[1]!;
        segments.push({ col: generatedColumn + 1, isTrans: transparentIdx.has(source) });
      } else {
        segments.push({ col: generatedColumn + 1, isTrans: false });
      }
    }
    const ranges: Array<[number, number]> = [];
    let openStart = -1;
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i]!;
      if (seg.isTrans) {
        if (openStart < 0) openStart = seg.col;
      } else if (openStart >= 0) {
        ranges.push([openStart, seg.col - 1]);
        openStart = -1;
      }
    }
    if (openStart >= 0) ranges.push([openStart, 1_000_000_000]);
    if (ranges.length > 0) out[lineIdx + 1] = ranges;
  }
  return out;
}

const ENTRY = path.resolve(import.meta.dir, "../app.tsx");
const BUILD_TOOLS = ["host-bundle-build.ts", "host-bundle.ts", "source-stamps.ts", "host-bundle-plugin.ts", "browser-pages.ts", "../main.tsx", "../../../../scripts/lib/module-paths.mjs"].map((f) => path.resolve(import.meta.dir, f));

const REPO_ROOT = path.resolve(import.meta.dir, "../../../..");
const startedAt = Date.now();
const externals = new Set<string>();
const pageInputs = new Set<string>();
const folder = await buildFolder(HOST_CACHE_DIR);
const sucraseEntry = Bun.resolveSync("sucrase", path.join(REPO_ROOT, "packages/views"));
const zodEntry = Bun.resolveSync("zod", path.join(REPO_ROOT, "packages/desktop-rune"));
const [result, sucraseResult, zodResult] = await Promise.all([
  Bun.build({
    entrypoints: [ENTRY],
    target: "bun",
    format: "cjs",
    bytecode: true,
    minify: { whitespace: true, syntax: true, identifiers: false },
    sourcemap: "external",
    outdir: folder.path,
    external: ["react", "react/*", "*.node"],
    plugins: [await hostBundlePlugin(externals, pageInputs)],
    metafile: true,
  } as Parameters<typeof Bun.build>[0]),
  Bun.build({
    entrypoints: [sucraseEntry],
    target: "bun",
    format: "cjs",
    minify: { whitespace: true, syntax: true, identifiers: false },
    sourcemap: "none",
    outdir: folder.path,
    naming: { entry: "lazy-sucrase.js" },
  }),
  Bun.build({
    entrypoints: [zodEntry],
    target: "bun",
    format: "cjs",
    minify: { whitespace: true, syntax: true, identifiers: false },
    sourcemap: "none",
    outdir: folder.path,
    naming: { entry: "lazy-zod.js" },
    plugins: [zodLazyLocalesPlugin()],
  }),
]);
const file = result.outputs.find((o) => o.path.endsWith(".js"))?.path;
const inputs = Object.keys((result as { metafile?: { inputs: Record<string, unknown> } }).metafile?.inputs ?? {})
  .filter((f) => !f.includes(":"))
  .map((f) => path.resolve(f));
const bytecode = file ? await Bun.file(`${file}.jsc`).exists() : false;
const lazyReady = sucraseResult.success && zodResult.success && (await Bun.file(path.join(folder.path, "lazy-sucrase.js")).exists()) && (await Bun.file(path.join(folder.path, "lazy-zod.js")).exists());
const stamps = result.success && lazyReady && file ? await stampAll([...inputs, ...pageInputs, ...externals], BUILD_TOOLS) : null;
const changedWhileBuilding = !stamps || Object.values(stamps).some((stamp) => Number(stamp.split(":")[0]) > startedAt);
if (!result.success || !lazyReady || !file || !bytecode || !stamps || changedWhileBuilding) {
  if (!result.success) console.error("[host] host bundle build failed:", result.logs.map(String).join("\n"));
  else if (!lazyReady) console.error("[host] host lazy chunk build failed:", [...sucraseResult.logs, ...zodResult.logs].map(String).join("\n"));
  else if (!bytecode) console.error("[host] the host bundle came out without bytecode");
  await discardFolder(folder.path);
  process.exit(1);
}
const mapFile = `${file}.map`;
const map = JSON.parse(await Bun.file(mapFile).text()) as { sources?: string[]; sourcesContent?: unknown[]; mappings: string; names?: string[] };
const transparent = transparentColumnRanges(map);
await Bun.write(`${file}.transparent.json`, JSON.stringify(transparent));
// Move the sourcemap aside so Bun never parses it into resident RAM (~25+ MB) during stack walks; it
// stays beside the bundle for decoding a logged `app.js:<line>:<column>` by hand.
renameSync(mapFile, `${mapFile}.offline`);
await recordBuild(HOST_CACHE_DIR, folder.name, path.basename(file), hostBundleKey(), stamps);
console.error(`[host] host bundle built in ${Date.now() - startedAt} ms (${inputs.length} files)`);
