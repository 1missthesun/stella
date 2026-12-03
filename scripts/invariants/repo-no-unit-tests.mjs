import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "vendor",
  "dist",
  ".cache",
  ".next",
  ".wrangler",
  "target",
  "out",
  "build",
]);
const TEST_FILE_RE = /\.(test|spec)\.[cm]?[jt]sx?$/;
const TEST_IMPORT_RE =
  /(?:^|[^\w$])(?:import\s+[^'"]*?from\s*|require\s*\(\s*)["'](vitest|jest|bun:test|node:test)["']/m;
const SOURCE_EXT_RE = /\.[cm]?[jt]sx?$/;

function walk(dir, relBase, problems) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const abs = path.join(dir, entry.name);
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      walk(abs, rel, problems);
      continue;
    }
    if (!entry.isFile()) continue;
    if (TEST_FILE_RE.test(entry.name)) {
      problems.push(`${rel}: unit test files are banned in this repo; prove changes via typecheck, lint, invariants, and real-product verification`);
      continue;
    }
    if (SOURCE_EXT_RE.test(entry.name) && !rel.startsWith("scripts/invariants/")) {
      const source = readFileSync(abs, "utf8");
      const match = source.match(TEST_IMPORT_RE);
      if (match) {
        problems.push(`${rel}: imports banned unit-test runner "${match[1]}"`);
      }
    }
  }
}

export async function check(root) {
  const problems = [];
  walk(root, "", problems);
  return problems;
}
