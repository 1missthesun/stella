# Stella feature map

Use the **desktop** paths below for the current Rune shell on Mac, Windows and Linux. For the **phone** start with [store-client navigation](mobile-shell-auth.md); for **stella.sh/chat**, use [web differences](web.md). The [Rune phone branch](mobile-rune.md) is a separate client, not a source of instructions for the store app. Labels here are in English. A path that depends on an account, a pending item, an OS permission or another computer says so in its topic.

## Where is it? How do I turn it off?

| On desktop, I want to… | Go here |
|---|---|
| Stop being notified when Stella needs an answer | **Account → Settings → General → Notify me when Stella needs me** off. The question still appears in chat. This is not a mute for all notifications. On the phone: **Account → Notifications → Notify me when Stella needs me**. [Normal vs urgent](asks-and-chat-cards.md) · [Bell vs banners](notifications.md) |
| Silence or hide voice features | **Left rail → Stella → Read replies aloud** off for spoken replies; **Live voice** off to hide the call button (dictation remains). For reply sounds: **Settings → General → Message sound**. For input, output and dictation controls: **Settings → Audio**. [Chat](chat.md) · [Settings](settings.md) |
| Hide the pet or reduce movement | **Left rail → Stella → Show pet** for visibility; **Settings → General → Desktop companion** for the companion setting. **General → Motion → Reduce motion** changes motion, not transparency. For colors use **Account → Theme → Appearance**. There is no Liquid Glass toggle. [Companion](companion.md) · [Appearance and accessibility](settings.md) |
| Choose a model, computer or subscription | **Top-right AI → Where Stella works** to choose placement; the model list is in the same panel. **Show in composer** pins the picker. Connect a provider via **Account → Settings → AI plans**; Stella billing and usage are in **Account → Plan & usage**. [AI, plans and billing](account-models-billing.md) · [Claude Code](claude-code.md) |
| Find something Stella made | **Left rail → Files** or **Apps → Browse all → Apps / Views**. **Left rail → Search** (⌘K on Mac; Ctrl+K on Windows/Linux) searches files and work, not settings. [Files and Drive](files-and-viewers.md) · [App shelves](apps.md) · [View screenshots, sharing, versions and local helpers](views.md) |
| See what is running or waiting for me | **Top-centre Stella bubble → Progress** for work in progress and completed tasks. **Inbox** beside the composer for **Needs you**. **Notifications** (top-left bell) is the history of notices. [Activity and tasks](activity-and-tasks.md) |
| Change or pause a reminder | **Top-left Schedule** clock → row → **Edit** or **Pause**. **Open full schedule** expands the list. Create one by asking in chat. [Schedule, watches and the 300 limit](schedule.md) |
| Stop Stella reading Gmail | When the Email page is available: **Email → Rules → Automation → Turn off** and confirm. **Inbox → Email** is conditional on having a Needs you section; phone has **Apps → Email**. [Email entry points and actions](email.md) |
| Stop updates, undo one, or read release notes | With an offer: **top-left Update → Update options** (chevron) → uncheck **Automatic updates**. No always-visible switch with nothing waiting. **Notifications → Stella updated → Undo** when offered. **Account → What's new** is release notes, not an update control. [Updates and drafts](updates.md) |
| Turn off memory, cloud chat history or work on this device | **Account → Settings → Privacy**: **Memory**, **Save chat history in the cloud** and **Work from your other devices** are separate switches. Disabling memory is not erasing it. [Memory and erase confirmations](memory.md) · [Settings](settings.md) |
| Pair, revoke or disconnect | **Account → Settings → Account → Devices** for direct pairing; **Signed-in devices** manages account sessions. **Account → Stella on your phone** manages which computers accept work. **Account → Connectors** manages service connections. [Account actions](account-actions.md) · [Phone direct link](mobile-direct-link.md) |

Signed out on desktop? Use the top-right **Settings gear → Settings** rather than the signed-in **Account → Settings** path. Settings search is not exhaustive: use the named tab if a search yields no match.

## Desktop topics

| Surface | What the topic locates |
|---|---|
| [Window, rail and shortcuts](top-bar-and-tabs.md) | Top bar, platform window controls, left rail, stage, minimize/restore, search, reload/close/quit. No permanent Home tab or top-bar + menu. |
| [New desktop install](onboarding.md) · [Empty chat](home.md) | Start chatting with Starter AI; optional setup and replay; the three starter chips and look choices. |
| [Composer and sending](chat.md) · [Rich chat](chat-rich.md) | Add, attachment chips, mentions, voice-send placeholder, notices, message actions, scrolling, artifacts and linked tasks. |
| [Record screen / Show Stella](record-screen.md) · [Computer use](agent-cursor-and-computer-use.md) | Capture, draw, review, send or discard; OS-specific permissions, foreground/background input and cursor. |
| [Browser and takeover](browser-and-takeover.md) | In-app browser versus browser extension; open a web link; intervene privately when a task needs a sign-in. |
| [All Settings tabs](settings.md) · [Account menu actions](account-actions.md) | General, Audio, Shortcuts, AI plans, Account, Privacy, Saved private values; connectors, phone access, feedback, account/data removal. |

## Phone and browser topics

- [Phone shell and sign-in](mobile-shell-auth.md) → [Chat and composer](mobile-chat.md) · [Schedule, Apps, Files and Email](mobile-places.md).
- [Phone Account settings and server pairing](mobile-account-pairing.md) · [Direct connection to a computer](mobile-direct-link.md) · [Share sheet, deep links and phone notifications](mobile-share-and-notifications.md).
- [Stella on the web](web.md): web-only sign-in flow and what the browser build leaves out. [Rune phone branch](mobile-rune.md): branch-specific surfaces and limitations.

## Verifying a path

Start with the [verification skill](../SKILL.md), [Rune desktop controls](../references/desktop-rune.md) or [iOS verification](ios.md). On desktop, `S="bun packages/desktop-rune/scripts/session.ts"` in an isolated checkout; `$S elements` reads the controls the window actually drew. A component definition or a string in a translation file is **not** proof of an entry point: trace it from the current shell, respecting visibility gates. Examples use test accounts, not the user's data. Personal drafts are not product features.
