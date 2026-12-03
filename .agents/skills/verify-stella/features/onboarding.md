# Desktop onboarding

First run is a chat-style walkthrough (`global/onboarding/chat/OnboardingChat.tsx`, steps in `onboarding-chat-flow.ts`, cards in `chat/cards/`). It runs without an account: the desktop works signed out (a local chat), and signing in is optional for local use but needed for the cloud, the phone, Drive, email and apps.

## Steps

Two steps: **signin** ("Choose your AI", the first thing on launch: Stella on Starter AI is already in use, "Free to start, no subscription needed"; Claude Code, ChatGPT and Gemini each offer Connect, plus "Use an API key" and "Sign in to Stella"; **Start chatting** goes straight to the chat, **Set up extras** to the next step), then **extras** (one optional card: Connect Gmail when signed in to a Stella account, the Chrome extension, and on macOS Accessibility and Screen Recording; "Start chatting" goes straight into the chat). Progress and answers persist in ui-state, so a reload resumes; someone part-way through the old ten-step setup resumes at the step that replaced theirs (demos → signin, later steps → extras). New desktop installs follow the system light/dark setting; Theme lives in Settings and the top-bar menu.

After use, two one-time nudges (`features/nudges/`, state in ui-state `stella:usage-nudges`): "How did you find Stella?" above the composer after 3 finished replies (only when anonymous counts are on; one tap answers, ✕ counts as skipped), and the phone app in the bell on a second day with a reply, or after 6 replies (its action opens the phone dialog; dismissing ends it). One per app run. Installs that finished the old setup start with both done.

A signed-out desktop always opens a local chat (`local_…`) with Sign in at the top right (no banner), never a sign-in screen: on a fresh install, after "Skip setup", on reopening, and after signing out (which also offers the sign-in dialog with the remembered account, `auth/RememberedAccountSignIn.tsx`). Picking a Stella model while signed out (Models menu, composer picker, @Stella, Image) opens the dialog and applies the pick after sign-in. Only the web shows a full-page sign-in (`SignInScreen`; a browser has no local chat); signing in later asks keep-local or sync (`SignedOutLocalChoice`), and sync imports the local chat's text. A self-hosted install pairs with its server instead.

## Driving it

- Fresh install: `$S start --account signed-out --first-run`. With an account: `--first-run` alone (the account is minted, onboarding still runs). The first chat opens with Stella's welcome and the Meet Stella guide (`features/welcome/`).
- The check that matters: tap **Start chatting**, send a message, require Stella's reply (`$S wait --key chat-row:assistant`). Starter AI answers without sign-in; see the skill's "First run and Starter AI" for dev's signed-out cap.
- Arrival at a size: start with `W=<w> H=<h>`; progress survives `$S restart` and the step lands like a first open.
- Missing Claude Code: launch with a `PATH` without mise and `~/.local/bin`, or `STELLA_CLAUDE_CLI_PATH=/nonexistent/claude`.
- A `--claude-login` run seeds the Claude Code engine and hides first-run engine defaults; to see them, write `{}` to the run's `data/preferences.json` and `$S restart`.
- External sign-ins (Connect, Gmail, Google) are logged to the run's `host.log`, never opened in the user's browser; never sign in with the user's accounts.

## Gotchas

- Onboarding-complete is per install, not per account.
- Trigger the nudges without many real turns: edit `stella:usage-nudges` in the run's `data/ui-state.json` (`replies`, `days`), which the app picks up live.
- Anonymous counts from a test copy go to the dev dataset (`stella_anonymous_counts_dev`); check that yours arrived with the metrics CLI (private repo `1missthesun/metrics`, checkout `~/Projects/metrics` on omarchy): `node bin/metrics.mjs stella events --dev --today` lists the newest installs' raw events.
- Phone pairing has no codes or QR any more: the phone signs in to the same account (see [mobile account](./mobile-account-pairing.md)).
