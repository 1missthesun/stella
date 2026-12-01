# App Review notes for Stella on iPhone

What to tell App Review about this build, and the decisions that have to be made before it is
submitted. Keep it in step with the code it describes.

## Views (guidelines 2.5.2 and 4.7)

**What a View is.** A View is a small interactive document or tool (a report, a tracker, a
calculator) that Stella writes for the signed-in person while they chat with it, or that the person
edits themselves. It is kept in their own account and shows in their chats and on the Apps tab.

**Who authors and distributes them.** The person and Stella's assistant acting for them. There is
no store, directory, search or feed of Views from other people. A View reaches someone else only
when its owner sends them a share link. That link opens the View on stella.sh in a web browser,
where it can't ask Stella or send to anyone's chat. The app doesn't index or open other people's
Views.

**What runs.** A View is a PsychoScript program. It is compiled to bytecode and run by Stella's
own interpreter on an engine thread of its own (`desktop-rune/engine/src/views.rs`, built into the
app; `js/replace/web/views/wasm-vm.ts` starts it). There is no WebView, no JavaScriptCore eval of
View code and no downloaded native code. Each run has a heap cap and a time slice. A View draws
only through Stella's own components (`desktop-rune/ui/views`), and can't change the app's
behaviour, features or purchase flows.

**What a View can ask for.** Every request goes through `js/replace/web/views/capabilities.ts`,
and the rules are in `packages/views/src/call-policy.ts`:

| Request | Rule |
| --- | --- |
| Ask Stella's AI (`ask`) | Needs the AI data-sharing consent from the first-run sheet. Limited to 10 a minute per View, plus the account's hourly limit. |
| Send a chat message (`send`) | Only right after the person presses something in the View. Goes through the same consent and send path as typing. |
| Open a link, share sheet, copy, read clipboard | Only right after a press. Rate-limited. Links reach only public http(s) addresses. |
| Notifications | Only after the person has pressed something in the View. Rate-limited. |
| Approximate location | Only after a press. The first time, a sheet names the View and offers three choices: an estimate from the internet address (it names the two lookup services), a city the person types, or Don't Allow. The choice applies to that View only, and nothing is looked up before it is made. |
| Pick photos or files | Only through the system pickers. A View sees only what the person picks. |
| Network fetch | Public internet only. Private and local addresses are refused. |

**Entitlements.** Push notifications and Sign in with Apple only
(`ios/StellaRune/StellaRune.entitlements`). Views get no other native permission.

**Decision for Rahul (2.5.2 / 4.7 basis).** Pick one framing to submit with:

- **(a) Personal documents and tools.** The person and their assistant create Views for that same
  person, and sharing is a link to a web page, so there are no third-party "mini apps". Under this
  framing 4.7 does not apply. This is the recommended framing; it is accurate to the code above.
- **(b) 4.7 mini-apps.** Only needed if Views from other people become browsable inside the app.
  That would also need moderation, reporting, age handling and per-View native permission review,
  which this build does not have.

If App Review rejects (a), the fallback is to stop running View programs on iPhone and show only a
fixed declarative snapshot of each View.

**Demo for App Review.** Use a demo account that already has one View on the Apps tab (for
example a tip calculator), plus a chat where you can ask "make me a packing list I can tick off".

## Listing identity (decision for Rahul)

The Rune packager defaults to `com.stella.rune`, version 0.1.0 (`scripts/package-ios.sh`). The
App Store app people have today is `com.stella.mobile`, last build 180 (`packages/mobile/app.json`).
On Android the live app is `com.fromyou.stella`, last version code 30. Both apps register the
`stella:` URL scheme. Pairing links are `stella://p2p…` (`js/p2p.ts`), and iOS doesn't say which app
opens a scheme that two installed apps share.

- **Replacement (recommended).** Package with `--bundle-id com.stella.mobile`, a version above the
  live one, and the existing listing's profile. Before release, prove an upgrade over a signed-in
  install of the current app: the session, paired computers, links and an active subscription must
  all still work. The Android build carries the old app's sign-in over; on iPhone this is unproven,
  so check whether people have to sign in again.
- **Separate app.** It needs a 4.3(a) justification (it duplicates the existing app), a scheme of
  its own for pairing links, and a plan for people on the old app.

Nothing is uploaded to App Store Connect until Rahul picks one and gives the go for release.
