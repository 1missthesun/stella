import path from "node:path";
import { NOTIFICATION_NAMES } from "@stella/contracts/protocol";
import type { PiChatEventsPayload, PiJournalRequest } from "@stella/contracts/pi-chat";
import { localJournals, type LocalJournals } from "@stella/agent/host/local-journal";
import type * as HostBus from "./host-bus.js";
import type { OpenSession } from "./sessions.js";

type DesktopChats = import("@stella/agent/host/desktop-chats").DesktopChats;

const bySession = new WeakMap<OpenSession, LocalJournals>();

/** This computer's own chats as journals; each change goes out with the chat's events. */
export const localJournalsFor = (session: OpenSession, hostBus: HostBus.Interface): LocalJournals => {
  const known = bySession.get(session);
  if (known) return known;
  const journals = localJournals({
    dir: path.join(session.config.get().stellaDataDirPath, "journals", "local"),
    deviceId: session.config.deviceId,
    report: (error) => console.error("[local-journal]", error),
  });
  journals.subscribe((change) => {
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
