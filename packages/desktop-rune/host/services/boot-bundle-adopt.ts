// Boot bundles (.cache/host, .cache/ui; source-stamps.ts) built in another copy of the same
// version and taken over by this app folder. An update that relaunches Stella builds the new
// version's boot bundles in its scratch tree while it is prepared, in the background
// (main/services/app-source/update-gate.ts), and the checkout takes them over once it has moved
// onto that version, so the first start after the update opens from them like any other start
// instead of building the UI from source on the way to its first frame. On Windows that build is
// also the first read of package files an app bundle unpacked with tar.exe, which Defender scans
// on first read: the #82 -> #83 update's first start took 23 s on a test laptop.
//
// Stamps are a file's mtime and size, which differ between the two copies, so the build records
// what each stamp was taken from (`recordBuildInputs`: a file's sha256, a folder's names) and the
// copy taking it over checks those against its own files before stamping them afresh
// (`adoptBuild`). A folder of the scratch tree may lack entries the version has inside the subtrees
// the scratch tree left out, apps the desktop build never reads (update-gate.ts
// SCRATCH_SKIP_PREFIXES); any other difference, a missing entry or an extra one, keeps the build out.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { cp, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { pathOf, recordBuild, stampedNamesSync, stampOfSync, type BuildManifest } from "./source-stamps";

/** What a build's stamps were taken from: a file's sha256 or a folder's names, by stamp key. */
export type BuildInputs = Record<string, { sha256: string } | { names: string[] }>;

const INPUTS = "inputs.json";

const sha256Of = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

const readJson = <T>(file: string): T | null => {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
};

const manifestIn = (dir: string): BuildManifest | null => {
  const manifest = readJson<BuildManifest>(path.join(dir, "current.json"));
  return manifest && typeof manifest.file === "string" && manifest.stamps && typeof manifest.stamps === "object" ? manifest : null;
};

/** Writes beside the build recorded in `dir` what its stamps were taken from; false when a stamped file can't be read. */
export function recordBuildInputs(dir: string): boolean {
  const manifest = manifestIn(dir);
  if (!manifest) return false;
  const inputs: BuildInputs = {};
  for (const [key, stamp] of Object.entries(manifest.stamps)) {
    const file = pathOf(key);
    if (stamp.startsWith("d:")) {
      const names = stampedNamesSync(file);
      if (!names) return false;
      inputs[key] = { names };
    } else {
      try {
        inputs[key] = { sha256: sha256Of(file) };
      } catch {
        return false;
      }
    }
  }
  writeFileSync(path.join(dir, INPUTS), JSON.stringify(inputs));
  return true;
}

export type AdoptResult = { adopted: true } | { adopted: false; why: string };

/**
 * Takes over the build recorded in `from` as this app folder's build in `to` when every file it
 * was built from is here with the same content and every folder holds the same names (plus, at
 * most, entries `inVersion` says the version has). `inVersion` gets a path relative to the app folder.
 */
export async function adoptBuild(from: string, to: string, inVersion: (relative: string) => boolean): Promise<AdoptResult> {
  const manifest = manifestIn(from);
  const inputs = readJson<BuildInputs>(path.join(from, INPUTS));
  if (!manifest || !inputs) return { adopted: false, why: "no recorded build" };
  const no = (why: string): AdoptResult => ({ adopted: false, why });
  const stamps: Record<string, string> = {};
  for (const key of Object.keys(manifest.stamps)) {
    const input = inputs[key];
    if (!input) return no(`${key} was not recorded`);
    const file = pathOf(key);
    // Stamped before it is read and checked again after, so a file replaced meanwhile can't get the
    // stamp of content this build wasn't made from.
    const stamp = stampOfSync(file);
    if (!stamp) return no(`${key} is missing`);
    if ("names" in input) {
      const names = stampedNamesSync(file);
      if (!names) return no(`${key} is missing`);
      const here = new Set(names);
      const missing = input.names.find((name) => !here.has(name));
      if (missing !== undefined) return no(`${key}/${missing} is missing`);
      const had = new Set(input.names);
      const extra = names.find((name) => !had.has(name) && (path.isAbsolute(key) || !inVersion(`${key}/${name}`)));
      if (extra !== undefined) return no(`${key}/${extra} is not part of the version`);
    } else {
      let sha: string;
      try {
        sha = sha256Of(file);
      } catch {
        return no(`${key} is missing`);
      }
      if (sha !== input.sha256) return no(`${key} differs`);
    }
    if (stampOfSync(file) !== stamp) return no(`${key} changed while it was checked`);
    stamps[key] = stamp;
  }
  const [folder, ...rest] = manifest.file.split("/");
  if (!folder || rest.length === 0) return no("unexpected build record");
  await mkdir(to, { recursive: true });
  const target = path.join(to, folder);
  try {
    await cp(path.join(from, folder), target, { recursive: true, errorOnExist: true, force: false });
  } catch (error) {
    // A folder of that name that was already there is not this copy's to remove.
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ERR_FS_CP_EEXIST" && code !== "EEXIST") await rm(target, { recursive: true, force: true }).catch(() => {});
    return no(`copying the build failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  await recordBuild(to, folder, rest.join("/"), manifest.key, stamps);
  return { adopted: true };
}
