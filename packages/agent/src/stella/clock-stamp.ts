import type { Context } from "@earendil-works/chord/context";
import type { Message } from "@earendil-works/pi-ai";
import type { Conversation, Cursor } from "@earendil-works/pi-durable";
import { formatDateTimeReminder, wrapSystemReminder } from "@stella/contracts/message-timestamp";

/** A message that starts Stella's turn carries the date and time when none did in this long. */
export const CLOCK_STAMP_GAP_MS = 5 * 60_000;

const PAGE = 50;
// `<current-time>` is the cloud's earlier form, still in older conversations.
const STAMP_RE = /Current date and time: |<current-time>/;

const carriesStamp = (message: Message): boolean =>
  message.role === "user" &&
  (typeof message.content === "string"
    ? STAMP_RE.test(message.content)
    : message.content.some((part) => part.type === "text" && STAMP_RE.test(part.text)));

/** The hidden date-and-time line for a message `root` takes in at `now`, or undefined when one went in less than five minutes ago. */
export async function clockStamp(
  root: Conversation,
  now: number,
  timezone: string | undefined,
  context: Context,
): Promise<string | undefined> {
  let floor = 0;
  let cursor: Cursor | undefined;
  scan: do {
    const page = await root.entries({}, PAGE, cursor, context);
    for (const entry of page.items) {
      if (entry.id < floor) break scan;
      if (entry.head !== undefined) floor = Math.max(floor, entry.head);
      for (const message of entry.model ?? []) {
        if (now - message.timestamp >= CLOCK_STAMP_GAP_MS) break scan;
        if (carriesStamp(message)) return undefined;
      }
    }
    cursor = page.next;
  } while (cursor !== undefined);
  return wrapSystemReminder(formatDateTimeReminder(now, timezone));
}
