# Desktop companion

The companion is the floating Stella mark that sits on top of every window. It is two transparent, always-on-top windows served by one entry (`companion.html`): the small **mark** window (`?window=companion`, hover / click / drag) and the fixed-size **panel** window behind it (`?window=companion-panel`, arc / composer / bubbles) that is click-through until the mark is hovered or the panel has content. Both are thin views over the full shell's chat runtime: the shell publishes the latest exchange and running-agent count, and executes the sends the companion relays back.

## Sub-features

- `companion-toggle` shows or hides it from Settings › General › **Desktop companion**, persisted across launches.
- `companion-hover` reveals the arc of buttons (read aloud, dictate, voice) around the mark.
- `companion-compose` opens the prompt pill on click and sends into the active conversation.
- `companion-bubbles` mirrors the latest user message and reply as bubbles that fade after a dwell.
- `companion-drag` moves the mark anywhere on screen; the anchor is persisted.
- `companion-dictation` routes the global dictation shortcut here whenever the full shell is not focused: press to start, press again to transcribe and send.

## How to get to it (user POV)

- Settings › General › **Desktop companion** switch.
- Hover the mark for the arc; click it for the composer; drag it to move; right-click for Open Stella / Hide / Quit.
- Press the dictation shortcut from any other app to summon it and start recording.

## Driving it

The mark and the panel are their own Rune windows: `$S info` lists them, and `--window <id>` points `elements`, `tap`, `input`, `shot` and `record` at one.

- **Enable.** Settings, then `$S tap --role switch --label "Desktop companion"`. Require both companion windows in `$S info` and `companionEnabled: true` in the run's `data/preferences.json`.
- **Hover.** `$S input --window <mark> '[{"type":"move","x":64,"y":72}]'`; require the arc in the panel window (`$S elements --window <panel>`).
- **Compose.** Tap the mark, type into the panel's composer, send; require the prompt in the main chat and a user bubble then an assistant bubble in the panel.
- **Drag.** `$S input --window <mark>` with a `drag`; require `companionAnchor` in `data/preferences.json` to change.
- **Disable.** Toggle the switch off; require both windows gone from `$S info` and `companionEnabled: false`.

## Gotchas

- `--account signed-out` runs cannot record: the dictation path shows the "Sign in to use dictation" notice. Use `--account pro` to exercise transcription.
- The window collapses the composer on OS blur only after it actually received focus; on a workspace the user is not viewing (Hyprland), focus may never be granted, which is expected.
- Hover ends when the pointer leaves the mark window: move it out with `$S input`, or accept that hover stays on in a scripted run.
- The mark is excluded from Stella's own screen captures (content protection), so a shot of the main window never shows it; shoot its own window (`$S shot --window <mark>`) or the whole private display (`--screen`).
