# Email: Gmail triage and rules

**Email is opt-in.** Connecting Gmail authorizes access; turning on Email starts Stella’s scheduled reads. Email is not the Notifications bell, and the composer’s **Inbox** also contains non-email things waiting on you.

| To… | Desktop route and behavior |
|---|---|
| Open Email | Beside the composer → **Inbox** → **Email** at the right of **Needs you**, when that section has items. Or expand a mail row → **Email**; **Open in Gmail** opens the original thread instead. An urgent email notification in the bell also offers **Open**. An empty Inbox shows **Nothing needs you**: there is **no permanent Email launcher** on the left rail or in Account. On the master phone client, use **Apps → Email** (see [phone places](mobile-places.md)). |
| Set it up | On the Email page, **Sign in** if signed out → **Connect Gmail** (or **Reconnect Gmail** when permission lapsed; complete Google authorization) → **Turn on**. Connecting alone doesn't turn on sorting. |
| Read or respond | **Needs you**, **Waiting on others**, **I handled**. Select a row in the wide layout; on a narrow page expand **Details** or **Read draft** where offered. Each item can have a suggested action, **Tell Stella** → **Send to Stella**, and **Open in Gmail** when a thread is linked. An action goes to chat; **Stella's on it.** means requested, not completed. **Ignored** expands the filtered-mail summary when there is one. |
| Refresh now | Page toolbar → **Check now**. Between reads, urgent mail can wake Stella. Grouped threads can appear as one item. |
| See or change rules | Toolbar sliders **Rules** → **Rules & settings** → **Your rules**. Tell Stella in chat what should wake her, be handled automatically, or be left off this page; remove an existing rule with its **Remove rule …** control. The page also shows **Inboxes** and **Next automatic check**. |
| Stop the automatic reads | **Email → Rules → Rules & settings → Automation → Turn off Email → Turn off**, then confirm **Turn off**. This stops reading and clears the Email page; it is not the command to revoke Gmail access. |

Desktop source: `packages/desktop-rune/ui/shell/workspace/{WorkspaceSections,InboxEmailRows}.tsx`, `shell/sidebar-sections/{EmailSection,EmailWorkspace}.tsx`, `features/email/EmailNotifications.tsx`. The desktop page is native Rune, not a browser frame. The owner-store `email` domain runs regular local-time reads at 09:00 on Free, 08:00/13:00/18:00 on paid. In between, new mail is screened for an earlier read, not automatically shown: up to 2 wakes/day on Free or 6 on paid; 22:00–07:00 quiet hours unless a wake rule matched.

## Driving it

- Test Email only against the fake Gmail (`workers/cloud-builder/src/owner-store/domains/fake-gmail.ts`). Never put test mail into, or send it from, a real person's inbox: a real inbox is also read by its owner's production Stella, so fake mail there reaches their phone as real.
- A fake inbox is `<name>@fake-gmail.test`, kept with a dev test account (`@test.stella.local`; test accounts must be on). It answers the Gmail calls Email makes (history, messages, threads, search, labels, drafts, send) from stored messages and never reaches the network: sent replies stay in its Sent folder. An account with a fake inbox reads only fake inboxes.
- The admin email probe (`POST /api/admin/test-accounts/email-probe`, `{ownerId, action, args}`):
  - `fakeInbox` `{email, remove?, forgetGoogle?}` adds or removes a fake inbox. `forgetGoogle` drops the test account's real Google connection without revoking it at Google (dev and production can share one Google app, so a revoke can end the person's production grant).
  - `import` `{raw, account}` puts a raw RFC 822 email into a fake inbox as if it had just arrived (Gmail push included); it refuses any other inbox. Use senders at `*.example`.
  - `fakeList` `{email}` lists the inbox (labels, from, to, subject) to check what Stella sent, drafted or archived.
  - `readNow` runs a read; `tool` runs an `email` tool call (`args` = tool args) as the owner.
- The dev account `email-e2e2@test.stella.local` has `qa-inbox@fake-gmail.test`: `$S start --email email-e2e2@test.stella.local`, then seed a fake Needs you item and open it from **Inbox → Email**. Read the page with `backend-call.mjs view email.page '{}'`.
- Keep the account on Pro (`--account pro`): a restart re-mints the launch plan, and Free's gate budget ($0.01 a month) runs out fast, after which nothing wakes Stella early.
- In the native Email page use `$S tap --key email-rules` for Rules and `$S tap --key email-check-now` for Check now. Verify effects against the fake inbox, not just the presence of a button.
- To see a wake, add a wake rule (`email.tool` `{"action":"rules","op":"add","kind":"wake",...}`) and import matching mail; outside quiet hours an urgent-sounding email wakes her too.

## Gotchas

- Prod's email test account has Email off; turn nothing on there without being asked.
- After a dev deploy an owner's Durable Object can serve old email code for a few minutes; re-test before calling a fix broken.
- Page items Stella wrote under older guidance keep their old text until she rewrites them.
