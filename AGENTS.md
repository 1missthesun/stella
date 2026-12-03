# Agent notes for Stella (github.com/1missthesun/stella; local checkouts keep the folder name stella-v2)

## Product overview

Stella is an AI personal assistant available on desktop, in the browser, and on
mobile platforms. Unlike chatbots organized around many chats or threads,
Stella is primarily one long-running chat experience, with the occasional
option to create a new or separate chat. Stella acts as an orchestrator and
does not perform work directly. It spawns agents to perform work either locally
on the user's computer or in the cloud. All agents run in the background, so
Stella is always able to respond without being blocked.

## Ground rules for agents

Each of these comes from agents repeatedly getting it wrong. Follow them
without asking.

- **No unit tests.** Don't write, update or run them, even when a brief asks;
  this rule wins. Typecheck every project you touched (`packages/runtime`
  included), then prove the change in the real product:
  `.agents/skills/verify-stella/SKILL.md` (desktop and iOS) and
  `.agents/skills/verify-stella/cloud-turn.mjs` (cloud turns).
- **Your own worktree.** `git fetch origin && git worktree add <path> -b <branch> origin/master`.
  Other agents share the main checkout, and it may be behind: judge what master
  contains from origin/master or your fresh worktree, never from it. Fetch and
  rebase before you push, and stage only your own files.
- **Install only what your work needs:** `bun run deps <kind>` in the
  worktree. `runtime` (runtime, agent), `backend` (workers, executor,
  Previews), `desktop` (the Rune desktop app, verify-stella desktop), `mobile`,
  `website`, or `full` (CI-equivalent; `*:lint:promises`, releases). Kinds
  combine and add to what is installed; `check:generated` needs
  `desktop backend`. Bun hardlinks packages from its global cache, so a
  worktree costs ~10-90 MB of real disk: don't symlink `node_modules` from
  another checkout. Changed a `package.json`? Run `bun install
  --lockfile-only` first.
