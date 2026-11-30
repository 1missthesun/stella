import { readFileSync } from "node:fs";
import path from "node:path";

const SWIFT = "launcher/macos/Sources/StellaLauncher/Updater.swift";
const TS = "packages/desktop-rune/main/launcher-handover.ts";

const namesIn = (source, start) => {
  const at = source.indexOf(start);
  if (at < 0) return null;
  const end = source.indexOf("]", at + start.length);
  return new Set(source.slice(at + start.length, end).match(/"STELLA_[A-Z0-9_]+"/g)?.map((name) => name.slice(1, -1)) ?? []);
};

export async function check(root) {
  const swift = namesIn(readFileSync(path.join(root, SWIFT), "utf8"), "static let handoverEnvironment: Set<String> = [");
  const ts = namesIn(readFileSync(path.join(root, TS), "utf8"), "const MAC_HANDOVER_ENVIRONMENT = new Set([");
  if (!swift) return [`${SWIFT}: the launcher handover no longer names its environment in \`handoverEnvironment\``];
  if (!ts) return [`${TS}: Stella's macOS handover no longer names its environment in MAC_HANDOVER_ENVIRONMENT`];
  const problems = [];
  for (const name of swift) {
    if (!ts.has(name)) problems.push(`${name} is in ${SWIFT}'s handoverEnvironment but not in ${TS}'s MAC_HANDOVER_ENVIRONMENT`);
  }
  for (const name of ts) {
    if (!swift.has(name)) problems.push(`${name} is in ${TS}'s MAC_HANDOVER_ENVIRONMENT but not in ${SWIFT}'s handoverEnvironment`);
  }
  if (/environment\.filter \{ \$0\.key\.hasPrefix\("STELLA_"\) \}/.test(readFileSync(path.join(root, SWIFT), "utf8"))) {
    problems.push(`${SWIFT}: the handover passes every STELLA_* variable again instead of handoverEnvironment`);
  }
  return problems;
}
