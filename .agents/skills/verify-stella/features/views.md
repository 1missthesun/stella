# Views

A Stella View is one `.view.tsx` file the `view` tool writes; its program runs in the engine (`engine/src/views.rs`) and Stella draws the trees it posts with its own kit (`ui/views/ViewRenderer.tsx`), the same on desktop, web (`web/views`) and phone (`packages/mobile/src/views`). The [Apps section](./apps.md) lists them; this note covers a view itself.

## Where a view lives

- **File.** `~/.stella/outputs/views/<conversation>/<slug>.view.tsx` (`conversationViewRelPath`, `packages/views/src/paths.ts`); a view a task wrote by hand may sit flat in `outputs/views/<slug>.view.tsx`. Live data beside it as `<slug>.data.json`. The host (`host/views/views-host.ts`) runs one program per file and watches it, so an edit swaps the running view in place.
- **Identity.** `<conversationId>/<slug>`, the key for its storage, live data, share link and index entry. A view whose file isn't on this computer (cloud, another computer, a task) runs from the newest source the conversation or the index carries.
- **Storage** (`storage-sync.ts`): saved values are on disk first, then synced through the owner store, last writer per key; kept per account. Signed out, they live in this computer's own store, which paired devices read (`ViewsAccountBridge.tsx`, `owner-route.ts`).
- **Live data** (`live-data.ts`): `useData()` shows the newer of the version's data and the index's `viewIndex.data`. `view({ slug, data })` with no source replaces it (≤1 MB) and every open copy swaps without a reload.

## Surfaces

- `chat-tile` (`views/ViewPreviewCard.tsx`): a tile in the reply's media row, a still of the first screen with the title (button `Open <title>`). It runs the view once, keeps the tree and stops; while the view is open, the tile shows what the user left it at.
- `inline-view` (`views/InlineView.tsx`): a ` ```view ` block in a reply, drawn live in the bubble at its content height. Inline views are restricted (`call-policy.ts`): no network, model, Drive, files, clipboard, location or notifications, and no remote images; only saved values, haptics, sounds and, from a press, a chat message or a link. A broken one leaves one muted line, "Couldn't show this widget." with a retry ("This widget didn't finish." when the block never completed); the rest of the reply stays.
- `view-tab` (`views/ViewTabContent.tsx`): the view in the file viewer. A program error keeps the last good tree with the error under it; with no tree yet it shows the problem and **Try again** (`views.restart`). Off-screen surfaces pause animation frames; only the surface in front drives windowed lists (`view-front.ts`).
- `shared-page` (`views/SharedViewPage.tsx`, `workers/canvas-share`): a share link runs the program in WebAssembly for anyone without an account, light or dark per the visitor; what visitors save stays in their browser.

## Viewer header for a view

- **Share** (`file-viewer-docked-share`): "Share a link that runs this view in any browser. What visitors save stays in their own browser." with **Make public** and **Private link**. With a link: "View is live" / "Private link", the URL (`canvas-share-url`), **Copy link**, **Make private** / **Make public**, **Open in browser**, and "Expires …" when set. Links are `https://stellashare.app/c/<slug>` (`shares.saveView`, `shares.setVisibility`, `shares.viewLink`). Not yet in the index: "This view hasn't reached your account yet. Try again in a moment." **More › Shared links** lists the account's public links with Copy and Make private.
- **Version history** (`file-viewer-docked-history`, `views/ViewHistory.tsx`, `packages/views/src/history.ts`): every version the conversation carries, by **Stella**, a task (its title) or **You** (restores), newest marked **Current**. Picking one previews it on every surface of the view under a bar (`…-preview-bar`): **Back to current** and **Restore**, or, when that version fails with today's data, **Ask Stella to bring it back** (sends a message asking her to adapt it). A restore is a new version, so it can be undone; toast "Restored the {time} version" (or "…on this device only" when it couldn't sync).
- **More**: **Add to Apps** / **Remove from Apps**, **Undo last change** (restores the version before the newest; hidden while previewing), **Open in new window**, Copy path.

## Desktop App helpers

`view({ kind: "app", helper })` saves `<slug>.helper.py` (Python 3, `py -3` on Windows) or `.helper.ts` (Stella's Bun) beside the App (`host/views/view-helpers.ts`, `runtime/kernel/tools/defs/view-helper.ts`).

- Runs only for an App the `view` tool saved on this computer: the tool records the App, its helper and the helper's SHA-256 (`~/.stella/views/helper-trust/`, `@stella/views/helper-trust`), checked at every start. A hand-copied or changed helper refuses with "…doesn't run: Stella didn't save this App on this computer…" or "…changed since Stella saved it…".
- The tool refuses a helper from the cloud or a non-app view, and test-starts it first: it must answer HTTP on `PORT` (127.0.0.1) within 20 s.
- Env: `PORT`, `STELLA_HELPER_TOKEN` (header `X-Stella-Helper-Token`), `STELLA_HELPER_DATA` (its working folder, `~/.stella/views/helper-data/<key>`). In the view, `await stella.helper()` gives its URL and `stella.pickFolder()` a local path.
- Lifetime: starts when the App opens in the viewer or its own window (not the chat tile), keeps running if minimized; stops 5 s after the last one closes (SIGTERM, SIGKILL after 2 s, whole process group), restarts when its file changes, restarts after up to 3 crashes a minute. A reaper kills every group if the host dies; `~/.stella/views/helper-pids/` records them.
- Elsewhere (web, phone, another computer, a share link) `stella.helper()` fails with "works only in a desktop App with a local helper … on the computer it was made on".

## Screenshots the `view` tool takes

The tool returns a first-screen picture to the agent, not a screenshot button in the user’s viewer. It is bound to the version requested: if another save or restore wins, desktop reports that the version changed instead of returning a picture of the wrong one. Source-only edits in the cloud draw with the saved data. A rendering error can return the picture alongside the error. Capture size: 480 pt wide, first 800 pt, 20 pt padding, 1.25 px/pt JPEG (`packages/views/src/shot.ts`). The desktop draws it in a hidden window with the real renderer (`ui/views/ViewShots.tsx`, `host/views/view-shots.ts`), waiting up to 2 s for it to settle; a cloud task gets it from the shared-view page in the cloud browser. The last 40 are kept in `~/.stella/state/view-shots/`. `bun packages/views/scripts/check.ts <file.view.tsx>` checks a view as the tool does and pictures one in Stella's views folder.

## Driving it

- **Make one.** In a test copy ask Stella for a small view with a button, a stored counter and a list; require the chat tile, then open it and `$S shot`.
- **Live edit.** Ask for a change; require the open view to swap in place with its counter kept. Ask for a deliberately broken edit; require the last good tree plus the error.
- **History.** Open Version history, preview the older version, **Restore**, then **Undo last change**; read the versions back after `$S restart`.
- **Data.** Have a task call `view({ slug, data })`; require the open view to update with no reload.
- **Share.** **Make public**, then open the URL in a separate browser (not the user's) and require the view drawn; **Make private** and require it refused.
- **Helper App.** Ask for an App with a Python helper that lists a folder in the run's home; open it from Apps, press its main action, require the listing; close it and require the helper's PID gone after ~5 s.

## Gotchas

- The tool's own picture proves layout, not interaction: drive the real view for any claim about presses, storage or data.
- Phone and web run views but never helpers.
- A view's tile is a still; only the viewer, its window or an inline block is live.
