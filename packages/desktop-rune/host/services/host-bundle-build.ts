// Builds the host bundle (host-bundle.ts) from the sources as they are and records it, unless a
// file it read changed while it built.

import path from "node:path";
import { hostBundlePlugin } from "../electron/plugin";
import { buildFolder, discardFolder, recordBuild, stampAll } from "./source-stamps";
import { HOST_CACHE_DIR, hostBundleKey } from "./host-bundle";

const VLQ = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const VLQ_DIGIT = new Map([...VLQ].map((c, i) => [c, i]));
const vlq = (value: number) => {
  let v = value < 0 ? (-value << 1) | 1 : value << 1;
  let out = "";
  do {
    const digit = v & 31;
    v >>>= 5;
    out += VLQ[v > 0 ? digit | 32 : digit];
  } while (v > 0);
  return out;
};

/**
 * The sourcemap at line granularity: of each run of segments on a bundle line that map to the same
 * source line, only the first. Bun parses the whole map into memory at the first stack it formats
 * through the bundle, and ui-scope formats one for every listener and timer the UI registers; the
 * full map (~580K segments) held ~12 MB there, this one (~225K) well under half. Stacks keep their
 * source file and line; a column is the start of that line's code.
 */
function lineMappings(mappings: string): string {
  let source = 0, line = 0, column = 0;
  let outSource = 0, outLine = 0, outColumn = 0;
  const lines: string[] = [];
  for (const generated of mappings.split(";")) {
    let generatedColumn = 0, outGenerated = 0;
    let last = "";
    const kept: string[] = [];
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
      if (fields.length < 4) continue;
      source += fields[1]!;
      line += fields[2]!;
      column += fields[3]!;
      const key = `${source}:${line}`;
      if (key === last) continue;
      last = key;
      kept.push(vlq(generatedColumn - outGenerated) + vlq(source - outSource) + vlq(line - outLine) + vlq(column - outColumn));
      outGenerated = generatedColumn;
      outSource = source;
      outLine = line;
      outColumn = column;
    }
    lines.push(kept.join(","));
  }
  return lines.join(";");
}

const ENTRY = path.resolve(import.meta.dir, "../app.tsx");
const BUILD_TOOLS = ["host-bundle-build.ts", "host-bundle.ts", "source-stamps.ts", "../electron/plugin.ts", "../main.tsx", "../../../../scripts/lib/module-paths.mjs"].map((f) => path.resolve(import.meta.dir, f));

const startedAt = Date.now();
const externals = new Set<string>();
const pageInputs = new Set<string>();
const folder = await buildFolder(HOST_CACHE_DIR);
const result = await Bun.build({
  entrypoints: [ENTRY],
  target: "bun",
  format: "cjs",
  bytecode: true,
  sourcemap: "external",
  outdir: folder.path,
  external: ["react", "react/*", "*.node"],
  plugins: [await hostBundlePlugin(externals, pageInputs)],
  metafile: true,
} as Parameters<typeof Bun.build>[0]);
const file = result.outputs.find((o) => o.path.endsWith(".js"))?.path;
const inputs = Object.keys((result as { metafile?: { inputs: Record<string, unknown> } }).metafile?.inputs ?? {})
  .filter((f) => !f.includes(":"))
  .map((f) => path.resolve(f));
const bytecode = file ? await Bun.file(`${file}.jsc`).exists() : false;
const stamps = result.success && file ? await stampAll([...inputs, ...pageInputs, ...externals], BUILD_TOOLS) : null;
const changedWhileBuilding = !stamps || Object.values(stamps).some((stamp) => Number(stamp.split(":")[0]) > startedAt);
if (!result.success || !file || !bytecode || !stamps || changedWhileBuilding) {
  if (!result.success) console.error("[host] host bundle build failed:", result.logs.map(String).join("\n"));
  else if (!bytecode) console.error("[host] the host bundle came out without bytecode");
  await discardFolder(folder.path);
  process.exit(1);
}
const mapFile = `${file}.map`;
const map = JSON.parse(await Bun.file(mapFile).text()) as { sourcesContent?: unknown[]; mappings: string; names?: string[] };
map.sourcesContent = map.sourcesContent?.map(() => null);
map.mappings = lineMappings(map.mappings);
map.names = [];
await Bun.write(mapFile, JSON.stringify(map));
await recordBuild(HOST_CACHE_DIR, folder.name, path.basename(file), hostBundleKey(), stamps);
console.error(`[host] host bundle built in ${Date.now() - startedAt} ms (${inputs.length} files)`);
