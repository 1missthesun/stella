# Notifications (the bell)

The bell sits first in the top bar's left Liquid Glass capsule (with Schedule and the Update pill; `shell/ShellTopBarFull.tsx`). Its button is `notification-bell` (`features/notifications/NotificationBell.tsx`), named `Notifications` or `Notifications, N new` while unread items exist, with an accent dot. It holds what isn't part of the conversation and isn't about the message being typed. The composer keeps only what holds the typed message: a held send, a Claude sign-in hold, the usage limit, a safety stop, ask cards, voice and dictation, send errors. General update announcements are bell items; a task-specific draft may instead have its own chat card.

## Behavior

- **Toast.** A new item first shows as a toast under the bell (`notification-toast`, about 6 s; paused while hovered, while the window is unfocused, and never shorter than 1.2 s after a pause). Its ✕ is **Keep for later**. A source can pass `toast: false` (saved values do) to land only in the panel.
- **Panel.** `notification-panel`, titled **Notifications**. Opening it marks everything read: unread items list first, read ones under an **Earlier** heading. Each row has its title, detail, relative time, actions, an optional **More** link, and a hover-only **Dismiss** ✕ (`notification-dismiss-<id>`). **Clear all** (`notification-clear`, shown with two or more items) asks "Clear all?" and clears on a second press within 4 s. Empty reads "No notifications yet".
- **History.** The bell is a per-account history (`features/notifications/notification-store.ts`): up to 200 entries in ui-state `stella:notificationHistory:<scope>` (signed in, the scope is `account:<id>`), with read state and up to 300 dismissed ids. Signing in as another account swaps histories; wiping accounts from this computer deletes every other account's history (`wipeAccountsFromThisComputer` in `features/cloud/paused-account.ts`). The old flat key `stella.notifications` is read once for migration.
- **Live vs history.** Sources publish live items with `notify` or `useNotificationSource(source, items)`. When a source drops an item (`withdrawNotification`) or an action finishes (unless the action is marked `keep`), the entry stays in history without its buttons, keeping only links marked `lasting` (What's new, Email, Plans, Models). `retractNotification` removes an item that stopped being true (a load that later succeeded). Dismissing records the id so the same item never returns; a source can revive it only with a fresh event.
- An action is marked read and runs; the row shows its busy label while it runs.

## What lands there

Kinds: `device-change`, `update`, `email`, `sign-in`, `plan`, `problem`, `info`.

- **Updates** (`features/app-source/AppSourceNotifications.tsx`): a change that arrived from another computer ("Updated from <device>", **Undo**), a version that arrived, an update that needs a merge, drafts that weren't relayed (**Update**). See [updates](./updates.md).
- **Claude login** (`features/claude/use-claude-login-heads-up.ts`): heads-up 3 days before a Claude Code login ends (`CLAUDE_LOGIN_WARN_BEFORE_MS`), on this computer or in the cloud; dismissing it holds until the next end date.
- **Plan and model**: "Model not available on your plan" (`features/chat/hooks/use-tier-restricted-model-toast.ts`), near the allowance / connect-a-plan heads-up (`features/chat/connect-plan/use-connect-plan-heads-up.ts`), "Switched to a fallback model" (`features/chat/pi/pi-chat-store.ts`, per conversation).
- **Problems**: "Couldn't load activity / chat activity / file history" (`features/chat/hooks/use-thread-activity.ts`, `use-conversation-activity.ts`, `use-conversation-files.ts`; retracted when a retry succeeds), failed image generations (`app/media/use-media-materializer.ts`), "Some memory isn't syncing" for files too big to sync (`features/cloud/MemorySyncNotifications.tsx`).
- **Email**: urgent mail when sorting is on (`features/email/EmailNotifications.tsx`).
- **Info**: "Cloud task used <saved value>" once a day per value (`features/saved-values/SavedValuesNotifications.tsx`, no toast); the one-time "Stella is on your phone too" nudge (`features/nudges/UsageNudges.tsx`, its action opens the phone dialog).

Asks are not bell items: they are chat cards with system banners and phone pushes ([ask cards](./asks-and-chat-cards.md)). System banners for messages and asks go through the OS; urgent asks post with system urgency (Linux urgency 2, a Windows urgent toast, macOS Time Sensitive).

## Driving it

- Open with `$S tap --key notification-bell` (or `--role button --label Notifications`); require `notification-panel`. Read rows with `$S elements --key notification-panel-list`.
- Produce a real item instead of waiting: a second test copy on the same account making an interface change gives this one an arrived-change item ([updates](./updates.md)); `STELLA_VERIFY_ALLOWANCE=spent` (or `near`) at `session.ts start` gives the plan items; an image generation that fails gives a problem item.
- On a Linux run, OS banners land in the stand-in desktop: `$S desktop` lists them and `$S desktop notification <id> [--action <key>]` clicks one.
- Persistence: after `$S restart`, the same items must come back read and must not toast again; read the run's `data/ui-state.json` key `stella:notificationHistory:…` for the stored entries.

## Gotchas

- The same id updates in place and never toasts twice; a source that changes its id on every render toasts repeatedly.
- An item is ended only after its action resolves; a failing action keeps its buttons.
- Toasts pause while the window is unfocused, so a test window behind others keeps its toast up. macOS test copies run unseen and unfocused unless `--show`.
- Opening the panel marks all read at once, so check the unread count (`Notifications, N new`) before opening it.
- Post-onboarding hints are no longer bell items: the phone hint is a red dot on the account menu's **Stella on your phone** item.
