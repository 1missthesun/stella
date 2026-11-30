// A paired computer's views, from its own store over the device link. Each is named here by its chat's
// id on this phone (`local_p2p-…/<slug>`), so opening one sends its saved values and live data to that
// computer (`@stella/views/owner-route`), as a view in that computer's chat does.

import type { IndexedView, IndexedViewSource, ViewKind } from "@stella/contracts/backend/view-index";
import { isRemoteConversationId, remoteConversationId } from "@stella/contracts/p2p";
import { computerLink } from "./link";

const splitId = (viewId: string): { conversationId: string; slug: string } | null => {
  const at = viewId.indexOf("/");
  return at > 0 ? { conversationId: viewId.slice(0, at), slug: viewId.slice(at + 1) } : null;
};

/** A view as the computer names it, renamed as this phone names it; null for one not in one of its own chats. */
function asHere<V extends IndexedView>(computerId: string, view: V): V | null {
  const parts = splitId(view.id);
  // A signed-out computer's chats are `local_…`; only those have a name here.
  if (!parts || !parts.conversationId.startsWith("local_")) return null;
  const conversationId = remoteConversationId(computerId, parts.conversationId);
  return { ...view, id: `${conversationId}/${parts.slug}`, conversationId };
}

/** The computer's store and its own name for a view this phone names; null for any other view. */
const onComputer = (viewId: string): { client: ReturnType<typeof computerLink.ownerBackend>; id: string } | null => {
  const parts = splitId(viewId);
  const owner = parts && isRemoteConversationId(parts.conversationId) ? computerLink.ownerFor(parts.conversationId) : null;
  return owner && parts ? { client: owner.client, id: `${owner.conversationId}/${parts.slug}` } : null;
};

/** Whether a view is kept on a paired computer rather than in the account. */
export const isComputerView = (viewId: string | null | undefined): boolean =>
  typeof viewId === "string" && isRemoteConversationId(splitId(viewId)?.conversationId);

/** The computer's views, live, newest first as its store lists them. */
export const watchComputerViews = (
  computerId: string,
  onValue: (views: IndexedView[]) => void,
  onError: (error: unknown) => void,
): (() => void) =>
  computerLink.ownerBackend(computerId).watch(
    "viewIndex.list",
    {},
    (views) => onValue(views.flatMap((view) => asHere(computerId, view) ?? [])),
    onError,
  );

/** One of a computer's views with its newest source, live; null when it isn't a computer's view. */
export const watchComputerView = (
  viewId: string,
  onValue: (view: IndexedViewSource | null) => void,
  onError: (error: unknown) => void,
): (() => void) | null => {
  const target = onComputer(viewId);
  if (!target) return null;
  const parts = splitId(viewId)!;
  return target.client.watch(
    "viewIndex.get",
    { id: target.id },
    (view) => onValue(view ? { ...view, id: viewId, conversationId: parts.conversationId } : null),
    onError,
  );
};

/** Moves one of a computer's views between its Apps and Views. */
export const setComputerViewKind = async (viewId: string, kind: ViewKind): Promise<void> => {
  const target = onComputer(viewId);
  if (!target) throw new Error("That view isn't on a paired computer.");
  await target.client.call("viewIndex.setKind", { id: target.id, kind });
};
