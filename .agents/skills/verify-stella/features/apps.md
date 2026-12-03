# Apps

Apps is Stella's library for cloud-backed user apps. The surface can be signed out, loading, empty, populated, or unavailable ("Couldn't load your apps" with Try again).

## Sub-features

- `apps-open` opens the Apps tab from the top bar's + menu.
- `apps-library` lists app cards; each opens in the viewer, with its own top-bar tab.
- `apps-empty` hands a create-app request into chat.
- `apps-cloud` opens a cloud app in the viewer (`features/cloud/CloudAppViewer.tsx`); it keeps running while its tab is open, but reloads when it moves into or out of a window of its own.

## How to get to it (user POV)

- Choose **Open** (+, ⌘T) in the top bar, then **Apps**.
- Choose an app card to open it.
- On an empty library, choose an example request ("Build a habit tracker", "Suggest apps for me"); it fills the composer.

## Driving it

Preconditions:

- The verifier is healthy and signed in. The library loads cloud apps for the signed-in account.
- A populated test needs an existing cloud app. Do not create one merely to make the state non-empty unless that mutation is in scope.

- **Open.** Run `$S tap --role button --label Open`, then the **Apps** item.
- **Observe.** Run `$S elements` on the Apps stage, plus `$S shot`. Read the returned surface text and inspect the visible content to assess loading, empty, populated, or error behavior. The helper does not infer readiness from absent error text.
- **Empty handoff.** Only in an empty state, run `$S tap` on the first example. Require its request in the real composer. Do not send it unless generation is in scope.
- **Loading and failure.** Start the copy with `STELLA_BACKEND_URL` pointing at a small local proxy that holds or fails `*/owners/me/apps`, then `$S restart` (the list is remembered in memory until then). The list only loads while the window is visible.
- **Populated library.** Inspect a named card, open it, and capture the viewer.

## Gotchas

- `No apps yet` is the empty state, not the entire feature.
- Signed out ("Use without an account") shows "Apps Stella builds for you" with Sign in. A cloud session that is not ready after 15 s shows the load-failure state.
- Empty states pause only their looping art while the window is unfocused. A hidden test copy's window never has focus, so it shows the unfocused state as it is (a reload alone leaves the page believing it has focus; `drive` clicks and `$S shot` refocus the window).
