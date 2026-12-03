# Mobile account, computers and servers

Account settings, where the phone's Stella works, and connecting the phone to a self-hosted server, in the master phone app (`packages/mobile`; paths below are relative to it). Pairing a computer straight over the direct device link, with no account, is its own note: [Phone direct link](./mobile-direct-link.md).

## Account (settings)

On a phone width, the person button top left of a bottom-bar place ("Account") or an edge swipe from the left opens the Account drawer (`src/components/AccountPanel.tsx` → `SettingsContent.tsx`). On a wide layout it is the sidebar's account entry and the `/settings` page. Subpages open inside the drawer with a back button labelled **Account**.

From the top, each row only when its condition holds (`SettingsContent.tsx`):

| Row | Shown when | Opens or does |
|---|---|---|
| Header **Account**, name and email (self-hosted: "Owner of {server}") | signed in | Identity. Signed out: **Sign in** ("Sign in to Stella"), or "Loading session…" while pending. |
| **Subscription** | signed in and the server has billing | `SubscriptionSection.jsx`: current plan and checkout. The App Store build has no in-app purchase; checkout sends the App Store storefront country (`modules/stella-storefront`, `use-storefront-eligibility.js`). |
| **AI plans** | signed in | `EngineAccountsSettings.tsx`: the user's own Claude and ChatGPT accounts (also `/engine-accounts`). |
| **App** group: **Appearance** | always | Mode **System / Light / Dark**, theme, background **Soft / Flat**, background color **Relative / Strong** (`settings/AppearanceSubView.tsx`). Some themes force a mode, so the mode control can be locked by design. |
| **Notifications** | the server has push, or signed in | **Allow push notifications** ("Get notified when your computer finishes a request.", this phone) and **Notify me when Stella needs me** (the account's ask notifications, `src/lib/ask-notifications.ts`). |
| **Voice conversations** toggle | the server has realtime voice and the plan includes live voice | "Show voice and call controls. Dictation works either way." |
| **Cloud Home** group: **Memory** | signed in | `/cloud-home` (`CloudHomeSettings.tsx`, "Cloud Home memory"): Memory, Emotes, Share anonymous usage metrics. |
| **Saved logins** | signed in and saved-value trust is not off | `settings/SavedLoginsSection.tsx`. |
| **Server** | the binary has the `self-host-servers` capability | `settings/ServerSection.tsx`: the active server and others this phone knows; switching servers (`src/lib/server-switch.ts`). |
| **Saved sign-ins** with **Reset** | signed in | "Sites Stella has signed in to for you." Reset confirms "Sign out of all sites?" and clears the cloud-browser profile. |
| **About**: **Send feedback** | signed in and not on a self-hosted server | `FeedbackSheet.tsx` (sends app version and OS). |
| **Terms of Service**, **Privacy Policy** | always | Open `stella.sh/terms` and `/privacy` (the site URL from `EXPO_PUBLIC_STELLA_SITE_URL`). |
| **Sign out**, **Delete account** | signed in | Sign out returns to the signed-out landing. Delete confirms ("You'll be signed out on every device…"), then shows "Account deletion scheduled" or that it was deleted; a failure keeps the account and offers **Try again**. |

## Where Stella works (chat settings)

The gear top right of Chat ("Chat settings") or an edge swipe from the right opens `ChatSettingsPanel.tsx`:

- **Where Stella works** (`chat-settings/PlaceSwitcher.tsx`), shown when signed in or a computer is connected: **Cloud** and every computer signed in to the account, each with its status: **Online**, **Offline**, **Not ready**, **Not enabled yet**, **Waiting for permission on that computer**, **Declined on that computer**. Picking an online computer connects the phone to it with no code; one not enabled yet offers **Enable**, which asks for permission on that computer. Unnamed computers show as "Computer · {id}". Failures alert "Couldn't connect to that computer" or "Couldn't enable that computer".
- The model and engine (`chat-settings/BrainSection.tsx`), **Usage** bars for Stella's own plan (`UsageLimitBars.tsx`), **Thinking** when the model supports effort, and an **Account** row for the engine's own sign-in (Add Claude account, Connect ChatGPT account, or a status such as Signed out / Sign in again to keep using it).

## Your own server (self-host)

Builds with the `self-host-servers` capability can run against a self-hosted Stella:

- **Welcome → Connect your own server**, or a pairing link `stella://pair?server=<origin>&code=<id>.<secret>` (`app/pair.tsx` turns it into `/connect-server?link=…`; `formatPairingLink` in `packages/contracts/self-host.ts`), opens `app/connect-server.tsx`: **Scan pairing code**, **Choose a photo of the code**, or **Paste** the pairing link; then **Connect to {name}?** ("You're connecting to {host}, run by its owner, not by Stella…") with the server's name, address and version. Refusals are specific: expired or used code, invalid code, too many tries, app too old for the server, server too old for the app, not a Stella server.
- A launch whose current server is self-hosted shows `ServerStatusGate` and, when signed out, goes back to `/connect-server`. Features that server turns off (push, billing, realtime voice, feedback) disappear from the rows above.

## Driving it

Preconditions: authenticated on a booted simulator ([iOS](./ios.md)). An online computer needs a separate desktop test copy signed in to the same dev test account (`session.ts start`, then `sign-in --email <that account>` on the phone); never a production one.

- **Account.** Open the drawer and capture it; require identity plus exactly the rows the table says this account and build should have.
- **Appearance.** Pick a mode or theme, leave, come back, and require the value and the visual theme to persist (also after a relaunch).
- **Notifications.** Push registration and delivery need a real device; in Simulator, check the toggles' states only and say so.
- **Cloud Home.** Open Memory and require its current on, off, unavailable or error state.
- **Computers.** Open Chat settings and require the verifier-owned desktop under **Where Stella works**; picking it connects without a code. Confirm the chat then shows that computer's work.
- **Sign out / Delete account.** Only when in scope: sign out and require the signed-out landing. Delete only an account you minted.

## Gotchas

- Tokens and session values never go in proof. The test account's email and owner id are identifiers.
- Saved sign-ins Reset, Sign out and Delete account change account or session state; treat them as destructive and restore test state afterwards.
- Cloud Home, Saved logins and Server rows depend on account, build capability and server configuration, so a missing row is not automatically a bug.
