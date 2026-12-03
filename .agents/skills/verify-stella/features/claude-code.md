# Claude Code engine

Stella can run its chat and tasks on the user's own Claude Code (their claude.ai login) instead of Stella's managed models. Engines mix per agent on every host: a Claude Code orchestrator can start tasks on any model and the other way round. Claude Code is the unmodified CLI on each computer (and in cloud containers for cloud Claude tasks); full sessions sync to the cloud per step ("Full Claude Code sessions, including tool outputs, sync to Stella's cloud").

## Entry points

- **AI** button in the top bar › Assistant › **Claude Code** group: picking a model there switches the engine to `claude_code_local` ([account and models](./account-models-billing.md)). The selected Claude Code row carries Reasoning effort and a **Use Claude Code instead** switch (stores `useNativeClaudeCodeRuntime` in `preferences.json`; nothing in the runtime reads it on master, so don't expect behavior from it).
- Onboarding's first card (**Claude Code** row, "Use your Claude Pro or Max plan"), see [onboarding](./onboarding.md).
- Settings › **AI plans** › Claude (`global/claude/ClaudeAccountsSection.tsx`): sign in on this computer or in the cloud, **Add account**, which account each computer and the cloud uses (**Use this account**), sign out; the same card is Plan & usage › AI plans.
- Install: one click everywhere (onboarding, AI plans, the composer notice, the connect-plan card) runs Anthropic's installer into the home folder with progress (`runtime/kernel/integrations/claude-cli-install.ts`; UI `features/claude/use-claude-cli-install.ts`, `global/claude/ClaudeCliInstallStatus.tsx`). A send on Claude Code without the CLI shows a plain bubble and an install notice ("Install Claude Code on this computer to use Claude here").

## Behavior worth knowing

- **Plain tool names.** Stella's tools reach Claude Code over the CLI's stdin/stdout control channel as an SDK MCP server named `stella` with no `mcp__` prefix (`CLAUDE_AGENT_SDK_MCP_NO_PREFIX=1`; `packages/contracts/claude-code-tool-names.ts`). A Stella tool must never share a name with a switched-on built-in (the CLI keeps its own and drops Stella's). Old sessions resume through `toolAliases` mapping `mcp__stella__<name>` to the plain name (`runtime/kernel/integrations/claude-code-tool-mcp-host.ts`).
- **Auto-update.** Desktop main runs `claude update` 90 s after start and every 12 hours (1 hour after a failure), silently (`main/services/cli-updater.ts`, state `<data>/claude-cli-updates.json`, log `claude-cli.update-*`); it honours `DISABLE_AUTOUPDATER` and leaves Homebrew/WinGet/apt installs to their package manager. A session whose binary changed restarts with `--resume` on its next turn, never mid-turn. Test copies set `STELLA_CLAUDE_CLI_UPDATES=off`; the desktop reference has the recipe for testing it.
- **Logins end** a fixed ~4 weeks after `claude auth login`. The bell gets a heads-up 3 days before (`CLAUDE_LOGIN_WARN_BEFORE_MS`, `features/claude/use-claude-login-heads-up.ts`), for this computer or the cloud. After the end, turns hold with one "Waiting for you to sign in to Claude" composer notice and send once signed in; tasks pause (`pausedBy: "claude-sign-in"`) and the runtime re-probes the login at 2, 5, 10, 20 and 30 minutes. Transient Anthropic errors (5xx, Cloudflare 403s) retry and are never treated as a sign-out.
- **Usage limits** pause the reply or task with a usage-limit card and Resume; they resume by themselves at the reset.
- **Restarts.** A turn cut off by quit, Update or a dead worker resumes with a prompt saying Stella restarted; Claude Code's own "No response requested." is never shown (the silent marker in [chat](./chat.md)).
- Stella's tools over MCP end after 30 minutes (`claude-code-mcp-timeouts.ts`) except `ask_user` and `request_secure_input`. The desktop orchestrator runs with cwd `~/.stella` and `--setting-sources ""` (no CLAUDE.md, user settings or plugins); workers keep the CLI's defaults. Cloud Claude runs use `--strict-mcp-config`, `--tools` limited to the allowed built-ins, and `--setting-sources ""` (`executor-cloud/src/native-agent-turn.ts`).

## Driving it

- `session.ts start --claude-login host` lends the run this computer's Claude Code access token (never the refresh token; in the run's own `CLAUDE_CONFIG_DIR`, deleted on stop) and starts on Claude Code with Haiku. It spends the user's Claude quota. There is no `token` mode.
- Cloud Claude on dev needs no sign-in: `node .agents/skills/verify-stella/cloud-turn.mjs --engine anthropic --model claude-sonnet-4-6 --prompt "Reply with exactly: ok"` (see the [cloud reference](../references/cloud.md)).
- Ended login: edit only the run's `provider-homes/claude/.credentials.json`. Usage limit: put a `claude` wrapper first on `PATH` that proxies the real CLI and prints `Claude AI usage limit reached|<epoch>` while a flag file exists.
- Not installed: start with `STELLA_CLAUDE_CLI_PATH=/nonexistent/claude`.

## Gotchas

- On omarchy `~/.claude` may hold an ended login; `--claude-login host` then fails or hits a limit. There is no other borrow mode; until the host CLI has a fresh login, cover the claim with cloud Claude on dev instead.
- On macOS the CLI reads its login from the keychain item for the exact `CLAUDE_CONFIG_DIR` string; trust `claudeLogin.status.loggedIn`, not the file.
- `session.ts restart` resets a `--claude-login` run's model to Haiku.
