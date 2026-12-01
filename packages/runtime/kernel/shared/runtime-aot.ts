import { computeRuntimeSourceStamp } from "./runtime-bytecode.js";
import {
  aotBuildRunsHere,
  readAotBuildOf,
  readRuntimeAotBuild,
  runtimeAotDisabled,
  type RuntimeAotVerdict,
  type StellaAotBuild,
} from "@stella/node-shared/shared/stella-aot.js";

/**
 * Stella's AOT build as the runtime worker uses it. The build, its record and
 * the rules both processes share are in @stella/node-shared/shared/stella-aot.ts.
 */
export * from "@stella/node-shared/shared/stella-aot.js";

/**
 * Whether a worker spawned now may run an AOT build: `prefer` first (the
 * executable the host runs, so both processes share its pages), else the
 * newest. `sourceStamp` saves a second walk of the tree when the caller has it.
 */
export const checkRuntimeAot = (
  stellaRoot: string,
  sourceStamp?: string,
  prefer?: string | null,
): RuntimeAotVerdict => {
  if (runtimeAotDisabled()) return { usable: false, reason: "disabled", stamp: null };
  const current = readRuntimeAotBuild(stellaRoot);
  const preferred = prefer ? readAotBuildOf(stellaRoot, prefer) : null;
  const builds = [preferred, current].filter((build): build is StellaAotBuild => !!build);
  if (builds.length === 0) return { usable: false, reason: "missing", stamp: null };
  const stamp = sourceStamp ?? computeRuntimeSourceStamp(stellaRoot);
  let reason = "missing";
  for (const build of builds) {
    const here = aotBuildRunsHere(stellaRoot, build, "worker");
    if (!here.ok) {
      reason = here.reason;
      continue;
    }
    if (build.runtimeStamp !== stamp) {
      reason = "source-changed";
      continue;
    }
    return { usable: true, exePath: here.exePath, stamp: build.runtimeStamp, id: build.id };
  }
  return { usable: false, reason, stamp: current?.runtimeStamp ?? null };
};

