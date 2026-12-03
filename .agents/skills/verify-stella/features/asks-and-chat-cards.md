# Ask cards and chat cards

Cards that need the user sit with the chat. Ask cards stack above the composer (`UserAskList` in `AboveComposerCards`, `chat/ChatColumn.tsx`), and so do recovery and limit notices (the composer notice). The safety stop sits in the chat tail. Updates, email and other news that isn't from the chat go to the [bell](./notifications.md), never here.

## Ask cards

There are two kinds, from the `ask_user` and `request_secure_input` tools. The UI is in `chat/user-ask/` (re-exported from `features/user-ask/`), and the store is `features/user-ask/user-ask-store.ts`.

- **Question card** (`UserAskDeck`). One to four questions, each with 2–4 options.
  - A timed ask shows a clock with the time left (`role=timer`, "{time} left"); a blocking go-ahead shows none.
  - The option set to be used when time runs out is tagged **Default**.
  - **Something else** takes a typed answer, confirmed with **Use this answer**.
  - With more than one question, a footer has **Previous question**, `N of M` and **Next question**.
  - **Skip** (then "Skipped") and **Submit** ("Sending…").
  - Keys: ←/→ page between questions, digits pick an option.
  - A timed ask runs 30 s to 3 min (default 3 min, `contracts/user-ask.ts`) and then takes its default.
