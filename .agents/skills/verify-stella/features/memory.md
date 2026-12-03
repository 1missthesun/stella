# Memory

Stella's memory is plain Markdown under `~/.stella/memories/`, synced through the account so every computer and the cloud see the same files.

## Controls (desktop)

- **Turn memory off or back on:** top-right **Account → Settings → Privacy → Memory** (signed out: **Settings** gear → **Settings → Privacy → Memory**). The switch controls use of memory, not deletion. Signed-out desktop has a local preference. Do not confuse it with chat storage or cloud sync on the same tab.
- **Erase cloud memory:** when connected to the account, **Settings → Privacy → Cloud Memory → Erase cloud Memory → Continue → Type ERASE to confirm → Erase permanently**. This clears the account’s previous cloud memory; computers keep their local copies. It does not delete the entire account or all chats.
- **After a cloud erase**, eligible computers offer **Privacy → Memory from before the erase → Upload Memory kept on computers → Allow upload** (confirm). To discard this computer’s held copy instead, use **This computer → Erase on this computer → Erase**. These are recovery choices, not routine “sync now” buttons.
- **Another computer’s chat:** if its link is active, its connection notice has **Memory**. Open it for that computer’s memory switch and saved files. This is not the account’s cloud wipe dialog (`ui/chat/{ComputerLinkNotice,ComputerMemoryDialog}.tsx`).

Source: `packages/desktop-rune/ui/settings/tabs/PrivacyTab.tsx` and `ui/global/cloud/CloudMemory{Reimport,Wipe}Settings.tsx`. See [phone direct link](mobile-direct-link.md) for paired chat without an account.

## Layout and who reads what

- `main.md`: loaded into the orchestrator's context every turn (23,000-character context budget; overlong text is truncated for the prompt, not deleted from disk).
- `rules.md`: the user's standing rules, 6k cap, written only by Stella. It reaches every task and helper on every host as the resident "standing-rules" section (`packages/agent/src/stella/standing-rules.ts`; cloud pi via `pi-runtime`, cloud Claude Code via `build-session/agent-rules.ts`). Memory off means no rules.
- `areas/<area>.md`: per-area memory a task is pointed at in its brief; nothing loads it automatically.
- `archive/`: read by nothing.
- Agents use `memory.read/list/write` in `code` (paths relative to `~/.stella`, `expectSha` for safe writes); `memory.write` caps a file at 32,000 characters. The orchestrator prompt says what memory is for, not how to save (`packages/runtime/extensions/stella-runtime/agent-metadata/orchestrator.md`).

There is no built-in memory tidy job; any periodic clean-up is a schedule on the user's account.

## Sync

- Files up to 512 KB sync (`MEMORY_SYNC_MAX_BYTES`). Over that, the write tool result and Claude Code's PostToolUse note it, the bell says "Some memory isn't syncing", and refused files retry every 6 hours.
- Sync never destroys an uninspected local version: displaced edits go to `<data>/memory-sync/conflicts/` and a merge task.

## Driving it

- A test copy's `~/.stella` is the run's data folder (mounted over the real path on Linux), so a task's memory writes land in `.run/<runId>/data/memories/`. Read them there; never point a test task at the real `~/.stella`.
- Prove a rule reaches tasks: write `memories/rules.md` in the run's data, start a task, and check its first turn obeys it (or read the task's prompt section in `agentLogs.read`).
- Sync size limits: write an over-512 KB file through a task and look for the bell item and the tool-result note.

## Gotchas

- `MEMORY_FILE_MAX_CHARS` (32,000) is only `memory.write`'s curation cap, not a sync limit.
