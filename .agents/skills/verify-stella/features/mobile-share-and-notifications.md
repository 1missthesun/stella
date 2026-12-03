# Mobile sharing, links and notifications

How the master phone app (`packages/mobile`; paths relative to it) takes things in from the OS (share sheet, links, notifications) and hands things out (share sheet, widget, CarPlay).

## Links the app registers

Both URL schemes are in `app.json`: `stella-mobile` and `stella`. Expo Router maps `<scheme>://<path>` to the route of that path, so only the routes below do anything; anything else lands on `+not-found`, which sends a configured app back to `/`.

| Link | Route | Does |
|---|---|---|
| `stella-mobile://dev-test-session?ott=<token>` | `app/dev-test-session.tsx` | Development builds only: "Test-account sign-in" (the iOS helper's `sign-in`). Release, TestFlight and OTA builds refuse it on screen (`dev-test-session-refused`). |
| `stella://p2p?c=<code>` | `app/p2p/index.tsx` | Direct-link pairing confirm step ([direct link](./mobile-direct-link.md)). Needs the `StellaP2p` module. |
| `stella://pair?server=<origin>&code=<id>.<secret>` | `app/pair.tsx` → `/connect-server` | Self-hosted server pairing. Needs the `self-host-servers` capability, otherwise it goes to `/`. |
| `stella://connect?code=<code>` | `app/connect.tsx` | Finishes a Google connection started elsewhere (`integrations.finishConnect`), then alerts connected (with the email) or failed and returns to `/`. |
| `stella-mobile://chat`, `/schedule`, `/apps`, `/files`, `/email`, `/settings` | the main places | Open that place. |

There are no universal links (no associated domains). Binaries before the 1.0.47 store build (commit `13771a79c`, 2026-10-06) dropped every custom-scheme link under the CarPlay scene lifecycle; every current store binary has the fix.

## Share into Stella

The share extension comes from `expo-share-intent` (`app.json`): on iOS text, one web URL and up to five images; on Android `text/*` and `image/*` (several images too). `src/lib/share-intent-handler.tsx` turns a share into a pending share (text or URL, and files up to the chat attachment limit, videos marked as video) and dismisses to `/chat`, where the composer takes it as draft and attachments. Nothing is sent until the user sends.

## Notifications

Push needs a real device (`registerForPushNotifications` returns early when `!Device.isDevice`) and a server with push. Account → Notifications → **Allow push notifications** is a local mute (`src/lib/notifications-prefs.ts`): off, pushes still arrive but show nothing. Registration is per signed-in owner (`setPushDeliveryOwner`); signing out stops delivery to the old owner. Android gets channels per kind (`ensureAndroidChannels`).

| Kind | Buttons | A tap |
|---|---|---|
| Computer reply, agent activity | **Open**, **Dismiss** | Opens Chat. |
| User ask (needs you) | **Answer**, **Dismiss**; urgent asks play a sound, normal ones don't | Focuses that ask in Chat. On iOS the `StellaAskNotifications` module answers from the notification itself (text reply); on Android a background task does (`src/lib/user-ask-notification-actions.ts`). Answered asks' notifications are removed. |
| Reminder | **Done**, **Snooze 10 minutes** (without opening the app) | Opens Chat. Actions are claimed and retried until the backend confirms (`src/lib/reminder-notification-actions.ts`, `reminder-action-outbox.ts`). |
| Urgent email | | Opens Email. |

In the foreground every push is silent (the chat shows it). On iOS a notification service extension (`plugins/withStellaNotificationService.js`, `plugins/notification-service/NotificationService.swift`) adds the action buttons a push carries.

## Out of the app

- **Share out.** A file in the top sheet (`expo-sharing`, `src/lib/file-sheet-actions.ts`) and a message's **Share** open the native share sheet.
- **Home-screen widget (iOS).** "Stella", small and medium (`widgets/StellaWidget.tsx`, `expo-widgets`): whether the phone is paired to a computer and whether it is online, updated from Chat (`src/lib/home-widget.ts`; a no-op on Android).
- **CarPlay (iOS).** A voice-only surface: **Talk to Stella**, speak, tap to send; replies are read aloud; **Hear the last reply** (`CARPLAY.md`, `src/carplay/`, `modules/stella-carplay`).

## Driving it

Preconditions: installed and signed in on a simulator ([iOS](./ios.md)).

- **Links.** `control-stella-ios.sh open-url` accepts only `stella-mobile://` (and Expo dev-client) URLs; open `stella://` links with `xcrun simctl openurl <udid> '<url>'` on the Mac. Capture `frame` and require the route's screen. Opening a URL proves routing, not that the originating notification, QR code or share works.
- **Share in.** From Photos or Safari in the simulator, share to Stella and require the text or images in the chat composer, unsent.
- **Notifications.** Slim simulators drop push (simslim `store`) and the app skips push registration in Simulator anyway, so real push delivery needs a real phone. For a tap's routing, report the capability blocker rather than faking a payload.
- **Widget and CarPlay.** Widgets need a simulator booted with `--except widgets`; CarPlay needs `--except connectivity` and the CarPlay window. Say which you used.
- **Proof.** Use a whole-screen capture for native sheets, since framebuffer images can omit system UI; crop personal destinations out of share sheets.

## Gotchas

- Use only routes the app registers; don't guess a URL shape.
- Push, share extensions and background behaviour can differ on physical devices and between iOS and Android.
