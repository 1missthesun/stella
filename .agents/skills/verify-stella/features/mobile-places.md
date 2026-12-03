# Phone places: Schedule, Apps and Views, Files, Email

The master phone app's places besides Chat (`packages/mobile`; paths are relative to it). How you reach them is in [shell and auth](./mobile-shell-auth.md): a phone width has a bottom bar with **Chat, Schedule, Apps, Files**, and Email is the **Email** entry at the top of Apps; at 920 pt and wider a sidebar lists **Files, Apps, Email, Schedule, Chat**, with an unseen badge on Email (`useEmailUnseenCount`). Each place reads the account through the backend, so every one shows `mobile.sidebar.signedOutHint` "Sign in to see what Stella is working on in the background." when signed out. The desktop sides are in [Schedule](./schedule.md), [Apps](./apps.md), [Views](./views.md), [Files and viewers](./files-and-viewers.md) and [Email](./email.md). The direct device link's own places (`/p2p/<id>`, `/p2p/apps/<id>`) are in [direct link](./mobile-direct-link.md).

## Schedule (`/schedule`)

`app/(main)/(tabs)/schedule.tsx` → `src/components/SchedulePage.tsx`, rows `src/components/schedule-rows.tsx`, data `src/lib/schedules.ts`.

- **List**: the account's cloud schedules (`schedules.list`), enabled ones grouped by when they next run, then a **Paused** group. A row's badge reads **Next {when}**, **Paused**, or **Waiting for your computer** when it waits on a computer that is off.
- **Tap a row**: an action sheet on iOS (`ActionSheetIOS`) titled with the schedule, its cadence and trigger details as the message (**Custom schedule** for a cron it can't describe, a webhook's verification, **Last run failed: {error}**), then **Copy link** (webhook watches only), **Pause schedule** or **Resume schedule**, **Edit**, **Delete schedule** (destructive), **Cancel**. Android shows an alert, which holds three buttons: pause or resume, **Copy link** in Edit's place for a webhook (otherwise **Edit**), and **Delete schedule**.
- **Pause, resume, delete**: `schedules.update` / `schedules.remove`. Delete asks first ("“{title}” will stop running.", **Cancel** / **Delete**). A failure alerts **Schedule** with "That didn’t go through."
- **Edit** has no form: it opens Chat with the draft "Change my “{title}” schedule: " (`startChatWith`).
- **Empty**: "Nothing scheduled yet." with **Schedule something**, which opens Chat with "Remind me to ".
- **From a chat notice**: a schedule card in chat opens `/schedule?focus=<id>` and highlights that row (`src/components/chat/ScheduleNoticeCard.tsx`, `ScheduleNotices.tsx`); a removed one opens the plain list.

Phone vs desktop: the desktop's clock popover and full list edit a schedule in place (Name, Message or What to do, When) and confirm Delete with a second press; the phone only pauses, resumes, deletes and copies a webhook link, and hands any other change to Stella in chat. The phone lists only `schedules.list`, so watches held by one computer's local scheduler (`command`, `file`, `stream`, `mcp` sources) don't appear on it. Neither creates a schedule from a form: both start from chat.

## Apps and Views (`/apps`)

`app/(main)/(tabs)/(apps)/apps.tsx` → `src/components/AppsPage.tsx`; a view opens in `AppViewHost` (`src/views/ViewSurface.tsx`).

- **Shelves**: a segmented control, **Apps** / **Views**, over the account's view index (`viewIndex.list`, live, remembered per account). A view's kind decides its shelf. Older Cloud Apps (from before views) list under Apps below a hairline; one that isn't ready is dimmed and can't be opened, and its error shows under its title.
- **Open**: tap a row. The view opens in a page sheet on iOS (full screen on Android) titled with the view. Its header's share button (`view-share`) publishes a public stella.sh link and opens the system share sheet; once public, it shows **Public link** with **Share link**, **Make private** and **Cancel**. Failures alert "Couldn't change the link". A view gone from the index shows "This view isn't in your Apps any more." Views from a paired computer (direct link) have no share button.
- **Move**: press and hold a row, then **Add to Apps** or **Remove from Apps** (an action sheet on iOS, an alert on Android) → `viewIndex.setKind`. The row moves at once and stays moved until the index agrees; a failure alerts "Couldn't move this view." and puts it back.
- **Empty**: with nothing at all, "Apps Stella builds for you live here." and **Build an app**, which opens Chat with "Build me an app that ". With views on the other shelf only: Apps shows "Ask Stella to build you an app, or add one of your views to Apps."; Views shows "Reports, comparisons and other views Stella makes are kept here."
- **Email entry**: on a phone width with Email on, the **Email** row sits at the top of this page, above the shelves or the empty state, and pushes `/email`.

Phone vs desktop: there is no **Hide** (`viewIndex.remove`) on the phone, and no version history or undo for a view. A view's `stella.*` calls on the phone are those in `src/views/view-capabilities.ts`: `fetch`, `openUrl`, `notify`, `haptic`, `share`, `ask`, `location`, `send`. There is no `stella.helper()` and no `stella.pickFolder()`, so a desktop App with a local helper (`.helper.py` / `.helper.ts`, [Views](./views.md#desktop-app-helpers)) opens on the phone but its calls to the helper fail; the helper runs only on the computer that saved it.

