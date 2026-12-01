// UI code from the builder runs from files on disk, never through `eval`. A hot swap writes the
// code it evaluates into this process's folder under `.cache/ui-swap/<pid>/` and requires it,
// the way the boot file is required, so every piece of UI code is a module Bun loaded from disk:
// in the AOT-compiled host (scripts/build-stella-aot.mjs) the boot UI is compiled in and edits load
// beside it, linked to the same React and host modules.
//
// Which generation code belongs to (ui-scope.ts) is in its file's path: `g<gen>-<name>.cjs` holds
// one module's code for generation <gen>; `b<n>.cjs` holds many (a build's modules, mapped by line
// as the boot file is). Files are deleted as soon as they are loaded; the folder goes with the process.

import { mkdirSync, readdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "../../.cache/ui-swap");
const DIR = path.join(ROOT, String(process.pid));
const require = createRequire(import.meta.path);

let ready = false;
const folder = () => {
  if (ready) return DIR;
  // Folders of processes that are gone.
  for (const name of (() => { try { return readdirSync(ROOT); } catch { return []; } })()) {
    const pid = Number(name);
    if (!Number.isInteger(pid) || pid === process.pid) continue;
    try { process.kill(pid, 0); continue; } catch (error) { if ((error as { code?: string }).code === "EPERM") continue; }
    try { rmSync(path.join(ROOT, name), { recursive: true, force: true }); } catch {}
  }
  mkdirSync(DIR, { recursive: true });
  process.once("exit", () => { try { rmSync(DIR, { recursive: true, force: true }); } catch {} });
  ready = true;
  return DIR;
};

/** Frames in a file of one module's code: the generation is in its name (ui-scope.ts). */
export const UI_CODE_GENERATION = /[\\/]ui-swap[\\/]\d+[\\/]g(\d+)-/;
/** Any frame in UI code loaded from this folder or the boot file (renderer-errors.ts). */
export const UI_CODE_FRAME = /[\\/]ui-swap[\\/]\d+[\\/][gb]\d+|[\\/]\.cache[\\/]ui[\\/]/;

const safeName = (file: string) => path.basename(file).replace(/[^\w.-]+/g, "_").slice(0, 80) || "ui";

const globalsPrelude = (globals: Record<string, unknown> | undefined) => {
  const names = Object.keys(globals ?? {}).filter((name) => /^[A-Za-z_$][\w$]*$/.test(name));
  return names.length ? `var ${names.map((n) => `${n} = __globals.${n}`).join(", ")}; ` : "";
};

/** Writes `text` as a CommonJS file, requires it once and forgets it: the value is the caller's to keep. */
function loadOnce(name: string, text: string): unknown {
  const file = path.join(folder(), name);
  writeFileSync(file, text);
  try {
    return require(file);
  } finally {
    // Bun keeps a required module's exports alive after its cache entry goes.
    const cached = require.cache[file];
    if (cached) cached.exports = {};
    delete require.cache[file];
    try { unlinkSync(file); } catch {}
  }
}

let batches = 0;

/**
 * One expression of UI code (a module factory, a bundle's CommonJS factory, the shared helpers'
 * maker) as the value it evaluates to. With `generation`, frames in it belong to that generation;
 * with `globals`, the code sees those free identifiers in place of the host's (a draft preview's),
 * shadowed on its first line so its line numbers stay its own.
 */
export function loadUiExpression(source: string, file: string, generation: number | null, globals?: Record<string, unknown>): unknown {
  const name = generation === null ? `h${++batches}-${safeName(file)}.cjs` : `g${generation}-${safeName(file)}.cjs`;
  if (!globals) return loadOnce(name, `module.exports = (${source}\n);\n`);
  const outer = loadOnce(name, `module.exports = function (__globals) { ${globalsPrelude(globals)}return (${source}\n); };\n`) as (g: unknown) => unknown;
  return outer(globals);
}

/**
 * Many modules' factories at once, from one file (a build's code, evaluated lazily): `url` and
 * each module's first line there, for ui-registry's `mapFile`, as the boot file's.
 */
export function loadUiFactories(codes: { [file: string]: string }, globals?: Record<string, unknown>): { factories: { [file: string]: unknown }; url: string; starts: { [file: string]: number } } {
  const name = `b${++batches}.cjs`;
  const url = path.join(folder(), name);
  const starts: { [file: string]: number } = {};
  const parts: string[] = [globals ? `module.exports = function (__globals) { ${globalsPrelude(globals)}return {` : "module.exports = {"];
  let line = 2;
  for (const [file, code] of Object.entries(codes)) {
    starts[file] = line;
    const part = `${JSON.stringify(file)}: (${code}\n),`;
    parts.push(part);
    for (let i = part.indexOf("\n"); i >= 0; i = part.indexOf("\n", i + 1)) line++;
    line++;
  }
  parts.push(globals ? "}; };" : "};");
  const value = loadOnce(name, `${parts.join("\n")}\n`);
  const factories = (globals ? (value as (g: unknown) => unknown)(globals) : value) as { [file: string]: unknown };
  return { factories, url, starts };
}
