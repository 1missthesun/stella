import { existsSync, readdirSync, readFileSync } from "node:fs";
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
const BANNED_LOCKFILES = new Set(["package-lock.json", "pnpm-lock.yaml", "yarn.lock"]);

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
    if (BANNED_LOCKFILES.has(entry.name)) {
      problems.push(`${rel}: banned non-Bun lockfile (this repo uses bun exclusively)`);
    }
    if (entry.name === "CLAUDE.md") {
      const trimmed = readFileSync(abs, "utf8").trim();
      if (trimmed !== "@AGENTS.md") {
        problems.push(`${rel}: CLAUDE.md must be "@AGENTS.md" to avoid duplicated or drifting root instructions`);
      } else if (!existsSync(path.join(dir, "AGENTS.md"))) {
        problems.push(`${rel}: references "@AGENTS.md" but sibling AGENTS.md does not exist`);
      }
    }
    if (rel.startsWith(".agents/skills/") && entry.name.endsWith(".md")) {
      const text = readFileSync(abs, "utf8");
      for (const m of text.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
        const raw = m[1].trim();
        if (!raw || raw.startsWith("http://") || raw.startsWith("https://") || raw.startsWith("#") || raw.startsWith("mailto:")) continue;
        const target = raw.split("#")[0];
        if (!target) continue;
        if (!existsSync(path.resolve(dir, target))) {
          problems.push(`${rel}: broken relative markdown link "${raw}"`);
        }
      }
    }
  }
}

export async function check(root) {
  const problems = [];
  walk(root, "", problems);
  return problems;
}
