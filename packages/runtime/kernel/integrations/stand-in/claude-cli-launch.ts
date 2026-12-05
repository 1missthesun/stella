import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { bunExecutable } from "../../shared/bun-executable.js";
import { resolveRuntimeSourceAsset } from "../../shared/runtime-paths.js";
import type { CliCheck, CliInstall, CliLaunch } from "../cli-keeper.js";

// In a stand-in draft copy (contracts/stand-in.ts) Claude Code is the stand-in CLI beside this file: Stella launches,
// talks to and reads it exactly as it would the real `claude`, and it answers from the copy's script.

/** The version it reports: the real CLI it mirrors (its stream-json protocol and options), so Stella takes the same paths. */
export const STAND_IN_CLAUDE_CLI_VERSION = "2.1.337";

const script = (): string => resolveRuntimeSourceAsset("kernel", "integrations", "stand-in", "claude-cli.ts");

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/** A launcher Stella can run as a program (`claude …`): a shell script handing its arguments to the stand-in on Stella's Bun. */
const launcher = (env: NodeJS.ProcessEnv): string => {
  if (process.platform === "win32") {
    throw new Error("The stand-in Claude Code runs in macOS and Linux draft copies.");
  }
  const data = env.STELLA_DATA_DIR?.trim() || process.env.STELLA_DATA_DIR?.trim() || path.join(os.homedir(), ".stella");
  const dir = path.join(path.resolve(data), "cache", "claude-cli", "stand-in");
  const file = path.join(dir, "claude");
  const text = `#!/bin/sh\nexec ${quote(bunExecutable())} ${quote(script())} "$@"\n`;
  let current = "";
  try {
    current = fs.readFileSync(file, "utf8");
  } catch {}
  if (current !== text) {
    fs.mkdirSync(dir, { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, text, { mode: 0o755 });
    fs.renameSync(temp, file);
  }
  return file;
};

const identity = (file: string): string => {
  const source = script();
  try {
    const stat = fs.statSync(source);
    return `stand-in:${file}:${source}:${stat.mtimeMs}:${stat.size}:${STAND_IN_CLAUDE_CLI_VERSION}`;
  } catch {
    return `stand-in:${file}:${STAND_IN_CLAUDE_CLI_VERSION}`;
  }
};

export const standInClaudeCliLaunch = async (env: NodeJS.ProcessEnv): Promise<CliLaunch> => {
  const executable = launcher(env);
  return { executable, version: STAND_IN_CLAUDE_CLI_VERSION, identity: identity(executable) };
};

export const standInClaudeCliInspect = async <Method extends string>(
  env: NodeJS.ProcessEnv,
  method: Method,
): Promise<{ install: CliInstall<Method>; check: CliCheck }> => {
  const executable = launcher(env);
  return { install: { launcher: executable, method, executable }, check: { ok: true, version: STAND_IN_CLAUDE_CLI_VERSION } };
};