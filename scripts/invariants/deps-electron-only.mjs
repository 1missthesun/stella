import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

// The root package.json's dependencies are the Electron app's own (its renderer build toolchain,
// renderer UI libraries, Electron and esbuild). A Rune install leaves them out
// (packages/desktop/scripts/lib/install-set.mjs), so code that runs under Rune may import them
// only as types. Packages both engines use are declared by the workspace that imports them.
// `electron` itself is fine: under Rune it resolves to the host's shim (desktop-rune/host/electron),
// and the runtime loads it only inside Electron.
const RUNE_CODE = [
  "packages/agent",
  "packages/contracts",
  "packages/desktop-rune/host",
  "packages/desktop-rune/ui",
  "packages/desktop-rune/web",
  "packages/model-catalog",
  "packages/node-shared",
  "packages/runtime",
  "packages/theme",
  "packages/views",
];
const SKIP = new Set(["node_modules", ".cache", "dist", "dist-electron", "engine", "out", "scripts", "target"]);
const SOURCE = /\.(?:[cm]?[jt]sx?)$/;
const VALUE_IMPORT =
  /(?:^|[^\w$.])(?:import\s+(?!type\s)(?:[^'"]*?\bfrom\s*)?|export\s+(?!type\s)[^'"]*?\bfrom\s*|(?<!typeof\s+)import\s*\(\s*|require\s*\(\s*|require\.resolve\s*\(\s*|resolveSync\s*\(\s*)["']([^"'./][^"']*)["']/g;

const packageName = (specifier) =>
  specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0];

const declared = (manifest) =>
  ["dependencies", "optionalDependencies", "peerDependencies"].flatMap((field) => Object.keys(manifest[field] ?? {}));

export async function check(root) {
  const read = (file) => JSON.parse(readFileSync(path.join(root, file), "utf8"));
  const rootManifest = read("package.json");
  const workspaceDeclared = new Set();
  for (const dir of readdirSync(path.join(root, "packages"), { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    try {
      for (const name of declared(read(`packages/${dir.name}/package.json`))) workspaceDeclared.add(name);
    } catch {}
  }
  const electronOnly = new Set(
    declared(rootManifest).filter((name) => name !== "electron" && !workspaceDeclared.has(name)),
  );
  const problems = [];
  const walk = (relative) => {
    let entries;
    try {
      entries = readdirSync(path.join(root, relative), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (SKIP.has(entry.name) || entry.name.startsWith(".")) continue;
      const child = `${relative}/${entry.name}`;
      if (entry.isDirectory()) walk(child);
      else if (SOURCE.test(entry.name) && !entry.name.endsWith(".d.ts")) {
        const source = readFileSync(path.join(root, child), "utf8");
        for (const match of source.matchAll(VALUE_IMPORT)) {
          const name = packageName(match[1]);
          if (electronOnly.has(name)) {
            problems.push(
              `${child}: imports "${match[1]}", which only the Electron app's install has (root package.json); declare it in this workspace's package.json or import it as a type`,
            );
          }
        }
      }
    }
  };
  for (const dir of RUNE_CODE) walk(dir);
  return problems;
}
