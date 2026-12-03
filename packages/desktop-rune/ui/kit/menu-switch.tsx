import { useEffect, useRef, useState } from "react";
import { addMenuAnchor, addMenuTriggerPress, lastTriggerRects, menuTriggerPresses, switchableTriggers } from "./menu-switch-registry";

/** Marks `id` as the element a menu, popover or panel drops from (call it whether or not it is open). */
export function useMenuAnchor(id: string | undefined) {
  useEffect(() => (id ? addMenuAnchor(id) : undefined), [id]);
}

/** Tells open menus what pressing the trigger `id` does, so pressing it while another menu is open switches in one press. */
export function useMenuTriggerPress(id: string | undefined, press: (() => void) | undefined) {
  const holder = useRef<{ current: () => void }>({ current: () => {} });
  holder.current.current = press ?? (() => {});
  const enabled = !!id && !!press;
  useEffect(() => (enabled && id ? addMenuTriggerPress(id, holder.current) : undefined), [id, enabled]);
  // A menu opens as the mouse goes down, as native menus do, not a click's hold later.
  useEffect(() => {
    if (!enabled || !id) return;
    globalThis.stella?.setPressOnDown?.(id, true);
    return () => globalThis.stella?.setPressOnDown?.(id, false);
  }, [id, enabled]);
}

type Rect = { id: string; x: number; y: number; w: number; h: number };

/**
 * Rendered as a child of an open modal menu/popover: transparent press targets laid exactly over
 * every other menu trigger on screen. The modal makes the rest of the window inert and swallows an
 * outside press to dismiss itself; only its own subtree (and popovers anchored inside it) still
 * takes presses, so the targets are its children, placed by `absolute` offsets from its origin
 * (a zero-size marker reports where that is). A press on one closes this menu and presses that
 * trigger, so switching menus takes one press. Every other outside press, and Escape, still
 * dismisses as before.
 */
export function MenuSwitchTargets({ self, close }: { self: string | readonly string[]; close: () => void }) {
  const own = typeof self === "string" ? [self] : self;
  const key = own.join(" ");
  const [rects, setRects] = useState<Rect[]>(() =>
    switchableTriggers(own).flatMap((id) => {
      const r = lastTriggerRects.get(id);
      return r ? [{ id, ...r }] : [];
    }),
  );
  const [origin, setOrigin] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    let live = true;
    const ids = switchableTriggers(key.split(" "));
    const control = globalThis.stella?.engine?.control;
    if (!ids.length || !control?.elements) return;
    const read = () =>
      void Promise.all(
        ids.map((id) =>
          control
            .elements(undefined, id)
            .then((els) => {
              const el = els.find((e) => e.key === id && !e.exiting && e.opacity > 0.01);
              if (!el) return null;
              const [x, y, w, h] = el.rect;
              if (!(w > 0 && h > 0)) return null;
              lastTriggerRects.set(id, { x, y, w, h });
              return { id, x, y, w, h };
            })
            .catch(() => null),
        ),
      ).then((found) => {
        if (live) setRects(found.filter((r): r is Rect => r !== null));
      });
    read();
    // Again once controls that spring as the menu opens (the rail widening under the pointer) settle.
    const again = setTimeout(read, 450);
    return () => {
      live = false;
      clearTimeout(again);
    };
  }, [key]);
  return (
    <>
      <box
        absolute={{ left: 0, top: 0 }}
        w={0}
        h={0}
        inert
        onLayout={(r) => setOrigin((o) => (o && Math.abs(o.x - r.x) < 0.5 && Math.abs(o.y - r.y) < 0.5 ? o : { x: r.x, y: r.y }))}
      />
      {origin
        ? rects.map((r) => (
            <box
              key={r.id}
              id={`menu-switch-${own[0]}-${r.id}`}
              absolute={{ left: r.x - origin.x, top: r.y - origin.y }}
              w={r.w}
              h={r.h}
              noWindowDrag
              pressOnDown
              onPress={() => {
                const press = menuTriggerPresses.get(r.id);
                close();
                press?.current();
              }}
            />
          ))
        : null}
    </>
  );
}
