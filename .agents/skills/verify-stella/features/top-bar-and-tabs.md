# Top bar, left rail and the stage

The desktop window has no tabs. Navigation is a floating Liquid Glass top bar (`#shell-topbar-full`, `shell/ShellTopBarFull.tsx`), a floating rail on the left edge (`#left-glass-rail`, `LeftGlassRail` in `shell/dock/BottomDock.tsx`, mounted by `chat/ChatColumn.tsx`), the Inbox button left of the composer ([activity and tasks](./activity-and-tasks.md)), and the stage, where places and files open over the chat (`shell/workspace-stage/WorkspaceStage.tsx`, mounted by `app/routes/root.tsx`). The chat is always underneath; nothing replaces it.

The tab strip, its + menu ("Search anything", Files, Apps, Browser, Schedule, Email, Updates, Trash), **Chat (⌘1)**, the ⌘1–9 and ⌘T tab chords and the centred Activity mark are gone. Their files are still in the tree but unmounted: `shell/topbar/ShellTopBarTabs.tsx`, `shell/topbar/NewTabMenu.tsx`, `shell/ShellTopBarActivity.tsx`, `TopBarUpdatesControl` in `topbar/TopBarUtilityControls.tsx`, and `StellaActivityPill` in `chat/ComposerActivityRow.tsx`. Don't verify against them.

## Top bar (56 pt, three groups)

- **Left.** the **Window controls** button (macOS only in this position), then one capsule holding:
  - **Notifications** bell (`notification-bell`, panel `notification-panel`). See [notifications](./notifications.md).
  - **Schedule** (clock, `topbar-schedule-button`). It opens a Schedule popover (`topbar-schedule-panel`, the compact `ScheduleSection`). **Open full schedule** (`topbar-schedule-expand`) opens the Schedule section on the stage. See [schedule](./schedule.md).
  - **Update** pill (`shell-topbar-update-pill`, `ShellTopBarUpdatePill.tsx`), only while an update is waiting or being prepared. It has an options menu (`topbar-update-options`) with the automatic-update switch (`topbar-auto-update`). See [updates](./updates.md).
- **Centre.** The **Stella bubble** (`shell-topbar-stella-bubble`, `topbar/ShellTopBarStellaBubble.tsx`): the Stella character, animated as idle, working (tasks running) or speaking (live voice on). While tasks run it widens to "N task(s) in progress" (label `N tasks in progress — open activity`). Pressing it opens the **Progress** panel (`shell-topbar-stella-menu`) with Working and Done. The open state survives a reload (view atom `topbar-stella-bubble-menu-open`).
- **Right.** One capsule with:
  - **AI** (`work-models-button`, `shell/GlobalModelsControl.tsx`). Its mark is a monitor or a cloud for where Stella works, with the provider's logo as a corner badge. Its label is `AI, <model>, <place>` and its tooltip `model · place`. It opens one popover (`models-popover`): **Where Stella works** on top (this computer, other computers, Cloud), the Models picker below, and **Show in composer** (`work-models-pin-switch`), which pins the model picker inside the composer. See [account, models and billing](./account-models-billing.md).
  - **Account** (trigger in `shell-settings-menu`, labelled with the account nickname plus any paused note; `shell/sidebar/ShellTopBarAccount.tsx`, destinations from `topbar/use-settings-menu.tsx`). Its menu has Settings, Theme, Stella on your phone (when phone access is available), Connectors, What's new, Send feedback, the plan item (`settings-menu-plan`) and Sign out. Signed out, the capsule shows **Sign in** (`shell-topbar-account-signin`) and a Settings gear instead.
  - On Windows and Linux the **Window controls** button follows the capsule. On all three desktop platforms this menu offers **Close**, **Expand** (or **Restore** when maximized) and **Minimize**. The Windows notification-area icon reopens Stella on click and offers **Open Stella** and **Quit Stella** on its menu (`main/windows/tray-controller.ts`).

The whole bar is a window-drag region; controls opt out (`noWindowDrag`).

## Left rail ("Places")

The rail is a vertical glass pill, centred on the window's left edge (16 pt in, 44 pt wide), with a `role=toolbar` named `Places`. When the pointer enters a 22 pt zone around it, it widens in place to 124 pt and shows labels. Each button opens a popover to its right. Menus open on mouse down, and pressing another rail button while a menu is open switches menus in one press. The chat column's left padding grows on narrow windows so messages never slide under the rail (`LEFT_RAIL_CLEARANCE` in `ChatColumn.tsx`).

