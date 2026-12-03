# Agent cursor and computer use

Tasks control desktop apps through `sky` in the `code` tool (skills `stella-computer-macos`, `stella-computer-windows`, `stella-computer-linux`; the `stella-computer` executor in `packages/runtime/kernel/computer-use/stella-computer-executor.ts`) and browsers through `browser` ([Browser](./browser-and-takeover.md)). The agent cursor shows where an action lands; it is presentation only, the real OS or page input is what acts.

## Computer use by platform

- **macOS**: the native helper `desktop_automation` (Accessibility tree, ScreenCaptureKit; `packages/native/src/desktop_automation.swift`), one per task session, released at the task's run end and self-exiting after 15 idle minutes. Needs Accessibility and Screen Recording for the helper's identity; a call costs about half a second.
- **macOS locked use**: Settings › Privacy › **Locked computer use** (`NativeLockedComputerUseCard`, mounted from `settings/tabs/PrivacyTab.tsx`) ("Keep computer-use tasks running after this Mac locks."; elsewhere "Locked computer use is only available on macOS."). It installs a SecurityAgent authorization plug-in (`native/src/locked_use_*`, `/Library/Security/SecurityAgentPlugins/StellaLockedComputerUseAuthorizationPlugin.bundle`, root) and takes a short unlock lease per action (`computer-use/mac/locked-use.ts`; CLI `stella-computer locked-use status|enable|disable|install|uninstall`).
- **Windows**: the native helper `stella_computer_helper` (`packages/native/src/stella_computer_helper.cpp`). Background by default (`delivery: "background"`: UI Automation patterns, PostMessage, PrintWindow; the user's pointer and focus stay put). Chromium-based apps, XAML, GTK and VCL mouse input need `delivery: "foreground"`, which a task uses only when the user asked Stella to take over the screen; otherwise the call returns `foreground_refused` ("Nothing was sent and Stella did not take over the screen…"). Coordinate actions are pixel-checked around their points.
- **Linux (Hyprland only)**: pure TypeScript, no native helper (`computer-use/linux-session.ts` + `linux/`: `atspi.ts`, `dbus.ts`, `hyprland.ts`, `virtual-pointer.ts`): its own D-Bus client to AT-SPI, Hyprland IPC, `grim` window capture, and a `zwlr_virtual_pointer` client for foreground input (same take-over rule). Chromium-based apps need `--force-renderer-accessibility`, Qt `QT_LINUX_ACCESSIBILITY_ALWAYS_ON=1`; without a tree the result says to work from the screenshot. Windows on hidden workspaces stop drawing (pictures go stale while AT-SPI stays live).

## Agent cursor

- **Native (macOS, Windows)**: Stella's pink-to-cyan gradient pointer, one 46×48 PNG drawn at 23×24, the same bytes in both helpers (`softwareCursorImage`, `kAgentCursorPngBase64`). A click-through overlay attached to the target window that never takes focus; moves take about 0.85 s on a curve with a slight overshoot and settle. A white vector arrow means a stale native helper. The Windows overlay is excluded from OS capture.
- **Browser (Stella's browser and extension tabs)**: no image or animation: a blue arrow with a white outline drawn by Chrome's own highlight overlay (`Overlay.highlightQuad`) at each agent mouse event, scaled for the device pixel ratio. Stella's browser draws it from the CDP adapter (`main/services/in-app-browser-cdp-adapter.ts`, shape in `packages/stella-browser/extension/lib/agent-cursor.js`) and hides it when the task's client goes; extension tabs draw it from the stella-browser service (`cli/src/native/extension_pipe.rs`) and hide it after 20 s idle. The click is not delayed for it.
- **Linux**: no agent cursor.
- The Browser section marks a tab a task is driving with a small agent mark ("A task is using this tab").

## Live verification

- **Stella's browser.** In a test copy, have a reply link a safe page with two separated buttons and click the link (that is how the Browser section opens), have a task click both, and `$S record` the window (the page's frames are part of it). Require the blue arrow at each button as its page change lands.
- **Extension tabs.** Only in a throwaway Chromium with the extension loaded by hand (see [Browser](./browser-and-takeover.md)); never the user's Chrome. Capture that Chromium's window.
- **macOS.** On the Mac, have a test task snapshot and click a safe app (Calculator, TextEdit, a throwaway Chrome profile; never the user's Chrome; System Settings is forbidden). A Rune test copy's Accessibility and Screen Recording grants aren't isolated from the user's Stella (Rune has no own-app identity yet; prompts are charged to the app that owns your shell), so never change those grants for a test. Worktrees lack the gitignored `packages/native/out/darwin`; copy it from the main checkout. A quick native check: `desktop_automation snapshot --pid <pid> --state <file> --no-inline-screenshot`. Record one continuous capture, never a `screencapture` loop.
- **Windows.** On the Windows test machine (`test`, or `anym` when online), Notepad or Calculator in background and foreground delivery; background must leave the physical pointer and focus alone.
- **Linux.** Never on the user's workspace: run the target app in a nested Hyprland or on a special workspace with `render_unfocused`, drive it through a test task, and capture with `grim`.
- Keep frames for start, in flight, arrival and the changed target; a command receipt is not visual proof.

## Gotchas

- Installs fetch native helpers from R2 whenever HEAD changes; `packages/native/out/<platform>/.stella-native-helpers.json` names the installed build. A master push of `packages/native` publishes to every install and goes through the release task; never `cp` over a running macOS helper (it gets SIGKILLed): stage and `mv`.
- macOS helpers launched from a new path may lack Accessibility even when the user's installed helper is trusted.
- On Linux, AT-SPI GrabFocus on Chromium makes it activate itself and, with omarchy's `focus_on_activate`, steal focus.
