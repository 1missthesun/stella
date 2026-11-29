// Whether a view's drawing holds still, so its `<vector>` can be kept as a texture (`cache`).
import { useEffect, useRef, useState } from "react";
import { onPhone } from "../shell/phone";

const BUSY_MS = 400;

/**
 * False while `content` (compared by identity) keeps changing: from its second change within
 * `BUSY_MS` until it has held for that long. A drawing redrawn every frame then draws straight to
 * the screen, and one that changes now and then (new data, a tap) is drawn once per change.
 *
 * Phone only for now. Keeping a shape through a scroll needs Rune 09cdf430 (a cached subtree
 * keeps its raster when its shapes only move, and stays elided through a scroll above it), which
 * the phone's engine pins and the desktop's doesn't yet: without it the texture is drawn again on
 * every frame of a scroll, which costs more than not keeping it.
 */
export function useStill(content: unknown): boolean {
  const phone = onPhone();
  const [busy, setBusy] = useState(false);
  const seen = useRef({ content, at: Number.NEGATIVE_INFINITY });
  useEffect(() => {
    if (!phone || seen.current.content === content) return;
    const now = performance.now();
    const quick = now - seen.current.at < BUSY_MS;
    seen.current = { content, at: now };
    if (!quick) return;
    setBusy(true);
    const timer = setTimeout(() => setBusy(false), BUSY_MS);
    return () => clearTimeout(timer);
  }, [phone, content]);
  return phone && !busy;
}
