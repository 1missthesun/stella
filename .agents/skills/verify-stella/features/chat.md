# Chat

Chat is Stella's one long-running conversation, and it is always on screen (`#persistent-chat-surface` in `app/routes/root.tsx`, `chat/ChatColumn.tsx`). There is no conversation list, no New chat and no Chat tab. The route `/chat?c=<id>` picks the conversation. A turn runs where Stella works: this computer, another of the user's computers, or the Cloud (top bar **AI** › Where Stella works). With private storage (`chat-storage-preference`, local mode) the conversation lives on this computer. A paired computer's chat goes over the device link, and above its composer a notice names whose chat it is and says it waits while that computer is away (`chat/ComputerLinkNotice.tsx`).

## The composer (`chat/Composer.tsx`, `chat/ComposerPrimitives.tsx`)

From left to right:

- **Inbox** (`composer-inbox-button`): a 40 pt glass circle outside the composer. See [activity and tasks](./activity-and-tasks.md).
- The glass composer pill (up to 800 pt wide; under 600 pt it goes edge to edge):
  - **Add** (+). See [rich chat](./chat-rich.md).
  - The field, a `textbox` keyed `composer-input:…`, with placeholder **Do anything**. The placeholder follows what's attached: "Ask about the screenshot…", "…the file…", "…the pasted text…", "…the selection…", "…this window…", "…what's open…", "…the recording…", "Capturing screen…", and for email "Ask about this, or tell Stella what to do…".
  - The model picker, only when it's pinned (top bar AI › Show in composer) or the chat is another computer's.
  - **Start dictation** (mic). While transcribing it reads "Transcribing…" with a spinner.
  - **Start voice conversation** / **End voice conversation**. It shows only while Live voice is on (rail › Stella), the field is empty, nothing is attached and no dictation is running, and it takes the place of Send.
  - **Send** (accent circle with an up arrow), dimmed until there is something to send.
- **Layout.** Empty or one line, it's a 46 pt pill. It expands to a 20 pt-radius box when text would wrap, during dictation, or with the model pinned. Then the field sits on top, + moves to the bottom left and the controls to the bottom right. It grows a line ahead of the text up to 200 pt, then scrolls.
- **Keys.** Enter sends; Shift+Enter adds a newline. Esc stops a running reply (not while dictating or while the @ menu is open).
  - `@` starts an engine mention menu (Stella, ChatGPT, Claude Code, Gemini, xAI; ↑/↓, Tab/Enter, Esc). Mentions are highlighted in the accent.
  - Pasting files or an image attaches them. A long paste (from 1,200 characters or 18 lines, `contracts/pasted-text.ts`) becomes a "Pasted text" chip.
- **Above the composer** (`AboveComposerCards`), from the top:
  - computer-link notice
  - connector cards
  - cloud-browser intervention card
  - ask cards ([asks](./asks-and-chat-cards.md))
  - the composer notice (held sends, sign-in)
  - starter suggestions ([empty chat](./home.md))

  A paused-session banner sits under the top bar.

## Sub-features

- `chat-ready`: an active conversation id and an enabled field (a field without a conversation is read-only, except on the website).
- `chat-send`: the user bubble appears at once and springs up from behind the composer.
  - Each send is kept in an outbox until the runtime takes it, and is replayed after a relaunch (`features/chat/pi/desktop-send-outbox.ts`). An in-flight or not-yet-synced send shows nothing under the bubble.
  - Only a failed send shows "Not sent" with **Retry** and **Remove** (`chat/SendFailureMarks.tsx`); the bubble's right-click menu also has Retry sending and Remove message.
  - A send that fails for sign-in or no usable model is held with a composer notice and retried (`features/chat/held-send.ts`).
  - Sending while a reply is running steers the running turn. There is no queue UI.
