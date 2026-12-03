# Record screen (Show Stella)

The user records their screen while talking, clicking and drawing red marks. The capture goes to Stella as a message with a transcript and a contact sheet of moments, which the show-me skill reads. It works on macOS and Windows; Linux has no recorder.

## Entry points

- **Add menu.** Composer **Add** (+) › **Record screen** (`chat/ComposerAddMenu.tsx`, `app.chat.addMenu.showStella`), with its shortcut shown on the right.
  - It is listed only when `recordScreen.available`: a Mac or Windows install with the native `stella_show` helper.
  - Otherwise the status reason is `platform` or `missing-helper`, and the menu has only **Attach files…** and **Screenshot**.
- **Global shortcut.** **⌥⇧S** / **Alt+Shift+S**, falling back to **Ctrl+Alt+S** when that can't be registered. It is registered as "Record screen" and toggles recording on and off (`main/services/show-stella/show-stella-controller.ts`).
- **Updates wait.** An Update that needs a restart waits for the recording; the top-bar update pill says "After your recording".

## Recording

- **Permissions (macOS).** On a Mac, the first start asks for Screen Recording, and opens System Settings when it's denied. Accessibility is asked once, for drawing.
- **Drawing.** Drawing is always available on Windows, and on a Mac once Accessibility is granted.
  - Overlay hint: "Hold {shift} to draw · {shift}-click to pin · Esc to discard"; without drawing, just "Esc to discard".
  - Tagline: "Talk and draw to show Stella what you mean."
- **Keys while recording.** **Esc** is registered globally and discards the recording, and **⌘Z / Ctrl+Z** undoes the last mark. A recording stops by itself at 10 minutes.

## Review and send

- **Review card.** When recording stops, a review card appears: the native `show_panel`, or the in-window overlay `shell/overlay/ShowStellaReviewCard.tsx`.
  - Its title carries the duration. It has **Add a note…**, then **Send**, **Open in Stella** and **Discard**.
  - Left alone, it adds the recording to the composer after 20 s (up to 60 s while hovered). A safety timeout closes the review after 3 min.
  - A send that hasn't finished in 2 min falls back to the composer.
- **Transcription.** The main window transcribes the audio with the user's dictation route, falling back to the on-device recognizer (`features/show-stella/use-show-stella.ts`, `capture-transcript.ts`). If both fail, the capture says "The words couldn't be transcribed." The helper then builds the capture folder.
- **Composer chip.**
  - It reads "Screen recording · {duration}" ("Preparing…" while building, "This recording couldn't be prepared" on failure).
  - Its actions are **Save video to Drive** and **Remove recording**.
  - The moments image's alt text is "Moments from your screen recording".
  - With only a recording attached, the composer placeholder is "Ask about the recording…".
- **Storage.** Captures live in `<data>/captures/<YYYY-MM-DD>/show-YYYYMMDD-HHMMSS-xxxx`. Raw recordings are kept 7 days and captures 30 days.

## Driving it

- **Where to test.** Use the Mac or the Windows `test` box; omarchy (Linux) can only confirm the item is absent from the Add menu.
- **Native helpers.** Worktrees and clones lack the gitignored native helpers: copy `packages/native/out/darwin` (Mac) or `out/win32` (Windows) from a built checkout, or build them.
- **Mac permissions aren't isolated.** Rune has no `--own-app-identity`: Screen Recording, Microphone and Accessibility prompts and grants on a Mac are shared with the user's Stella (or charged to the app that owns the agent's shell). Keep to one test copy on the Mac and close it when done.
- **Shortcut collisions.** A test copy's global shortcut is live on the real keyboard and can collide with the user's own Stella. Start recording from the Add menu (`$S tap --label "Add"`, then `$S tap --label "Record screen"`) rather than the shortcut while his Stella runs.
- **Speech.** `--mic <file>` feeds the transcription a known clip; require its words in the capture transcript.
- **Evidence.** Collect the composer chip after stopping, the capture folder's files (video, transcript, contact sheet), and the sent message's attachment.

## Gotchas

- **Publishing.** Record screen appears for users only once the native helpers are published: a master push must stay the head until `build-native-helpers` finishes, or installs never get the helper.
- **Screenshots.** Renderer screenshots (`$S shot`) never show native menus, the recording overlay or the native review panel.
  - On a Mac, capture those with one `screencapture -R`, only while the user is idle (`ioreg` HIDIdleTime ≥ 20 s). Never loop screencapture.
  - Or use the in-window review overlay, which `$S shot` does show.
