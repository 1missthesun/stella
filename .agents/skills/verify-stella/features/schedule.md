# Schedule

Reminders, watches and scheduled tasks the user asked for in chat. Reminders fire with no AI (push, Done/Snooze); watches run a check script and wake an agent when it finds something; tasks run a prompt at each fire, straight to an agent when the instruction is clear, otherwise to Stella. Missed fires catch up once.

## Find, change or stop a schedule (desktop)

- **Create:** tell Stella in chat what to do and when, e.g. “Remind me tomorrow at 9 to call Jo.” The clock opens a list, not a create form. A reminder delivers your message without AI; a task runs an instruction; a watch notifies or starts work when its condition is met.
- **Find:** top-left **Schedule** clock beside the bell → **Upcoming** (next fire first) / **Paused**. Choose **Open full schedule** in the popover header to use the same list on the stage. Empty: **Nothing scheduled**. A row shows its name, kind, cadence/trigger and next run or paused state; placement, waiting, routing and last failure appear when applicable.
- **Change:** hover or focus the row, or open its context menu → **Edit**. Change **Name**, **Message** (reminder), **What to do** (task) or **When it finds something** (watch); **When** edits the existing timer kind (date/time, interval, weekdays/time, or cron expression). The time zone shown beside a weekly time is a hint, not an editable time-zone picker. **Save** commits; **Cancel** leaves it alone. Event watches have no **When**.
- **Stop temporarily:** row → **Pause**; find it in **Paused** → **Resume**. **Remove:** row → **Delete** → **Delete?** before the confirmation times out. Pausing does **not** free a slot. The limit is **300 non-finished schedules per account**; the independent local scheduler enforces 300 on that computer. Finished one-shots and completed once-watches don't use a slot. Reactivating one counts again. At the limit, delete one before adding/reactivating another (`packages/contracts/backend/schedules.ts`, `packages/contracts/scheduling.ts`).
- **From chat:** a schedule-change notice opens the list focused on its row. Consecutive notices can fold: use **Show all**, then pick one; a schedule made and removed in the group reads **Scheduled, then removed**. Local-only scheduler changes have no cloud notice. Notices don't ring or badge. A *fired reminder* is different: **Done**, or **Snooze → 10 minutes / 1 hour / Tomorrow morning**. Task fires do not show these buttons.

Source (under `packages/desktop-rune/ui`): `shell/topbar/TopBarUtilityControls.tsx`, `shell/sidebar-sections/ScheduleSection.tsx`, `chat/cards/{ScheduleNotices,ReminderFireCard}.tsx`. See [phone places](mobile-places.md) for the phone controls.

## Event watches

A watch with `on` waits for an event instead of a clock (`packages/contracts/schedule-triggers.ts`). Its row reads the trigger where `Next <when>` would be ("On webhook", "On mail from …", "On change to …", "On output of …", "On message from …", "On <event> from <server>"), the editor has no **When**, and a webhook row has **Copy link**. The source decides where it runs:

- **Cloud** (`webhook`, `gmail`; `owner-store/domains/schedules.ts`, `schedule-events.ts`): `schedules.create` with `on` and no `schedule` answers with the row, and once with `secret` when Stella made the verify secret. A webhook is `POST <backend>/api/hooks/hk_…`: 401 failed verification, 404 unknown or removed, 410 a finished once-watch, 429 over the hourly limit, 200 `{challenge}` for a sender's setup handshake, 202 for everything accepted (a paused watch and a repeated sender id answer 202 and wake nothing). A filter script gets `check({ state, event })`. A Gmail watch needs Email on; test it with the fake Gmail (`email.md`), never a real inbox.
- **Computer** (`command`, `file`, `stream`, `mcp`; `kernel/event-sources.ts`, `kernel/connectors/mcp-events.ts`, held open by `local-scheduler-service.ts`): they listen only while Stella runs there, and live in `local-scheduler.json` with no chat card. A filter script is drafted with `ScriptDraft` and its `event` argument, and reads `STELLA_EVENT`.

Driving it:

- Fire a webhook yourself with `curl` and the sender's signature (GitHub: `x-hub-signature-256: sha256=<hex hmac of the body>`). Keep the URL and secret in mode-600 files and out of output: both are credentials.
- `testEvent` on `schedules.create` / `schedules.update` (and on `schedule_add` / `schedule_update`) runs a cloud event watch's script once on a sample event: the answer's `check.found` is what it made of it, a throwing script is refused, and nothing is delivered or remembered.
- Cloud fires need a Preview or dev backend. After redeploying a Preview, use a new test account: an existing account's store keeps running the code it started with.
- A webhook fire reaches the turn in under a second; a local file or command event starts its run within about a second. Measure from the POST or the write to the schedule's `lastRunAt` (`schedules.list`) or the job's `lastRunAtMs` (`local-scheduler.json`).
- Pausing or deleting a `command` watch stops its child process, and resuming starts a new one: check with `pgrep -f` on the command, using a pattern your own shell line doesn't match (`build[.]log`).
- `$S restart` needs the same `STELLA_BACKEND_URL` as `start`, or the copy comes back signed out. An event caught while signed out is kept and delivered on the next retry.

## Placement

Paid plans run cloud tasks and watches in the cloud. Plans without cloud containers (Free) send a scheduled task or watch finding to the computer that set it up (else the main computer); when that computer is away the row shows "Waiting for your computer", one waiting card and a phone push appear, and it runs once when the computer is back. Account reminders fire from the cloud; a locally stored reminder depends on that computer. Local-only schedules (computer watches, heartbeats) get no chat card.

## Verify

In an isolated account type a reminder in the composer → send → open its chat notice, then the clock. Hover or keyboard-focus its row to reveal **Edit**, **Pause** and **Delete**. Check that pausing moves it into Paused and resuming returns it to Upcoming. Wait for a separate fired-reminder card before claiming delivery; a scheduled row alone does not prove it fired. A schedule made without a conversation can appear in the list without any chat notice.