## Files (`/files`)

`app/(main)/(tabs)/files.tsx` → `src/components/FilesPage.tsx`, parts in `src/components/files/` (`FilesViewToggle`, `FileThumbnail`, `FileTypeStrip`, `FolderShelf`), viewer `src/components/ArtifactViewer.tsx`.

- **What's listed**: the account's Drive (`drive.files`), the open chat's files (`src/lib/conversation-files.ts`) and what Stella made on a computer, each once, newest first. Sources: **Cloud**, each computer by name (**Your computer** when unnamed; paired computers always appear), and **Sent by you** when the user has uploaded something.
- **Find**: **Search files** at the bottom (above the keyboard), and **Filter and sort files** beside it: **All files**, each source, then **Newest**, **Oldest**, **Name**. A type strip (**All** plus the types present) filters further. Folders show as a shelf; tapping one narrows the list and Back goes up. The top bar's toggle switches grid and list (kept in `stella-mobile:files-view`).
- **Open**: a tap opens the viewer full screen, and can step to the other listed files. Its header actions depend on the file: **Download** (saves it to the phone; "This file can't be saved from the phone." when it can't be located), **Copy image**, **Copy text** / **Share text**, **Copy link** / **Share link**, and a canvas's public-link toggle. A computer's file is read over that computer's link and needs it awake; a folder opens as a listing (`DeviceFolderView`).
- **Empty**: "Files from Stella show up here."; with a search or filter that matches nothing, "No files match."

Phone vs desktop: the phone can't delete, rename, move or upload from Files. On the desktop the file viewer's **More** has **Delete** (press twice), Copy path, Add to chat and Open in new window, and a drop on the Files list imports media; Settings › Privacy › **Trash** is desktop-only. On the phone a file reaches Stella through the composer or the share sheet ([share and notifications](./mobile-share-and-notifications.md)), and Drive files are removed by asking Stella.

## Email (`/email`)

`app/(main)/(tabs)/(apps)/email.tsx` → `src/components/EmailPage.tsx`. The route redirects to `/chat` when Email is off for the build (`useEmailFeatureState`, `src/lib/email-feature.ts`); `EMAIL_FEATURE_ENABLED` is true on master, so it is always present. On a phone width it is pushed onto the Apps stack (sliding in from the right) and the bar keeps Apps selected; on wide it is a sidebar place.

- **Off**: the page explains Email and offers **Turn on** (`email.setEnabled`), then "Sorting your recent mail…".
- **Not connected**: **Connect Gmail** opens Google in the browser (`integrations.connectLink` for `gmail`) and the page shows "Waiting for Google…"; a failure shows "Gmail didn't connect. Try again." A lost grant shows **Reconnect Gmail** ("Gmail needs reconnecting through Stella before Stella can sort your mail.").
- **On**: the `email.page` feed drawn in the phone UI: **Needs you** items with Stella's recommendation, **Read draft** to unfold a **Drafted reply** (**To {to}** and its text), the item's button, **Tell Stella** (a box, "Tell Stella what to do, or why it doesn't matter…", **Cancel** and **Send**, read aloud as "Send to Stella"; then "Sent to Stella.") and **Open in Gmail**; **I handled**; **Waiting on others**; an ignored count that expands. Taps go to chat as canvas actions (`do:`, `undo:`, `tell:`; `canvasActionMessage`), and the item reads "Stella's on it." until Stella updates it.
- **Footer**: the summary line (**Read {time}**, **Not read yet**, **All caught up**), **Check now** / **Checking…**, **Next automatic check {time}**, **Inboxes**, **Rules & settings** with **Your rules** (each removable, `email.tool` rules remove) and **Turn off** → "Turn off Email?" ("Stella stops reading your mail and clears this page.").
- **Empty**: "Nothing needs you" with "You're caught up. Next automatic check {time}." (or "…Urgent mail will reach you right away."); before the first read, "Stella will read your mail soon".
- **Errors**: "Stella can't reach its servers right now. Check your connection and try again."; a failed action shows "Couldn't update. Try again."
- **Urgent mail**: a push of kind `email-urgent` opens this page; the desktop and web ring the bell instead.

Phone vs desktop: the same backend page and actions on both. Desktop puts Check now and Rules in its native Email toolbar; the phone uses the footer and can receive urgent pushes.

## Checking on the phone

Use a dev test account and the iOS simulator ([iOS](./ios.md)); never the user's account or mail.

- Schedule: have Stella make a reminder in chat, open its notice, require the focused row, then pause, resume and delete it from the action sheet and read `schedules.list` back.
- Apps: hold a view's row, move it, require it on the other shelf and `viewIndex.list` reporting the new kind; open a view and share it, then make it private.
- Files: upload a Drive fixture (see [Files and viewers](./files-and-viewers.md#driving-it)), require it under **Cloud**, open it and use **Download** and **Copy link**.
- Email: use the fake Gmail from [Email](./email.md), never a real inbox.
