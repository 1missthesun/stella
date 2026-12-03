# Desktop on Rune: the app users run

Stella's desktop app ships on Rune on macOS, Linux and Windows: the `stella-engine` (Rust, GPU-drawn, `packages/desktop-rune/engine`) runs a Bun host (`packages/desktop-rune/host`) and the UI in `packages/desktop-rune/ui`. A desktop claim is proven on a Rune test copy, driven with `packages/desktop-rune/scripts/session.ts`. The Electron app (`packages/desktop` + `packages/desktop-ui`) is only the fallback; its harness, [desktop.md](desktop.md), is for claims about that fallback or for an Electron side-by-side.

Run everything from the checkout root. `S` below is shorthand:

```bash
S="bun packages/desktop-rune/scripts/session.ts"
$S start                      # signed-in Pro test account, hidden window, the engine users run
$S elements --role button     # what is on screen, by role, label, text and key
$S tap --role button --label Schedule
$S settle && $S shot "$E/schedule.png"
$S stop
```

## Where a change shows up

The desktop app is all in `packages/desktop-rune` ([ARCHITECTURE.md](../../../../packages/desktop-rune/ARCHITECTURE.md)). So:

- **Interface.** Components, stores, hooks and i18n are in `packages/desktop-rune/ui/**`; an interface change swaps into a running copy.
- **Main services.** `packages/desktop-rune/main/**` (auth, updates, capture, files, voice, ...) runs in the host and calls the platform layer (`host/platform/**`) directly ([HOST.md](../../../../packages/desktop-rune/HOST.md)); a change there needs `$S restart`.
- **Runtime, agents, backend.** Unchanged by the switch; any test copy runs them. Prove the desktop side on Rune.
- **The engine.** A change under `packages/desktop-rune/engine` reaches users only once a build is published and pinned in `launcher.json`. Prove it on your own build (`--engine build`).
- **stella.sh/chat** is built from the same Rune `ui/` on a DOM host (`packages/desktop-rune/web`, [WEB.md](../../../../packages/desktop-rune/WEB.md)); a UI change there shows on the web too.

## Starting a test copy

`$S start` mints a dev test account, gives the run its own data, user data, home, protected-storage key and control port, and waits until the host answers (up to 90 s). It prints the run record: `evidenceDir`, `ctlPort`, `engine`, `homeJail`, `muted`, `account`, `ready`, and `warnings`. When `ready` is false it exits 1 with the log's last lines.

