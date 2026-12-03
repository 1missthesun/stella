# Desktop companion

The companion is the floating Stella mark that sits over every window. It is two transparent, always-on-top Rune windows owned by `main/windows/companion-window.ts`: the small **mark** window (aux mode `companion`, `ui/shell/companion/CompanionMarkRoot.tsx`: hover, click, drag) and the larger **panel** window behind it (aux mode `companion-panel`, `CompanionPanelRoot.tsx`: arc, composer, bubbles), which ignores the mouse until the mark is hovered or the panel has content. Both are routed by `ui/app/AuxWindow.tsx` and are thin views over the full shell's chat: the shell publishes the latest exchange and running-agent count, and runs the sends the companion relays back (`use-companion-bridge.ts`). Both windows are titled `Stella Overlay`, which keeps them out of Stella's own screen captures (content protection is on too).

## Sub-features

- `companion-toggle`: Settings › General › **Desktop companion** ("A small Stella floating over your desktop"; `global/settings/tabs/CompanionSettingsCard.tsx`). Persisted as `companionEnabled` in the data folder's `preferences.json`; off by default.
- `companion-hover`: hovering the mark scales it up and shows the arc: **Read replies aloud: on/off**, **Dictate a message** (Stop dictating and send while recording) and, when voice conversations are on, **Start voice conversation** / End voice conversation.
- `companion-compose`: clicking the mark (`companion-mark`, named **Ask Stella**, or **Close the prompt** while open) opens the composer ("Ask Stella…", an add menu without screen capture, and send/stop) and sends into the active conversation.
- `companion-bubbles` (`use-companion-bubbles.ts`): the latest user message and reply show as bubbles; a "Stella is replying" dots bubble while streaming; each stays 6–18 s by length (3 s after hover ends) then fades. Pressing a bubble (**Open in Stella**) opens the main window. Only fresh exchanges show (within 45 s of the companion appearing).
- `companion-badge`: a count while tasks run ("1 task in progress").
- `companion-drag`: drag the mark anywhere; the anchor persists as `companionAnchor` and follows work-area changes. The panel opens toward the nearer screen edges.
- `companion-menu`: right-click the mark for **Open Stella**, **Hide companion** (turns the setting off) and **Quit Stella**.
- `companion-dictation`: the global dictation shortcut, pressed while no Stella window is focused, shows the companion, focuses its panel and starts recording; pressing again stops and sends (`main/api/dictation.js`).

## Geometry

Sizes are in `packages/contracts/desktop/companion.ts`: the mark is 84 DIP inside a 128×128 window; the panel window is 400×560. Neither resizes. On Hyprland both appear in `hyprctl clients -j` with title `Stella Overlay` (sizes logical: divide DIP by the monitor scale). On macOS they are non-activating panels; the mark window is never focusable.

## Driving it

The session CLI drives any open Rune window: `$S info` lists windows (id `w1`…, kind, title, visibility, bounds), and `--window <id>` on `elements`, `tap`, `type`, `input`, `wait` and `shot` targets one.

- **Enable.** Open Settings › General and `$S tap --role switch --label "Desktop companion"`. Require two new `Stella Overlay` windows in `$S info` and `"companionEnabled": true` in the run's `data/preferences.json`.
- **Hover.** `$S input '[{"type":"move","x":64,"y":64}]' --window <mark>`; require the arc buttons by name in `$S elements --window <panel>` (`Dictate a message`, `Read replies aloud: off`).
- **Compose.** `$S tap --key companion-mark --window <mark>`; require the "Ask Stella…" field in the panel window, then `$S type --text "hi" --enter --window <panel>`. Require the prompt in the main window's transcript (`$S elements --text hi`) and both bubbles in the panel.
- **Drag.** A press-move-release `input` script on the mark window with small moves; require the windows' bounds in `$S info` to move in that direction and `companionAnchor` to change in `preferences.json`.
- **Context menu.** `$S tap --key companion-mark --secondary --window <mark>`; on Linux the menu shows on the private display (`$S shot --screen`).
- **Disable.** Toggle the switch off; require both windows hidden in `$S info` (on Linux with no main window they are destroyed instead) and `companionEnabled: false`.
- **Shortcut.** On Linux, `$S desktop shortcut <id>` presses the bound dictation shortcut in the stand-in desktop; `--mic <file>` feeds the recording.

## Gotchas

- `--account signed-out` runs have no dictation route on Linux and Windows: the dictation path shows "Sign in to use dictation". Use a signed-in account (or a macOS run, where Apple's recognizer is the fallback) to exercise transcription.
- The composer collapses on OS blur only after it actually had focus; a headless or unseen window may never get focus, which is expected.
- Drag assertions should check direction, not exact distance.
- `$S shot` of the main window never shows the companion (separate windows, excluded from captures); shoot the companion's own window or, on Linux, `--screen`.
