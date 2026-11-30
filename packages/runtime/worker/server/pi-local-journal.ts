import path from "node:path";
import { NOTIFICATION_NAMES } from "@stella/contracts/protocol";
import type { PiChatEventsPayload, PiJournalRequest } from "@stella/contracts/pi-chat";
import { localJournals, type LocalJournals } from "@stella/agent/host/local-journal";
import type * as HostBus from "./host-bus.js";
import type { OpenSession } from "./sessions.js";

type DesktopChats = import("@stella/agent/host/desktop-chats").DesktopChats;

const bySession = new WeakMap<OpenSession, LocalJournals>();
/** The devices' open streams of each chat, by conversation. */
const watchersBySession = new WeakMap<OpenSession, Map<string, Set<string>>>();

const watchersOf = (session: OpenSession): Map<string, Set<string>> => {
  let known = watchersBySession.get(session);
  if (!known) watchersBySession.set(session, (known = new Map()));
  return known;
};

/**
 * This computer's own chats as journals. A change goes out with the chat's events only while a
 * device has that chat open: nothing else reads them.
 */
export const localJournalsFor = (session: OpenSession, hostBus: HostBus.Interface): LocalJournals => {
  const known = bySession.get(session);
  if (known) return known;
  const watchers = watchersOf(session);
  const journals = localJournals({
    dir: path.join(session.config.get().stellaDataDirPath, "journals", "local"),
    deviceId: session.config.deviceId,
    report: (error) => console.error("[local-journal]", error),
  });
  journals.subscribe((change) => {
    if (!watchers.get(change.conversationId)?.size) return;
    const payload: PiChatEventsPayload = {
      conversationId: change.conversationId,
      events: ["records" in change ? { type: "journal", records: change.records } : { type: "journal", frame: change.frame }],
    };
    hostBus.notify(NOTIFICATION_NAMES.PI_CHAT_EVENTS, payload);
  });
  bySession.set(session, journals);
  return journals;
};

export const localJournalRequest = async (
  session: OpenSession,
  hostBus: HostBus.Interface,
  chats: DesktopChats,
  request: PiJournalRequest,
): Promise<unknown> => {
  if (!request.conversationId.startsWith("local_")) throw new Error("Only a chat kept on this computer has a journal here.");
  const journals = localJournalsFor(session, hostBus);
  switch (request.op) {
    case "journal.watch": {
      const watchers = watchersOf(session);
      const open = watchers.get(request.conversationId) ?? new Set<string>();
      if (request.on) open.add(request.watcher);
      else open.delete(request.watcher);
      if (open.size) watchers.set(request.conversationId, open);
      else watchers.delete(request.conversationId);
      return { ok: true };
    }
    case "journal.head":
      // Opening the chat starts its mirror, which writes (or catches up) its journal.
      await chats.request({ op: "follow", conversationId: request.conversationId });
      return journals.head(request.conversationId);
    case "journal.range":
      return journals.range(request.conversationId, request.fromSeq, request.toSeq, Math.min(500, Math.max(1, request.limit)));
    case "journal.cancel":
      if (journals.turnOf(request.conversationId, request.turnId)) {
        await chats.request({ op: "abort", conversationId: request.conversationId });
      }
      return { ok: true };
  }
};
