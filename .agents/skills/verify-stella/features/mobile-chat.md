# Mobile chat

Chat is the account's one main conversation; the phone shows no other account conversation. Signed-in users compose and send, dictate, talk in realtime voice, answer ask cards, see schedule cards, open files and views, and respond to cloud-browser intervention cards. The route is `packages/mobile/app/(main)/(tabs)/chat.tsx` (there is no `app/(main)/chat.tsx`); the pane is `src/components/ChatPane.tsx` and its parts are in `src/components/chat/`. Paths below are relative to `packages/mobile`.

A computer's own chat over the direct device link (`/p2p/<id>`) reuses the same conversation client in a separate route with no account; see [Phone direct link](./mobile-direct-link.md).

## Sub-features

- `mobile-compose`: the composer pill (`chat/Composer.tsx`). **Open add menu** (+) opens the add sheet with **Photos**, **Camera** and **Files** (`AddContextSheetBody.tsx`; `AddContextSheet.ios.tsx` on iOS). The **Model: {model}** chip opens the model picker (recent models, and **Reasoning effort** when the model has it). The pill sizes itself from a hidden copy of the draft, so text set by the app (a dictation result, a cleared draft, a share) grows or shrinks it exactly as typing does. **Send message** sends; with a turn running, sends queue (`src/lib/chat-send-queue.ts`).
- `mobile-signed-out-send`: signed out, a send is held with the notice **Sign in to keep going for free** and goes out once signed in (see [shell and auth](./mobile-shell-auth.md#signed-out)).
- `mobile-dictation`: **Start voice input** / **Stop voice input** (shown when the server has dictation). Records with `DictationRecordingBar`; the whole recording is kept through app switches and interruptions (the recorder resumes when the app comes back), and when the live relay fails, finishing transcribes the full recording through `/api/dictation/transcribe` instead (`src/lib/dictation-transcribe.ts`). The user sees at most one plain sentence, and only when speech was really lost.
- `mobile-realtime-voice`: **Start realtime voice conversation**, shown only when the server has realtime voice, the plan allows it, and Account → **Voice conversations** is on (`src/lib/voice-visibility.ts`, `live-voice-plan.ts`); the overlay is `RealtimeVoiceOverlay.tsx` (**End realtime voice**).
- `mobile-status`: the top bar's Stella status header (`StellaStatusHeader.tsx`, label "Stella" when idle) opens the activity menu of running work (`StellaActivityMenu.tsx`), each group expandable.
- `mobile-ask-cards`: question and secure-input cards above the composer (`chat/ask-slot.tsx`, `UserAskCard.tsx`). The footer is pinned (secure: note and **Can't right now**, then Remember and **Send securely**) and only the body scrolls, so Send stays in view while typing.
- `mobile-schedule-cards`: schedule notices fold into one grouped row like desktop (`ScheduleNoticeCard.tsx`, `ScheduleNotices.tsx`; see [schedule](./schedule.md)); fired reminders show `ReminderFireCard` with **Done** and a snooze choice (an action sheet on iOS, an alert on Android).
- `mobile-timeline`: user, assistant, tool, error and working states. The working mark is a bouncing ellipsis while thinking and animated character poses while a labelled tool runs (`WorkingIndicator.tsx`).
- `mobile-replies`: as on desktop, ordinary adjacent replies stay plain; returning work has one compact context label. That label and the lifecycle row open the chain in a centred popover (sized to the chain, app background, no dim, X in its footer). Replies have no Show more or report popover (removed on purpose). The popover and the file sheet end above the composer and shrink with the keyboard and a growing composer.
- `mobile-message-menu`: long-press a message for **Reply**, **Copy**, **Select**, **Share** (`MessageContextMenu.tsx`), and on assistant replies **Speak aloud** (then Pause / Resume / Stop speaking; `src/lib/read-aloud.ts`). Replying with a text selection is iOS only (`canReplyWithSelection`).
- `mobile-artifacts`: files open in the top sheet (`TopSheet.tsx`; no dim, no header, no X): the file name and copy/share/link actions sit in its footer, and pulling the footer up closes it. Views open in the view surface (`src/views/`).
- `mobile-browser-intervention`: pending cloud-browser actions (`CloudBrowserInterventionCard.tsx`, `CloudBrowserTakeoverModal.tsx`).
- `mobile-search` (not reachable on master): `chat/Search.tsx` and a top-bar search row exist (`src/lib/chat-search.tsx`), but nothing on master calls its `open()`, so there is no way in from the UI. Don't claim in-chat search works on the phone.

## How to get to it (user POV)

- Chat is the first tab and where the app opens unless another place was last open.
- Type in the composer and send; long-press a message for its actions.
- Tap an artifact, completion card or intervention card in the timeline.

## Driving it

Preconditions: a signed-in main shell on a booted build ([iOS](./ios.md)); sending or intervention behaviour needs reachable cloud state.

- **Compose.** Tap the composer, type a unique harmless prompt, capture the draft before sending.
- **Send.** Submit once and require the user turn, the working state, or an explicit error. When the working state is reachable, capture frames during thinking and labelled tool work: the ellipsis moves while thinking, the character's body changes during tool work. Bound the wait and collect logs on failure.
- **Bubble pop and handoff.** Send a short prompt. The sent bubble springs up from its bottom-right corner, then the 200 ms entrance delay before the dots. When the answer lands, the dots go at once and the reply pops in from its bottom-left corner with no size morph and no second indicator below it. Reduced motion appears directly; cancellation leaves no dots. Scrolling history or opening reply focus does not replay the pop.
- **Replies.** Delegate work, send an unrelated message, wait for the result. Require a compact task label above the returning result, with no repeated quote or reply-count badge. Tap it and the original lifecycle row separately; require only the related messages above the still-visible composer. Close focus and require the original timeline position. A normal adjacent answer has no context label.
- **Artifact.** Open a visible artifact and require the preview or native share/open action appropriate to its type.
- **Intervention.** Only when a real card exists, open it and require its declared login or device-code state before acting.
- **Local cloud sign-in.** For a real login intervention, open the card and require the exact gateway-declared HTTPS origin in Stella's local WebView. Complete the fixture sign-in by visible input, tap Done, require the checking/resume state, then have the resumed cloud browser revisit an authenticated page: this proves the cookie crossed through the encrypted import (`modules/stella-cloud-browser-session`, `src/lib/cloud-browser-session-transfer.ts`) and survived a fresh Browser Run restore.
- **Fallback.** From the same surface choose **Use Stella's browser** and require the private remote Live View. A same-origin boundary failure or rejected import also shows the fallback explanation without completing the interaction.

## Gotchas

- Chat data is remote and may be empty or delayed. `cloud-turn.mjs` creates its own conversation, which the phone never shows; send from the phone or the same account's desktop chat.
- Dictation words can't be proven in Simulator (its mic doesn't hear the Mac's speakers); check capture through the dev log `[dictation] held/captured/missing`.
- The keyboard moves controls and hides the bottom bar; snapshot again before every action.
- Provider output is not deterministic. Assert stable shell states and the submitted user turn.
- Do not synthesize cloud messages or interventions through backend calls just to cover UI.
- Local browser-cookie capture is cookie-only and native (`modules/stella-cloud-browser-session`: iOS whenever the module is in the binary, Android only when the module reports `isCaptureAvailable()`). It must not inject JavaScript, expose a page message bridge, or read DOM or form values. Where capture is unavailable the card offers the remote Live View instead.
