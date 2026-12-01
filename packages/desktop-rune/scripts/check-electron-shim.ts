// Every `electron` export and member that Stella's desktop source reaches for exists in Rune's
// electron module (host/electron), checked on any OS in a second.
//
// Rune runs the Electron main-process source as is, with `electron` resolved to host/electron.
// A member the shim lacks only fails when that line runs: 663e9f580's
// `app.setToastActivatorCLSID(...)` sat behind `process.platform === "win32"`, so every Linux and
// macOS check passed while every Windows install on Rune crashed at startup (#51–#55). This reads
// each import of `electron` in the source Rune loads, collects `<export>.<member>` (any platform
// branch), and checks the shim's live objects for them. A use written `x.member?.()` or
// `x.member?.y`, or a `typeof x.member` test, is a deliberate guard and passes.
//
//   bun scripts/check-electron-shim.ts        exit 1 when the shim lacks something

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { electronModule } from "../host/electron/index.ts";

const REPO = path.resolve(import.meta.dir, "../../..");
const ROOTS = ["packages/desktop/electron", "packages/runtime/kernel", "packages/desktop-rune/host"];
const SKIP = [`${path.sep}node_modules${path.sep}`, `packages${path.sep}desktop-rune${path.sep}host${path.sep}electron${path.sep}`];
const ELECTRON = /^electron(\/main|\/common)?$/;

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (SKIP.some((part) => `${full}${path.sep}`.includes(part))) return [];
    if (entry.isDirectory()) return files(full);
    // Preloads and *.page.ts run in a renderer, never in the main process Rune replaces.
    const mainProcess = !entry.name.endsWith(".d.ts") && !/\.page\.ts$/.test(entry.name) && !/(^|-)preload\b/.test(entry.name);
    return /\.(ts|tsx|mts|js|mjs)$/.test(entry.name) && mainProcess ? [full] : [];
  });

type Use = { exportName: string; member?: string; where: string };
/** Electron types that name the one object an export is (`App` is the type of `app`). */
const INSTANCE_TYPES: Record<string, string> = { App: "app", Screen: "screen", PowerMonitor: "powerMonitor", NativeTheme: "nativeTheme" };
const uses: Use[] = [];

const guarded = (node: ts.Node): boolean => {
  const parent = node.parent;
  if (ts.isTypeOfExpression(parent)) return true;
  if ((ts.isCallExpression(parent) || ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
    parent.expression === node && parent.questionDotToken) return true;
  // `"member" in app` style checks and `if (app.member)` read the member without calling it.
  if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.InKeyword) return true;
  return false;
};

for (const file of ROOTS.flatMap((root) => files(path.join(REPO, root)))) {
  const text = readFileSync(file, "utf8");
  if (!/["']electron(\/main|\/common)?["']/.test(text)) continue;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const named = new Map<string, string>();
  const namespaces = new Set<string>();
  /** Local type name → the export whose instance it types (`import type { App }` → app). */
  const types = new Map<string, string>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    if (!ELECTRON.test(statement.moduleSpecifier.text)) continue;
    const clause = statement.importClause;
    if (!clause) continue;
    const bindings = clause.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        const imported = (element.propertyName ?? element.name).text;
        if (clause.isTypeOnly || element.isTypeOnly) {
          if (INSTANCE_TYPES[imported]) types.set(element.name.text, INSTANCE_TYPES[imported]);
          continue;
        }
        named.set(element.name.text, imported);
        uses.push({ exportName: imported, where: rel(file, source, element) });
      }
    }
    if (clause.isTypeOnly) continue;
    if (clause.name) namespaces.add(clause.name.text);
    if (bindings && ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
  }
  // `app` handed in as a parameter or kept in a variable (`(app: App) => app.getPath(...)`,
  // `app: Electron.App`) is the same object as the export: its members are checked too.
  const typedAs = (type: ts.TypeNode | undefined): string | undefined => {
    if (!type || !ts.isTypeReferenceNode(type)) return undefined;
    const name = type.typeName;
    if (ts.isIdentifier(name)) return types.get(name.text);
    if (ts.isIdentifier(name.left) && name.left.text === "Electron") return INSTANCE_TYPES[name.right.text];
    return undefined;
  };
  const collectTyped = (node: ts.Node) => {
    if ((ts.isParameter(node) || ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node)) && ts.isIdentifier(node.name)) {
      const exportName = typedAs(node.type);
      if (exportName && !named.has(node.name.text)) named.set(node.name.text, exportName);
    }
    ts.forEachChild(node, collectTyped);
  };
  collectTyped(source);
  if (named.size === 0 && namespaces.size === 0) continue;
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
      const local = node.expression.text;
      const exportName = named.get(local);
      if (exportName && !guarded(node)) {
        uses.push({ exportName, member: node.name.text, where: rel(file, source, node) });
      } else if (namespaces.has(local)) {
        const parent = node.parent;
        if (ts.isPropertyAccessExpression(parent) && parent.expression === node && !guarded(parent)) {
          uses.push({ exportName: node.name.text, member: parent.name.text, where: rel(file, source, parent) });
        } else {
          uses.push({ exportName: node.name.text, where: rel(file, source, node) });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

function rel(file: string, source: ts.SourceFile, node: ts.Node) {
  const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
  return `${path.relative(REPO, file)}:${line + 1}`;
}

const shim = electronModule as unknown as Record<string, unknown>;
const missing = new Map<string, string[]>();
for (const use of uses) {
  const target = shim[use.exportName];
  let gap: string | null = null;
  if (target === undefined) gap = use.exportName;
  // A read, not `in`: some exports are proxies onto the default session.
  else if (use.member && (target === null || Reflect.get(Object(target), use.member) === undefined)) gap = `${use.exportName}.${use.member}`;
  if (!gap) continue;
  missing.set(gap, [...(missing.get(gap) ?? []), use.where]);
}

const checked = new Set(uses.map((use) => (use.member ? `${use.exportName}.${use.member}` : use.exportName)));
if (missing.size === 0) {
  console.log(`electron shim: all ${checked.size} electron exports and members the desktop source uses exist in Rune`);
  process.exit(0);
}
console.error(`electron shim: Rune's electron module lacks ${missing.size} thing(s) the desktop source uses:`);
for (const [gap, where] of [...missing].sort()) console.error(`  ${gap}  (${where.slice(0, 3).join(", ")}${where.length > 3 ? ", …" : ""})`);
console.error("Add each to packages/desktop-rune/host/electron (a no-op where Rune has nothing to do), or guard the call with ?.().");
process.exit(1);
