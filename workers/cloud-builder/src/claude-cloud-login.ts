import {
  CLOUD_CLAUDE_ACCOUNTS_ROOT,
  CLOUD_CLAUDE_LOGINS_ROOT,
  isCloudClaudeAccountKey,
} from "@stella/contracts/cloud-native-state";
import { sandboxClient, type SandboxHandle } from "./sandbox-client.js";
import { worldSandboxId } from "./workspace.js";
import type { ClaudeLoginFiles } from "./claude-login-archive.js";

export { claudeCloudAccountKey } from "./claude-cloud-credentials.js";

const LOGIN_ID = /^[0-9a-f]{32}$/u;

// `claude auth login` in the owner's world container. The finished login is
// printed to the Worker (never logged) and removed from the container: the
// owner's store keeps it (claude-cloud-credentials.ts).
const SCRIPT = String.raw`set -u
umask 077
accounts=${CLOUD_CLAUDE_ACCOUNTS_ROOT}
logins=${CLOUD_CLAUDE_LOGINS_ROOT}
json() { jq -cn "$@"; }
fail() { json --arg error "$1" '{ok:false,error:$error}'; exit 0; }
cli_error() {
  # The CLI's own words: everything it printed except the sign-in link.
  { tr -d '\000\033\007' <"$1/out"; } 2>/dev/null \
    | grep -v 'https://' \
    | sed -e 's/^.*Paste code here if prompted > //' \
    | grep -v -e '^Opening browser' -e '^[[:space:]]*$' \
    | tail -n 3
}
forget_accounts() {
  parent=$(dirname "$accounts")
  rm -rf -- "$accounts" "$accounts.old" "$parent/.claude-accounts-restore" "$parent/.claude-accounts-merge"
  rm -f -- "$parent/.claude-accounts-etag" "$parent/.claude-accounts-backup.tgz" "$parent/.claude-accounts-restore.tgz" \
    "$parent/.claude-accounts-backup.headers" "$parent/.claude-accounts-restore.headers" "$parent/.claude-accounts-merge.tgz"
}
action=$1
case "$action" in
start)
  # Older versions restored every login here; the owner's store has them all.
  forget_accounts
  mkdir -p "$logins" && chmod 700 "$logins"
  id=$2
  email=$3
  find "$logins" -mindepth 1 -maxdepth 1 -mmin +20 -exec rm -rf -- {} + 2>/dev/null
  dir="$logins/$id"
  mkdir "$dir" "$dir/config" || fail "Couldn't start signing in. Try again."
  mkfifo "$dir/in" || fail "Couldn't start signing in. Try again."
  if [ -n "$email" ]; then set -- auth login --email "$email"; else set -- auth login; fi
  setsid bash -c '
    dir=$1; shift
    exec 3<>"$dir/in"
    env -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN -u CLAUDE_CODE_OAUTH_TOKEN -u ANTHROPIC_BASE_URL \
      CLAUDE_CONFIG_DIR="$dir/config" BROWSER=true NO_COLOR=1 \
      timeout 900 claude "$@" <&3 >"$dir/out" 2>&1
    echo $? >"$dir/exit.tmp" && mv "$dir/exit.tmp" "$dir/exit"
  ' claude-login "$dir" "$@" </dev/null >/dev/null 2>&1 &
  echo $! >"$dir/pid"
  i=0
  while [ $i -lt 300 ]; do
    url=$({ tr -d '\000' <"$dir/out"; } 2>/dev/null | grep -o 'https://[^[:space:][:cntrl:]]*' | head -n 1)
    if [ -n "$url" ]; then json --arg url "$url" '{ok:true,authorizeUrl:$url}'; exit 0; fi
    [ -e "$dir/exit" ] && break
    sleep 0.1
    i=$((i + 1))
  done
  error=$(cli_error "$dir")
  pkill -KILL -s "$(cat "$dir/pid")" 2>/dev/null
  rm -rf -- "$dir"
  fail "${"$"}{error:-Claude Code did not start signing in. Try again.}"
  ;;
finish)
  id=$2
  dir="$logins/$id"
  [ -p "$dir/in" ] || fail "This sign-in expired. Start again."
  [ -e "$dir/exit" ] || printf '%s\n' "$CODE" >"$dir/in"
  i=0
  while [ ! -e "$dir/exit" ] && [ $i -lt 600 ]; do sleep 0.1; i=$((i + 1)); done
  if [ ! -e "$dir/exit" ]; then
    pkill -KILL -s "$(cat "$dir/pid")" 2>/dev/null
    rm -rf -- "$dir"
    fail "Claude Code didn't finish signing in. Start again."
  fi
  if [ "$(cat "$dir/exit")" != 0 ]; then
    error=$(cli_error "$dir")
    rm -rf -- "$dir"
    fail "${"$"}{error:-Claude Code could not sign in. Start again.}"
  fi
  status=$(env -u ANTHROPIC_API_KEY -u CLAUDE_CODE_OAUTH_TOKEN CLAUDE_CONFIG_DIR="$dir/config" claude auth status --json 2>/dev/null)
  email=$(printf '%s' "$status" | jq -r '.email // empty' 2>/dev/null)
  plan=$(printf '%s' "$status" | jq -r '.subscriptionType // empty' 2>/dev/null)
  if [ -z "$email" ]; then rm -rf -- "$dir"; fail "Claude Code signed in but didn't say which account."; fi
  credentials="$dir/config/.credentials.json"
  config="$dir/config/.claude.json"
  if [ ! -f "$credentials" ] || [ -L "$credentials" ]; then rm -rf -- "$dir"; fail "Claude Code signed in but kept no login."; fi
  [ -f "$config" ] && [ ! -L "$config" ] || config=/dev/null
  key=$(printf '%s' "$email" | tr '[:upper:]' '[:lower:]' | sha256sum | cut -c1-64)
  out=$(json --arg email "$email" --arg plan "$plan" --arg key "$key" \
    --rawfile credentials "$credentials" --rawfile config "$config" \
    '{ok:true,email:$email,plan:$plan,key:$key,credentials:$credentials,config:$config}')
  rm -rf -- "$dir"
  [ -n "$out" ] || fail "Couldn't read Claude Code's new login."
  printf '%s\n' "$out"
  ;;
cancel)
  dir="$logins/$2"
  [ -e "$dir/pid" ] && pkill -KILL -s "$(cat "$dir/pid")" 2>/dev/null
  rm -rf -- "$dir"
  json '{ok:true}'
  ;;
salvage)
  # Logins an older version restored here, handed to the owner's store (which
  # keeps one only if it is newer) and removed: no container keeps a login.
  found='[]'
  if [ -d "$accounts" ] && [ ! -L "$accounts" ]; then
    found=$(for dir in "$accounts"/*; do
        file=$dir/.credentials.json
        [ -f "$file" ] && [ ! -L "$file" ] || continue
        json --arg key "$(basename "$dir")" --rawfile credentials "$file" '{key:$key,credentials:$credentials}' 2>/dev/null
      done | jq -cs . 2>/dev/null)
  fi
  forget_accounts
  json --argjson logins "${"$"}{found:-[]}" '{ok:true,logins:$logins}'
  ;;
*)
  fail "Unknown action."
  ;;
esac
`;

