---
name: verify-stella
description: Prove a change to Stella itself works in the real product before calling it done. Use after changing Stella's desktop app, runtime, Views, mobile app, or backend, or when asked to check, reproduce, or screenshot Stella behavior. Drives an isolated, hidden test copy of the Rune desktop app or the iOS Simulator app, each signed into a dev test account, pictures Views with the real renderer, and runs and diagnoses cloud turns. Needs a checkout of the Stella repo (1missthesun/stella, local folder stella-v2); iOS needs the Mac. Not for verifying the user's other apps or websites.
---

# Verify Stella

Run every command from the root of a Stella repo checkout (local folder `stella-v2`); paths below are relative to it. When this skill was loaded from `~/.stella/skills/verify-stella`, that folder links into the checkout it came from: `cd "$(dirname "$(realpath ~/.stella/skills/verify-stella/SKILL.md)")/../../.."`. To verify a branch, run the same paths from a worktree of that clone or a separate clone.

Establish whether the requested behavior works in the real product. Choose interactions, coverage and evidence from the change and what you observe. The [feature notes](features/README.md) are product context and examples, not a test suite; adapt dated recipes to the current product.

## What to prove

Start from the user's claim or the regression being fixed, and pick a realistic situation that separates correct behavior from the suspected failure. Coverage follows the mechanism and risk: a search change may need a result-to-destination interaction, a saved preference a restart, a startup race a fresh launch. A small visual edit does not need a tour of every feature.

Match evidence to the claim: the real user action and its result. Read mutations back where persistence matters. Screenshots for appearance, semantic state for control behavior, recordings or traces for motion and responsiveness (a still cannot show smooth animation). Capture a "before" only while you first reproduce the problem; never rebuild or check out old code afterwards just to get one. An "after" alone is usually enough. Store evidence in the run's `evidenceDir` (printed by `start`; under `~/.stella/outputs/verify-stella/`), never only inside a worktree.

Unit tests are banned in this repo (AGENTS.md): never write, update or run them, and they are not evidence. Prove a change in the real product, plus typecheck, lint and build.

A helper succeeding proves only what it observed. A healthy shell is not a working feature; a submitted message is not a completed task; a visible provider error proves an error path, not a reply. Report what passed, what failed and what remains unverified; name the concrete blocker for anything you could not check.

## Where to prove it

- **One OS is enough.** Prove on Linux (omarchy) by default. Use another OS only when the bug or change is specific to it: macOS for computer use, Record screen, privacy prompts, the dictation fallback and iOS; Windows for Windows-only behavior. The user's standing rules say which machine runs what and how many test copies the Mac takes.
- **Out of the user's sight.** Test copies run hidden: on Linux a private headless compositor with software rendering, unseen windows on macOS. Put a window on the real display (`--show`) only for what a hidden copy can't show (real compositor or GPU behavior, frame pacing, web pages on macOS), only while the user isn't using that display, and close it as soon as that check is done.
- **Never from the installed app's checkout.** Never launch a test copy from the installed Stella's folder (`$STELLA_APP_DIR`, `~/.local/share/stella/app`, the Mac install) or a worktree of it: shared refs let a test copy rewrite the install's update refs. Work from the `stella-v2` clone, a worktree of it, or a separate clone; `session.ts start` refuses otherwise.
- **Personal drafts** on the user's installs are not product features: don't document them here or expect them in a copy built from master.

## Desktop: Rune

Stella's desktop app is Rune on macOS, Linux and Windows: the `stella-engine` runs a Bun host and the UI in `packages/desktop-rune/ui`. Prove desktop claims on a Rune test copy with `packages/desktop-rune/scripts/session.ts`; the [Rune desktop reference](references/desktop-rune.md) has every option, what is isolated, and where a change shows up.

```bash
S="bun packages/desktop-rune/scripts/session.ts"
$S start                      # dev test account (Pro), hidden window, the pinned engine users run
$S elements --role button     # what Rune drew: role, label, text, key, rect
$S tap --role button --label Schedule
$S type --text "hello" --enter
$S wait --key chat-row:assistant --timeout 90000
$S settle && $S shot "$E/after.png"   # E: the run's evidenceDir
$S restart                    # same data and account, a real app restart
$S stop
```

