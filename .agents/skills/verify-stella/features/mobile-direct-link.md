# Phone direct link

"Use your computer's Stella": the master phone app (`packages/mobile`) pairs straight with a desktop over Stella's direct device link and uses that computer's own chats and apps, with no Stella account and no Stella server in between. The phone side is the `StellaP2p` native module (`modules/stella-p2p`, crate `stella-p2p` reached by key over Iroh) and `src/lib/p2p/`; computers and their chats come from the shared device adapter (`packages/contracts/p2p-device`), the same one the desktop uses. Paths are relative to `packages/mobile`.

## Build gate

Only binaries that contain the `StellaP2p` module show any of this (`stellaP2pAvailable`; first in the 1.0.49 binary, store version bump 2026-11-28). On an older binary an OTA update can't add it: `/p2p` redirects to `/`, Welcome hides the button, and the module's calls fail with "This version of the app can't connect to a computer directly." Check `bun run release:target` before saying a store user has it.

The link starts at launch only on a phone that has paired before (AsyncStorage `stella-p2p-paired-v1`); everyone else's stays off until they open the page. The phone is never discoverable and never uses the local network (no mDNS, no port mapping, so iOS never asks for local network access); it pairs only by QR code, link or typed code. Short codes go through Stella's pairing mailbox (`EXPO_PUBLIC_STELLA_P2P_RENDEZVOUS` points a dev build at its own).

## Routes and labels

- `/p2p` (`app/p2p/index.tsx`), **Use your computer's Stella**: reached from Welcome, from a signed-out launch on a paired phone, or from the link `stella://p2p?c=<code>` (the bare code starts `stella-p2p1.`; `packages/contracts/p2p.ts`). It explains "On your computer, open Settings › Account › Connect a device and scan the code it shows." Then **Scan pairing code** (camera), the **Code** field with **Paste** and **Connect**. A valid code shows **Pair with {name}?** ("Only pair with your own computer: this phone will be able to use its Stella.", **Computer ID** in groups) with **Pair** and **Cancel**. Errors: "That isn't a pairing code from Stella.", camera denied. Paired computers list under **Your computers**; each row opens its chat, and **More for {name}** offers **Forget** ("This device stops connecting to it. Its chats stay on that computer.").
- `/p2p/<id>` (`app/p2p/[id].tsx`), **{name}'s Stella**: the computer's own chat over the link, with the same conversation client, outbox and turn dispatch as the account chat and the computer's journal as the stream. Sends made while it is away wait for it. A quiet banner says what is going on: "Connecting to {name}…", "{name} is asleep or offline. Reconnects automatically." (or "…Your message sends when it's back." with a held send), "{name} unpaired this device.", an update needed on either side, or, when that computer keeps its chats in a Stella account, "{name} keeps its chats in your Stella account. Sign in here with it to see them." The chat's model is the computer's own. Its first send asks for AI consent here too; declining only closes the sheet.
- `/p2p/apps/<id>` (`app/p2p/apps/[id].tsx`), **{name}'s apps**: the computer's Apps and Views from its own store; they keep saved values and live data on that computer, so a change shows on both.

The desktop side is Settings › Account › **Connect a device** (`packages/desktop-rune/ui/global/devices/DevicesCard.tsx`, rendered only when the desktop has the link). It does not exist on the web build.

## Driving it

Preconditions: a booted development build that includes the module ([iOS](./ios.md); a `--metro-only` run on an older installed binary can't prove any of this), and a desktop test copy you started (`session.ts start`) to pair with. Never pair with a real computer of the user's.

- **Pair.** On the test copy open Settings › Account › Connect a device and read its code. On the phone open `/p2p` from Welcome, type or paste the code, require **Pair with {name}?**, tap **Pair**, and require the computer under **Your computers**.
- **Pair by link.** Open `stella://p2p?c=<code>` with `xcrun simctl openurl <udid> '<link>'` (the helper's `open-url` accepts only `stella-mobile://` URLs) and require the confirm step with that computer.
- **Chat.** Open the computer, send a harmless prompt, and require the turn on both the phone and the test copy. Stop the test copy, send again, require the held-send banner, start it again and require the send to go out.
- **Relaunch.** Relaunch signed out and require the app to open on the computer chat it had open last (or **Your computers**), not Welcome.
- **Forget.** Forget the computer and require it gone from the list. Check the desktop's Connect a device card separately; don't assume what it shows.

## Gotchas

- The link's keys and paired computers live in the app's private storage, so uninstalling the app forgets every computer.
- A phone signed in to an account still uses the direct link only on `/p2p` routes; the account chat's computers (chat settings → **Where Stella works**) are a different path that needs the account and no code ([account and computers](./mobile-account-pairing.md#where-stella-works-chat-settings)).
- Short codes need the internet (the rendezvous); the desktop offers an offline code when it has none.
