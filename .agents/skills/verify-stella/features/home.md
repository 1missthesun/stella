# Home (removed): the empty chat

There is no Home any more. The centred greeting with its own composer was removed on 2026-11-26 (`122ff4c948`, "Chat has no separate empty Home: the composer always sits at the bottom"), together with `use-chat-home-surface.ts`, `HomeContent` and `view.chat.emptyConversation`. An empty conversation is the normal chat: the timeline, the composer docked at the bottom, and starter suggestions above it. `chat/static-home.ts` is only a stub for the web build's first paint.

## What an empty chat shows

- **Timeline.** While history loads it shows a spinner (`status` "Loading conversation"). With no rows it shows "Start a conversation" (or the history notice) centred (`chat/ChatTimeline.tsx`). Open asks with no rows yet show as ask records instead.
- **Starter suggestions** (`features/welcome/StarterChips.tsx`, rendered by `AboveComposerCards` in `chat/ChatColumn.tsx`) sit just above the composer: a `group` labelled "Try one of these" with three chips.
  - **Tidy my Downloads** (`starter-chip-downloads`) sends its prompt at once.
  - **What's slowing my computer?** (`starter-chip-computer`) sends its prompt at once.
  - **Change how Stella looks** (`starter-chip-look`) opens a menu above it: Warm paper, Retro terminal, Sunset tangerine, Live clock in top bar. Each sends a prompt that has Stella restyle herself.

  They send through `STELLA_SEND_MESSAGE_EVENT`, the same path as typing.
- **When the starters show.** Only on desktop (`STARTER_CHIPS_AVAILABLE = platformCapabilities.localFiles`; the website leaves them out), and only while all of these hold:
  - history is fully loaded, with no older page left;
  - the user has no message in it;
  - no reply is running;
  - no send is pending.

  A composer notice replaces them while it shows, and opening the look menu hides the quiet notice. Once the user has written anything they never come back.
- **Composer.** "Do anything", docked at the bottom with Add, dictation and Send, and the Inbox button on its left. It's the same composer as any chat ([chat](./chat.md), [rich chat](./chat-rich.md)).
- **First run.** A new install gets Stella's welcome message in this chat after onboarding (`beginFirstRun`, `features/welcome/first-run`). An onboarding hand-off draft lands in the composer. See [onboarding](./onboarding.md).

## Driving it

Preconditions: a fresh `$S start` has a new test account with an empty conversation (`--first-run` for a fresh install with onboarding). Nothing makes a second empty chat.

- **Empty state.** `$S wait --label "Try one of these"`, then `$S elements --key starter-chip`; require three chips and the "Start a conversation" text.
- **Starter send.** `$S tap --key starter-chip-downloads`; require a user bubble with the Downloads prompt (`$S wait --key chat-row:user`) and the chips gone.
- **Look menu.** `$S tap --key starter-chip-look`, then `$S elements --role menuitem`; require four items, then pick one and require its prompt as the sent message.
- **Typed send.** `$S tap --role textbox` (the composer's field, key `composer-input:…`), `$S type --text "<prompt>" --enter`; require the bubble and no starters.

## Gotchas

- Notes or scripts that wait for a Home overlay, `.full-body-home-overlay`, a greeting, or a centred composer describe the removed design.
- Starters need history fully read: a conversation still paging older history, or one that has any user message, shows none, even if the visible part is empty.
- A test copy restarted over a chat with messages never shows starters. A claim about them needs a fresh account.