| Button (key) | Popover |
| --- | --- |
| Files (`left-rail-btn-files`) | Up to 12 recent files: open or minimized viewers ("Open", "Minimized") and the conversation's work files (age). **Browse all** opens the Files section. Empty: "No files yet". |
| Apps (`left-rail-btn-apps`) | "Apps & Views": the user's apps, cloud apps, then views, each with Open/Minimized state. **Browse all** opens the Apps section. Empty: "No apps or views yet". |
| Stella (`left-rail-btn-stella`) | Switches for **Show pet** (the [companion](./companion.md)), **Live voice** (shows or hides the composer's voice button; disabled without realtime voice) and **Read replies aloud** (`shell/dock/StellaOptionsMenu.tsx`). |
| Search (`left-rail-btn-search`, ⌘K or ⌘T) | A **Search anything** field over the conversation's files and tasks (`WorkList section="home"` in `sidebar-sections/FilesSection.tsx`). Picking a result closes the panel. |

## Places and how each is reached

Places are sidebar sections (`features/workspace-display/sidebar-sections.ts`). Each opens on the stage, and Schedule, Email and Updates keep one instance each.

- **Files and Apps**: the rail popover's **Browse all**.
- **Schedule**: the top bar's Schedule popover › **Open full schedule**.
- **Email**: the Inbox popover's "Needs you" head links to it while Email is on; email notifications open it too.
- **Browser and cloud-browser takeover**: opened by Stella (display payloads), by a "needs you" browser row, or by the intervention card's button. The rail has no Browser button.
- **Trash**: Settings › Privacy › Trash › Open Trash (`settings/tabs/TrashSettingsCard.tsx`) opens it in the viewer.
- **Updates section**: no entry point is mounted on current master. Use the conditional Update pill, a draft’s chat card or the bell instead; release notes are in Account → What's new.

## The stage

- **Sections** open in one stage window, floating by default (centred, at most 920×660) under the top bar. Its header (`workspace-stage-header`) has the section's icon and title plus three buttons:
  - **Minimize** (`workspace-stage-minimize`).
  - **Expand** or **Shrink to a floating window** (`workspace-stage-mode`). Double-clicking the header does the same, and dragging it moves the floating window.
  - **Close** (`workspace-stage-close`, Esc).

  Expanded, it fills the window inset 20 pt at the sides, from under the top bar down to just above the composer (`stageBottom` follows the composer's top, so the composer stays usable under it). Browser and takeover are exclusive: they hide a docked file viewer.
- **Files, views and apps** open in the file viewer, floating or docked on the stage. Its header has Minimize, Dock, Expand or Shrink, Detach (into its own window) and Close (Esc). ← and → step through siblings. Attaching what's open to the chat sets the composer placeholder to "Ask about what's open…". See [files and viewers](./files-and-viewers.md).
- **Minimized items** (`shell/dock/minimized-tray-store.ts`, at most 4) have no visible tray. They come back from the rail's Files and Apps popovers ("Minimized"). A right-click on empty chat canvas toggles the last item: it minimizes what's open, or restores the last one (`minimizedTray.toggleLast`, `chat/ChatTimeline.tsx`).

## Shortcuts (window)

- ⌘K / ⌘T (Ctrl on Windows and Linux): toggle the rail's Search.
- Esc: closes the open viewer, else the open section. In the composer it stops a running reply, unless dictation or the @ menu is active.
- ← / → (and with Shift): step the viewer's siblings.
- Linux and Windows have no menu bar, so the window binds Reload (Ctrl+R, Ctrl+Shift+R), Close (Ctrl+W) and Quit (Ctrl+Q, not on Windows) itself (`shell/menu-shortcuts.ts`). macOS gets them from the app menu.
- Global: Record screen ⌥⇧S, falling back to Ctrl+Alt+S (macOS and Windows; see [record screen](./record-screen.md)). Dictation and companion shortcuts are in [companion](./companion.md) and Settings.

## Driving it

- `$S elements --role toolbar --label Places` finds the rail. Tap rail buttons by key (`$S tap --key left-rail-btn-files`), because "Files" and "Apps" labels also appear inside popovers and sections.
- To show the labels, hover the rail: `$S input '[{"type":"move","x":38,"y":470}]'`, then `$S settle`. Move the pointer away before shots that should show the collapsed rail.
- Schedule: `$S tap --key topbar-schedule-button`, then `$S tap --key topbar-schedule-expand` for the stage.
- Search: `$S key k --cmd`, then `$S type --text "<query>"`. Require results and the panel closing on pick.
- Stage: `$S tap --key workspace-stage-mode` toggles expand and float, and `$S key Escape` closes. Read the expanded rect from `$S elements --key workspace-stage-header` against the composer's top.
- Capture the whole window: the stage and the chat under it are one picture.
- Check layout changes at the minimum window (480×600, `main/layout-constants.ts`) and around 760 pt wide, where the viewer changes layout and the chat's left padding starts clearing the rail.

## Gotchas

- `BottomDock.tsx` still has Browser and Email popover code and a `DockCategory` for them, but `RAIL_ITEMS` holds only Files, Apps, Stella and Search.
- Saved layouts naming section ids that no longer exist restore as `home` (`resolveSidebarSection`).
