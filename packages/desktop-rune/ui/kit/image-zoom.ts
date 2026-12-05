import { useEffect, useRef, useState } from "react";
import type { Drag, Magnify } from "../../host/rune-jsx/props";

/** The closest a pinch or double press zooms a picture. */
export const ZOOM_MAX = 5;
const ZOOM_DOUBLE = 2.5;
export const ZOOM_GLIDE = { dur: 0.3, bounce: 0 };
export type ZoomView = { scale: number; x: number; y: number };
type Size = { w: number; h: number };
const FIT: ZoomView = { scale: 1, x: 0, y: 0 };

/** Keeps a zoomed image covering its middle: it can't be panned past its own edges. */
const clampPan = (v: ZoomView, image: Size | null): ZoomView => {
  if (!image || v.scale <= 1) return { ...v, x: 0, y: 0 };
  const mx = ((v.scale - 1) * image.w) / 2;
  const my = ((v.scale - 1) * image.h) / 2;
  return { scale: v.scale, x: Math.max(-mx, Math.min(mx, v.x)), y: Math.max(-my, Math.min(my, v.y)) };
};

/** Pinch to zoom about the fingers while they pan it, pan a zoomed image with one finger, double-tap to zoom in and back (packages/mobile's image viewer). */
export function useImageZoom(resetKey: unknown) {
  const [view, setView] = useState<ZoomView>(FIT);
  const [live, setLive] = useState(false);
  const frame = useRef<Size>({ w: 0, h: 0 });
  const image = useRef<Size | null>(null);
  const current = useRef(view);
  current.current = view;
  const pinching = useRef(false);
  const panFrom = useRef<ZoomView | null>(null);
  const overflow = useRef(0);

  useEffect(() => {
    setView(FIT);
    setLive(false);
  }, [resetKey]);

  const settle = (v: ZoomView) => {
    setLive(false);
    setView(v.scale <= 1.02 ? FIT : clampPan({ ...v, scale: Math.min(ZOOM_MAX, v.scale) }, image.current));
  };

  /** Where the pinch began: the view then, and the fingers' midpoint from the frame's middle. */
  const pinchFrom = useRef<{ view: ZoomView; fx: number; fy: number } | null>(null);
  const onMagnify = (m: Magnify) => {
    const fx = m.x - frame.current.w / 2;
    const fy = m.y - frame.current.h / 2;
    if (m.phase === "start" || !pinchFrom.current) {
      pinching.current = true;
      panFrom.current = null;
      pinchFrom.current = { view: current.current, fx, fy };
      setLive(true);
    }
    const from = pinchFrom.current;
    // packages/mobile's pinch: the point that began under the fingers stays under them, so
    // spreading zooms about them and moving them together pans, at the same time.
    const scale = Math.max(0.6, Math.min(ZOOM_MAX * 1.25, current.current.scale * (1 + m.delta)));
    const k = scale / from.view.scale;
    const next = { scale, x: fx - (from.fx - from.view.x) * k, y: fy - (from.fy - from.view.y) * k };
    current.current = next;
    if (m.wheel) {
      pinchFrom.current = null;
      pinching.current = false;
      settle(next);
    } else if (m.phase === "end") {
      pinchFrom.current = null;
      pinching.current = false;
      settle(next);
    } else setView(next);
  };

  /** Pans a zoomed image; returns whether it took the drag (an image at its fit leaves it for swiping between files). */
  const onDrag = (d: Drag): boolean => {
    if (pinching.current) return true;
    if (d.phase === "start") {
      overflow.current = 0;
      panFrom.current = current.current.scale > 1 ? current.current : null;
      if (panFrom.current) setLive(true);
      return Boolean(panFrom.current);
    }
    const from = panFrom.current;
    if (!from) return false;
    const next = clampPan({ scale: from.scale, x: from.x + d.dx, y: from.y + d.dy }, image.current);
    // How far the finger has gone on sideways past where the picture's edge stopped it.
    overflow.current = from.x + d.dx - next.x;
    if (d.phase === "end") {
      panFrom.current = null;
      settle(next);
    } else {
      current.current = next;
      setView(next);
    }
    return true;
  };

  /** Double tap: back to the fit, or in to `ZOOM_DOUBLE` about `at` (the frame's own points), the point staying under the finger. */
  const toggle = (at?: { x: number; y: number }) => {
    setLive(false);
    setView((v) => {
      if (v.scale > 1) return FIT;
      const fx = at ? at.x - frame.current.w / 2 : 0;
      const fy = at ? at.y - frame.current.h / 2 : 0;
      return clampPan({ scale: ZOOM_DOUBLE, x: fx * (1 - ZOOM_DOUBLE), y: fy * (1 - ZOOM_DOUBLE) }, image.current);
    });
  };
  const onFrame = (s: Size) => {
    frame.current = s;
  };
  const onImage = (s: Size) => {
    image.current = s;
  };
  /** How far the current one-finger pan of a zoomed image has gone on past its left or right edge (0 at its fit), for a pager to take over. */
  const overflowX = () => overflow.current;
  return { view, live, onMagnify, onDrag, overflowX, toggle, onFrame, onImage };
}
