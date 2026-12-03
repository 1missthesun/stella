# Desktop onboarding

First run is a chat-style walkthrough (`global/onboarding/chat/OnboardingChat.tsx`, steps in `onboarding-chat-flow.ts`, cards in `chat/cards/`). It runs without an account: the desktop works signed out (a local chat), and signing in is optional for local use but needed for account-backed services such as cloud chat, account Drive and Email. A phone can also [link directly to a computer](mobile-direct-link.md) without an account.

## Steps

Two steps, `signin` then `extras`; **Skip setup** leaves at any point.

- **signin** (`cards/SignInCard.tsx`, logic `cards/use-sign-in-card.ts`), titled "Stella is ready" ("Free to start, no subscription needed"). Rows: **Stella** (Starter AI; opens Stella sign-in when it isn't available yet), **Claude Code** (installs the CLI with progress when missing, then signs in), **ChatGPT** (browser sign-in, "Stella connects automatically when you finish"), and **Gemini** when Antigravity is available; the row in use reads "In use". Lead line: "Have Claude, ChatGPT, or Gemini? Connect it for $0 extra…". Actions: **Start chatting** (goes straight into the chat), **Set up extras** (next step), **Use an API key** (provider select plus key; routes the assistant to that provider's default model), **Sign in to Stella** while signed out. Once per install, when the account has no pick yet and Claude Code is installed and signed in, it switches to Claude Code (`stella-onboarding-engine-default-decided`); otherwise leaving the step with nothing chosen picks the first usable of Stella, Claude, ChatGPT, Gemini, API key. A self-hosted server shows its own heading and **Continue**.
- **extras** (`cards/ExtrasCard.tsx`), "Extras" ("None of these are required…"): **Connect Gmail** when signed in to a Stella account, **Stella for Chrome** (Get extension), and on macOS **Accessibility** and **Screen Recording** (Enable, with a Restart Stella hint for screen access); "All of this lives in Settings too." **Start chatting** finishes.

Progress and answers persist in ui-state `stella-onboarding-chat-progress`, so a reload resumes; someone part-way through the old ten-step setup resumes at the step that replaced theirs (capabilities, selfmod, memory → signin; foundVia, gmail, theme, phone, quickstart → extras). Completion is `stella-onboarding-complete` in ui-state. Settings › General › **Onboarding › Replay** runs it again ("Your data stays"). New desktop installs follow the system light/dark setting; Theme is in the account menu.

After use, one one-time nudge (`features/nudges/`, ui-state `stella:usage-nudges`): "Stella is on your phone too" in the [bell](./notifications.md) on a second day with a reply, or after 6 replies (its action opens the phone dialog; dismissing ends it). Only where phone access exists and after onboarding. Installs that finished the old setup start with it done. The former "How did you find Stella?" nudge is gone.

## Signed out

A signed-out desktop always opens a local chat (`local_…`) with **Sign in** at the top right (no banner), never a sign-in screen: on a fresh install, after Skip setup, on reopening, and after signing out (which also offers the sign-in dialog with the remembered account, `global/auth/RememberedAccountSignIn.tsx`). Picking a Stella model while signed out (the AI button, the composer picker, @Stella, Image) opens the sign-in dialog and applies the pick after sign-in (`global/auth/sign-in-then.ts`). On the website a signed-out send is held until sign-in; see [web](web.md). Signing in moves the local work into the account without asking: the local chat is added to the end of the account's chat and Memory starts syncing; nothing in the account is replaced (`global/local-mode/SignedOutLocalSync.tsx`). A self-hosted install pairs with its server instead.

## Driving it

- Fresh install: `session.ts start --account signed-out --first-run`. With an account: `--first-run` alone (the account is minted, onboarding still runs). Without `--first-run` the run is seeded complete (`stella-onboarding-complete` in `data/ui-state.json`, `onboardingCompleted` in `data/preferences.json`).
- Arrival at a size: start with `W=<w> H=<h>` (default 1400×940) or `--default-size`; a mid-flow `$S restart` lands on the saved step as a first open would.
- Reduced motion: Settings › General › Motion › **Reduce motion** › On, or the OS setting with Motion on System.
- Missing Claude Code: start with `STELLA_CLAUDE_CLI_PATH=/nonexistent/claude`.
- A `--claude-login host` run seeds the Claude Code engine and hides first-run engine defaults; to see them, write `{}` to the run's `data/preferences.json` and `$S restart`.
- In an isolated test copy, external sign-in or extension URLs are recorded in `host.log`, not opened in the user’s browser. For first-run success, choose **Start chatting**, send on Starter AI and require a reply; connecting a provider is not a prerequisite.

## Gotchas

- Onboarding-complete is per install, not per account.
- Trigger the phone nudge without many real turns: edit `stella:usage-nudges` in the run's `data/ui-state.json` (`replies`, `days`, `nudges.phoneApp`), which the app picks up live.
- Anonymous counts from a test copy go to the dev dataset (`stella_anonymous_counts_dev`); check that yours arrived with the metrics CLI (private repo `1missthesun/metrics`, checkout `~/Projects/metrics` on omarchy): `node bin/metrics.mjs stella events --dev --today` lists the newest installs' raw events.
- Phone sign-in needs no codes: the phone signs in to the same account (see [mobile account](./mobile-account-pairing.md)). The QR and code under Settings › Account › Devices are the separate direct device link.
