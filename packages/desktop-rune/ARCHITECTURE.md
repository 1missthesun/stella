# Stella on Rune

Stella's desktop app: a compiled Rune engine draws every window, the UI host (one Bun process)
runs the main services and the interface, and the runtime worker (another Bun process) runs the
agents. The host and the worker stay separate processes: a crash in one doesn't take the other,
and the worker restarts in place.

## Processes

```
stella-engine (Rust, Rune)                 bun host/main.tsx (UI host, one process)
  windows, GPU, Taffy layout, Parley text    host/bridge      protocol client
  input, IME, spellcheck, AccessKit           host/reconciler  React 19 → engine tree
  scrolling, springs, selection               host/platform    app, windows, tray, shortcuts, ... on the engine
  menus, tray, global shortcuts               host/dom         window/localStorage/... for UI logic
  clipboard, dialogs, notifications           main/**          main services (auth, updates, capture, files, ...)
  drag and drop, file drops                   ui/**            the app (hot-swapped, self-modified)
  lazy OS WebViews (wry)          ◄─binary─
                                  ─JSON────►  runtime worker (separate Bun process)
                                              on demand: Chromium for agent browsing
```

- The engine spawns the host and owns nothing app-specific. It never runs app logic.
- `main/**` calls `host/platform` directly: app, BrowserWindow (→ engine windows), webContents
  (→ UI host or Chromium pages), shell, dialog, clipboard, nativeTheme, nativeImage, screen,
  powerMonitor, globalShortcut, Menu, Tray, Notification, safeStorage, session/protocol
  (→ WebViews), net. It is a typed module, so a call it lacks is a type error, not a crash.
- `window.desktop` in the UI is the desktop services' API (`main/api/*`, composed in
  `main/api/index.ts`), bound to the calling window by `host/services/desktop-api.ts`: typed
  methods that run in this process, with arguments and results structured-cloned. Services
  reach the UI through typed events (`main/api/events.ts`), which the UI subscribes to with the
  API's `on…` methods. A call the API lacks fails the typecheck.
- Browser-only APIs (WebRTC voice, getUserMedia, pdf.js, office previews) run in an on-demand
  hidden WebView; agent browsing (CDP) runs in a Chromium started only when an agent browses.
- HTML deliverables, canvases and Cloud Apps render in lazy OS WebViews (`<webview>`):
  WKWebView (macOS), WebView2 (Windows), a WebKitGTK subsurface (Linux, which is Wayland only;
  see host/ELEMENTS.md).

## Bridge (host/bridge.ts ⇄ engine/src/protocol.rs)

- TS → engine: length-prefixed binary frames, one per React commit: CREATE, PROPS (JSON),
  APPEND, INSERT, REMOVE, COMMIT, CMD (JSON, optional request id for replies).
- Engine → TS: JSON lines: element events (press, input, submit, key, focus, layout, scroll,
  hover, drop, contextmenu, link), window events, menu/tray/shortcut events, replies.
- Windows are elements: `<window>` children of the root, so React portals open, update and close
  windows (main, detached viewers, companion, overlays). Each window commits independently.
- Hover, press, scrolling, selection, typing, IME, focus rings and every animation run in the
  engine at display rate. Only state changes cross the bridge.

## UI (ui/)

- `ui/kit` Stella's design system on the host elements (buttons, menus, popovers, dialogs,
  tooltips, switches, fields, tabs, toasts, Markdown, code, icons), themed from `@stella/theme`.
- `ui/shell`, `ui/chat`, `ui/settings`, ... are the surfaces; stores, hooks, i18n catalogs and
  platform helpers sit beside them (`ui/features`, `ui/shared`, `ui/platform`).
- State lives in stores outside hot-swapped modules: a live edit keeps everything.
- The same `ui/` builds for the web (stella.sh/chat) through a DOM host that implements the host
  elements with react-dom (WEB.md).

## Ground rules

- Unit tests are banned: never write, update or run them. Prove in the real running app
  (`scripts/session.ts`, a private headless compositor for screenshots; real-display runs only
  floating and unfocused), plus typecheck, lint and builds.
- Rune is pinned at `github.com/1missthesun/rune` (private mirror, branch `stella`). Engine-side
  Rune fixes go there as commits on `stella`; bump the `rev` in `engine/Cargo.toml`.