A fresh worktree needs `bun run deps desktop` and the gitignored `workers/cloud-builder/.dev.vars` copied from the main checkout (mode 600; delete it with the worktree) so `start` can mint a test account. `--engine build` only when the change touches `packages/desktop-rune/engine` (everything else proves on the pinned engine, no Rust build); on omarchy `cargo build --release` restores dependencies from the machine's shared cache, so a new worktree compiles only the engine crate. Copies are muted (`--audible` for a sound claim) and never hear the real microphone (`--mic <audio file>` plays a clip into each dictation). On Linux they run in a home jail on their own session bus; `$S desktop` reads and drives their stand-in shortcuts, notifications, tray and keyring. Stop with `$S stop`.

Stella on the web (stella.sh/chat) is built from the same `ui/` (`packages/desktop-rune/WEB.md`), so a UI change shows there too.

## Views

The `view` tool hands back a picture of a View's first screen, drawn by the real renderer at side-panel size (480 pt wide). To check a change to how Views render, picture one in your own test copy, never the user's Stella:

```bash
R="$($S dir)"                 # the run folder; its data is $R/data
cp my.view.tsx "$R/data/outputs/views/"
STELLA_DATA_DIR="$R/data" bun packages/views/scripts/check.ts "$R/data/outputs/views/my.view.tsx"
```

`check.ts` compiles and type-checks the View as the tool does, waits for the copy to run it, and saves the picture under `$R/data/state/view-shots/`; open it and look. Interaction, data and helpers still need the real path: open the View in the copy and drive it with `$S`.

## Cloud

[Cloud verification](references/cloud.md) covers `cloud-turn.mjs` (headless turns as a dev test account), `backend-call.mjs`, Previews, worker logs and executor diagnostics, including placing a task on a test copy from a cloud chat. Backend changes go to your own Preview (`env -u CLOUDFLARE_API_TOKEN bun run preview -- up --name <name>` in `workers/cloud-builder`, then `STELLA_BACKEND_URL=<url>` for every script and `session.ts start`; `preview -- down` when done). A Preview cannot run agent containers or account-key (BYOK) turns; those go to dev, from a tree that contains origin/master. Headless turns prove cloud claims, not the desktop dispatch they bypass.

## Phone (iOS Simulator)