- `chat-stop`: Esc in the composer stops the reply. A **Stop** button appears beside the working indicator only once a turn has run for 60 s (`OVERDUE_TURN_MS`, `features/chat/hooks/use-overdue-stop.ts`).
- `chat-silent-turns`: when a turn has nothing to say (for example a task report that needs no reply), the orchestrator writes `<no-reply/>` (`SILENT_REPLY_MARKER`). Every surface drops a reply that is only the marker or an old placeholder ("No response requested.", "No reply needed.", `NO_REPLY`; `isSilentReplyText`), so nothing is posted.
- `chat-dictation` (`features/dictation/`). The route is resolved once and cached (`resolveDictationRoute` in `services/dictation-transcriber.ts`):
  1. signed in with streaming available: the realtime relay (`/dictation/socket`);
  2. signed in otherwise: managed `/api/dictation/transcribe`;
  3. the user's OpenRouter key;
  4. on a Mac with the `speech_transcriber` helper: Apple's on-device recognizer;
  5. otherwise **Turn on dictation**, a key dialog. On a Mac it adds "Or skip the key: turn on Dictation in System Settings".

  A failed route falls back to on-device where it's available. On a Mac the microphone opens through the `mic_capture` helper, falling back to getUserMedia.

  While recording, the composer expands and a bar under the field shows the waveform and a timer with **Cancel dictation** (×), **Stop dictation and transcribe** (✓) and **Stop dictation, transcribe, and send** (↑). The words land in the field, and there are no partial words.
- `chat-voice-send`: Send pressed during a dictation (↑ in the bar, Enter, or Send) sends at once (`services/voice-sends.ts`, `chat/VoiceSendBubble.tsx`). The composer empties and a user bubble appears straight away, at the size the message is expected to be, with blurred stand-in words; a slow transcript sets the blur "hunting".
  - When the transcript lands, the same bubble sharpens into the text and the message is sent under that bubble's id.
  - Silence fades the bubble away.
  - A failure shows "Couldn't transcribe" with **Retry** (the recording is kept) and **Remove**.
  - Typed text and attachments from before the dictation go with it.
- `chat-alerts`: an unread count on the dock or taskbar icon and a message sound (default Bubble, Settings › General) for Stella's visible messages while the chat isn't in view. Linux Do Not Disturb is respected (`features/chat-alerts/`). Test copies are muted unless started with `--audible`.

## Driving it

Preconditions: `$S start` (signed-in test account, empty chat), nothing open over the composer. `--claude-login host` gives real replies on Haiku.

- **Ready.** `$S wait --role textbox`; require the field and the "Do anything" placeholder (`$S elements --role textbox`).
- **Send.** `$S tap --role textbox`, `$S type --text "hello from verify-stella" --enter`; require `$S wait --key chat-row:user` (a user row's key is `chat-row:user:<id>`) or a bounded visible error. A reply is `$S wait --key chat-row:assistant --timeout 90000`; don't wait without a bound.
- **Expand.** Type a long line or Shift+Enter (`$S key Enter --shift`); require + and Send to move to the bottom row. Shot it with `$S settle && $S shot`.
- **Mentions.** Type `@cl`; require the menu (`$S elements --role menuitem` or option rows) and Claude Code highlighted after Tab.
- **Stop.** Send something long-running, then `$S key Escape` with the field focused; require the working dots gone and no Stop left.
- **Cloud working state.** Pick **Cloud** under top bar AI › Where Stella works, then send a turn that delegates a delayed task. Require dots while Stella responds, then no dots or Stop after its acknowledgement while the task runs, after the task's reply, and after `$S restart`.
- **Silent turn.** Have a task report something that needs no answer. Require no new assistant row; the journal has the marker and no surface shows it.
- **Durable send.** Send, then stop the run's worker before it takes the message and `$S restart`. The bubble must come back with nothing under it and go out once.
- **Dictation.** Start with `--mic <audio file of speech>` (any format ffmpeg reads; the default is silence). Tap **Start dictation**, wait, tap **Stop dictation and transcribe**, and require the words in the field. For the own-key route, run against a backend without managed dictation and save an OpenRouter key in the dialog. The on-device route needs the Mac and the test copy's own app identity.
- **Voice send.** With `--mic <speech>`, start dictation and press **Stop dictation, transcribe, and send**. Require a user bubble at once with the composer empty, then the text in that same row (`$S record` shows the sharpen). Use `--mic silence` and require the bubble to leave.

## Gotchas

- Synthetic keys don't reach a native Edit menu. Use `$S type --paste` or a `paste` input event to prove paste handling.
- `--mic` stands in for the microphone; a silent result usually means the file had no speech at 16 kHz mono after conversion.
- A live reply depends on providers. The user row or an explicit error is enough to prove the send path.
- Assistant replies have no "Show more" or report popover (removed on purpose). A task's report is reached from its quote bubble and lifecycle row ([rich chat](./chat-rich.md)).
