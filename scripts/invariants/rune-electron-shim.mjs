import { spawnSync } from "node:child_process";
import path from "node:path";

// Every `electron` export and member Stella's desktop source uses exists in Rune's electron shim
// (packages/desktop-rune/host/electron). Rune runs Electron main's source under that shim, and a
// member it lacks fails only when its line runs: `app.setToastActivatorCLSID` sat behind a
// win32 branch, passed every Linux and macOS check, and stopped every Windows install on Rune at
// startup. The check reads the source with TypeScript and checks the shim's live objects, so it
// runs under Bun (packages/desktop-rune/scripts/check-electron-shim.ts).
export const check = (root) => {
  const script = path.join(root, "packages/desktop-rune/scripts/check-electron-shim.ts");
  const result = spawnSync(process.env.BUN ?? "bun", [script], { cwd: root, encoding: "utf8" });
  if (result.error) return [`could not run ${path.relative(root, script)} under Bun: ${result.error.message}`];
  if (result.status === 0) return [];
  const lines = `${result.stderr ?? ""}${result.stdout ?? ""}`.split("\n").map((line) => line.trim()).filter(Boolean);
  return lines.length ? lines : [`${path.relative(root, script)} exited with ${result.status}`];
};
