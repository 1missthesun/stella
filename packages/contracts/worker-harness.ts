/**
 * Experimental slim background-worker harness (`STELLA_WORKER_HARNESS=slim`): a task offers the model only
 * `code` and `send_message`; every other tool is reached inside `code` as `tools.<name>(...)`, CLI engines run
 * with no built-ins, the prompt is the short worker contract, and Stella-hosted tool results end with a meter line.
 * The orchestrator is untouched.
 */
export const SLIM_WORKER_MODEL_TOOLS: readonly string[] = ["code", "send_message"];

const harnessHost = globalThis as { __stellaCodeModeHost?: boolean };

/**
 * Called by the one host that carries code mode end to end (the desktop runtime: code jobs, their wakes and the restart
 * ledger). Anywhere else, such as the cloud executor, workers keep the full harness whatever the environment says.
 */
export const enableSlimWorkerHarnessHost = (): void => {
  harnessHost.__stellaCodeModeHost = true;
};

export const slimWorkerHarness = (): boolean =>
  harnessHost.__stellaCodeModeHost === true &&
  typeof process !== "undefined" &&
  process.env?.STELLA_WORKER_HARNESS?.trim() === "slim";

export const SLIM_WORKER_CODE_DESCRIPTION =
  "Your one workspace tool: JavaScript (top-level await) in a persistent runtime on the computer you run on; `var` bindings persist between calls. " +
  "Shell: `const r = await sh`git -C ${dir} status`` (interpolations are shell-quoted) or `await sh(cmd, { cwd, timeout, background, check })` returns `{ stdout, stderr, exitCode, ok }` (string form is stdout; `check: true` throws on a non-zero exit; a command still running after `timeout` ms, default 2 minutes, keeps running in the background and returns `running: true`). Put whole steps in one cell: several commands, checks and file edits, and look at several images at once (`Promise.all` of `tools.Read`). Run independent work concurrently with `Promise.allSettled`; await everything whose result matters. " +
  "`process.env`, `process.cwd()`; files with `node:fs` on absolute paths; `tools.Read({ file_path })` shows you images and PDFs. " +
  "Agents: `tools.spawn_agent({ description, prompt, model? })`, `tools.agent_status({ thread_id? })`, `tools.stop_agent({ thread_id })`, `tools.switch_to({ prompt, destination?, model? })`, `tools.send_message({ thread_id, message, done? })`. " +
  "Everything else Stella offers (views, browser, computer use, web search, drive, schedules, ask_user, steps, secure values) is `tools.<name>(args)`: " +
  "`tools.$describe(name)` gives its schema, `tools.$search({ query })` finds one; globals `browser`, `sky`, `connect`, `history` as their skills describe. " +
  "Print only what you need to read (console.log); end with an expression to return it. " +
  "Multi-line text (a file, a script, a patch) goes in an input block, read as `inputs.<name>`, with nothing to escape: a line `// @input: script <<'END'`, the text, then a line `END` (pick a tag the text doesn't contain), then `fs.writeFileSync(path, inputs.script)`. " +
  "A failed cell names its kind and line (ParseError, ExecutionFailure, ToolFailure, InvalidToolInput, UnknownTool); tool calls that finished before the failure keep their results in `lastCalls`, so reuse them instead of calling again. " +
  "Long work: a cell still running after 2.5 minutes, like a command after its timeout, carries on in the background, and you are notified automatically with its output when it finishes. Do not poll for it, even if you need its result to continue: repeatedly sleeping and reading or searching its output is polling, not useful work. One look at its output is fine if it lets you do useful work now. Keep working on anything that does not depend on it (a new code call runs at once, in a fresh session if a cell is still running); if you have nothing else to do, end your response and you will be resumed when it finishes.";

/** Harness tools a slim worker reaches from inside `code` as `tools.<name>`, run as nested calls of that code call. */
export const SLIM_CODE_HARNESS_TOOLS: readonly string[] = ["spawn_agent", "agent_status", "stop_agent", "switch_to", "send_message"];

export type SlimHarnessBridge = (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError: boolean }>;

/** Code mode applies to a background worker's calls only; the orchestrator keeps the full code tool whatever the env. */
export const slimWorkerCodeMode = (agentType: string | undefined): boolean =>
  agentType === "general" && slimWorkerHarness();

/** One `code` call of one worker: the call's id is the tool context's `requestId` inside the runtime. */
export type SlimHarnessBridgeKey = Readonly<{ threadId: string; callId: string }>;

const bridgeRegistry = (): Map<string, SlimHarnessBridge> => {
  const holder = globalThis as { __stellaSlimHarnessCallBridges?: Map<string, SlimHarnessBridge> };
  holder.__stellaSlimHarnessCallBridges ??= new Map();
  return holder.__stellaSlimHarnessCallBridges;
};

const bridgeKey = (key: SlimHarnessBridgeKey): string => JSON.stringify([key.threadId, key.callId]);

/**
 * While a worker's `code` call runs, the cells it started reach its harness tools through this bridge, and only
 * those cells: a cell that outlives its call never borrows another call's bridge.
 */
export const registerSlimHarnessBridge = (key: SlimHarnessBridgeKey, bridge: SlimHarnessBridge): (() => void) => {
  const registry = bridgeRegistry();
  const id = bridgeKey(key);
  registry.set(id, bridge);
  return () => {
    if (registry.get(id) === bridge) registry.delete(id);
  };
};

export const slimHarnessBridge = (key: Partial<SlimHarnessBridgeKey>): SlimHarnessBridge | undefined =>
  key.threadId && key.callId ? bridgeRegistry().get(bridgeKey({ threadId: key.threadId, callId: key.callId })) : undefined;

const CODE_ENV_KEYS = /^(HOME|USER|LOGNAME|PATH|SHELL|LANG|LANGUAGE|TERM|TMPDIR|TZ|PWD|EDITOR|DISPLAY|WAYLAND_DISPLAY|LC_[A-Z]+|XDG_[A-Z_]+)$/;

/** What `process.env` shows inside code mode: the non-secret basics of the host's environment. */
export const slimCodeEnv = (): Record<string, string> =>
  Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => CODE_ENV_KEYS.test(entry[0]) && typeof entry[1] === "string"),
  );
