# Chat

Chat is Stella's primary desktop surface: one long-running conversation, always the pinned **Chat (⌘1)** tab. The user writes in the composer ("Do anything") and the turn runs where Stella works (top bar computer picker: this computer, another computer, or the cloud). There is no conversation history, conversation tabs, or New chat control; the active conversation comes from the root route (`?c=`).

## Sub-features

- `chat-ready`: an active conversation id on the chat surface and an enabled composer.
- `chat-send`: the user bubble appears at once. Each send is kept in localStorage until the runtime takes it (replayed after a relaunch; `features/chat/pi/desktop-send-outbox.ts`). An in-flight or not-yet-synced send shows nothing under the bubble (Rahul, 2026-11-30); only a failed send shows "Not sent" with Retry/Remove. A send that fails for sign-in or no usable model is held with a composer notice and retried.
- `chat-silent-turns`: when a turn has nothing to say (for example a task report that needs no reply) the orchestrator writes `<no-reply/>` (`SILENT_REPLY_MARKER` in contracts); every surface drops a reply that is only the marker or an old placeholder ("No response requested.", "No reply needed.", `NO_REPLY`; `isSilentReplyText`), so nothing is posted.
- `chat-dictation`: the mic button records with a waveform row under the unchanged textarea and a timer; there are no partial words. Routes (`features/dictation/services/dictation-transcriber.ts`): signed in with streaming on, the Meta realtime relay (`/dictation/socket`); signed in otherwise, managed `/api/dictation/transcribe`; signed out, the user's OpenRouter key; on a Mac, Apple's on-device recognizer when nothing else is available and as the fallback whenever the chosen route fails (signed out, usage limit, offline, bad key). With no route at all the button opens "Turn on dictation". The mic opens only on the tap and closes right after. On a Mac the microphone is opened by the `mic_capture` native helper (from the host on the shortcut, from the button's press otherwise), with getUserMedia as the fallback; build it with `swiftc -O -o packages/native/out/darwin/mic_capture packages/native/src/mic_capture.swift -framework CoreAudio -framework Foundation` (`--fake-mic` runs use the fallback).
- `chat-alerts`: an unread count on the dock/taskbar icon and a message sound (default Bubble; Settings › General) for Stella's visible messages while the chat isn't in view; Linux Do Not Disturb is respected (`features/chat-alerts/`). Test copies are muted unless launched `--audible`.

## How to get to it (user POV)

- Launch Stella. An empty conversation opens on [Home](./home.md); after the first send the timeline replaces it.
- Type in **Do anything** and press Enter (Shift+Enter for a newline).
- Pick where it runs from the computer icon (**Where Stella works**) in the top bar.

## Driving it

Preconditions: no dialog or menu over the composer; a fresh `$S start` (a new account) for an empty conversation.

- **Ready.** `$S wait --key composer` (or `$S elements --role textbox`); require an enabled composer.
- **Draft.** `$S type --text "hello"`, then `$S shot`.
- **Send.** `$S type --text "hello from verify-stella" --enter`; require the user message (`$S wait --key chat-row:user`) or a bounded visible error. Don't wait indefinitely for model output.
- **Cloud working state.** Choose **Where Stella works** › **Cloud**, send a turn that delegates a delayed task. Require Stop while Stella responds, then no Stop or trailing working dots after its acknowledgment while the task runs, after the task's reply, and after a reload.
- **Silent turn.** Have a task report something that needs no answer and require no new assistant bubble (the journal has the marker; no surface shows it).
- **Durable send.** Send, then stop the run's worker before it takes the message and relaunch: the bubble must come back (with nothing under it) and go out once.
- **Dictation.** Start with `--mic <audio file of speech>` (any format ffmpeg reads, e.g. a clip from `stella-media`'s speech model), press **Start dictation**, wait, press **Stop dictation and transcribe**, and require the clip's words in the composer. For the own-key path run against a backend without managed dictation and save an OpenRouter key when asked. The Mac fallback needs the Mac; its Speech Recognition prompt is charged to the app that started the copy (usually the user's Stella), so ask before triggering it.

## Gotchas

- `$S type … --enter` from Home samples the Home composer, which is swapped out, so `composerCleared` can read false; check `$S elements`.
- `$S type --paste` pastes text; a file paste goes through the private display's clipboard (`wl-copy` with the run's `WAYLAND_DISPLAY`), then `$S key v --cmd`.
- The `--mic` clip is the only microphone (silence by default); `--mic real` is only for a person testing by hand.
- A live reply depends on providers; the user turn or an explicit error is enough for the submission path.
- Don't assert a conversation title at once; history and titles update asynchronously.
- Assistant replies have no "Show more" or report popover (removed on purpose); a task's report is reached from its quote bubble and lifecycle row.
