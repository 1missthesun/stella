// What the viewer header's Share opens for the item it shows. A canvas or a Stella View shares
// through its own link panel, which the content knows how to build (a canvas reads its page through
// the file source its body was drawn with), so the body registers it here and the header draws it.
import { useContext, useEffect, useSyncExternalStore } from "react";
import type { CanvasHtmlItem } from "@/shell/display/canvas-tab/canvas-items";
import type { DisplayFileSource } from "@/shared/hooks/display-file-source";
import { ViewerItemContext } from "@/shell/workspace-stage/viewer-item-context";

export type ViewerShareTarget = { kind: "canvas"; item: CanvasHtmlItem; source: DisplayFileSource | null } | { kind: "view"; filePath: string };

// @reloadable bodies register again when they mount
const targets = new Map<string, ViewerShareTarget[]>();
const listeners = new Set<() => void>();
const emit = () => {
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** The share target of the viewer item `id`: the latest one its bodies registered (one per surface showing it). */
export const useViewerShare = (id: string | null): ViewerShareTarget | null =>
  useSyncExternalStore(
    subscribe,
    () => (id ? (targets.get(id)?.at(-1) ?? null) : null),
    () => null,
  );

/** Registers a body's share target with the viewer it sits in; true when it does sit in one, so its header draws Share. */
export const useRegisterViewerShare = (target: ViewerShareTarget | null): boolean => {
  const itemId = useContext(ViewerItemContext);
  useEffect(() => {
    if (!itemId || !target) return;
    targets.set(itemId, [...(targets.get(itemId) ?? []), target]);
    emit();
    return () => {
      const rest = (targets.get(itemId) ?? []).filter((entry) => entry !== target);
      if (rest.length) targets.set(itemId, rest);
      else targets.delete(itemId);
      emit();
    };
  }, [itemId, target]);
  return itemId !== null;
};
