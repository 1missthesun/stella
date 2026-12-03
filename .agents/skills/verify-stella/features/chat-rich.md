# Rich chat

Everything beyond plain sending: context and attachments, model and place, voice, message actions, the reply peek, focused threads, task lifecycle rows and artifacts. The composer itself, sending and dictation are in [chat](./chat.md).

## Sub-features

- `chat-context`: context the next message carries.
  - **Add** (+, `chat/ComposerAddMenu.tsx`) opens a menu above it:
    - **Attach files…**: the system file dialog; native desktop files are attached by path.
    - **Screenshot**: region capture, `capture.beginRegionCapture`.
    - **Record screen**, with its shortcut shown (⌥⇧S); only where the `stella_show` helper is available (macOS and Windows). See [record screen](./record-screen.md).

    A hidden "Choose Files" Tab stop opens the file dialog from the keyboard.
  - **Other ways in.** Drag and drop onto the chat column (the composer border glows), and paste (files, an image, long text as "Pasted text"). From the viewer, attach what's open; email adds the email. Ask Stella about a selection anywhere with the selection chip (`shell/selection/AskStellaSelectionChip.tsx`).
  - **Chips** (`chat/ComposerContextRow.tsx`) sit inside the composer above the field. Each has a remove control labelled after what it holds: "Remove {name}", "Remove screenshot {n}", "Remove pasted text", "Remove selected text", "Remove {app} window context", "Remove recording". Screenshots enlarge on click. Browser tabs show in a tray (`chat/BrowserAttachmentTray.tsx`).
  - Unsent attachments survive a restart (`composer-attachments.json`, `main/services/composer-attachments-store.ts`).
- `chat-model`: the top bar's **AI** popover sets where Stella works and the model ([top bar](./top-bar-and-tabs.md), [models](./account-models-billing.md)). With **Show in composer** on, or in another computer's chat, the composer shows the mini picker (`chat/MiniModelPicker.tsx`). Its trigger is labelled "Model: {model}" and opens:
  - a reasoning-effort radiogroup (when the model has efforts);
  - recent models (unavailable ones are disabled with a note, such as a signed-out Claude);
  - **More models…** for the full picker.

  An `@engine` mention in the text delegates that message to the engine ([chat](./chat.md)).
- `chat-voice`: dictation and voice send ([chat](./chat.md)).
  - **Live voice**: rail › Stella › Live voice shows the composer's **Start voice conversation** button. While a session runs, the button is checked and the top bar's Stella bubble shows the speaking state. `chat/VoiceSessionCard.tsx` is not mounted.
  - **Read replies aloud**: rail › Stella reads new replies, and per message from More actions.
- `chat-steer`: a message sent while a reply runs goes into that turn. There's no queue UI; Esc or the late **Stop** (after 60 s) stops the turn ([chat](./chat.md)).
- `chat-actions` (`chat/MessageActions.tsx`, `app/chat/message-context-menu.ts`):
  - **User bubbles** show **Reply** and **Copy** beside them; Copy's tooltip carries the time.
  - **Stella's replies** show **Reply** and **More actions** (⋮). More actions lists the time, **Copy**, and **Read aloud** or **Stop reading**.
  - **Reply** quotes the message into the composer as a selection chip and focuses the field.
  - **Right-click** a message for Copy message, Copy as Markdown (when it renders differently), Reply, Read aloud, and on a failed send Retry sending and Remove message. Messages that draw emotes add "Report emote" (`chat/emote-menu.ts`).
- `chat-navigation`:
  - **Scroll to bottom.** Away from the end, a glass **Scroll to bottom** button rises out of the composer.
  - **Reply peek.** A reply that lands while you are scrolled up shows a peek above the composer (`chat/AssistantReplyPeek.tsx`, **Jump to latest reply**, **Dismiss preview**).
  - The chat has its own overlay scrollbar, which can be dragged.
  - **Empty canvas.** Right-click empty canvas to minimize or restore the last viewer or section.
- `chat-artifacts`: inline media and previews in replies (`chat/cards/`): generated images, Office previews, app previews, map routes, schedule and reminder cards. Files a reply links render as pills under its bubble; a pill or link opens the viewer. See [files and viewers](./files-and-viewers.md).
- `chat-cloud-lifecycle`: an agent's spawn row, follow-up rows and terminal state come from durable lifecycle journal cards.
  - **The quote bubble.** On both clients, the reply that relays a completed task's result quotes the task the iMessage way: one muted bubble above the reply (status glyph, task title, More), with the task's produced files as pills inside that bubble, joined to the reply by a connector. That quote is the only completion presentation. Nothing renders under the relaying reply: no full file card, no result excerpt in the stream. The spawn row under the spawning reply only settles its glyph.
  - **Drive links.** A link into the cloud world's drive (`/workspace/world/drive/...`) is a Drive file on every client (`packages/contracts/cloud-world-paths.ts`). Desktop opens it through the owner-scoped Drive URL; the inline link, the pill and the sidebar entry are deduplicated.
  - **Local tasks.** A desktop-executed turn mirrors its lifecycle into the journal as a hidden `[Agent completed]` prompt (the Durable Object records `hidden` on a local turn begin). The desktop synthesizes the spawn and completion events the worker would have carded, so local tasks project the same rows as cloud tasks. A hidden or blank prompt takes no slot.
  - **Cloud output files.** A resident cloud turn announces its reply-linked Drive files with an `output_files` event, the same as a container turn: from the sandbox at quiesce when one was attached, otherwise straight from the world store, which first registers the bytes in the Drive under the turn's authority.
  - **Live ordering.** A completion that lands before the relaying reply streams waits on the hidden wake prompt and moves onto the first reply once it exists (`features/chat/lib/route-lifecycle-events.ts`). It is never pinned to the hidden row.