- **Hidden by default.** Linux runs the engine as a native Wayland client of a private headless sway (its own runtime folder under the run folder's `wl`, Xwayland off) with software Vulkan (lavapipe), so nothing reaches the user's screen; Desktop Rune on Linux is Wayland only. macOS runs the windows unseen (invisible, click-through, never activated, still drawing for shots, recordings and input). Windows opens the window inactive behind the user's windows but still on their desktop: start it from a separate, hidden desktop when nothing may show. Use `--show` (a real window on the real display, no focus taken; on macOS it waits for a shared window slot) only for what a hidden copy can't show: real compositor or GPU behaviour, frame pacing and refresh rate, and on macOS web pages (WebKit starts no page in an unseen window) such as Cloud Apps, canvases and Turnstile. Check the user isn't using that display first, and stop it as soon as the check is done.
- **The engine.** `--engine pinned` (default) downloads the build `launcher.json` pins for this platform into `~/.cache/stella-verify/rune-engine/<version>/` and checks its sha256: that pinned engine with this checkout's host and UI is exactly what the launcher starts for users. `--engine build` uses your `cargo build --release` of `packages/desktop-rune/engine` (`engine/target/release`, `$CARGO_TARGET_DIR/release` or `~/projects/.rune-target/release`; a cold build takes minutes) and warns when it is older than the sources; it is needed when the change touches `engine/`. `--engine <path>` or `BIN=<path>` names a binary. A warning says when the checkout's engine sources differ from the pin.
- **Accounts.** `--account pro` (default), `plus`, `max`, `signed-in` (Free) or `signed-out`; `--email <agent-…@test.stella.local>` signs in that account again (to reopen its conversation). `STELLA_BACKEND_URL=<Preview>` points the run and the mint at your Preview. Minting needs the gitignored `workers/cloud-builder/.dev.vars`: copy it into a fresh worktree (mode 600) and delete it with the worktree. Run `bun run deps desktop` in a fresh worktree first.
- **State.** Onboarding is seeded complete unless `--first-run` (`--account signed-out --first-run` is a fresh install). `--claude-login host` lends the run this computer's Claude Code access token (never the refresh token; deleted on stop) and selects Claude Code on Haiku; it spends the user's Claude quota. `--installed` makes app-source updates move this checkout as an install would: only in a separate clone. `--default-size` opens the window at the launcher's size; otherwise `W`/`H` (default 1400×940). `THEME=light|dark` sets the theme.
- **One run per checkout.** The run is named after the checkout (`c<hash>`); `--name <name>` or `STELLA_RUNE_RUN=<name>` on every command keeps a second one. Its folder is `sr-<name>` on disk, in a private per-user folder (`$S dir`: `/var/tmp/srr-<uid>/sr-<name>` on Linux, where `/tmp` is memory; `/tmp/srr-<uid>/sr-<name>` on macOS; `STELLA_RUNE_RUNS_DIR` overrides), wiped by the next `start` unless `--keep-data`. `start` also deletes other marked runs there whose processes are gone and that sat untouched for 2 hours (24 after `stop --keep-data`); nothing outside that folder is swept, so old `sr-*` folders directly in `/var/tmp` or `/tmp` stay until removed by hand. A run name another agent uses is their run: never start, drive or stop it.
- **Never from the installed app's checkout.** `start` refuses (`INSTALLED_APP_CHECKOUT`) a checkout that shares git data with an installed Stella (`$STELLA_APP_DIR`, `~/.local/share/stella/app`, the Mac or Windows install): a test copy there rewrites the install's update refs.

## What the copy shares with the host

Isolated: `HOME` (the run folder's `home`, whose `.stella` is the run's data), the Stella data and user-data folders, protected storage (a run key, not the OS keyring), saved secure values, the runtime sockets, the browser bridge (isolated on macOS and Linux, disabled in the Windows harness so it cannot take over the user's browser extension), the Claude Code config when borrowed, and the environment (an allow-list: host API keys never reach it). On Linux the engine and host start under `bwrap` with the run's data mounted over the real `~/.stella`, so an agent in the copy that writes an absolute real-home path lands in the run (`homeJail` in the record; `STELLA_VERIFY_HOME_JAIL=0` turns it off). macOS and Windows have only the `HOME` change.

On Linux the copy also gets its own session bus and runtime folder (the run folder's `xdg`; `--show` included): a private `dbus-daemon` with stand-ins for the global-shortcut portal, notifications, the tray (StatusNotifierWatcher) and the keyring (Secret Service), and no other services. Shortcuts it binds, its tray icon and notifications never reach the user's desktop (before this, every run left a dead entry in Hyprland's shortcut portal until the portal restarted, and could take over the installed Stella's own binding), and its owned-process registry and browser-bridge sockets stay in the run folder. Only PipeWire/Pulse, `systemd --user` (task containment) and, with `--show`, the real display are linked through. `--real-desktop` uses the user's session bus and runtime folder instead: only to prove real portal or notification behaviour, and it leaves those registrations behind.

Shared: the OS user and every path outside `~/.stella`, the CLIs on `PATH` (and their logins, such as `gh`), the network, and on Windows and macOS `--show` the display. Links the app opens externally are written to the run's `host.log` (`STELLA_RUNE_EXTERNAL_OPEN=log`) instead of opening the user's browser, which also proves a browser handoff.

Test copies are muted: `STELLA_RUNE_MUTE_AUDIO=1` plays every sound at volume 0 (message sounds still play to their end), silences the media page (voice, cues, read-aloud) and starts Chromium with `--mute-audio`. Pages in native web views (Cloud Apps, canvases) are not muted. `--audible` is for claims about sound. On Linux every launch plays into its own null sink `stella_verify_<run>_<random>` (the run record's `sink`; `sink.json` in the run folder owns it until the unload is confirmed), loaded at `start` and unloaded at `stop`, never another run's: `PULSE_SINK` routes the media page and `PIPEWIRE_NODE` routes the engine's native player (message sounds, read-aloud), so a test copy never reaches the user's speakers, audible or not. To prove sound, record `<sink>.monitor` with one `parecord`. `--mic real` keeps the default PipeWire node, so with `--audible` it needs `--speakers`, which skips the sink and is only for a person testing by hand. Never mute or unmute a test copy's stream in a mixer: PipeWire remembers mute per application name, and test copies share Stella's ("Stella"; older engines used "electron"), so it mutes the user's own Stella too.

## Looking

- `$S info`: the run record, health, and open windows (`id` such as `w1`, `engineId`, kind, title, visibility, bounds). `--window <id>` on any command below takes either id.
- `$S elements [--role <role>] [--label <part>] [--text <part>] [--key <part>] [--all]`: what Rune drew, as `key`, `role`, `label`, `text`, `rect` (`[x, y, w, h]` in logical window points), `focused`, `focusable`, `inert` (behind a layer, not interactive). Without filters it lists elements with a role other than group, a label or text; `--all` adds the rest. Filters are case-insensitive substrings (`--role` is exact). Prefer role and label (`--role button --label Schedule`, `--role tab --label Chat`); app keys such as `topbar-tabs-new`, `composer-input:…` or `chat-row:assistant-…` are stable, `n123` keys are generated per node. The dump has no selected, checked or expanded state: read those from a screenshot, from layout (a tab's stage, a menu's items), or with `eval`.
- `$S shot <file.png> [--window <id>]`: the window's own pixels at physical size, web views composited. On Linux `--screen` captures the whole private display instead (pop-up windows included). Run `$S settle` first: an element exists (and `wait` passes) as soon as it starts fading in. A tap leaves the pointer where it was, so hover tooltips can show; move it away with `$S input '[{"type":"move","x":5,"y":900}]'`.
- `$S record <dir> [--seconds 3] [--fps 30]`: the window's presented frames as `frame-NNNNN.png` (a still proves no motion; a recording or `metrics.jsonl` does).
- `$S eval '<async function body>'`: runs in the host with `api` (the main window's desktop API, `window.desktop`), `windows`, `platform` (`host/platform`; `electron` names it too), `events` (the service→UI events, `main/api/events.ts`), `extra` (scratch state kept between calls) and `main` (the main services) in scope; `require` is unavailable, use `await import(…)`. Read state with it; never use it to stand in for the user path being tested.
- Logs: the run folder's `host.log` (host, engine and services), `metrics.jsonl` (frame and commit timings), the run's `data/logs/`. `stop` copies them into the evidence folder's `run-logs/`.

## Driving

Input goes through Rune's real input paths (`/control/input`, Rune script events), into the window even while it is hidden, without the real pointer or keyboard; on Linux, events on a shown web view are delivered to that view.

- `$S tap (--role|--label|--text|--key … [--nth <n>] | --x <x> --y <y>) [--double] [--secondary]`: needs exactly one visible, non-inert match; otherwise it prints `AMBIGUOUS_TARGET` or `NO_TARGET` with candidates and exits 2.
- `$S type --text <text> [--paste] [--enter]`: types into the focused field (tap it first). Text over 40 characters, or `--paste`, goes in as one paste. `--enter` sends Enter as its own event after the text has landed (in one batch it can fire mid-typing).
- `$S key <name> [--cmd] [--shift] [--alt] [--ctrl]`: `Enter`, `Escape`, `Tab`, `Backspace`, `ArrowDown`, … `--cmd` is the primary modifier (Ctrl off macOS): `$S key k --cmd`.
- `$S wait (--role|--label|--text|--key …) [--gone] [--timeout 10000]`: until a match appears (or none is left); exits 2 on timeout. A reply landing is `$S wait --key chat-row:assistant --timeout 90000`.
- `$S settle [--quiet 500] [--ignore <key part>]`: until nothing interactive moves, fades or changes text for `--quiet` ms.
- `$S desktop` (Linux): what the copy put on its stand-in desktop: bound global shortcuts (id, description, trigger), notifications (summary, body, actions), tray items with their live menus, keyring items. `$S desktop shortcut Ctrl+Shift+Y` (or a shortcut id) presses a bound global shortcut as the portal does (Activated, then Deactivated), so a global shortcut is proven without the real keyboard or `hyprctl`; `$S desktop notification <id> [--action <key>]` clicks a notification (its default action unless named); `$S desktop tray [--click <menu label>]` activates the tray icon or picks a menu item. `$S desktop file-dialog <path>...` queues the answer to the next open/save file dialog (the portal's FileChooser stand-in; one call per dialog, answered in order, cancelled when none is queued), so Save as, Download and Attach files are proven end to end; `fileDialogs` in `$S desktop` lists each dialog asked for and its answer. `desktop.log` in the run folder has the bus's and stand-ins' own errors.
- `$S input '<events>'`: any Rune script events, each `{type, key | x,y, t (seconds from now), …}`: `tap`, `double-click`, `secondary-click`, `move`, `down`, `up`, `drag` (`dx`, `dy`, `dur`), `scroll` (an eased swipe: `dx`, `dy`, `dur`; content moves by `dy` points, so positive `dy` shows what is above and negative what is below), `wheel`, `type` (`text`, `every`), `key` (`name`, modifiers), `paste` (`{"paste": "text"}`), `file-dialog` (`path`/`paths`), `menu-pick`. The command returns once the last event is due.

## Restarting and state

`$S restart` quits the copy the way the app quits, then starts it again on the same data, home, account and evidence folder: the check for state surviving a restart. `start --keep-data` (with `--email`) does the same from a stopped run.

To put fixture state in place, rewrite the run folder's `data/ui-state.json` atomically while the copy runs: the store watches it and broadcasts the change. Theme, onboarding and other UI state live there.

## Evidence

Save proof in the run's `evidenceDir` (`~/.stella/outputs/verify-stella/rune-<name>-<time>/`; `STELLA_VERIFY_EVIDENCE_DIR` overrides the root): `shot` and `record` default to it, and it outlives the run folder, worktrees and `stop`. A painted window alone proves nothing: show the user action and its result, and read mutations back through visible state, a restart, or the run's data.

## Performance

Installed Stella runs the UI in production mode; test copies run development mode (React's checks, slower) unless `STELLA_RUNE_UI_MODE=production`. `bun packages/desktop-rune/scripts/perf.ts` runs repeatable scenarios (launch, scroll, stream, viewers, detach, settings, idle) through `session.ts` in production mode, on the pinned engine unless `BIN` names another; `scripts/launch-probe.ts` profiles the host's main thread during a launch; `STELLA_RUNE_BOOT_TRACE=1` logs boot marks. Lavapipe timings show CPU cost, not the user's frame rate: frame pacing and refresh-rate claims need `--show` on real hardware (or `STELLA_RUNE_VK_ICD` naming the real GPU's Vulkan driver on the private display, for GPU memory and cost).

## Stopping

`$S stop` asks the app to quit, then stops exactly the processes the run started (its sway, session bus and stand-in desktop, the engine or headless host, and their children) and deletes a borrowed Claude login. It then copies the run's logs into the evidence folder (`run-logs/`) and deletes the run folder; `stop --keep-data` keeps it (data, logs, `last-run.json`) for a later `start --keep-data` or inspection. `restart` keeps it by itself. Stop the copy before deleting the checkout, from a `trap … EXIT` in scripts.

## Platform notes

- **Linux.** Needs `dbus-daemon` for the private session bus (or `--real-desktop`), `bwrap` for the home jail, `unzip` for the pinned engine and `grim` for `--screen`. sway comes from the system or `scripts/fetch-sway.sh` (sway, wlroots and libliftoff unpacked into `~/.cache/stella-verify/sway` without root). `--show` on Hyprland opens a floating window without focus at `POS="x y"`. Video and audio in web views need `gst-plugins-good` and `gst-libav`; `GST_*` variables pass through to the copy.
- **macOS.** Global shortcuts, notifications and the menu-bar item are the system's own (no stand-in desktop): a copy's global shortcuts are live on the user's keyboard while it runs. The pinned engine is the signed `Stella.app` with Stella's own bundle identity, and a copy started from an agent's shell has its privacy prompts charged to the app responsible for that shell (usually the user's Stella). Either way, microphone, screen-recording and accessibility prompts and grants are not isolated from the user's Stella: Rune has no equivalent of the Electron harness's `--own-app-identity` yet. Socket paths cap at 104 bytes, which is why runs live in `/tmp/srr-<uid>/sr-<name>`. Computer use, dictation fallback and Record screen need the Mac.
- **Windows.** No home jail: absolute real-home paths reach the user's files. Global shortcuts, toasts and the tray icon are the user's own desktop's. `USERPROFILE` is the run's home. The window opens on the user's desktop, inactive.
- **Headless.** `--headless` boots the host's services with no engine and no window (`host/services/headless.ts`): a second computer on the same account, or a saved-values approver, for cross-device claims.
