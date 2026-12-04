// Takes over boot bundles an update built for this version in its scratch tree
// (host/services/boot-bundle-adopt.ts). The app runs it from the new version's checkout once the
// checkout has moved onto it, before the relaunch. Prints one JSON line: per bundle, whether it
// was taken over and why not.
//
//   bun packages/desktop-rune/scripts/adopt-boot-bundles.ts <folder holding host/ and ui/>

import path from "node:path";
import { adoptBuild, type AdoptResult } from "../host/services/boot-bundle-adopt";
import { HOST_CACHE_DIR } from "../host/services/host-bundle";
import { UI_CACHE_DIR } from "../host/services/ui-cache";

const REPO_ROOT = path.resolve(import.meta.dir, "../../..");
const kept = process.argv[2];
if (!kept) {
  console.error("usage: adopt-boot-bundles.ts <folder>");
  process.exit(2);
}

/** Every file and folder of the checked-out version, relative to the app folder; null when git can't say. */
const versionPaths = (): Set<string> | null => {
  const listed = Bun.spawnSync(["git", "ls-files", "-z"], { cwd: REPO_ROOT, stdout: "pipe", stderr: "ignore" });
  if (listed.exitCode !== 0) return null;
  const paths = new Set<string>();
  for (const file of listed.stdout.toString().split("\0")) {
    if (!file) continue;
    paths.add(file);
    for (let at = file.lastIndexOf("/"); at > 0; at = file.lastIndexOf("/", at - 1)) paths.add(file.slice(0, at));
  }
  return paths;
};

let paths: Set<string> | null | undefined;
const inVersion = (relative: string) => (paths === undefined ? (paths = versionPaths()) : paths)?.has(relative) ?? false;

const result: Record<string, AdoptResult> = {};
for (const [name, dir] of [["host", HOST_CACHE_DIR], ["ui", UI_CACHE_DIR]] as const) {
  try {
    result[name] = await adoptBuild(path.join(kept, name), dir, inVersion);
  } catch (error) {
    result[name] = { adopted: false, why: error instanceof Error ? error.message : String(error) };
  }
}
console.log(JSON.stringify(result));