const shellQuote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

type ScriptResult = { ok: true; [key: string]: unknown } | { ok: false; error: string };

export const claudeLoginContainer = async (env: Cloudflare.Env, ownerId: string): Promise<SandboxHandle> =>
  sandboxClient(
    (env as unknown as { Sandbox: DurableObjectNamespace<import("./sandbox-container.js").Sandbox> })
      .Sandbox,
    await worldSandboxId(ownerId),
    { size: "small", workload: "world", owner: ownerId },
  );

const runScript = async (
  env: Cloudflare.Env,
  ownerId: string,
  args: string[],
  options: {
    code?: string;
    timeoutMs: number;
    container?: SandboxHandle;
  },
): Promise<ScriptResult> => {
  const sandbox = options.container ?? (await claudeLoginContainer(env, ownerId));
  const result = await sandbox.exec(
    ["bash", "-c", shellQuote(SCRIPT), "claude-login", ...args.map(shellQuote)].join(" "),
    {
      cwd: "/",
      timeout: options.timeoutMs,
      ...(options.code !== undefined ? { env: { CODE: options.code } } : {}),
    },
  );
  const line = result.stdout.trim().split("\n").pop() ?? "";
  try {
    const parsed = JSON.parse(line) as ScriptResult;
    if (parsed && typeof parsed === "object" && typeof parsed.ok === "boolean") return parsed;
  } catch {
  }
  console.error(
    JSON.stringify({
      level: "error",
      event: "claude_cloud_login_script_failed",
      action: args[0],
      exitCode: result.exitCode,
      stderr: result.stderr.slice(-500),
    }),
  );
  return { ok: false, error: "Your cloud couldn't run Claude Code's sign-in. Try again." };
};

