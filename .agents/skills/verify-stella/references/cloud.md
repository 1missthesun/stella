# Cloud verification reference

A desktop test copy (`session.ts`) is only needed for what the desktop itself does: the
execution-target picker, device presence, and the dispatch hand-off. Every
cloud-side cell (cloud orchestrator tools, cloud background agents, follow-ups,
teardown) is faster to drive headless:

- `node .agents/skills/verify-stella/cloud-turn.mjs --prompt "<orchestrator prompt>"`
  mints a Pro test owner through the admin API, posts one turn to the dev
  worker's `POST /conversations/:id/turns` with the owner's JWT, and polls
  `GET /conversations/:id/history` until the turn's final assistant message
  lands. Pass `--conversation <id>` (and the `--email` the first run printed)
  to keep sending into one conversation (follow-ups, `agent_status`,
  `stop_agent` all need that). `STELLA_ADMIN_API_SECRET` comes from the
  environment or the gitignored `workers/cloud-builder/.dev.vars`; the script
  never prints it.
- Objective placement evidence is the owner's agent threads (the
  `agentThreads.forConversation`, `agentThreads.running` and
  `agentThreads.get` live views the desktop renders, see
  `packages/desktop-rune/ui/features/cloud/use-cloud-activity.ts`; each
  thread says where it ran and `runsOnDeviceId`) and the
  worker tail: `bunx wrangler tail --format json` in
  `workers/cloud-builder` (`sandbox_ready` means a BuildSession container
  attached; an agent on Stella's models runs in its conversation as a pi
  agent, logged as `pi_thread_attempt_started` and
  `pi_thread_attempt_settled`).
  The tail samples under load, dies with the shell that started it and
  misses Durable Object logs, so scope it to the tested owner, conversation
  and turn, and read stored logs with `node scripts/worker-logs.mjs --search
  <text>` (DEPLOY.md, "Reading Worker logs").
- Place a task on a desktop test copy from a cloud chat (proven
  2026-11-14): turn on Settings › Privacy › **Work from your other
  devices** in the test copy (the real user path; otherwise its screen asks
  "Allow work from your other devices?" when the task arrives), read its
  device id with `backend-call.mjs view devices.list` (it acts as the run's
  account), then send a cloud turn as that same account:
  `node .agents/skills/verify-stella/cloud-turn.mjs --email <session info
  account.email> --wait-report --prompt "Start one background task on my
  computer <label> (destination device <deviceId>) that …"`. The thread
  in `agentThreads.forConversation '{"conversationId":"<printed id>"}'`
  shows `executor: "computer"` and the test copy's `runsOnDeviceId`, and
  the relayed reply carries the task's words. The task runs with the test
  copy's engine and shows in its Activity list.
