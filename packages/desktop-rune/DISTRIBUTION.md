# Distributing the Rune engine

How `stella-engine` is built, published and started by the launchers. Rune is the desktop engine:
a launcher starts it for every source that pins an engine build. Sources from before this one
still carry the Electron app, and a launcher starts that for them where the engine can't run.

## Builds

`.github/workflows/build-rune-engine.yml` builds and smoke-tests the engine on pushes to `master`
and `rune/**` that touch `packages/desktop-rune/**` or `launcher/**`.

| platform     | runner          | target                    |
|--------------|-----------------|---------------------------|
| linux-x64    | ubuntu-24.04    | x86_64-unknown-linux-gnu  |
| linux-arm64  | ubuntu-24.04-arm| aarch64-unknown-linux-gnu |
| darwin-arm64 | macos-15        | aarch64-apple-darwin      |
| darwin-x64   | macos-15        | x86_64-apple-darwin       |
| win-x64      | windows-2025    | x86_64-pc-windows-msvc    |
| win-arm64    | windows-11-arm  | aarch64-pc-windows-msvc   |

- Profile `dist` (thin LTO, one codegen unit, stripped). Each job uploads the artifact
  `stella-engine-<platform>` holding the binary, its `.sha256` and a `.json` with bytes, gzip
  bytes and build seconds; the job summary shows the same.
- Rune is a private git dependency (`github.com/1missthesun/rune`). CI reads it with the read-only
  deploy key `stella CI (read-only)` on that repo, stored as the Actions secret `RUNE_DEPLOY_KEY`
  on `1missthesun/stella`; git rewrites the https URL to ssh for that one repo. Only binaries leave
  CI, so Rune can stay private; the one cost is that a builder without the key can't compile the
  engine (they can still run Stella with a published engine, or `--engine-bin`).
- `launch (linux-x64)` starts the built binary on a headless sway with lavapipe and the TS host, waits for
  `first_content_frame` and uploads a screenshot and metrics (`stella-engine-linux-x64-launch`).
- `launch (win-x64, WebView2)` builds master's native helpers, starts the engine and host
  services on the runner's desktop, opens a window and the WebView2 media page, plays audio,
  records the screen, reads input through the hook, runs meeting capture and uploads a
  screenshot (`stella-engine-win-x64-launch`).
- `launcher compiles` builds the three launchers (compile only, nothing signed).

## Publishing

`.github/workflows/publish-rune-engine.yml`, run by hand (`workflow_dispatch`); nothing publishes
on push.

- Version: the first 12 hex digits of the git tree of `packages/desktop-rune/engine`
  (`git rev-parse HEAD:packages/desktop-rune/engine`). The engine directory is self-contained
  (sources, `Cargo.lock`, vendored wry), so the same engine always gets the same version and a run
  for an already-published version stops early (`force` rebuilds).
- Builds the six targets with `dist`, then packages:
  - Linux: `stella-engine-linux-<arch>.zip` holding `stella-engine` (manifest `member`).
  - macOS: `stella-engine-darwin-<arch>.zip` holding `Stella.app` (manifest `app`), with the
    Info.plist below, the Stella icon, and a Developer ID signature with the identity Electron
    Stella has (secrets `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`,
    `APPLE_SIGNING_IDENTITY`, team `vars.STELLA_APPLE_TEAM_ID`), verified against
    `ElectronIdentity.requirement`. Without `publish` it is signed ad hoc.
  - Windows: `stella-engine-win-<arch>.zip` holding `stella-engine.exe`, Authenticode-signed
    with the launcher's DigiCert certificate (same checks as `build-launchers.yml`).
- With `publish` on, uploads every zip and then `manifest.json`
  (`{"version", "assets": {<platform>: {"url", "sha256", "member"|"app"}}}`) to R2
  `runtimes/stella-engine/<version>/`, immutable. The manifest goes last, so its presence means
  the whole build is there.
- Pinning: `node scripts/pin-rune-engine.mjs [--version <v>]` downloads the published manifest
  and every asset, checks each sha256, and writes the `stellaEngine` entry into
  `packages/desktop/launcher.json`. Committing that is what moves installs onto the engine: the
  launcher reads the entry from the source it is about to start.

Ship order: publish the engine, pin it and commit, publish the launchers
(`build-launchers.yml`, `publish`), then publish the app source.

## Choosing the engine

