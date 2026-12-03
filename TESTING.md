# Stella v2 local testing

**Agents:** verify through `.agents/skills/verify-stella/SKILL.md`. Its test
copies are isolated (their own data, display, browser bridge, ports and Claude
config); never start the app on the user's real `~/.stella`, account and
conversations. The repo has no unit tests; don't add any. Backend changes are
tested on your own Preview ("Test accounts" below, and DEPLOY.md, "Previews").
The desktop fetches its prompts from the backend, so prompt changes need one too.

This repository is a local v2 test surface. It intentionally shares the
production `com.stella.app` bundle ID with Stella v1, so keep the two apps
separate and **never replace `/Applications/Stella.app`**.

## Development mode

Stella runs from source: the native engine (`stella-engine`, pinned in
`packages/desktop/launcher.json`) starts the Bun UI host
(`packages/desktop-rune/host`), which runs the main services
(`packages/desktop-rune/main`) and draws the interface
(`packages/desktop-rune/ui`); the runtime is a separate Bun process running
`packages/runtime` TypeScript. There is no dev server or build step: interface
edits swap into the window, runtime edits restart the runtime when it is idle,
and host or main edits apply on the next launch.

`packages/desktop-rune/scripts/session.ts` starts an isolated test copy on a
private headless compositor and drives it (`start`, `shot`, `eval`, `tap`,
`type`, `stop`); the verify-stella skill
(`references/desktop-rune.md`) covers it. It runs the pinned engine by default,
so host, main and interface changes need no Rust build; build the engine only
when the change is under `packages/desktop-rune/engine` (on omarchy, `cargo`
shares compiled crates across worktrees, so a new worktree compiles only the
engine crate itself).

## Test accounts

Launch an isolated test copy with a signed-in paid account (from
`packages/desktop-rune`):

```sh
bun scripts/session.ts start --account pro
```

The harness targets `STELLA_BACKEND_URL` (default: the dev cloud-builder
worker, `https://stella-v2-cloud-builder-dev.fromyou.workers.dev`). To test a
backend change, point it at your own Preview instead of deploying dev:
`cd workers/cloud-builder && env -u CLOUDFLARE_API_TOKEN bun run preview -- up --name <name>`
prints the URL to export as `STELLA_BACKEND_URL`, and `preview -- down` removes
it. DEPLOY.md, "Previews", covers what a Preview isolates and its limits. It reads
`STELLA_ADMIN_API_SECRET` from the environment or the gitignored
`workers/cloud-builder/.dev.vars`. For another client, mint a session
directly:

```sh
curl -sS -X POST \
  -H "Authorization: Bearer $STELLA_ADMIN_API_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"email":"agent-manual@test.stella.local","plan":"pro","usageMode":"unlimited"}' \
  "$STELLA_BACKEND_URL/api/admin/test-accounts/session"
```

The dev deployment has `STELLA_TEST_ACCOUNTS=1`; production never does. The
route accepts only addresses ending in `@test.stella.local`.

Of the credentials it returns, only `token` runs out in practice. It is the
JWT for API calls and conversation sockets, and it expires 15 minutes after
minting. After that calls get HTTP 401, for example `{"error":"Your sign-in
expired. Sign in again to continue."}` from `/conversations/<id>/history` and
`{"error":{"code":"unauthorized","message":"Sign in to send messages."}}` from
`/turns`. That means the JWT expired, not that the account was signed out. Get a fresh one from the session
(`curl -H "Authorization: Bearer $SESSION_TOKEN" "$STELLA_BACKEND_URL/api/auth/token"`
returns `{"token"}`), or mint again with the same email. `sessionToken` is the
session a client keeps and renews while in use. `oneTimeToken` is single-use
for 3 minutes (iOS sign-in only). The verify tools already handle this:
`session.ts` gives the app the session, and the app renews its own
JWT; `cloud-turn.mjs` renews before 15 minutes and on a 401; `backend-call.mjs`
mints per call.

The iOS dev build signs into a test account through the same route:

```sh
.agents/skills/verify-stella/scripts/control-stella-ios.sh sign-in --plan pro
```

The response also carries a three-minute, single-use `oneTimeToken`. The helper
opens `stella-mobile://dev-test-session?ott=…` in the booted Simulator, and the
app exchanges it through Better Auth's one-time-token verify, the same exchange
its OAuth callbacks use. The app refuses the link outside a development build
(`__DEV__`), against any backend other than dev, and for any account outside
`@test.stella.local` (it signs that session straight back out). Production
never mints the token because it has no test-accounts route.

## Installed builds

Desktop ships only through the native launchers in `launcher/macos`,
`launcher/windows`, and `launcher/linux`. A launcher installs its managed
runtimes and a checkout of this source tree, then runs it from
source on the pinned engine with `STELLA_LAUNCHER=1`, which gives the run
Stella's own name, user data and `~/.stella` home. There is no packaged build or
separate updater feed: updates arrive as app source changes and are applied
from the in-app Update card.

Because of that, `app.isPackaged` is false in the installed product as well as
in a checkout, and nothing may use it to ask "am I the shipped app". The one
answer lives in `packages/desktop-rune/main/app-identity.ts`
(`resolveAppInstall`, `isInstalledProduct`, `isDeveloperInstance`,
`isDevHarness`), derived from `STELLA_LAUNCHER=1` and `STELLA_DEV_HARNESS=1`.
Call it instead of adding a predicate. What it deliberately does not answer:
whether the app runs from source (always true), and the renderer's build mode
(`resolveRendererBuildMode`, overridable with `STELLA_RENDERER_MODE`, which is
what `import.meta.env.DEV` reflects).
