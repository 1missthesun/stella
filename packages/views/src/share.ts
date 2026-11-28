// A view posts its whole tree as fresh JSON on every render, so to a renderer every node is new
// and its memoised subtrees redraw anyway. `shareTree` gives the next tree back with every part
// that didn't change replaced by the same object from the last tree: a renderer that memoises on
// node identity (desktop's ViewNodeView, `centreViewContent`'s cache) then redraws only what did.
// Pure, shared by every platform.
import type { ViewChild, ViewNode } from "./protocol";

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const keyOf = (child: unknown): string | number | undefined => (isObject(child) && !Array.isArray(child) ? (child as ViewNode).k : undefined);

/** `next`'s items, each shared with the item of `prev` it continues: the same key, else the same place. */
function shareArray(prev: readonly unknown[], next: unknown[]): unknown[] {
  let byKey: Map<string | number, unknown> | null = null;
  for (const item of prev) {
    const k = keyOf(item);
    if (k !== undefined) (byKey ??= new Map()).set(k, item);
  }
  let same = prev.length === next.length;
  const out = new Array<unknown>(next.length);
  for (let i = 0; i < next.length; i++) {
    const item = next[i];
    const k = keyOf(item);
    const before = k !== undefined ? byKey?.get(k) : keyOf(prev[i]) === undefined ? prev[i] : undefined;
    const shared = before === undefined ? item : share(before, item);
    out[i] = shared;
    if (shared !== prev[i]) same = false;
  }
  return same ? (prev as unknown[]) : out;
}

function shareObject(prev: Record<string, unknown>, next: Record<string, unknown>): Record<string, unknown> {
  let same = true;
  let count = 0;
  const out: Record<string, unknown> = {};
  for (const key in next) {
    count++;
    const shared = key in prev ? share(prev[key], next[key]) : next[key];
    out[key] = shared;
    if (shared !== prev[key] || !(key in prev)) same = false;
  }
  if (same) {
    for (const _ in prev) count--;
    if (count === 0) return prev;
  }
  return out;
}

function share(prev: unknown, next: unknown): unknown {
  if (prev === next) return prev;
  if (!isObject(prev) || !isObject(next)) return next;
  const prevArray = Array.isArray(prev);
  if (prevArray !== Array.isArray(next)) return next;
  if (prevArray) return shareArray(prev as unknown as unknown[], next as unknown as unknown[]);
  // A node that became a different kind of node isn't the same node.
  if ((prev as { t?: unknown }).t !== (next as { t?: unknown }).t) return next;
  return shareObject(prev, next);
}

/** `next`, with every subtree equal to its counterpart in `prev` being that same object. */
export function shareTree(prev: ViewChild | null, next: ViewChild | null): ViewChild | null {
  if (prev === null || next === null) return next;
  return share(prev, next) as ViewChild;
}
