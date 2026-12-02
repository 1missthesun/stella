/// <reference types="bun-types" />
// Builds the What's New demos into public/whats-new/demos/ (served at stella.sh/whats-new/demos/):
// one small page per scene in scenes/, which the What's New page on stella.sh and the desktop app's
// What's New window both load when a release shows it. A release names its demos in
// packages/contracts/stella-releases.ts (`demos`).
//
//   bun whats-new-demos/build.ts [--out <dir>] [--no-minify]

import fs from "node:fs";
import path from "node:path";
import type { BunPlugin } from "bun";

const HERE = import.meta.dir;
const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const out = path.resolve(arg("--out") ?? path.join(HERE, "..", "public", "whats-new", "demos"));
const minify = !process.argv.includes("--no-minify");

// Keep only the icons kit/icons.ts names, not the app's whole catalogue.
const CATALOG = path.resolve(HERE, "../../desktop-rune/ui/kit/icons/catalog.gen.ts");
const iconSubset: BunPlugin = {
  name: "icon-subset",
  setup(build) {
    build.onLoad({ filter: /catalog\.gen\.ts$/ }, async (args) => {
      if (path.resolve(args.path) !== CATALOG) return undefined;
      const catalog = (await import(CATALOG)) as Record<string, Record<string, unknown>>;
      const wanted = new Map<string, Set<string>>();
      const source = fs.readFileSync(path.join(HERE, "kit", "icons.ts"), "utf8");
      for (const m of source.matchAll(/cat\.(\w+)(?:\.(\w+)|\["([^"]+)"\])/g)) {
        const group = m[1]!;
        const key = m[2] ?? m[3]!;
        if (!wanted.has(group)) wanted.set(group, new Set());
        wanted.get(group)!.add(key);
      }
      const lines = [...wanted].map(([group, keys]) => {
        const entries = [...keys].map((k) => {
          const value = catalog[group]?.[k];
          if (!value) throw new Error(`whats-new-demos: icon ${group}.${k} isn't in the app's catalogue`);
          return `${JSON.stringify(k)}: ${JSON.stringify(value)}`;
        });
        return `export const ${group} = { ${entries.join(", ")} };`;
      });
      return { contents: lines.join("\n"), loader: "js" };
    });
  },
};

const scenes = fs
  .readdirSync(path.join(HERE, "scenes"))
  .filter((f) => f.endsWith(".ts"))
  .map((f) => f.replace(/\.ts$/, ""));

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

const result = await Bun.build({
  entrypoints: scenes.map((id) => path.join(HERE, "scenes", `${id}.ts`)),
  outdir: out,
  target: "browser",
  format: "esm",
  splitting: true,
  minify,
  sourcemap: "none",
  naming: { entry: "[name]-[hash].js", chunk: "kit-[hash].js" },
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  plugins: [iconSubset],
  throw: false,
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

fs.copyFileSync(path.join(HERE, "assets", "manrope.woff2"), path.join(out, "manrope.woff2"));
// Paints the page in the demo's theme before its script runs, so a light demo never flashes dark.
fs.writeFileSync(
  path.join(out, "theme.js"),
  `document.documentElement.style.background=new URLSearchParams(location.search).get("theme")==="light"?"#ffffff":"#1c1c1e";\n`,
);

const page = (script: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Stella</title>
<link rel="preload" href="./manrope.woff2" as="font" type="font/woff2" crossorigin>
<style>
@font-face{font-family:Manrope;src:url(./manrope.woff2) format("woff2");font-weight:200 800;font-display:block}
html,body{margin:0;height:100%;overflow:hidden}
html{background:#1c1c1e}
body{background:var(--bg)}
body{-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale;-webkit-user-select:none;user-select:none;cursor:default;font-family:Manrope,system-ui,sans-serif;text-rendering:geometricPrecision}
</style>
<script src="./theme.js"></script>
</head>
<body>
<script type="module" src="./${script}"></script>
</body>
</html>
`;

const sizes: string[] = [];
for (const id of scenes) {
  const entry = result.outputs.find((o) => o.kind === "entry-point" && path.basename(o.path).startsWith(`${id}-`));
  if (!entry) throw new Error(`whats-new-demos: no output for ${id}`);
  fs.writeFileSync(path.join(out, `${id}.html`), page(path.basename(entry.path)));
  sizes.push(`${id} ${(entry.size / 1024).toFixed(1)} KB`);
}
const kit = result.outputs.filter((o) => o.kind === "chunk").reduce((n, o) => n + o.size, 0);
console.log(`whats-new demos → ${path.relative(process.cwd(), out) || out}: ${sizes.join(", ")}; shared ${(kit / 1024).toFixed(1)} KB`);
