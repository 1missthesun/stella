# Mobile shell and authentication

The phone app on master is the React Native/Expo app in `packages/mobile` (`com.stella.mobile` on the App Store, `com.fromyou.stella` on Google Play; iOS and Android share one source). Routes are Expo Router files under `packages/mobile/app`, shared code under `packages/mobile/src`. Paths below are relative to `packages/mobile` unless they say otherwise. The Rune phone app on a separate branch is a different app; see [Stella Rune on the phone](./mobile-rune.md).

## Which build has what

Phone behaviour depends on the binary as well as the JS, because an OTA update can reach an older store binary but cannot add native code or turn on a native capability.

| Gate | Where it is decided | What it changes |
|---|---|---|
| Backend configured | `src/config/env.ts` `hasMobileConfig` (`EXPO_PUBLIC_STELLA_BACKEND_URL`, or a self-hosted launch server) | Without it, `app/index.tsx` shows the missing-config screen and nothing else runs. |
| `self-host-servers` native capability | `src/lib/native-capabilities.ts`, read from the config compiled into the binary (`app.json` `extra.nativeCapabilities`; dev builds can add more with `EXPO_PUBLIC_STELLA_NATIVE_CAPABILITIES`) | The signed-out Welcome screen, Connect your own server (`/connect-server`, `/pair`), the Server row in Account. On master since the 1.0.47 binary (2026-10-13). Without it, a signed-out launch goes straight to the chat and `/welcome` redirects to `/login`. |
| Direct device link module | `modules/stella-p2p/index.ts` `stellaP2pAvailable` (the `StellaP2p` native module is in the binary) | "Use your computer's Stella" (`/p2p`) and the signed-out landing on a paired computer. In the 1.0.49 binary (version bumped for the store on 2026-11-28); an older binary hides it. |
| Development build | `__DEV__`, `src/lib/dev-test-session.ts` | Only development builds accept `stella-mobile://dev-test-session`. |
| Server features | `src/lib/server-features.ts` `currentServerFeatures()` | A self-hosted server can turn off push, billing, realtime voice and similar; hosted Stella has them on. |
| Wide layout | `src/lib/bottom-bar.ts` `useWideLayout()`: window width ≥ 920 pt (iPad landscape; `supportsTablet` is on) | A permanent sidebar instead of the bottom bar and drawers (see Navigation). |
| Platform | `Platform.OS` checks and `*.ios.tsx` files | Apple sign-in, CarPlay, widgets and native ask replies are iOS only; see the per-feature notes. |

`bun run release:target` (`scripts/resolve-public-mobile-builds.ts`) reports which build is live in each store, with its commit and runtime fingerprint. Check it before calling something "shipped": a master commit is not on phones until a store build or an OTA update for that runtime carries it.

## Sub-features

- `mobile-startup`: `app/_layout.tsx` holds the splash until fonts, navigation, the session, stored preferences (AI consent, mute, voice, onboarding, last tab) and the cloud conversation authority are ready, waiting at most 2.5 s for the authority. A render crash shows a boot-error screen with **Try again** (`ErrorBoundary`, breadcrumb kept in AsyncStorage). `ServerStatusGate` wraps everything for self-hosted servers.
- `mobile-signed-out-landing`: where a launch with no account goes (below).
- `mobile-login`: `app/(auth)/login.tsx`.
- `mobile-test-sign-in`: `app/dev-test-session.tsx`, `src/lib/dev-test-session.ts`.
- `mobile-ai-consent`: `src/components/AiConsentModal.tsx`, shown over the main shell until accepted.
- `mobile-onboarding`: `app/onboarding.tsx`, `src/components/onboarding/`.
- `mobile-navigation`: `app/(main)/_layout.tsx`, `app/(main)/(tabs)/_layout.tsx`.

## Signed out

There is no anonymous account: an old guest (anonymous) session is signed out at launch (`_layout.tsx`, `src/lib/guest-mode.ts`). A signed-out phone can still open the app and type; what it lands on depends on the build:

1. A self-hosted launch server goes to `/connect-server` with reason `signed-out`.
2. A phone that has paired a computer over the direct link opens that computer's chat (`/p2p/<id>`) or its computers list (`/p2p`). See [Phone direct link](./mobile-direct-link.md).
3. With the `self-host-servers` capability: **Welcome** (`app/(auth)/welcome.tsx`), "Hi, I'm Stella" with **Use Stella** (into the chat), **Use your computer's Stella** (only with the direct-link module) and **Connect your own server** with the hint "Running Stella on your own Cloudflare account? Pair this phone with it."
4. Otherwise straight into the chat.

In the chat signed out, the composer works but a send is held: it shows the composer notice **Sign in to keep going for free** ("No AI subscription needed. Your message sends as soon as you're in.") and sends the held draft once the account is ready (`app/(main)/(tabs)/chat.tsx` `submitSignedOutTrial`). The Account drawer shows a **Sign in** row ("Sign in to Stella") at its top.

## Login screen

