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
  "Shell: `await tools.Bash({ cmd, workdir?, timeout_ms?, run_in_background? })` returns exit code and output (processes can't be spawned from JS itself). " +
  "Files: `node:fs` on absolute paths (read, write, edit with string replace); `tools.Read({ file_path })` shows images and PDFs. " +
  "Everything else Stella offers (views, browser, computer use, web search, drive, schedules, ask_user, steps, secure values) is `tools.<name>(args)`: " +
  "`tools.$describe(name)` gives its schema, `tools.$search({ query })` finds one; globals `browser`, `sky`, `connect`, `history` as their skills describe. " +
  "End with an expression to return it; console.log prints. A long cell returns a cell_id to call again with (wait_ms, terminate). Use Promise.all for independent calls.";
