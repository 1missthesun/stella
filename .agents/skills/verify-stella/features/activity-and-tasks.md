# Activity and tasks

Stella's background work is called "tasks" in every user-facing string; the code says agents. The orchestrator starts them with `spawn_agent`. They run on this computer, another computer or the cloud, and report back into the chat.

## Where it shows

There are two entry points, and both open a panel built on the same board (`ActivityOverview` in `shell/sidebar-sections/HomeSection.tsx` → `WorkspaceSections` overview variant):

- **Progress: the Stella bubble** at the top centre of the top bar (`shell/topbar/ShellTopBarStellaBubble.tsx`, key `shell-topbar-stella-bubble`).
  - Its count is the board's working entries; its label is "N task(s) in progress — open activity", or just "Stella" when idle. Its mark animates while working, and while voice is speaking.
  - It opens the **Progress** panel (`shell-topbar-stella-menu`, focus `progress`).
- **Inbox: the button at the composer's left** (`ComposerInboxButton` in `chat/ComposerActivityRow.tsx`, key `composer-inbox-button`, 40 pt).
  - Its label is "Inbox", or "Inbox, N need(s) you".
  - A small blue dot (`composer-inbox-button-dot`) marks anything unseen. Opening the panel clears it; seen ids are kept in view state `composer-inbox-seen-ids`.
  - It opens the **Inbox** panel (`composer-inbox-button-menu`, focus `inbox`).
- **In the chat.** A spawn row sits under the reply that started a task, and a quote bubble sits over the reply that relays its result (see [rich chat](./chat-rich.md)).

There is no top-bar Activity mark any more: `ShellTopBarActivity.tsx`, the only place that showed the unfocused board, is not mounted. Its **Parked** section (with its "Older · N" fold) and its **Schedule** section are therefore unreachable on desktop. Schedules live in [schedule](./schedule.md).

## The board

`useActivityBoard` (`shell/workspace/ActivityBoard.tsx`) reads the backend view `activity.get {conversationId}` and overlays local tasks. A cloud-synced chat's task rows come from the cloud ledger (`cloudThreadToTask` in `features/cloud/use-cloud-activity.ts`).

- **Inbox panel: Needs you.** It merges three sources:
  - board items waiting on the user;
  - cloud-browser sign-ins that need the user (**Open**);
  - the connected Email page's Needs you items (`shell/workspace/InboxEmailRows.tsx`, under a head that links to Email).

  When empty it shows "Nothing needs you".
- **Progress panel.**
  - **Working** is always open, with a count that leaves out paused and waiting rows.
  - **Done** is folded, with a count, an "Earlier · N" fold inside, and **Clear done**.
  - When nothing is running it reads "Nothing currently in progress".
- **Rows.** Each row has a status glyph, the title, and one line: the current step or the newest update.
  - Expanding a row ("{title} — expand"/"collapse") shows its detail, a **Steps** checklist, the task's updates, the files it made ("N more files"), and **Open task**, **Open Claude conversation** or **Open message**, which opens that chain in the chat (`openConversationFocus`).
  - With 3 or fewer working rows, their steps start open.
  - **Dismiss {title}** (×) appears only on needs-you and parked items; working and done rows have none, and done rows go with Clear done.
- **Meta lines.**
  - **Waiting**: the task ended its turn with `end_turn_waiting`.
  - **N min on one step**: one tool call has run past 12 minutes (`packages/contracts/long-tool-call.ts`; agent_status says "may be stuck").
  - **Claude · read-only**: a Claude Code chat from the CLI.
- **What counts.** Only the orchestrator's direct tasks count, and only while running something now (`isAgentWorking` / `topLevelAgentActivity` in `packages/contracts/agent-ledger.ts`). Helpers never get their own row or count.
- **Paused groups.** Held tasks show under `Paused · <reason>` instead of counting as running (`agentPauseLabel`, `packages/contracts/agent-pause.ts`).
  - Reasons: `<computer> is off` / `its computer is off`, `usage limit reached`, `needs a sign-in`.
  - A computer-off pause needs the backend's `runsOnDeviceId`.

## Behavior worth knowing

- **Stop and resume** go through the chat; rows have no Stop button.
  - Asking Stella to stop a task calls `stop_agent`, which halts it and its helpers at once and kills its running command's process tree, keeping history and files.
  - A later message to the task (`send_message`) resumes it.
- **Restarts.** Tasks survive a quit, an Update or a crash.
  - They resume where they left off after the restart, and the orchestrator gets one hidden "[Computer restarted]" note. A Claude Code task cut off mid-command resumes with a prompt saying Stella restarted.
  - A computer that stays away gets a hidden "[Computer offline]" note after 2 minutes. Its tasks wait (up to 7 days) rather than fail.
- **Holds.**
  - A Claude sign-in that ended holds turns with one "Waiting for you to sign in to Claude" notice and pauses tasks (`pausedBy: "claude-sign-in"`).
  - A Claude usage limit shows a composer notice with **Resume** ([asks and cards](./asks-and-chat-cards.md)) and pauses the affected tasks, which resume at the reset.
- **Time limits.** A task's shell command runs up to 2 minutes in the foreground (10 at most), then continues in the background and wakes the task when it exits. Every shell stops after 2 hours.
- **Reports.** Every turn end is a report unless the task waits.
  - A run with no final text still reports what it last did.
  - Reports are capped at 200,000 characters (`AGENT_REPORT_MAX_CHARS`, `packages/contracts/backend/agent-reports.ts`).
  - A finished lead whose helpers still work stays working; a helper waiting on the user no longer holds its lead's report.

## Driving it

- **Start a task.** `$S type --text "<request that needs a background task>" --enter`. Then:
  - `$S wait` for `shell-topbar-stella-bubble`'s label to read "1 task in progress";
  - `$S tap --key shell-topbar-stella-bubble` and require the row under Working.

  On a `--claude-login` run the task uses Haiku.
- **Inbox.** Have a task ask something (see [asks](./asks-and-chat-cards.md)). Require the `composer-inbox-button` label to count it and the dot to show. Open the button and require the item under Needs you and the dot gone.
- **Row controls.** Tap the row's "{title} — expand" control, then require Steps and **Open task**. Tap Open task and require the chat to open the focused chain.
- **Hold a task deterministically** with a command that waits for a release file you create later; Haiku refuses a bare long `sleep`.
- **Long-call row.** Hold one tool call past 12 minutes and check the meta line and `agent_status`.
- **Paused by computer off.**
  1. Test copy A starts a task.
  2. Take A away by stopping its recorded engine process by PID. Not `$S stop`: that is a clean quit, which interrupts the tasks so they report instead of pausing.
  3. Start copy B with `STELLA_VERIFY_ACCOUNT_EMAIL=<A's email>` and open B's Progress panel.
  4. Clean up A's run afterwards.
- **Sign-in hold.** A second copy on the Claude Code engine without `--claude-login host` shows "Waiting for you to sign in to Claude".
- **Ledger and history.** Read the ledger with `backend-call.mjs view agentEvents.forThread '{"threadId":"…"}'`, the board with `view activity.get '{"conversationId":"…"}'`, and a task's history with `call agentLogs.read`.

## Gotchas

- `$S stop` interrupts a copy's tasks cleanly, which is not the same as a computer going away.
- The bubble's count and the Working count can differ for a moment: the bubble counts the board's working entries, and Working leaves out paused and waiting rows.
- `StellaActivityPill` (an older composer pill with Inbox/Progress variants) and the top-bar Activity mark are still in the source but not mounted. Don't drive or describe them.
