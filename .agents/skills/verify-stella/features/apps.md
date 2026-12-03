# Apps

The Apps section is the library of the account's Stella Views: **Apps** (tools the user comes back to) and **Views** (reports, comparisons and other one-offs, kept to find again). Older Cloud Apps (from before views) list under Apps as "Cloud Apps". What a view is and how it runs is in [Views](./views.md).

## Sub-features

- `apps-section` (`shell/sidebar-sections/AppsSection.tsx`, `id="apps-section"`): two shelf tabs, **Apps** and **Views** (`apps-shelf-apps`, `apps-shelf-views`, role `tab`), shown when signed in or when this computer serves itself (local owner mode). The list is the account's view index (owner-store `viewIndex.list`, live), newest first; a view's kind decides its shelf. Past 64 rows the list is windowed (`apps/LibraryRows.tsx`).
- `view-row` (`apps/ViewsLibrary.tsx`): title and the view's own icon (`apps-view-<id>`; tooltip is its chat's title). Opening runs its newest version from the index (`viewIndex.get`, 15 s timeout) under its own conversation, so its saved values sync as in the chat, and keeps following the index while open (up to 12 followed at once; `apps/open-indexed-view.ts`). On hover a button moves it: **Add to Apps** / **Remove from Apps** (`apps-view-move-<id>`); toast "Added to Apps" / "Moved to Views" / "Couldn't move this view." Right-click: **Open**, the same move, and **Hide** (`viewIndex.remove`; takes it off the list, not the chat).
- `kind-move` (`apps/view-kind.ts`, `viewIndex.setKind`): the move shows at once and reaches every device through the same watch. The viewer's **More** menu has the same item for an open view (`apps/ViewKindMenuItem.tsx`), shown once the view is in the index.
- `cloud-apps` (`apps/CloudAppsLibrary.tsx`, `apps/CloudAppViewer.tsx`, `GET <origin>/owners/me/apps`): legacy apps under a "Cloud Apps" heading on the Apps shelf. A failed refresh with views listed shows "Couldn't refresh your apps." with **Try again**; the viewer says "Opening app…", "Apps are unavailable" or "App unavailable · Close this tab and try opening it again." (copy from the tab era)
- `rail-apps` (`shell/dock/BottomDock.tsx`): the left glass rail's **Apps** (`left-rail-btn-apps`) opens "Apps & Views": apps, then Cloud Apps, a divider, then views (`dock-app-<id>`, meta "Open" or "Minimized" only), and **Browse all** (opens the section). Empty: "No apps or views yet · Ask Stella to build an app or report."

## States

| State | What shows |
|---|---|
| Signed out, no local owner | "Apps Stella builds for you" + **Sign in**; no shelf tabs |
| Loading (after 400 ms) | "Loading apps…" |
| Apps shelf empty | "No apps yet · Ask Stella to build you an app. It opens here and on all your devices." (with views: "…or add one of your views to Apps."), **Build a habit tracker**, **Suggest apps for me** |
| Views shelf empty | "No views yet · Reports, comparisons and other views Stella makes are kept here." (`apps-views-empty`) |
| Index failed, nothing listed | "Couldn't load your apps" + **Try again** |

## How to get to it (user POV)

- The left rail's **Apps** (`left-rail-btn-apps`) › a row, or **Browse all** for the section on the stage. That is the only way in from the mounted shell (`app/routes/root.tsx` mounts `ShellTopBarFull`, which has no tabs or + menu; the rail is in `ChatColumn`). A `stella://app/` link in a reply or canvas opens a Cloud App directly.
- Pick a shelf, then a row. The empty-state examples fill the composer on Chat; they don't send.

## Driving it

- **Open.** `$S tap --key left-rail-btn-apps`, then **Browse all** (`$S tap --role button --label "Browse all"`); `$S elements --key apps-` lists shelves and rows. The rail popover's own rows are `dock-app-…`.
- **Populate.** Have the test copy's Stella make one small view (kind app) and one report; both land in the index. Don't create views in the user's account.
- **Move.** Hover a row (`$S input '[{"type":"move",…}]'` over it), tap `apps-view-move-…`, require the toast and the row on the other shelf; read `viewIndex.list` back with `backend-call.mjs` for the stored kind. A second device (`--headless` run on the same account, or the web) proves it syncs.
- **Open.** Tap the row; require the viewer with the view's title and its live tree. Close the chat it came from first to prove it runs outside its chat.
- **Empty handoff.** On an empty shelf tap **Build a habit tracker**; require the text in the composer and nothing sent.

## Gotchas

- A fresh test account has an empty library; the empty Apps shelf is not the whole feature.
- Views lead: the list shows as soon as views load; Cloud Apps join below when the account still has them.
- **Hide** only removes the index entry; the view stays in its chat and returns to the list if Stella saves it again.
- Empty-state art pauses while the window is unfocused; a hidden test copy never has focus, so its art looks paused.
