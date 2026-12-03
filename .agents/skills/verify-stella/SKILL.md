---
name: verify-stella
description: Prove a change to Stella itself works in the real product (Rune desktop, Views, cloud turns, iOS Simulator) using isolated test copies and dev test accounts.
---

# Verify Stella (CLI index)

Run from repo root (`stella-v2` or a worktree with `bun run deps desktop` + `.dev.vars`). Never target `~/.stella` or the installed app; save evidence under `~/.stella/outputs/verify-stella/`. Pass `--help` to any script for full flags.

- **Desktop Rune (`packages/desktop-rune/scripts/session.ts`):** `start` (`--account pro|signed-out --first-run`, pinned engine for host, main and UI work; `--engine build`, after `cargo build --release` in `packages/desktop-rune/engine`, whenever a compiled engine input changes, including `engine/` and the sibling `p2p/` crate), `elements`, `tap`, `type`, `wait`, `settle`, `shot <file>`, `eval`, `restart`, `stop`. Views: `STELLA_DATA_DIR="$(... dir)/data" bun packages/views/scripts/check.ts <file.view.tsx>`.
- **Cloud (`.agents/skills/verify-stella/`):** `node cloud-turn.mjs --prompt "…"` (headless dev turn), `node scripts/backend-call.mjs call|view|history …`, `bun scripts/upload-drive-fixtures.ts`.
- **iOS Simulator (`scripts/`):** `control-stella-ios.sh boot|build|sign-in|…` (slim profile `ios-sim-profile.json`; Mac only), `xcodebuildmcp-stella-ios.sh`, `mobile-test-session.mjs` (Mobile Rune `STELLA_OTT`).
- **Isolation & setup (`scripts/`, `cli/`):** `isolated-session.mjs [--keyring] -- <cmd>`, `reap-staged-processes.mjs`, `fetch-sway.sh`, `install-stella-skill.sh`; shared libs in `cli/{dev-vars,isolation,process-safety}.mjs`.
- **Latency (`scripts/`):** `latency-bench.mjs`, `latency-task.mjs`, `latency-drive.ts`, `latency-web-prewarm.mjs`.