- **Secure input card** ("Stella needs a value from you", or the asking agent's label, above the purpose).
  - **Timer.** "Closes in {time}", "Closing now", or "Waiting on you" when it's blocking.
  - **Fields.** Each field shows **Private — Stella never sees it** or **Shared with Stella**; "optional" fields can stay blank.
  - **Footer.** **Add a note (optional)**, **Remember for next time**, **Decline** and **Send securely**.
  - **Remember for next time.** On: "Saved as "{label}". Stella reuses it without asking you again; delete it any time in Saved private values." Off: "Used for this task only, then forgotten."
  - **Presets.** Login and card presets give one handle per field.
  - **Replace and reuse.** `replace_saved` shows "The saved value for "{label}" didn't work. Enter the right one; it replaces the saved one." When part of a login is saved, the card asks only for the rest ("The rest comes from your saved "{label}"…").
  - **Handles.** An unremembered handle is kept in memory for the task that asked, reusable for 30 minutes, then forgotten; another task gets "belongs to another task". A readable field whose text Stella would redact (because it matches a saved secret) comes back as a handle instead (`asHandles`).
- **Answered asks** stay in the timeline as records: each question Stella asked, with the answer, in an assistant bubble (`chat/UserAskRecordCard.tsx`).

### Behavior

- **Stella first.** A task's ask goes to Stella (the orchestrator) first. Saved values are tried; then Stella gets a note and 90 s to answer from what she knows, and only what she can't settle reaches the user. After one consult, the same ask goes straight to the user for 15 minutes (`packages/agent/src/stella/stella-first.ts`). Her consult turns are hidden everywhere (`features/cloud/journal-message-records.ts`, mobile `cloud-journal-projection.ts`).
- **Two tiers, chosen by the ask itself** (`userAskTierFor`; the tools have no urgency parameter any more).
  - **Normal** (a timed question): the card, plus a quiet desktop banner when Stella's window isn't in front. The phone gets a silent push at once, or, if the asking window had focus, once it loses focus or after 2 minutes.
  - **Urgent** (a secure card, or a blocking go-ahead): the same, with sound and system urgency on the banner. The phone push has sound (iOS Time Sensitive) and repeats at +2, 3, 5, 10, 20 and 30 minutes until answered.
  - Pushes are capped at 20 an hour and logged as `user_ask_push`.
- **Notifications switch.** **Notify me when Stella needs me** (Settings › General, `settings/tabs/AskNotificationsCard.tsx`; kept on the account at `/api/user-asks/notifications`). Off means no banner and no push; the card still shows. An old "Chat only" choice reads as off. Quiet hours come from the system (Do Not Disturb, Focus).
- **Cross-device.** Desktops mirror the cloud's open asks, and the phone and web can answer them. Sensitive fields are sealed to the asking computer's key.
- **Lifetimes.** A secure ask lasts an hour and a blocking ask 24 hours.
- **Phone layout.** On the phone the card pins its footer and scrolls only its body, so Send stays in view while typing.

## Chat cards and notices

- **Safety stop** (chat tail; `SafeguardChatCard` in `chat/cards/LimitCards.tsx`, copy in `packages/contracts/safeguard-block.ts`).
  - The card reads "This reply was stopped", with **Remove messages** and, when a non-Opus Claude model was stopped, **Continue with {model}**.
  - After a removal that is stopped again it reads "Still stopped by the safety system", with **Start fresh**.
  - Remove takes away everything since the last completed reply, from every timeline and from the model's history, and leaves no line behind.
- **Usage limit** (Claude plan limit): a sticky composer notice, not a chat card (`features/chat/usage-limit-card.ts`; `UsageLimitChatCard` renders nothing on desktop).
  - It shows the limit and its reset time, with **Resume**; pressing Resume shows "Resuming…".
  - On resume a short "resumed" notice shows for 3.5 s.
  - Tasks resume by themselves at the reset.
- **Held send**: a send that fails for sign-in or no usable model is held with a composer notice, then retried on sign-in or a model change (`features/chat/held-send.ts`). A Claude sign-in that ended shows "Waiting for you to sign in to Claude".
- **Others above the composer**: connector connect cards, the cloud-browser intervention card ([browser](./browser-and-takeover.md)), and another computer's link notice ([chat](./chat.md)). Schedule and reminder cards: see [schedule](./schedule.md).

## Driving it

- **A task's ask.** Send (`$S type … --enter`) a request whose task must ask. The orchestrator itself has no `request_secure_input`; a task does. Wait for the card (`$S wait --text "Stella needs a value"` or the question text) and answer through its real controls. Read the outcome in the task's report.
- **Deck keys.** Focus the card and use `$S key ArrowRight` and `$S key 2`, and require the pager and selection to move.
- **Answer headlessly** (as another device would): `backend-call.mjs view userAsks.open` for `askId` and `revision`, then `POST /api/user-asks/<askId>/answer` with `{askId, revision, kind: "questions", responses: [...]}`. Require the card to leave the desktop.
- **Banners.** On Linux, `$S desktop` lists the notifications the copy posted. Hide or blur the window before the ask, then require a banner for a normal ask, none with the switch off, and an urgent one for a secure ask.
- **Safety stop.** Send `stella-test-safeguard-block` (or `stella-test-safeguard-block:haiku` to stop only models whose id contains that) in a test copy (`STELLA_DEV_HARNESS=1`) or on a backend with `STELLA_TEST_ACCOUNTS=1` (dev, Previews). Anthropic's own refusal test string does not trip Claude models through Claude Code.
- **Tall cards** can push options out of view above the composer. `$S tap` needs a visible match, so scroll the card with an `$S input` scroll first, then tap by label.

## Gotchas

- Saved values on a test copy go to its protected-file store, never the login keychain (`STELLA_SAVED_VALUES_STORE=protected_file`).
- `use_secure_value` into a browser field fills through the agent's own browser session and tab ids, not the in-app browser's tab ids.
- A browser fill's receipt names the field the value is in now (found by a salted hash of the value, never the value) and how many elements the selector matched.
  - `into.mode: "move"` clears the value from every field first; `"clear"` only clears it.
  - A landing in a visible field other than the selector's target is cleared by itself.
  - Repro page: two text inputs, a decoy first. Ask the task to fill with selector `input`, then recover.
- Older notes mention four urgency levels (chat, notify, alert, breakthrough), a 90-second escalation ladder, escalation settings, a usage-limit chat card in the tail, and "Remember on this computer". All of these are gone.
