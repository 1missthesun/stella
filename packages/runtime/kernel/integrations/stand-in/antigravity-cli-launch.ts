import { statSync } from "node:fs";
import { isStandInActive } from "@stella/contracts/stand-in";
import { bunExecutable } from "../../shared/bun-executable.js";
import { resolveRuntimeSourceAsset } from "../../shared/runtime-paths.js";
import type { CliLaunch } from "../cli-keeper.js";

/**
 * Where Stella finds Google's Antigravity CLI when a draft copy's AI is the stand-in (packages/contracts/stand-in.ts):
 * the stand-in `agy` (./antigravity-cli.ts), run with Stella's Bun. Everything else about the CLI — its profile, MCP
 * bridge, ACP client, status and sign-in checks — runs as it does with the real one. Never anywhere but a draft copy.
 */

/** The version the stand-in reports (its ACP shapes are this agy's). */
export const STAND_IN_AGY_VERSION = "1.5.24";

export const isAntigravityStandIn = (): boolean => isStandInActive(process.env);

export const standInAntigravityScript = (): string => resolveRuntimeSourceAsset("kernel", "integrations", "stand-in", "antigravity-cli.ts");

/** The stand-in as a launch; its identity follows the script, so an edit to it starts fresh processes. */
export const standInAntigravityLaunch = (): CliLaunch => {
  const script = standInAntigravityScript();
  let stamp = "missing";
  try {
    const stat = statSync(script);
    stamp = `${stat.mtimeMs}:${stat.size}`;
  } catch {}
  return { executable: script, version: STAND_IN_AGY_VERSION, identity: `stand-in:${script}:${stamp}:${STAND_IN_AGY_VERSION}` };
};

/** How to start `executable` with `args`: the stand-in's script goes to Bun; a real agy runs as itself. */
export const antigravityCommand = (executable: string, args: readonly string[]): { command: string; args: string[] } =>
  isAntigravityStandIn() && executable === standInAntigravityScript()
    ? { command: bunExecutable(), args: [executable, ...args] }
    : { command: executable, args: [...args] };