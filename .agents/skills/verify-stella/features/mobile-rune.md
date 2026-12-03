# Stella Rune on the phone (separate branch)

A phone app rebuilt on Stella's Rune engine lives in `packages/mobile-rune` on the separate branch `rune/mobile-p2p`. It is not the master store client: the phone app built from master is the React Native app in `packages/mobile`, which the other `mobile-*` notes describe. The branch's README describes its builds as a separate app, "Stella Rune" (`com.stella.rune`), that installs beside `com.stella.mobile`. Don't attribute what follows to the master phone app, and verify any claim about it on a build from that branch.

The branch's `packages/mobile-rune/README.md` is the reference for building, signing in, driving, OTA, diagnostics and the lag recorder; read it from the branch (`git show origin/rune/mobile-p2p:packages/mobile-rune/README.md`). Android work is on `rune/mobile-android`.

## How it differs from the master phone app

| | Master phone app (`packages/mobile`) | Stella Rune (`packages/mobile-rune`, branch) |
|---|---|---|
| UI | React Native/Expo, its own phone components | The desktop's Rune `ui/` drawn by the Rune engine (Metal on iOS, Vulkan on Android) with phone chrome in `ui/phone/`; text fields are native views laid over Rune's boxes |
| Places | Bottom bar Chat, Schedule, Apps, Files; Account drawer left, Chat settings drawer right; Email inside Apps | Same model (`ui/phone/nav.ts`: tabs chat, schedule, apps, files; drawers `account` and `chat-settings`); Email is `ui/phone/pages/email/` |
| Account | `SettingsContent.tsx` rows | `ui/phone/AccountPanel.tsx`, same rows plus **Share diagnostics** (off by default, per account and server) |
| URL schemes | `stella-mobile`, `stella` | `stella-rune`, `stella`; no Expo dev-client or `dev-test-session` route: dev builds sign in with the `STELLA_OTT` launch variable |
| Apple sign-in | Native on iOS | Native, falling back to Apple's web sign-in (no Sign in with Apple capability on `com.stella.rune`); not offered on Android |
| Updates | Expo OTA (`scripts/publish-ota.sh`, runtime fingerprint) | Its own signed OTA of `app.js` per native ABI (`scripts/ota.ts`, `dl.stella.sh/mobile-ota/...`) |
| Widgets, CarPlay, share extension | Yes (iOS widget and CarPlay; share on both) | Not yet ("Later" in its README) |
| Driving in Simulator | `control-stella-ios.sh` + XcodeBuildMCP | `scripts/build-ios.sh` and the dev-only `Documents/driver.txt` command file (`tap?x=&y=`, `type?text=`, `shot?name=`); don't `simctl openurl` a running app (an "Open in…?" prompt blocks input until reboot) |

Its branch code also migrates from the React Native app when installed as the same app (the README's Android release build uses the Play package `com.fromyou.stella`; the iOS `com.stella.rune` app is separate, so nothing carries over there): the first launch takes over that app's sessions, server list, chosen computer and direct-link pairing (`android/…/LegacyMigration.kt`, `ios/StellaRune/LegacyMigration.swift`), and `js/legacy-import.ts` re-queues its unsent messages under the same send ids.

## Verifying it

- Work from a checkout or worktree of `rune/mobile-p2p`, not master. The Mac's simulator rules in [iOS](./ios.md) (slim boot, device cap, cleanup) still apply; `control-stella-ios.sh boot` works for the device, but its `build`, `sign-in` and `open-url` target the master app (`com.stella.mobile`).
- Mint a test account with `.agents/skills/verify-stella/scripts/mobile-test-session.mjs [--plan pro] [--email …]`; its JSON `url` carries the one-time token as `ott=`. Pass that token (URL-decoded, never printed into a report) as `SIMCTL_CHILD_STELLA_OTT` at launch; it lasts about 3 minutes.
- Turn **Share diagnostics** on in the test account before relying on its reports or lag log.
- Report which branch commit and build you checked, and that it came from the Rune branch rather than master.