- `chat-replies`: normal exchanges stay plain.
  - **Quote bubbles.** A reply that comes back after other conversation carries one iMessage-style quote bubble above it, joined by a thin connector. It is either the cited message with a "Replying to you" label, or the task with its status glyph and a More action that opens the full report.
  - **Reply badges.** An original user message that later replies came back to (directly, or through a task its turn spawned) shows an "N replies" badge; adjacent answers never count.
  - **Focused chain.** The bubble, the badge and the original lifecycle row each open a focused chain over the blurred timeline in the chat column (`app/chat/ConversationFocusOverlay.tsx`). The header pill shows the chain's title, More for a task, and **Close focus** ("Back to the whole conversation (Esc)").
  - **Mobile** renders the same bubbles and badge. A tap opens the chain in a centred popover; its X, a tap outside or hardware back closes it.
  - The rule deciding all of this is shared: `packages/contracts/reply-context.ts`.

## Driving it

Preconditions: a ready chat ([chat](./chat.md)). Provider-, permission- and artifact-dependent paths need their real prerequisites; seed only the smallest fixture the behavior needs.

- **Discover.** Run `$S elements` before assuming optional controls exist: Record screen, the mini picker and the voice button come and go with platform, settings and draft.
- **Attach.** Tap **Add**, then **Attach files…**, and answer the dialog with `$S desktop file-dialog <path>` (Linux; queue the answer before tapping). Require a chip, a changed placeholder ("Ask about the file…"), and the chip still there after `$S restart`.
- **Model.** Open top bar **AI**, pick a model, reopen and read the checked row; for the place, read the checked row under Where Stella works. With **Show in composer** on, require "Model: …" in the composer and the same model.
- **Actions.** Hover a reply, then `$S tap --label "More actions"`. Require the time and Copy, and **Copied** feedback after Copy. **Reply** must add a selection chip and focus the field. For the right-click menu, use `$S tap --key chat-row:… --secondary`.
- **Replies and focus.** Check that an adjacent answer has no quote bubble and the ask above it has no badge. Delegate a task, talk about something else, then require one task quote bubble (status glyph, title, More) above the returning result and a "1 reply" badge under the original ask.
  - Click the bubble's title, the badge and the original lifecycle row separately. Each must open the focused chain over the blurred timeline, with a visible composer and no dialog frame.
  - Esc, **Close focus** or a click on the backdrop restores the timeline position.
  - The header's **More** (and the bubble's) opens the saved result; close it with Esc before closing focus.
- **Cloud report.** Open a completed cloud task's focused chain and click **More** in its header. Require the saved result even without a local runtime record. `$S restart`, then reopen focus and More: the result must still read. An open report updates after a follow-up completes.
- **Cloud lifecycle.** Start with `$S start --account pro` and pick **Cloud** under top bar AI. Send a request to spawn a cloud agent that writes one file with only its Write tool and links it. Require all of this live, without a restart:
  - the spawn row settled under the spawning reply;
  - the relaying reply carrying the task quote bubble above it, with one pill inside whose entry has `cloudDriveFile`;
  - nothing rendered under that reply and no full file card;
  - the inline link titled by its Drive path, and one sidebar entry.

  Repeat with **This computer** and a distinct task description (desktop thread ids are description slugs and collide across accounts). The wake prompt must be a hidden journal record with `[Agent completed]` text that takes no slot in the timeline, and the relaying reply must carry the quote bubble with the file pill inside and nothing below.

  Capture the row under the spawning reply while it runs, and its completed state alongside the Progress panel's row. Ask Stella to continue that same task with `send_input`, then require a distinct follow-up row and a second completion without the first changing. `$S restart` and require both occurrences to remain.
- **Bubble pop and handoff.** Send a short prompt and record it (`$S record <dir> --seconds 3`).
  - Require the sent bubble springing up from its bottom-right corner (~360 ms, opaque within ~120 ms) and a 200 ms quiet entrance before the dots.
  - When the answer arrives, require the dots gone in the same frame and the reply popping in from its bottom-left corner, with no size morph and no duplicate indicator below it.
  - Repeat with cancel and with reduced motion (direct appearance), and require no lingering dots or Stop.
  - History and the focused chain must not replay the pop.
- **Send reconciliation.** Select Cloud and send one uniquely worded prompt. Require exactly one user bubble after admission, after the journal arrives, and after a restart. Send the same text again on purpose and require two user bubbles: matching text alone must never collapse separate sends.
- **Proof.** Shots and recordings go in the run's `evidenceDir`. A "before" only comes from when you first reproduced the problem; never rebuild old code to get one.

## Gotchas

- Optional controls disappear with platform capability, account state, a running reply, Live voice settings or a narrow window.
- OS file pickers and permission prompts need `$S desktop file-dialog` (Linux) or platform-specific handling.
- Don't fabricate a message or artifact through internal state (`eval`); prove it through the user path.
- Never expose attachment contents, tokens or provider credentials in diagnostic output.