- **Evidence outside the worktree.** Screenshots and recordings go in
  `~/.stella/outputs/<task>/` (the verify harness's `evidenceDir`) or the
  Drive. Removing a worktree deletes what is in it.
- **Backend changes go to your own Preview** (`bun run preview -- up` in
  `workers/cloud-builder`; DEPLOY.md, "Previews"). A Preview cannot start
  agent containers; claims about those go to dev: deploying dev needs no go-ahead, but only from a tree that
  contains origin/master (`deploy:dev` refuses anything else), and you say so
  in your report. Prod only when asked.
- **Some pushes publish to prod.** A master push touching `packages/native/`
  publishes new native helpers to every install; get the go-ahead first.
  stella-browser pushes go to a dev channel; prod moves only through
  `promote-stella-browser.yml` (DEPLOY.md).
- **Shared machine resources.** The user's Chrome extension pairs with one
  Stella at a time: verify with `--browser-extension`, never
  `--browser-bridge shared` without asking. Linux test windows go to a
  private headless compositor (the harness default). The Mac runs one iOS simulator at a
  time. The verify harness keeps one run per checkout; `STELLA_VERIFY_RUN=<name>`
  gives you your own. On omarchy, builds, headless browsers and video renders
  go through shared lanes (its `omarchy-swarm` skill): plain `cargo` shares
  compiled crates across worktrees and queues compilers by memory pressure, so
  build in your own checkout with no shared `CARGO_TARGET_DIR` and no `-j`;
  scripts connect to the shared headless Chrome (`swarm-browser cdp`) instead
  of launching one; renders use the GPU lane (`uf export`, `swarm-render`).
- **Credentials.** A test instance borrows Claude Code only through
  `session launch --claude-login host` (access token only, deleted at
  cleanup). Never put a secret in a message or an ask card: collect a code,
  key or password with `request_secure_input` (sensitive field, with any
  sign-in link in its `detail`) and pass it with `use_secure_value`.
- **Bun 1.4.x.** CI, the workers, the sandbox image and the desktop runtime
  run 1.4.4 (the desktop's comes from `packages/desktop/launcher.json`, which
  overrides the launcher's built-in pin); `eas.json` still pins 1.4.0 so the
  mobile fingerprint stays matched to the store builds. Some shells default to
  an older bun; Stella's own is `~/.local/share/stella/runtimes/bun-<version>/bun`.
  EAS builds and OTAs need exactly the `eas.json` pin (`bun run eas:check-bun`
  in `packages/mobile`).
- **Comments are exceptions.** Prefer names, types and structure; keep only
  non-obvious external/platform/security constraints and public API
  contracts. No narration, history or TODOs; fix internal workarounds rather
  than explaining them. Agents copy what exists, so a comment explaining a
  workaround reads as permission for the next one.
- **Repo conventions.** Use `bun`, never `npm` or `pnpm`. Search with `rg` /
  `rg --files` first.
  Others work in this checkout alongside you: changes, staged files or commits
  you didn't make are theirs, so don't revert, incorporate or clean them up,
  and commit only your own files by explicit path (never `git add -A` or
  `git commit -am`). Prefer non-interactive git commands.
  Before working in one of the user's own checkouts (the Mac's
  `~/projects/stella-v2`, omarchy's `~/Projects/stella-v2`), fetch and
  fast-forward it to the latest master by default: work happens on several
  computers and one gets ahead of another. Never discard or rewrite the
  user's local work (no reset, clean, stash, switch or force); if the tree is
  dirty or has diverged, leave it and say what is in the way.

## Cloud agents: required environment

The clone plus `bun run deps <kind>` is enough to typecheck that kind's
projects (`full` matches `.github/workflows/ci.yml`). Anything that talks to a
live deployment needs these variables in the agent's environment. If a
`wrangler` command fails on auth, a missing one of these is the blocker;
report it rather than working around it.

Secrets (set in the agent platform's secret store, never committed):

- `CLOUDFLARE_API_TOKEN`: token with Workers Scripts and Durable Objects edit.
- `CLOUDFLARE_ACCOUNT_ID`: the Cloudflare account that owns the workers.
- `STELLA_ADMIN_API_SECRET`: the dev backend's admin bearer (test accounts).
  Export it, or put `STELLA_ADMIN_API_SECRET=...` in the gitignored
  `workers/cloud-builder/.dev.vars`, which the verify-stella scripts read.

The backend is the cloud-builder worker. Its dev URL is a public service
location, the same one source builds use for `VITE_STELLA_BACKEND_URL`:

```
STELLA_BACKEND_URL=https://stella-v2-cloud-builder-dev.fromyou.workers.dev
```

### Test accounts

Launch a Rune test copy with a signed-in Pro test account (from
`packages/desktop-rune`): `bun scripts/session.ts start --account pro`.
For other clients, use
`curl -sS -X POST -H "Authorization: Bearer $STELLA_ADMIN_API_SECRET" -H "Content-Type: application/json" -d '{"email":"agent-manual@test.stella.local","plan":"pro","usageMode":"unlimited"}' "$STELLA_BACKEND_URL/api/admin/test-accounts/session"`.
The dev backend has `STELLA_TEST_ACCOUNTS=1`; production never does. Test
emails must end in `@test.stella.local`. The response's `token` (a JWT) expires
after 15 minutes; a 401 "Your sign-in expired" or "Sign in to …" after that is
the JWT, not a signed-out account. Renew it with `GET /api/auth/token` and the
`sessionToken` (TESTING.md, "Test accounts").

Build and setup steps are not scripted beyond CI; do them as needed. Desktop
verification is documented in `TESTING.md` and driven through
`.agents/skills/verify-stella/SKILL.md` (on Linux each test window runs on
its own headless compositor). iOS verification runs on the Mac: an agent elsewhere
moves itself to the Mac for iOS work. It is unavailable from cloud
environments; treat that as a valid blocker. The iOS dev
build signs into a test account with `control-stella-ios.sh sign-in`.

## Learned User Preferences
- Keep heavy I/O and compute off the UI host's thread; 60fps / ~16ms per frame is the product bar for a smooth UI.
- When given another product's process as an example, apply the intent (for example renderer/main isolation), not that product's CI or import-graph scaffolding, unless asked.
- Uses `/poteto-mode` (pstack) for architecture and quality work.
- Wants a one-click Linux/Omarchy install path comparable to Windows, not a terminal-only flow.

## Learned Workspace Facts
- Stella (this repo: github.com/1missthesun/stella, formerly stella-v2) is the user's desktop product, drawn by its own native engine (Rune); it also has a mobile package.
- Linux development targets Omarchy (Arch + Hyprland).
- Desktop ships only through the native launchers (`launcher/{macos,windows,linux}`), which run the app from source; there is no installer packaging or separate updater.
- The UI host and the runtime worker are separate processes and stay so; heavy work pulled into the UI host is a known jank source.
- File previews (including CSV from `display:readFile`) must be capped or parsed off the UI thread; unbounded parse on the renderer is a known jank source.