Linux `stella-launcher.c`, Windows `stella-launcher.cpp`, macOS `Launcher.swift` + `Install.swift`,
in this order:

0. A source without the Electron app (no `packages/desktop/electron/start.mjs`, the Rune host
   present) runs only on Rune: the rest of this list doesn't apply. Where the engine can't run
   (no pinned build for the platform; on Linux no Wayland session or no WebKitGTK 4.1), the
   launcher stops with a message naming what to install or sign in to, instead of falling back
   to an Electron the source doesn't have. Launchers from before this rule fall back anyway and
   fail to start that Electron.
1. `--engine rune|electron` or `STELLA_LAUNCHER_ENGINE=rune|electron`.
2. `--engine-bin <path>` / `STELLA_LAUNCHER_ENGINE_BIN=<path>`: a local engine binary (a CI
   artifact or `engine/target/dist/stella-engine`); implies rune.
3. The file `<launcher root>/electron-engine` forces Electron and `<launcher root>/rune-engine`
   forces Rune (`~/.local/share/stella/`, `~/Library/Application Support/Stella/`,
   `%LOCALAPPDATA%\Stella\`).
4. Otherwise Rune when the source has `packages/desktop-rune/host/main.tsx` and its
   `launcher.json` pins an engine asset for this platform; Electron when it doesn't.

The choice reads the source and its `launcher.json`, never `node_modules`, so it is made the same
way on a first install before dependencies exist, and again on every start and every relaunch
after an Update (the launcher re-reads the updated source).

## Upgrading from Electron

Nothing is migrated: Rune uses Electron Stella's userData, data directories and account, so the
same chats, settings and sign-in open.

- New launcher, new source: Rune. The first start downloads the engine (about 15 MB) next to Bun
  and builds the host and UI bundles once.
- Old launcher (Electron only), new source: it can't start Stella, since the source has no
  Electron. Such a launcher updates itself to a Rune-capable one at its next start, before it
  starts the source, so this holds only for one that has never been able to reach
  `launcher/stable`.
- New launcher, old source (or a source without a pin for the platform): Electron, until an
  Update brings the new source.
- Launchers update themselves from R2 `launcher/stable` (checked at start and every 6 hours while
  Stella runs, an hour after a failed check), so installs move to Rune at the first start of
  Stella after the new launcher is published and staged. A launcher hands over to a newer one
  staged on disk before every start: the first, an Update's relaunch and a crash restart. That
  self-update is the one-time step; nothing else is asked of the user.
- Launchers from before that (they hand over only at their own cold start, which a Stella left
  open never has) are moved on by Stella: on an Update's relaunch, and at startup when the
  resident launcher is older than the one staged, `main/launcher-handover.ts` starts the
  staged launcher (`--start`, waiting for the old launcher to exit and free its lock) and exits
  0, so the old launcher exits instead of starting Stella again. Launchers that hand over
  themselves set `STELLA_LAUNCHER_HANDOVER=1` and Stella leaves it to them.
- `launcher.json` may set `"minimumLauncher": <version>` when a source needs a newer launcher:
  before starting it, a launcher older than that checks for an update at once and hands over to
  what it stages (it starts the source itself when nothing newer is published).
- The source has no Electron: no `electron` dependency, no Electron main process, no
  `packages/desktop-ui`. The main services live in `main/` and call the platform layer
  (`host/platform`) directly. An install still on an Electron source moves across with an
  ordinary Update (the launcher re-reads the source and starts Rune), provided its launcher can
  run Rune here; the Mac launcher's Electron identity bundle is no longer fetched.

## How a launcher runs the engine

1. Install, verification, Bun, `bun install` and `prepare-install.mjs` run first.
2. The engine is a versioned runtime like Bun: `packages/desktop/launcher.json` has
   ```json
   "stellaEngine": { "version": "<v>", "assets": { "<platform>": { "url": "…", "sha256": "…", "member": "<path in zip>" } } }
   ```
   and the launcher installs it to `<root>/runtimes/stella-engine-<v>/stella-engine[.exe]`
   (checksum-verified, GitHub URLs go through the releases mirror like Bun). An asset without
   `member` is the bare binary. On macOS an asset with `"app": "Stella.app"` is a zipped bundle:
   the launcher checks its signature against `ElectronIdentity.requirement` and installs it as
   `<root>/runtimes/stella-engine-<v>/Stella.app`. `linux-x64-baseline` and `win-x64-baseline`
   use the x64 build. Asking for Rune by hand on a source without
   `packages/desktop-rune/host/main.tsx` or without an asset fails with a clear message.
3. The launcher spawns `stella-engine` (no arguments, cwd = app source) with the usual Stella
   environment plus `STELLA_LAUNCHER_ENGINE=rune`, `STELLA_RUNE_ROOT=<app>/packages/desktop-rune`,
   `STELLA_RUNE_BUN=<runtimes>/bun-<v>/bun` and `STELLA_RUNE_SERVICES=1` (the host boots Stella's
   services, not the demo UI). The engine starts the TS host with that Bun. The first start after
   an install or Update runs the host and UI from source and writes their bytecode bundles to
   `packages/desktop-rune/.cache` (gitignored); later starts load those while they match the
   sources (HOST.md, "Boot bundles"), so the app source must stay writable, as it is for
   self-modification.
4. The supervisor protocol is unchanged. On Linux and macOS the launcher's channel is fd 3, which
   the engine passes to the host. On Windows the host connects to `STELLA_LAUNCHER_PIPE`; the pipe
   accepts the engine's direct child as well as the engine itself. Master's `launcher-client.ts`,
   running in the host, sends `ready` on the shim's `BrowserWindow` `ready-to-show`, and handles
   `quit` and `sign`. The engine spawns the host with fd 3 inherited unchanged; the bridge pipes
   live elsewhere (fd 4/5).

Known gaps:

- The Linux launcher's log is still `logs/electron.log` for both engines (other tools read it).
- Rune has its own single-instance lock (`RuneSingleton.sock`), separate from Electron's. One
  launcher starts one engine, so this only matters when someone runs both by hand.

## Linux: realtime voice needs a Chrome

Stock WebKitGTK has no WebRTC, so on Linux the voice media page runs in a headless Chrome or
Chromium started while voice is on (`host/media/chromium-media.ts`). The host takes the first of:
`STELLA_RUNE_CHROMIUM`; `~/.local/share/stella/runtimes/chrome/chrome`; the newest Chrome for
Testing the stella-browser CLI installed under `~/.stella-browser/browsers/chrome-<version>/`;
a system Chrome/Chromium (`/usr/bin/chromium`, `google-chrome-stable`, snap). With none of them,
voice reports that it cannot start; nothing downloads one for voice alone. Where Ubuntu's
AppArmor user-namespace restriction blocks Chromium's sandbox for that binary, the page is
started again with `--no-sandbox` (it loads only Stella's own page).

## Linux: media needs GStreamer plugins

Electron carries its own codecs; on Linux the engine plays `<video>`/`<audio>` through GStreamer
(Rune's `gstreamer` backend), as WebKitGTK does. The engine links `libgstreamer`, `libgstapp`,
`libgstvideo` and `libgstpbutils`, which WebKitGTK 4.1 already depends on (Arch
`gst-plugins-base-libs`, Debian `libgstreamer-plugins-base1.0-0`), so it adds no library. Decoding
needs the plugins: `gst-plugins-base` (Ogg, Vorbis, Theora, Opus, WAV), `gst-plugins-good`
(WebM/Matroska, MP4, VP8/VP9, FLAC) and `gst-libav` (H.264, HEVC, AAC, MP3). WebKitGTK lists the
same ones as optional, and desktop installs usually have them. A clip whose plugin is missing
fails with a message naming it and the package (`media.state` → `error`), and the viewer shows its
placeholder. Bundling plugins was rejected: they must match the system GStreamer's ABI and
registry, and they pull codec libraries (libvpx, FFmpeg) per distro. Routing decoding through the
on-demand voice Chromium was rejected too: it exists only while voice runs and draws no frames
into the engine.

Packages when Rune ships on Linux: the AUR package lists them as optional (`gst-plugins-good`,
`gst-libav`); the install script, which today installs only what the launcher's window needs,
should add `gst-plugins-good gst-libav` (pacman), `gstreamer1.0-plugins-good gstreamer1.0-libav`
(apt), `gstreamer1-plugins-good gstreamer1-plugin-libav` (dnf) or
`gstreamer-plugins-good gstreamer-plugins-libav` (zypper) once the launcher starts Rune by default.

## macOS bundle and media access

TCC decides microphone and screen access for the *responsible* process. The launcher spawns the
engine with responsibility disclaimed (`Supervisor.swift`), so the engine is responsible for
itself and for everything below it: the Bun host, the runtime worker, `mic_capture`, the media
WebView's WebContent process and ScreenCaptureKit streams. A bare `stella-engine` binary has no
Info.plist, and TCC kills a process that touches the microphone without a usage string. So until
the engine ships as a bundle, the host only reports access (`askForMediaAccess` returns the
current status and never prompts), and capture works only where some other app is responsible
(a run from Terminal or Stella).

The engine ships as `Stella.app/Contents/MacOS/stella-engine`, the same identity Electron Stella
had (`ElectronIdentity` in `Prepare.swift`), so access already
granted to Stella carries over:

| Info.plist key | Value |
|---|---|
| `CFBundleIdentifier` | `com.stella.app` |
| `CFBundleExecutable` | `stella-engine` |
| `CFBundleName`, `CFBundleDisplayName` | `Stella` |
| `NSMicrophoneUsageDescription` | `ElectronIdentity.microphoneUsage` ("Stella uses your microphone for voice conversations and screen recordings.") |
| `NSSpeechRecognitionUsageDescription` | `ElectronIdentity.speechRecognitionUsage` |
| `LSMinimumSystemVersion` | `12.3` (ScreenCaptureKit) |
| `NSHighResolutionCapable` | `true` |

- Signing: Developer ID with the launcher's team, so the designated requirement is the one
  `ElectronIdentity.requirement` checks (`anchor apple generic and identifier "com.stella.app" and
  certificate leaf[subject.OU] = <team>`). TCC keys grants on that requirement: an ad-hoc or
  differently signed engine starts with no grants and prompts again.
- Hardened runtime: Electron's identity is signed without it (`codesign --deep`, no
  `--options runtime`) and is not notarized; the launcher downloads it without quarantine. If the
  engine is signed the same way it needs no entitlements. If it is signed with
  `--options runtime` (needed for notarization), it needs `com.apple.security.device.audio-input`
  (without it microphone access is refused without a prompt) and, if video capture is ever
  used, `com.apple.security.device.camera`. ScreenCaptureKit has no entitlement or usage string:
  it is the "Screen & System Audio Recording" grant, keyed to the same requirement.
  No JIT entitlements: the engine runs no JavaScript itself (Bun is a separate binary, WebKit's
  JIT runs in its own XPC processes).
- Screen recording: macOS 15 re-asks monthly ("continue to allow") for apps that capture without
  `SCContentSharingPicker`; the grant survives engine updates only while the requirement holds.
- Prompting: an engine whose executable sits in an `.app` bundle sets `STELLA_RUNE_MEDIA_PROMPTS=1`
  for the host (`spawn_ts` in `engine/src/main.rs`); a bare binary never does, because the alert
  would name whichever app launched it. With it, `systemPreferences.isTrustedAccessibilityClient(true)`
  shows macOS's Accessibility alert. `askForMediaAccess` still reports status only: asking for the
  microphone needs an engine command around `AVCaptureDevice requestAccessForMediaType:completionHandler:`
  (a block, so objc2 in the engine, not Bun FFI). Screen access is asked by master's
  `screen_permission` helper, which runs unchanged.

### Accessibility (ink, marks, global input)

Electron asks `systemPreferences.isTrustedAccessibilityClient` in its main process, so the grant
belongs to Stella.app. Under Rune the same call runs in the Bun host and goes to
`AXIsProcessTrustedWithOptions` over FFI (`host/electron/macos-media.ts`). TCC answers for the
responsible process, so everything below the engine counts as the engine: the host's check and
prompt, the engine's CGEventTap (`engine/src/inputhook.rs`), and the `stella_show` ink helper the
host spawns.

- The binary that needs the grant is `Stella.app/Contents/MacOS/stella-engine`, bundle id
  `com.stella.app`. Signed with the launcher team's requirement (above), a grant already given to
  Electron Stella carries over, so users are not asked again.
- The flow is Electron's, unchanged: Show Stella's controller checks `hasMacPermission("accessibility")`,
  asks once with `requestMacPermission("accessibility")` (the macOS alert), and opens
  `x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility` through
  `shell.openExternal`.
- Proof without changing System Settings (`accessibility-tcc-mac.txt`): the host's check returns
  true from a granted dev shell and false when the same Bun code runs under a fresh, never-granted
  bundle launched with `open`, with no alert shown.
