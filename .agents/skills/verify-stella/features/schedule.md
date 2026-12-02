# Schedule

Reminders, watches and scheduled tasks the user asked for in chat. Reminders fire with no AI (push, Done/Snooze); watches run a check script and wake an agent when it finds something; tasks run a prompt at each fire, straight to an agent when the instruction is clear, otherwise to Stella. Missed fires catch up once.

## Surfaces

- **Schedule tab** (+ menu › Schedule; `shell/sidebar-sections/ScheduleSection.tsx`): **Upcoming** and **Paused** groups. Each row: kind (Reminder, Task, Watch), name, `Next <when>`, where it runs (`Runs in the cloud`, `Runs on this computer`, `Runs on your computer`, `Waiting for your computer`), what a fire does (`Starts a task`, `Goes to Stella`, `Stops once found`), a last failure, and row actions **Edit** (name, message or task, when, zone), **Pause/Resume** and **Delete** ("Delete?" to confirm, in place). The schedule dialog that a card opens (`global/schedule/ScheduleDetailsDialog.tsx`) adds **Run now**. Empty: "Nothing scheduled". Signed out: "Sign in to see your schedule", except schedules a signed-out or cloud-sync-off desktop keeps in its local scheduler (`local-scheduler.json`), which list there.
- **Schedule cards in chat** (`features/schedule/ScheduleNoticeCard.tsx`, `ScheduleNotices.tsx`; mobile `components/chat/ScheduleNoticeCard.tsx`, `ScheduleNotices.tsx`): creating, editing, pausing, resuming or removing a cloud schedule posts a `schedule-notice` card; one posted mid-turn lands after the reply. Consecutive notices fold into one grouped row (net per schedule; one made and then removed shows struck through as "Scheduled, then removed" with **Show all**; "N/M" for a series, soonest run; `packages/contracts/schedule-notice-group.ts`). Notices for a background task's own schedules are a bare line ("For a background task"), never a bubble. Tapping a card opens the schedule focused. Notices never ring or badge.
- **Fired reminder card** (`features/reminders/ReminderFireCard.tsx`): "Reminder · 9:00 AM" with Done / Snooze. Task fires have no card.
- A one-click time-zone move prompt appears when the computer's zone differs from the schedules' (`features/schedule/use-schedule-zone.ts`).

## Event watches

A watch with `on` waits for an event instead of a clock (`packages/contracts/schedule-triggers.ts`). Its row reads the trigger where `Next <when>` would be ("On webhook", "On mail from …", "On change to …", "On output of …", "On message from …", "On <event> from <server>"), the editor has no **When**, the dialog has no **Run now**, and a webhook row has **Copy link** (the dialog shows the URL and how it is verified). The source decides where it runs:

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

Paid plans run cloud tasks and watches in the cloud. Plans without cloud containers (Free) send a scheduled task or watch finding to the computer that set it up (else the main computer); when that computer is away the row shows "Waiting for your computer", one waiting card and a phone push appear, and it runs once when the computer is back. Reminders always fire from the cloud. Local-only schedules (computer watches, heartbeats) get no chat card.

## Driving it

- Seed without the model: `backend-call.mjs call schedules.create '<args>'` as the run's account (`requestId`, `kind`, `prompt`, `schedule` such as `{"kind":"at","atMs":…}`, `conversationId`); then `nav open --name Schedule`.
- Through the product: `chat send --text "remind me in 2 minutes to stretch"` and wait for the card, the row, and the fire.
- Row actions (**Pause**, **Edit**, **Delete**, named) show on hover, on keyboard focus (Tab into the row) and always on touch-only screens. With the pointer elsewhere they are opacity 0 and `$S elements` omits them: press Tab until one is focused, then `$S tap --role button --label Delete`, or use `$S tap --x <x> --y <y>` on their rect. **Delete?** appears to the left of the bin, which stays where it was, so the second click lands at the same point; it must come within 4 s or the confirm resets.
- Seeding with `schedules.create` and a `conversationId` (the run's `activeConversationId`) posts the same chat card as a schedule made in chat (proven 2026-11-14).
- Grouped cards: ask for several schedules in one turn and check one folded row; remove one and check the net.

## Gotchas

- A schedule card needs a conversation; schedules created headlessly without one post nothing.
- The phone needs an OTA for card changes; desktop and phone render the same contract.
- With the + menu open, typing goes to its search box and a tap on the composer doesn't take focus: `$S key Escape` first, then tap the composer and check it is focused.
- A cloud fire of a schedule made on a desktop runs where Stella runs for that chat, so the first one raises "Allow work from your other devices?" in the test copy.
