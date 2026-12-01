import { readFileSync } from "node:fs";
import path from "node:path";

const HOLD = "packages/executor-cloud/src/native-agent-turn.ts";
const LIVENESS = "workers/cloud-builder/src/build-session/shared/keys.ts";
const SEAL_HEADROOM_MS = 4 * 60_000;

const evaluate = (expression) => {
  if (!/^[\d_\s*]+$/u.test(expression)) return undefined;
  return expression
    .replaceAll("_", "")
    .split("*")
    .reduce((product, factor) => product * Number(factor.trim()), 1);
};

export async function check(root) {
  const problems = [];
  const holdSource = readFileSync(path.join(root, HOLD), "utf8");
  const hold = evaluate(
    holdSource.match(/const CLOUD_CLAUDE_BACKGROUND_HOLD_LIMIT_MS = ([^;]+);/u)?.[1] ?? "",
  );
  if (hold === undefined) return [`${HOLD}: CLOUD_CLAUDE_BACKGROUND_HOLD_LIMIT_MS is no longer a plain number`];
  const source = readFileSync(path.join(root, LIVENESS), "utf8");
  const window = evaluate(
    source.match(/export const AGENT_LIVENESS_WINDOW_MS = ([^;]+);/u)?.[1] ?? "",
  );
  if (window === undefined) {
    problems.push(`${LIVENESS}: AGENT_LIVENESS_WINDOW_MS is no longer a plain number`);
  } else if (hold + SEAL_HEADROOM_MS > window) {
    problems.push(
      `${HOLD}: a silent background hold of ${hold} ms leaves under ${SEAL_HEADROOM_MS} ms of ${LIVENESS}'s ${window} ms liveness window for sealing and checkpointing`,
    );
  }
  return problems;
}