iOS work runs on the Mac; an agent elsewhere moves itself there. Use at most four agent simulators at once, each booted slim by `scripts/control-stella-ios.sh boot` (`--stock` or `--except <category>` only for a claim that needs push, StoreKit, widgets and the like). Read [Slim simulators](features/ios.md#slim-simulators) before calling a simulator failure a Stella bug. Shut down your simulator and Metro when done.

- **The App Store app** (React Native, `packages/mobile`, on master): `control-stella-ios.sh` stages disposable source, builds the dev app against the dev backend (`build`), signs it into a dev test account (`sign-in --plan pro`) and captures framebuffer proof; semantic input comes from XcodeBuildMCP. See the [iOS reference](features/ios.md).
- **Mobile Rune** ("Stella Rune" on TestFlight, `packages/mobile-rune` on branch `rune/mobile-p2p`, not on master): boot a slim simulator with `control-stella-ios.sh boot`, build with `packages/mobile-rune/scripts/build-ios.sh`, sign in by launching with `STELLA_OTT` from `scripts/mobile-test-session.mjs`, and drive and screenshot it through the dev build's `Documents/driver.txt` (`tap?x=&y=`, `type?text=`, `shot?name=`). Its README has the details.

## Accounts and sign-in

- **Dev test accounts** are the default everywhere: `session.ts start`, `cloud-turn.mjs`, `backend-call.mjs`, `mobile-test-session.mjs` and the iOS `sign-in` mint `…@test.stella.local` owners on dev (or `STELLA_BACKEND_URL`) with the admin secret from `.dev.vars`. They work only on dev and Previews.
- **First run and Starter AI.** `$S start --account signed-out --first-run` is a fresh install. Signed out (an anonymous trial) and on Free, Stella answers on its own Starter AI: a first-run check passes when a message gets a reply through Stella with no sign-in. Never gate on, or flag, connecting a plan. Dev admits only 50 new signed-out installs per network a day and every test copy counts: a signed-out copy showing "Sign in to keep going for free" with `sign_in_required` in its `host.log` has hit that cap, not a bug. Prove the reply on a Free account (`--first-run --account signed-in`, same Starter AI) and say so. Onboarding itself is in [desktop onboarding](features/onboarding.md).
- **Prod has no test accounts.** A prod check signs in the prod test account (named in the stella-verify area memory; keep it out of this public repo) by email link opened in Stella's own browser: the copy logs the sign-in URL in its `host.log` instead of opening it; type the code that page shows into the copy, and never press "Open Stella" there (it hands the sign-in to the installed Stella). After about four sign-ins in a few hours prod asks for a human check (Turnstile), which an agent cannot pass; fall back to a dev test account on the released source. Prod admin and fixtures sit behind Cloudflare Access on purpose.
- **Never** use the user's own accounts, sessions or credential files in a test copy.

## Testing prompt changes

The desktop takes prompts from the backend first (`packages/agent/src/host/desktop-sources.ts`: served bundle, revalidated every 5 minutes) and falls back to the bundled files, so editing a prompt file changes nothing in a test copy on its own. Deploy it to your own Preview and point the run there, or in a throwaway worktree swap that source to read the bundled file first (never commit the swap). Prompt presets in Settings only feed its preview. Test brief behavior on the model in question.

## Shared resources

Other agents and the user use the same machines. Take the isolated path by default.

- **Your run.** One run per checkout, named after it (`$S dir`); `--name` or `STELLA_RUNE_RUN=<name>` on every command keeps another. Starting a name another agent uses wipes their run.
- **Keyrings and session buses (Linux).** Changing `HOME` does not isolate a test: agent shells export XDG folders pointing at the real home. Run any ad-hoc test that starts a keyring, a private D-Bus session or anything writing under XDG folders through `node .agents/skills/verify-stella/scripts/isolated-session.mjs [--keyring] -- <command>`.
- **Processes.** Stop only processes you started, by the exact PID you recorded; never `pkill`/`killall` by name or pattern. The harness signals a stored PID only while it is still that process and logs every signal to `logs/process-kills.log` in the data folder.
- **The browser extension** pairs with exactly one Stella (port 39040). Test copies use an isolated bridge and the harness has no private extension pairing, so a claim that needs the extension can't be proven on a test copy; say so. Pairing the real extension takes it away from the user's Stella: only for a claim about their own Chrome, and only after asking.
- **Claude Code.** Runs start signed out. `--claude-login host` lends the run this computer's Claude access token (never the refresh token; deleted on stop) and starts on Claude Code with Haiku; it spends the user's Claude quota, so use it only when the claim needs a real Claude Code turn. The only accepted flag value is `host`; the verifier can use `STELLA_VERIFY_CLAUDE_OAUTH_TOKEN` with that mode. Cloud Claude Code on dev needs no sign-in ([cloud verification](references/cloud.md)).

## Isolation and evidence boundaries

Drive only the copy your run recorded. Each has its own home (`~/.stella` there is the run's data), profiles, protected storage, saved secure values and Claude Code config, but shares the OS user, the CLIs on `PATH` (and their logins, such as `gh`) and the network; on Linux the jail makes the rest of the real home read-only, on macOS and Windows only `HOME` changes. Never point a test copy or its agents at a real-home path such as `/home/<user>/.stella`: what lands there is the user's real data and syncs to their account. Stop your run with `$S stop` before you finish or delete the checkout (in scripts from a `trap … EXIT`), and stop any mock server, browser, recorder or compositor you started yourself the same way.

Use observed controls and current geometry for input. Read-only `eval` can fill an observability gap, but internal setters or direct database writes never stand in for the user path being tested; keep fixture setup distinguishable from the action under test. Keep credentials out of diagnostics and shared artifacts.

## Maintaining this skill

Keep it lean and current: product behavior, entry points, non-obvious dependencies and source pointers in the feature notes; harness mechanics in the references; nothing for retired surfaces. Fix the harness when a recurring mechanical problem needs deterministic handling, rather than documenting a workaround.

This folder is the only copy. Stella agents see it through `~/.stella/skills/verify-stella`, a real folder whose entries are symlinks into the checkout. After adding or removing a top-level file or folder here, rerun `.agents/skills/verify-stella/scripts/install-stella-skill.sh` on each machine.