`app/(auth)/login.tsx`: "Your assistant, pocket-sized." with "Use Apple, Google, or the email you use on your computer."

- **Continue with Apple** is shown on iOS only (native `expo-apple-authentication` with a hashed nonce).
- **Continue with Google** goes through better-auth social sign-in in the system web-auth sheet (`expo-web-browser`, `src/lib/native-auth-client.ts`).
- **or use email** sends a sign-in link ("Check your inbox and tap the link — you'll be signed in automatically."), with **Resend** and **Use a different email**.
- Legal line links to Terms and Privacy Policy.

There is no **Continue without signing in** control (`continue-without-signing-in-button` is gone); the signed-out route into the app is Welcome's **Use Stella**.

## After sign-in

- Push registration runs only when the server has push (`currentServerFeatures().push`) and only on a real device (`src/lib/notifications.ts` returns early when `!Device.isDevice`).
- A signed-in account that has not finished onboarding on this device goes to `/onboarding`. Onboarding progress and completion are device-local (`src/lib/onboarding.ts`, AsyncStorage keys `stella-mobile:onboarding-seen` / `-progress`), so a fresh account on a reused simulator skips it.
- Onboarding is a chat-shaped walkthrough with a **Step N of M** progress label and **Skip** ("Skip introduction"). Steps in order: `hello` ("Show me"), `showcase`, `computer` (skipped when this phone already chose a computer or the account has one: `use-computer-step.ts`), `account`, `gmail` (**Connect Gmail** / **Not now**), `theme`, `ready` (starter prompts and **Start chatting**). The composer under it ("Or just ask me something") hands its text to the main chat.
- The main shell then asks for AI consent if this device has not given it. Declining tears down push, signs out and goes to `/login`.
- The app reopens on the last main place (`src/lib/last-main-tab.ts`).

## Navigation (master)

Places: **Chat, Schedule, Email, Apps, Files**, plus Account (settings). Routes: `/chat`, `/schedule`, `/apps`, `/email` (a pushed page inside the Apps stack), `/files`, `/settings`, `/cloud-home`, `/engine-accounts`.

Phone width (under 920 pt):

- A bottom bar with **Chat, Schedule, Apps, Files** (`src/components/BottomBar.tsx`); it fades away while the keyboard is up. Email has no tab: it is the **Email** entry at the top of Apps (when the Email feature is on for the account) and pushes onto the Apps stack; the bar keeps Apps selected.
- Top left on a bar place is a person button, "Account", which opens the Account drawer from the left (`AccountPanel` → `SettingsContent`); on a pushed page it becomes Back.
- On Chat only: the Stella status header in the top bar's middle (opens the activity menu of running work) and a gear, "Chat settings", that opens the chat settings drawer from the right (`ChatSettingsPanel`). Both drawers also open by swiping from the edge (`src/components/sidebar/DrawerStage.tsx`).
- Re-tapping the current tab pops a pushed page inside it back to the tab's root; switching away and back to a tab resumes the page it was on.

Wide (920 pt and up): a 320 pt sidebar (`src/components/sidebar/SidebarPanel.tsx`) lists **Files, Apps, Email, Schedule, Chat** bottom-up (Email only when on, with an unseen badge), with the account entry; `/settings` renders Settings as a page. On a phone width `/settings` redirects to Chat and opens the Account drawer.

## Driving it

Preconditions: [iOS infrastructure](./ios.md) `doctor`, `stage`, `boot`, `build`, and for an authenticated state `sign-in`.

- **Startup.** Capture `frame` right after launch and after settling; require the splash to resolve to Welcome, Login, onboarding, a direct-link computer, or the main shell, and say which build gates explain it.
- **Signed-out landing.** From a signed-out app (sign out first, or `uninstall` and reinstall a device you own), capture Welcome and its buttons. Tap **Use Stella**, type, send, and require the held-send notice with the draft kept, not an AI reply.
- **Signed in.** `sign-in --plan pro`, then require onboarding or the main shell. Read the account back in the Account drawer (name and email under **Account**; Subscription shows **Current plan**).
- **Interactive login.** Apple and Google sheets usually cannot complete in Simulator; capture the screen and the sheet it opens and report completion as blocked. The test-account path proves an authenticated session, not those flows.
- **Onboarding.** For a first-run claim, `app-status` and `frame` first; a device that finished onboarding never shows it again. Advance one card at a time and require **Start chatting** (or Skip) to reach Chat.
- **Navigation.** Tap each bottom-bar tab and the Apps → Email entry from a fresh snapshot; open both drawers with their buttons and by edge swipe; capture each selected state. A wide-layout claim needs an iPad simulator in landscape.
- **Logs.** `logs` after a blank screen, redirect loop or native crash.

## Gotchas

- Stored session, onboarding progress, last tab and a direct-link pairing all change the first route.
- Credentials never go in artifacts. The test account's email and owner id are identifiers and may be reported; the one-time token never may.
- A test account you minted stays on the dev backend: delete it through Account → **Delete account** when done, and only your own.
- OAuth sheets and the keyboard move controls; take a new snapshot after each.
