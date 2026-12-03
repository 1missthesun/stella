# Settings

Settings is a full-page dialog (`settings/SettingsDialogHost.tsx`, body `settings/SettingsView.tsx`) with a search field, a tab rail in two groups, and one panel. It opens from the account menu in the top bar; several account destinations sit beside it in that menu and are not tabs (Plan & usage, Theme, Stella on your phone, Connectors, What's new, Send feedback). The `ui/global/settings/*.tsx` files are one-line re-exports; the real components are under `ui/settings/` (tabs in `ui/settings/tabs/`), except a few cards that live in `ui/global/settings/tabs/` (Companion, Telemetry, Anonymous counts, Google, Work from your other devices).

## Sub-features

- `settings-entry`: the account menu's **Settings** item (signed in) or the signed-out **Settings** gear's **Settings** item. Code opens it with `settingsDialog.open()` or `settingsDialog.openAt(tab, cardKey?)` (`shell/settings-dialog-store.ts`); the last tab is kept in view state `settings.tab`.
- `settings-tabs` (`global/settings/settings-tabs.ts`): group **App**: General, Audio, Shortcuts; group **Personal**: AI plans, Account, Privacy, Saved private values. The website build drops Shortcuts and Saved private values. Below 720 px wide the rail becomes a top bar whose extra tabs go under **More**.
- `settings-search`: the `Search settings` field (`settings-search-input`) replaces the tab panel with results (`N results for "…"`, or `No settings match "…"`); picking one switches to its tab and scrolls to the card (`requestSettingsCard`). Escape clears a non-empty query. The index is `global/settings/lib/settings-search-index.ts`.
- `settings-close`: the dialog's close button (top right) or Escape with an empty search.

## What each tab holds (desktop, signed in)

- **General**: Language; Motion › Reduce motion (System / On / Off); Emotes (only when the account offers them); **Desktop companion** (see [companion](./companion.md)); then, on the desktop: Native font smoothing (macOS only), **Message sound** (switch off to mute unattended replies; **Sound** changes the tone, **Play sample** previews it), **Notify me when Stella needs me** (one switch, see below), **Keep computer awake**, **Stella for Chrome** (Get extension, plus the browser list "Browser to use"), **Developer file previews**, **System prompt** (Stella's default or a saved prompt: New from default, Edit, Duplicate, Delete), **Onboarding › Replay**, and **Use Stella's defaults › Restore defaults** (moves customised skills and personality to `~/.stella/.trash`).
- **Audio**: Microphone (Enable microphone, Microphone device, Super Fast dictation, and on macOS the recover/reset rows), Hey Stella wake word and Dictation sounds (desktop), Speaker › Output device where the platform can pick one, and **Voice conversations** (shows voice and call controls; dictation works either way).
- **Shortcuts**: two rows, **Dictation** and **Voice conversations**, each with Change (records keys, "Press keys…"), Clear, and Off when unset. The result toasts ("Dictation shortcut updated").
- **AI plans** (`global/cloud/ProviderAccountsCard.tsx`): Claude, ChatGPT and Gemini cards (sign in on this computer or in the cloud, Add account, Use / In use, all accounts and computers behind a disclosure), and a **Stella's models** row (Use / In use) when the server offers managed models. Choosing Use sets which engine cloud chat runs on. The same card is the **AI plans** tab of Plan & usage.
- **Account**: AI plans › **Manage** (jumps to the AI plans tab); "Signed in to Stella as …" with **Sign out of this computer**; **Delete data**; **Delete account** (hidden on a self-hosted server); **Devices** (direct device links: Connect a device with a QR and code, Use another computer's Stella, Find devices on this network, Unpair/Forget); **Signed-in devices** (every session, Sign out on each); **Passkeys** (web build only); the self-hosted server card; Terms of Service and Privacy Policy links.
- **Privacy**: Save chat history in the cloud (desktop); Memory; **Work from your other devices** (lets the phone and other computers start tasks here; signed in); Cloud Home (memory and skills sync status, Sync now); memory reimport and erase controls; **Your data in Stella Cloud** (Download my data, Support access); **Trash** (count; **Open Trash** closes Settings and opens the viewer; [retention and available actions](files-and-viewers.md)); **Use Composio for Google**; Share anonymous usage metrics and Send anonymous usage counts (desktop); Cloud projects and Cloud browser data; on macOS Permissions (Accessibility, Screen Capture, Microphone) and **Locked computer use**.
- **Saved private values** (desktop): what `request_secure_input` remembered, with Rename, Delete, Delete all, **Sync to your other devices** (end-to-end encrypted) and the per-device list.

Signed out, the AI plans tab shows only local sign-ins, the Account tab shows Sign out rows without an email, and cloud cards (Cloud Home, Your data, Composio, emotes) are missing.

**Notify me when Stella needs me** is the only setting left for asks. Questions now have two tiers picked from the ask itself (normal: a quiet desktop banner when Stella isn't in front and a silent phone push; urgent, for secure cards and blocking go-aheads: sound and system urgency, phone pushes repeating at +2, 3, 5, 10, 20 and 30 minutes). Off means no banner and no push; the chat card still appears. It is kept on the account (`GET/PUT /api/user-asks/notifications`) and mirrors the phone's Notifications switch. An account whose old four-level setting was "Chat only" reads as off. Quiet hours come from the system's Do Not Disturb or Focus. See [ask cards](./asks-and-chat-cards.md).

## Theme and Liquid Glass

Theme is not a tab: the account menu's **Theme** opens a popover (`settings/ThemePicker.tsx`) with **Appearance** (Light / Dark / System), **Gradient Style** (Soft / Flat), **Gradient Color** (Relative / Strong, disabled with Flat) and a row of theme orbs that preview on hover. The top-bar capsules, the composer and floating pills are Liquid Glass (`shell/glass.tsx`) with no on/off setting: the OS's Reduce Transparency, Increase Contrast or forced colours make them solid (`theme/accessibility.ts`), and `STELLA_LOW_MEMORY_WINDOWS=1` forces solid for diagnostics.

## Driving it

Preconditions: the verifier is healthy, no other dialog is open, English UI. `S="bun packages/desktop-rune/scripts/session.ts"`.

- **Open.** Signed in, tap the account trigger (`$S elements --role button` lists it under the account's nickname or name), then `$S tap --label Settings`. Signed out, `$S tap --role button --label Settings` (the gear), then the **Settings** item. Require a tablist named `Settings` and one selected tab.
- **Catalog.** `$S elements --role tab` and compare with `SETTINGS_TABS` after platform filtering; don't hard-code the list.
- **Select.** `$S tap --role tab --label Privacy`; require it selected and the panel (`settings-tabpanel-privacy`) present.
- **Toggle.** `$S tap --role switch --label "<card title>"`, then read the effect where it lands: **Work from your other devices** shows `remoteExecution: "enabled"` for this device in `backend-call.mjs view devices.list`; **Desktop companion** writes `companionEnabled` in the run's `data/preferences.json`; **Notify me when Stella needs me** reads back from `GET /api/user-asks/notifications`.
- **Search.** `$S tap --key settings-search-input`, `$S type --text language`; require a result naming its tab, tap it to test the jump.
- **Theme.** Account menu › **Theme**; `$S tap --role radio --label Dark` (each word picker is a radio group named Appearance, Gradient Style, Gradient Color); take a shot after `$S settle`.
- **Close.** `$S key Escape` (empty search) or the close button; require the tablist gone.

## Gotchas

- The panel scrolls in the element `settings-panel`; scroll that, not the tabpanel.
- Search hides the tab selection (`activeTab` reads as none); clear it before checking tab contents.
- Not every card is in the search index: Desktop companion, Notify me when Stella needs me, Trash, Onboarding replay, Cloud Home and Devices are reachable only by their tab.
- Theme, Stella on your phone, Connectors, What's new and Send feedback are popovers or dialogs of their own; Plan & usage is its own dialog with Plan, AI plans and Usage tabs.
- The old ask escalation section (Chat only / Notify / Alert / Breakthrough, quiet hours) is gone from desktop and phone settings.
- `settings state` from older notes does not exist; read the dialog with `$S elements`.