export const newClaudeCloudLoginId = (): string =>
  crypto.randomUUID().replaceAll("-", "");

export const startClaudeCloudLogin = async (
  env: Cloudflare.Env,
  ownerId: string,
  loginId: string,
  email: string | undefined,
): Promise<{ ok: true; authorizeUrl: string } | { ok: false; error: string }> => {
  if (!LOGIN_ID.test(loginId)) return { ok: false, error: "Invalid sign-in." };
  const result = await runScript(env, ownerId, ["start", loginId, email ?? ""], {
    timeoutMs: 120_000,
  });
  if (!result.ok) return result;
  const url = typeof result.authorizeUrl === "string" ? result.authorizeUrl : "";
  if (!/^https:\/\/[^\s]+$/u.test(url)) {
    return { ok: false, error: "Claude Code didn't give a sign-in link. Try again." };
  }
  return { ok: true, authorizeUrl: url };
};

export const finishClaudeCloudLogin = async (
  env: Cloudflare.Env,
  ownerId: string,
  loginId: string,
  code: string,
): Promise<
  | { ok: true; email: string; plan?: string; key: string; files: ClaudeLoginFiles }
  | { ok: false; error: string }
> => {
  if (!LOGIN_ID.test(loginId)) return { ok: false, error: "This sign-in expired. Start again." };
  const result = await runScript(env, ownerId, ["finish", loginId], {
    code,
    timeoutMs: 120_000,
  });
  if (!result.ok) return result;
  const email = typeof result.email === "string" ? result.email.trim() : "";
  const key = typeof result.key === "string" ? result.key : "";
  if (!email || !isCloudClaudeAccountKey(key)) {
    return { ok: false, error: "Claude Code signed in but didn't say which account." };
  }
  const credentials = typeof result.credentials === "string" ? result.credentials : "";
  if (!credentials) return { ok: false, error: "Claude Code signed in but kept no login." };
  const config = typeof result.config === "string" && result.config ? result.config : undefined;
  const plan = typeof result.plan === "string" && result.plan ? result.plan : undefined;
  return {
    ok: true,
    email,
    key,
    files: { credentials, ...(config ? { config } : {}) },
    ...(plan ? { plan } : {}),
  };
};

export const cancelClaudeCloudLogin = async (
  env: Cloudflare.Env,
  ownerId: string,
  loginId: string,
): Promise<void> => {
  if (!LOGIN_ID.test(loginId)) return;
  await runScript(env, ownerId, ["cancel", loginId], { timeoutMs: 30_000 });
};

/** Logins an older version left in this container, removed from it. */
export const salvageClaudeLogins = async (
  env: Cloudflare.Env,
  ownerId: string,
  container: SandboxHandle,
): Promise<Array<{ key: string; credentials: string }>> => {
  const result = await runScript(env, ownerId, ["salvage"], { timeoutMs: 60_000, container });
  if (!result.ok || !Array.isArray(result.logins)) return [];
  return result.logins.flatMap((entry): Array<{ key: string; credentials: string }> => {
    if (!entry || typeof entry !== "object") return [];
    const row = entry as Record<string, unknown>;
    return isCloudClaudeAccountKey(row.key) && typeof row.credentials === "string" && row.credentials.length < 64 * 1024
      ? [{ key: row.key, credentials: row.credentials }]
      : [];
  });
};
