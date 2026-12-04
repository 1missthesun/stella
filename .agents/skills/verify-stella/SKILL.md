---
name: verify-stella
description: Prove a change to Stella itself works in the real product (Rune desktop, Views, cloud turns, iOS Simulator) using isolated test copies and dev test accounts.
---

# Verify Stella (CLI index)

Run from repo root (`stella-v2` or a worktree with `bun run deps desktop` + `.dev.vars`). Never target `~/.stella` or the installed app; save evidence under `~/.stella/outputs/verify-stella/`. Pass `--help` to any script for full flags.

- **Desktop Rune (`packages/desktop-rune/scripts/session.ts`):** `start` (`--account pro|signed-out --first-run`, pinned engine for host, main and UI work; `--engine build`, after `cargo build --release` in `packages/desktop-rune/engine`, whenever a compiled engine input changes, including `engine/` and the sibling `p2p/` crate), `elements`, `tap`, `type`, `wait`, `settle`, `shot <file>`, `eval`, `restart`, `stop`. Views: `STELLA_DATA_DIR="$(... dir)/data" bun packages/views/scripts/check.ts <file.view.tsx>`.
- **A test copy never sees the user's own files.** Its agent gets the run's own home with empty Desktop/Documents/Downloads/Music/Pictures, so "my Downloads" in a copy is the run's (Linux: bwrap shows the run home at the real home path and hides /tmp, other disks, the Docker socket and session sockets; macOS: sandbox-exec, the real home reads as "Operation not permitted"). Only the checkout, evidence folder, shared caches and tools (`homeShared` in `info`) are there by real path. A proof that needs a file (a demo video, a document) puts a non-personal fixture there on purpose: `cp <file> "$(bun packages/desktop-rune/scripts/session.ts dir)/home/Downloads/"`; never copy the user's own files in, and never answer `desktop file-dialog` with paths outside the run. Never turn the jail off (`STELLA_VERIFY_HOME_JAIL=0`) for a copy an AI drives.
- **Cloud (`.agents/skills/verify-stella/`):** `node cloud-turn.mjs --prompt "…"` (headless dev turn), `node scripts/backend-call.mjs call|view|history …`, `bun scripts/upload-drive-fixtures.ts`.
- **iOS Simulator (`scripts/`):** `control-stella-ios.sh boot|build|sign-in|…` (slim profile `ios-sim-profile.json`; Mac only), `xcodebuildmcp-stella-ios.sh`, `mobile-test-session.mjs` (Mobile Rune `STELLA_OTT`).
- **Isolation & setup (`scripts/`, `cli/`):** `isolated-session.mjs [--keyring] -- <cmd>`, `reap-staged-processes.mjs`, `fetch-sway.sh`, `install-stella-skill.sh`; shared libs in `cli/{dev-vars,isolation,process-safety}.mjs`.
- **Latency (`scripts/`):** `latency-bench.mjs`, `latency-task.mjs`, `latency-drive.ts`, `latency-web-prewarm.mjs`.
