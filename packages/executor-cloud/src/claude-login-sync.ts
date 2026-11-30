import { spawn } from "node:child_process";
import { chmod, chown, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import * as Effect from "effect/Effect";
import { CLOUD_CLAUDE_ACCOUNTS_ROOT } from "@stella/contracts/cloud-native-state";
import { resolveExternalCliPath } from "@stella/node-shared/integrations/external-cli-resolution.js";
import { prepareCloudClaudeCli } from "./claude-cli.js";
import {
  CLOUD_CLAUDE_LOGIN_BROKER_PATH,
  CLOUD_CLAUDE_LOGIN_RENEW_BEFORE_MS,
  claudeCredentialsOf,
  claudeUseCopy,
  parseCloudClaudeLoginAnswer,
  type CloudClaudeLoginAnswer,
  type CloudClaudeLoginRequest,
} from "./claude-login-protocol.js";
import { CLOUD_HOST_STATE, CLOUD_TOOL_PROCESS_IDENTITY } from "./cloud-process-isolation.js";
import { markTurnStep } from "./turn-timing.js";

export type CloudClaudeLoginPost = (route: string, body: unknown) => Promise<Response>;

export type CloudClaudeLoginSync = { close(): Promise<void> };

const RENEW_ROOT = path.join(CLOUD_HOST_STATE, "claude-renew");
const CHECK_EVERY_MS = 15_000;
const WAIT_FOR_RENEWAL_MS = 100_000;
const RETRY_AFTER_FAILURE_MS = 30_000;
const RENEW_RUN_TIMEOUT_MS = 75_000;
const COMMIT_ATTEMPTS = 6;
/**
 * How long a turn keeps asking for its login while the owner's store can't
 * answer yet (a deploy still reaching it, a restart, a first import of an
 * older backup) before it gives up and says so.
 */
const WAIT_FOR_STORE_MS = 120_000;
const STORE_RETRY_FIRST_MS = 1_000;
const STORE_RETRY_MAX_MS = 5_000;

const sleep = (ms: number): Promise<void> => Effect.runPromise(Effect.sleep(ms));

const note = (event: string, fields: Record<string, unknown> = {}): void => {
  console.error(JSON.stringify({ event: `cloud_claude_login_${event}`, ...fields }));
};

/**
 * `final` marks a refusal asking again can't change: the store's own answer
 * (it read the login and refused) or a request the broker or store turned
 * away for good. Only a store that couldn't be reached or couldn't answer yet
 * is worth asking again.
 */
type Asked = CloudClaudeLoginAnswer & { final?: true };

const ask = async (
  post: CloudClaudeLoginPost,
  turnId: string,
  request: CloudClaudeLoginRequest,
): Promise<Asked> => {
  try {
    const response = await post(CLOUD_CLAUDE_LOGIN_BROKER_PATH, { ...request, turnId });
    const answer = parseCloudClaudeLoginAnswer(await response.json().catch(() => null));
    const final =
      response.ok ||
      (response.status >= 400 && response.status < 500 && ![404, 408, 429].includes(response.status));
    if (answer) return !answer.ok && final ? { ...answer, final: true } : answer;
    return {
      ok: false,
      reason: "unavailable",
      message: `The Claude sign-in answer was unreadable (${response.status}).`,
      ...(final ? { final: true as const } : {}),
    };
  } catch (error) {
    return {
      ok: false,
      reason: "unavailable",
      message: error instanceof Error ? error.message : String(error),
    };
  }
};

/** The store couldn't answer this time but may on the next ask. */
const passing = (answer: Asked): boolean =>
  !answer.ok && answer.reason === "unavailable" && answer.final !== true;

const storeBackoff = (attempt: number): number =>
  Math.min(STORE_RETRY_FIRST_MS * 2 ** attempt, STORE_RETRY_MAX_MS);

const realDirectory = async (directory: string): Promise<void> => {
  const found = await lstat(directory).catch(() => null);
  if (found && !found.isDirectory()) await rm(directory, { force: true });
  await mkdir(directory, { recursive: true, mode: 0o700 });
};

/**
 * Puts `file` in the account folder as Claude Code's credentials file. The
 * folder stays the same folder (a kept Claude process sees it through a bind
 * mount) and the file is swapped whole, so Claude Code, which reads the file
 * again when it changes on disk, never sees half of one.
 */
const writeCredentialsFile = async (directory: string, file: string): Promise<boolean> => {
  await mkdir(CLOUD_CLAUDE_ACCOUNTS_ROOT, { recursive: true, mode: 0o700 });
  await realDirectory(directory);
  const target = path.join(directory, ".credentials.json");
  if ((await readFile(target, "utf8").catch(() => null)) === file) return false;
  const temp = path.join(directory, `.credentials.json.stella-${process.pid}`);
  await rm(temp, { force: true });
  await writeFile(temp, file, { mode: 0o600, flag: "wx" });
  await chown(temp, CLOUD_TOOL_PROCESS_IDENTITY.uid, CLOUD_TOOL_PROCESS_IDENTITY.gid);
  await rename(temp, target);
  return true;
};

/**
 * Copies of logins this container got before the owner's store kept them
 * (the old restore put every account's whole file here) lose their refresh
 * token, so no Claude Code in this container can renew a login on its own.
 */
const dropRefreshTokens = async (): Promise<void> => {
  const entries = await readdir(CLOUD_CLAUDE_ACCOUNTS_ROOT, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const directory = path.join(CLOUD_CLAUDE_ACCOUNTS_ROOT, entry.name);
    const text = await readFile(path.join(directory, ".credentials.json"), "utf8").catch(() => null);
    const parsed = text ? claudeCredentialsOf(text) : null;
    if (!text || !parsed || !("refreshToken" in parsed.oauth)) continue;
    const use = claudeUseCopy(text);
    if (use) await writeCredentialsFile(directory, use);
    markTurnStep("claudeLoginRefreshTokenDropped");
  }
};

const runToEnd = (command: string, args: string[], env: NodeJS.ProcessEnv, cwd: string) =>
  new Promise<number | null>((resolve) => {
    const child = spawn(command, args, { cwd, env, stdio: "ignore" });
    const deadline = Effect.runFork(
      Effect.sleep(RENEW_RUN_TIMEOUT_MS).pipe(
        Effect.andThen(
          Effect.sync(() => {
            if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
          }),
        ),
      ),
    );
    child.on("error", () => {
      deadline.interruptUnsafe();
      resolve(null);
    });
    child.on("close", (code) => {
      deadline.interruptUnsafe();
      resolve(code);
    });
  });

/**
 * The unmodified Claude Code renews the login: it gets the full file in a
 * private folder no turn can see and answers one tiny request, before which it
 * renews the access token (it does that itself once five minutes or less are
 * left). Stella only reads back the file Claude Code wrote.
 */
const renewWithClaudeCode = async (credentials: string): Promise<string | null> => {
  await prepareCloudClaudeCli();
  await mkdir(RENEW_ROOT, { recursive: true, mode: 0o700 });
  await chmod(RENEW_ROOT, 0o700);
  const directory = await mkdtemp(path.join(RENEW_ROOT, "r-"));
  try {
    await writeFile(path.join(directory, ".credentials.json"), credentials, { mode: 0o600, flag: "wx" });
    const exitCode = await runToEnd(
      resolveExternalCliPath("claude"),
      [
        "-p",
        "--model",
        "haiku",
        "--tools",
        "",
        "--strict-mcp-config",
        "--setting-sources",
        "",
        "--disable-slash-commands",
        "--no-session-persistence",
        "--system-prompt",
        "Reply with OK.",
        "OK",
      ],
      {
        PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
        HOME: directory,
        CLAUDE_CONFIG_DIR: path.join(directory, "config"),
        CLAUDE_SECURESTORAGE_CONFIG_DIR: directory,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        ENABLE_CLAUDEAI_MCP_SERVERS: "false",
        DISABLE_AUTOUPDATER: "1",
        NO_COLOR: "1",
        TMPDIR: directory,
      },
      directory,
    );
    note("renew_run", { exitCode });
    return await readFile(path.join(directory, ".credentials.json"), "utf8").catch(() => null);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
};

const changedByClaudeCode = (before: string, after: string | null): boolean => {
  const was = claudeCredentialsOf(before)?.oauth;
  const now = after ? claudeCredentialsOf(after)?.oauth : undefined;
  if (!was || !now) return false;
  return (
    was.accessToken !== now.accessToken ||
    was.refreshToken !== now.refreshToken ||
    was.loginEnded !== now.loginEnded
  );
};

const unavailableText =
  "Stella couldn't renew your cloud Claude sign-in just now, so this turn didn't start. Try again in a minute.";

/**
 * Keeps this container's copy of one Claude login current for a turn. The
 * copy has no refresh token; when its access token is about to end, the
 * container either picks up the file another container's Claude Code already
 * renewed, or takes the account's lease and has Claude Code renew it here,
 * handing the result back to the owner's store before the lease ends.
 */
export const openCloudClaudeLoginSync = async (options: {
  key: string;
  turnId: string;
  post: CloudClaudeLoginPost;
}): Promise<CloudClaudeLoginSync> => {
  const { key, turnId } = options;
  const post = (request: CloudClaudeLoginRequest) => ask(options.post, turnId, request);
  const directory = path.join(CLOUD_CLAUDE_ACCOUNTS_ROOT, key);
  await dropRefreshTokens();
  const startedAt = Date.now();
  let first = await post({ action: "use", key });
  for (let attempt = 0; passing(first) && Date.now() - startedAt < WAIT_FOR_STORE_MS; attempt += 1) {
    if (attempt === 0) {
      markTurnStep("claudeLoginUseRetry");
      note("use_retry", { message: first.ok ? "" : first.message.slice(0, 300) });
    }
    await sleep(storeBackoff(attempt));
    first = await post({ action: "use", key });
  }
  if (first.ok && Date.now() - startedAt >= STORE_RETRY_FIRST_MS) {
    markTurnStep("claudeLoginUseRecovered");
    note("use_recovered", { waitedMs: Date.now() - startedAt });
  }
  if (!first.ok) {
    if (first.reason === "missing" || first.reason === "ended") {
      // Claude Code then finds no usable login and the turn says the sign-in ended.
      await rm(path.join(directory, ".credentials.json"), { force: true });
      markTurnStep("claudeLoginEnded");
      return { close: async () => undefined };
    }
    note("use_failed", { reason: first.reason, message: first.message.slice(0, 300) });
    markTurnStep("claudeLoginUnavailable");
    throw new Error(unavailableText);
  }
  if (!("file" in first)) throw new Error(unavailableText);
  let version = first.version;
  let expiresAt = first.expiresAt;
  if (await writeCredentialsFile(directory, first.file)) markTurnStep("claudeLoginCopied");
  let closed = false;
  let retryAt = 0;
  let inflight: Promise<void> | undefined;

  const due = () =>
    expiresAt !== null && expiresAt - Date.now() <= CLOUD_CLAUDE_LOGIN_RENEW_BEFORE_MS && Date.now() >= retryAt;

  const take = async (answer: { version: number; file: string; expiresAt: number | null }) => {
    if (answer.version < version) return;
    version = answer.version;
    expiresAt = answer.expiresAt;
    if (await writeCredentialsFile(directory, answer.file)) markTurnStep("claudeLoginCopied");
  };

  const renewHolding = async (grant: { lease: string; credentials: string }): Promise<void> => {
    markTurnStep("claudeLoginRenewing");
    const after = await renewWithClaudeCode(grant.credentials).catch((error: unknown) => {
      note("renew_run_failed", { message: error instanceof Error ? error.message : String(error) });
      return null;
    });
    if (after !== null && changedByClaudeCode(grant.credentials, after)) {
      for (let attempt = 1; attempt <= COMMIT_ATTEMPTS; attempt += 1) {
        const committed = await post({ action: "commit", key, lease: grant.lease, credentials: after });
        if (committed.ok && "file" in committed) {
          await take(committed);
          markTurnStep("claudeLoginRenewed");
          return;
        }
        if (!committed.ok && !passing(committed)) {
          note("commit_refused", { reason: committed.reason });
          markTurnStep("claudeLoginCommitRefused");
          break;
        }
        await sleep(2_000 * attempt);
      }
    } else {
      markTurnStep("claudeLoginRenewUnchanged");
    }
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (!passing(await post({ action: "release", key, lease: grant.lease }))) break;
      await sleep(storeBackoff(attempt));
    }
    retryAt = Date.now() + RETRY_AFTER_FAILURE_MS;
  };

  const renew = async (): Promise<void> => {
    const until = Date.now() + WAIT_FOR_RENEWAL_MS;
    let waited = false;
    let storeAttempt = 0;
    for (;;) {
      const answer = await post({ action: "lease", key, seen: version });
      if (answer.ok && "file" in answer) {
        await take(answer);
        if (waited) markTurnStep("claudeLoginRenewedElsewhere");
        return;
      }
      if (answer.ok && "lease" in answer) {
        await renewHolding(answer);
        return;
      }
      if (!answer.ok && answer.reason === "busy" && !closed && Date.now() < until) {
        if (!waited) markTurnStep("claudeLoginRenewWait");
        waited = true;
        await sleep(Math.min(answer.retryMs ?? 2_000, 5_000));
        continue;
      }
      if (passing(answer) && !closed && Date.now() < until) {
        if (storeAttempt === 0) markTurnStep("claudeLoginLeaseRetry");
        await sleep(storeBackoff(storeAttempt));
        storeAttempt += 1;
        continue;
      }
      if (!answer.ok) {
        note("lease_failed", { reason: answer.reason, message: answer.message.slice(0, 300) });
        markTurnStep("claudeLoginUnavailable");
      }
      retryAt = Date.now() + RETRY_AFTER_FAILURE_MS;
      return;
    }
  };

  if (due()) {
    await renew();
    if (expiresAt !== null && expiresAt <= Date.now()) throw new Error(unavailableText);
  }
  const watch = Effect.runFork(
    Effect.forever(
      Effect.sleep(CHECK_EVERY_MS).pipe(
        Effect.andThen(
          Effect.sync(() => {
            if (closed || inflight || !due()) return;
            inflight = renew()
              .catch((error: unknown) => {
                note("renew_failed", { message: error instanceof Error ? error.message : String(error) });
              })
              .finally(() => {
                inflight = undefined;
              });
          }),
        ),
      ),
    ),
  );
  return {
    close: async () => {
      closed = true;
      watch.interruptUnsafe();
      await inflight;
    },
  };
};