- Agent evidence through `backend-call.mjs`: `call agentLogs.read
  '{"threadId":"…","afterSeq":-1}'` (an agent's synced history, usage and
  generation ids), `view agentEvents.forThread '{"threadId":"…"}'` (its
  ledger), `view userAsks.open` (pending ask cards; answer one with `POST
  /api/user-asks/<askId>/answer`, there is no answer RPC), `view
  engines.get` (each place's Claude login and its end time).
- Reproduce executor bugs before deploying: the built sandbox image can run
  the attached tool host locally (`docker run --rm --entrypoint sh
  stella-v2-cloud-builder-dev-sandboxsmall:<version>`), where stderr is on the
  terminal instead of in a diagnostic event three minutes later. The repo has no
  worker test suites; don't add unit tests.
- Test an unmerged backend change on your own Preview: `env -u
  CLOUDFLARE_API_TOKEN bun run preview -- up --name <name>` in
  `workers/cloud-builder`, then `STELLA_BACKEND_URL=<printed url> node
  .agents/skills/verify-stella/cloud-turn.mjs ...`. It has its own Durable
  Objects and D1, so its owners, conversations and history never mix with
  dev's, and cloud orchestrator turns and cloud agents on Stella models work
  there (they run as pi agents inside the orchestrator object). It has no
  agent containers and its gateway can't run account-key (BYOK) turns, so
  verify sandbox, Claude Code agent, cloud shell and BYOK behavior on dev (deploy dev from a tree that contains
  origin/master; `deploy:dev` refuses anything else). `wrangler tail` does
  not attach to Previews; read the Preview's logs in the dashboard
  (Observability, persisted at full sampling).
- Cloud Claude Code works on every test account on dev with no sign-in:
  a test owner's cloud lists the shared Claude login
  `claude@test.stella.local` (plan "test"), and each Claude turn writes the
  `STELLA_TEST_CLAUDE_OAUTH_TOKEN` setup token into that account's root-only
  directory in the container, where `claude auth login` would leave it
  (`workers/cloud-builder/src/test-claude.ts`). Prove a turn with
  `node .agents/skills/verify-stella/cloud-turn.mjs --engine anthropic --model claude-sonnet-4-6 --prompt "Reply with exactly: ok"`;
  a background Claude agent with a Stella-model turn that spawns one
  (`model: "claude"`) and `--wait-report`. It spends the user's Claude quota,
  so only for claims that need a real cloud Claude Code turn. Previews have
  no containers, so no cloud Claude there. To test a real sign-in instead,
  `engines.startClaudeCloudLogin` / `engines.finishClaudeCloudLogin` through
  `scripts/backend-call.mjs`, with the code collected by
  `request_secure_input` and passed with `use_secure_value`, never in chat.
- A real cloud Claude login lives once, sealed, in the owner's store
  (`owner-store/domains/claude-cloud-logins.ts`). Turn containers get it with
  no refresh token; near the access token's end one container takes the
  account's lease, runs the unmodified Claude Code on the full file, and hands
  back what Claude Code wrote. Each turn's steps (`claudeLogin*` in
  `agent_turn_timing`) and the store's `claude_cloud_login_*` events show it.
  On dev, `POST /api/admin/test-accounts/claude-cloud-logins` (test owners only)
  with `action` `inspect` (fingerprints, no tokens), `age` (`key`,
  `expiresInMs`: make the stored access token end soon), `snapshot` and
  `offerSnapshot` (offer an older copy back; it must not win), `failNext`
  (`count`, `as` `outdated` or `error`: the next login requests fail the way
  a store still on pre-deploy code or restarting does; the turn must retry and
  answer, with `claudeLoginUseRetry` and `claudeLoginUseRecovered` in its
  steps; `only` `commit` fails just the hand-ins, so a turn keeps Claude
  Code's renewal on disk and can be stopped before it lands),
  `resetToArchive` (`key`, `expiresInMs`: move every stored login into an
  old-style R2 archive and clear the store, so the next turn imports it the
  way the first turn after the deploy did) and `takeLease` (`key`: take the
  lease over the way another container does once a vanished holder's lease
  runs out). A renewal stays in the container's
  `/home/stella-host-state/claude-renew/<lease>/` until the store answers for
  it; the next turn there hands in what a stopped or killed turn left
  (`claudeLoginLeftoverCommitted`, `cloud_claude_login_leftover` on stderr,
  the store's `renewed` with `rescued` when someone else had taken the lease).
- A test account's API JWT lasts 15 minutes. `cloud-turn.mjs` renews it from
  the session before then and on a 401, and `backend-call.mjs` mints one per
  call. A hand-rolled `curl` loop that starts failing with 401 "Your sign-in
  expired" or "Sign in to send messages." needs a fresh JWT (TESTING.md, "Test
  accounts"); the account is still signed in.
- `cloud-turn.mjs` creates a new conversation per run unless you pass
  `--conversation`. The phone shows only the account's main conversation, so
  a headless turn's agents never appear on iOS.
- Call an owner RPC or read a live view as a test account without printing
  tokens: `node .agents/skills/verify-stella/scripts/backend-call.mjs call
  <name> '<argsJson>'`, `... view <name>`, or `... history <conversationId>`.
  It targets `STELLA_BACKEND_URL` and acts as `STELLA_VERIFY_ACCOUNT_EMAIL`,
  else the current desktop run's account, so it can seed or read back what
  the desktop under test shows (schedules, reminders, conversations).
  `... history-query <conversationId> '{"op":"search","text":"…"}'` (or
  `"op":"read"` with `fromSeq`/`toSeq`) answers what the model's `history.search`
  and `history.read` get. `bun .agents/skills/verify-stella/cloud-turn.mjs
  --paste-file <file>` sends a file as a composer paste, the way web and phone do.
- A Preview's owner Durable Objects keep running old code for minutes after
  a redeploy; use a fresh test email to hit new code at once.
- A worker-only `bun run deploy:dev` takes about two minutes; one that
  rebuilds the image takes six. Never deploy while a cloud thread is
  `running`: the deploy replaces the isolate running it and the turn is
  failed by the heartbeat about a minute later. Dev container rollouts keep
  serving the previous image for a few minutes after a deploy, so give an
  image deploy time before judging a container-side change.
- A thread stuck `running` past its watchdog is expired, not cancelled:
  `POST $CLOUD_BUILDER_URL/sessions/<threadId>/expire` with the service bearer
  and an optional `{"turnId","attemptGeneration"}` body. The BuildSession
  moves its watchdog to now, interrupts a hung fiber, releases the owner's
  world slot and re-arms its alarm; the ordinary timeout path then fails the
  thread while the container's teardown stays alarm-owned debt. The cancel
  route still answers 502 `sandbox_termination_failed` for such a thread.
- Leaked containers (the inventory report's `orphan` rows) are retired
  through the Worker, never Wrangler: from `workers/cloud-builder`, `node
  scripts/retire-sandbox-instances.mjs --environment dev --instance-id <id>
  --apply --confirm <printed> --adapter scripts/retire-sandbox-adapter.mjs`
  with `CLOUD_BUILDER_URL` and
  `BUILDER_SERVICE_SECRET` in the environment. The adapter posts each exact
  tuple to `POST /internal/sandboxes/retire`, which releases keep-alive on
  the sandbox object and destroys it.


These operational notes describe a development environment, not authorization to deploy or retire resources. Check current source and deployment state before relying on recovery details. Scope event evidence to the tested owner, conversation, turn, and attempt; global latest-row queries alone do not establish what this run did.
