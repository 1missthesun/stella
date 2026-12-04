/**
 * Experimental slim background-worker harness (`STELLA_WORKER_HARNESS=slim`): a task offers the model only
 * `code` and `send_message`; every other tool is reached inside `code` as `tools.<name>(...)`, CLI engines run
 * with no built-ins, the prompt is the short worker contract, and Stella-hosted tool results end with a meter line.
 * The orchestrator is untouched.
 */
export const SLIM_WORKER_MODEL_TOOLS: readonly string[] = ["code", "send_message"];

export const slimWorkerHarness = (): boolean =>
  typeof process !== "undefined" && process.env?.STELLA_WORKER_HARNESS?.trim() === "slim";

export const SLIM_WORKER_CODE_DESCRIPTION =
  "Your one workspace tool: JavaScript (top-level await) in a persistent runtime on the computer you run on; `var` bindings persist between calls. " +
  "Shell: `const r = await sh`git -C ${dir} status`` (interpolations are shell-quoted) or `await sh(cmd, { cwd, timeout, background, check })` returns `{ stdout, stderr, exitCode, ok }` (string form is stdout; `check: true` throws on a non-zero exit; a command still running after `timeout` ms, default 2 minutes, keeps running in the background and returns `running: true`; you are told with its output when it ends, so never poll, sleep or rerun it: do other work or end your turn). Put whole steps in one cell: several commands, checks and file edits, and look at several images at once (`Promise.all` of `tools.Read`). Run independent work concurrently with `Promise.allSettled`; await everything whose result matters. " +
  "`process.env`, `process.cwd()`; files with `node:fs` on absolute paths; `tools.Read({ file_path })` shows you images and PDFs. " +
  "Agents: `tools.spawn_agent({ description, prompt, model? })`, `tools.agent_status({ thread_id? })`, `tools.stop_agent({ thread_id })`, `tools.switch_to({ prompt, destination?, model? })`, `tools.send_message({ thread_id, message, done? })`. " +
  "Everything else Stella offers (views, browser, computer use, web search, drive, schedules, ask_user, steps, secure values) is `tools.<name>(args)`: " +
  "`tools.$describe(name)` gives its schema, `tools.$search({ query })` finds one; globals `browser`, `sky`, `connect`, `history` as their skills describe. " +
  "Print only what you need to read (console.log); end with an expression to return it. A long cell returns a cell_id to call again with (wait_ms, terminate). Use Promise.all for independent calls.";

/** Harness tools a slim worker reaches from inside `code` as `tools.<name>`, run as nested calls of that code call. */
export const SLIM_CODE_HARNESS_TOOLS: readonly string[] = ["spawn_agent", "agent_status", "stop_agent", "switch_to", "send_message"];

export type SlimHarnessBridge = (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError: boolean }>;

const bridgeRegistry = (): Map<string, SlimHarnessBridge[]> => {
  const holder = globalThis as { __stellaSlimHarnessBridges?: Map<string, SlimHarnessBridge[]> };
  holder.__stellaSlimHarnessBridges ??= new Map();
  return holder.__stellaSlimHarnessBridges;
};

/** While a worker's `code` call runs, its harness tools are reachable from the cell through this bridge. */
export const registerSlimHarnessBridge = (threadId: string, bridge: SlimHarnessBridge): (() => void) => {
  const registry = bridgeRegistry();
  registry.set(threadId, [...(registry.get(threadId) ?? []), bridge]);
  return () => {
    const left = (registry.get(threadId) ?? []).filter((entry) => entry !== bridge);
    if (left.length > 0) registry.set(threadId, left);
    else registry.delete(threadId);
  };
};

export const slimHarnessBridge = (threadId: string | undefined): SlimHarnessBridge | undefined =>
  threadId ? bridgeRegistry().get(threadId)?.at(-1) : undefined;

const CODE_ENV_KEYS = /^(HOME|USER|LOGNAME|PATH|SHELL|LANG|LANGUAGE|TERM|TMPDIR|TZ|PWD|EDITOR|DISPLAY|WAYLAND_DISPLAY|LC_[A-Z]+|XDG_[A-Z_]+)$/;

/** What `process.env` shows inside code mode: the non-secret basics of the host's environment. */
export const slimCodeEnv = (): Record<string, string> =>
  Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => CODE_ENV_KEYS.test(entry[0]) && typeof entry[1] === "string"),
  );
