import { createContext, useRef, useState } from "react";
import type { Drag, Magnify } from "../../host/rune-jsx/props";
import { usePhoneSafeTop } from "../shell/phone";
import { layer, look } from "../theme";
import { useT } from "../i18n";
import { Icon, Icons } from "./icons";
import { useImageZoom, ZOOM_GLIDE } from "./image-zoom";

export type PhonePhoto = { src: string; alt?: string; referrer?: "none" };

/** The pictures an image tile's lightbox can swipe between (a message's images), in order. */
export const PhotoGallery = createContext<readonly string[] | null>(null);

/** packages/mobile's `ZoomableImageView`: a drag a fifth of the width (or a flick) turns the page; a sixth of the height (or a flick) down or up closes. */
const SWIPE_FRACTION = 0.22;
const SWIPE_VELOCITY = 700;
const EDGE_RESISTANCE = 0.3;
const DISMISS_FRACTION = 0.16;
const DISMISS_VELOCITY = 900;
const AXIS_SLOP = 8;
const PAGE_GAP = 16;
const PAGE_GLIDE = { dur: 0.32, bounce: 0 };

type Axis = "none" | "x" | "y";

/**
 * The phone's photo viewer (the old app's): black, edge to edge, the photo fitted. Swipe sideways
 * between `photos`, pinch about the fingers and pan a zoomed photo, double-tap to zoom in and back,
 * and drag a photo at its fit down or up to close, the black thinning as it goes.
 */
export function PhonePhotoViewer({ id, photos, start, onClose }: { id: string; photos: readonly PhonePhoto[]; start: number; onClose: () => void }) {
  const t = useT();
  const safeTop = usePhoneSafeTop();
  const [index, setIndex] = useState(() => Math.max(0, Math.min(start, photos.length - 1)));
  const [frame, setFrame] = useState({ w: 0, h: 0 });
  const [swipeX, setSwipeX] = useState(0);
  const [dismissY, setDismissY] = useState(0);
  const [live, setLive] = useState(false);
  const [closing, setClosing] = useState(false);
  const zoom = useImageZoom(index);
  const axis = useRef<Axis>("none");
  const track = useRef<{ at: number; dx: number; dy: number; vx: number; vy: number }>({ at: 0, dx: 0, dy: 0, vx: 0, vy: 0 });
  const photo = photos[index];
  if (!photo) return null;
  const page = frame.w + PAGE_GAP;
  const hasPrevious = index > 0;
  const hasNext = index < photos.length - 1;

  const close = () => {
    if (closing) return;
    setClosing(true);
    onClose();
  };

  const onMagnify = (m: Magnify) => {
    if (m.phase === "start" && axis.current !== "none") {
      // Two fingers take over from a swipe or a dismiss drag the first one started.
      axis.current = "none";
      setLive(false);
      setSwipeX(0);
      setDismissY(0);
    }
    zoom.onMagnify(m);
  };

  const onDrag = (d: Drag) => {
    if (closing) return;
    if (zoom.onDrag(d)) return;
    const now = Date.now();
    if (d.phase === "start") {
      axis.current = "none";
      track.current = { at: now, dx: 0, dy: 0, vx: 0, vy: 0 };
      setLive(true);
      return;
    }
    // Points per second from the last move, softened so one jittery sample can't flick.
    const prev = track.current;
    const dt = Math.max(1, now - prev.at) / 1000;
    const vx = d.phase === "end" && now - prev.at > 80 ? 0 : 0.5 * prev.vx + 0.5 * ((d.dx - prev.dx) / dt);
    const vy = d.phase === "end" && now - prev.at > 80 ? 0 : 0.5 * prev.vy + 0.5 * ((d.dy - prev.dy) / dt);
    track.current = { at: now, dx: d.dx, dy: d.dy, vx, vy };
    if (axis.current === "none" && Math.max(Math.abs(d.dx), Math.abs(d.dy)) > AXIS_SLOP) axis.current = Math.abs(d.dy) > Math.abs(d.dx) ? "y" : "x";
    if (d.phase !== "end") {
      if (axis.current === "x") {
        const blocked = (d.dx > 0 && !hasPrevious) || (d.dx < 0 && !hasNext);
        setSwipeX(blocked ? d.dx * EDGE_RESISTANCE : d.dx);
      } else if (axis.current === "y") setDismissY(d.dy);
      return;
    }
    setLive(false);
    if (axis.current === "y") {
      if (Math.abs(d.dy) > frame.h * DISMISS_FRACTION || Math.abs(vy) > DISMISS_VELOCITY) {
        // It carries on the way it was thrown as the viewer fades.
        setDismissY(Math.sign(d.dy || vy) * frame.h * 0.6);
        close();
      } else setDismissY(0);
    } else if (axis.current === "x") {
      const far = Math.abs(d.dx) > frame.w * SWIPE_FRACTION || Math.abs(vx) > SWIPE_VELOCITY;
      const next = d.dx < 0;
      if (far && Math.abs(d.dx) > AXIS_SLOP && (next ? hasNext : hasPrevious)) setIndex((i) => i + (next ? 1 : -1));
      setSwipeX(0);
    }
    axis.current = "none";
  };

  const progress = frame.h > 0 ? Math.min(1, Math.abs(dismissY) / (frame.h * 0.5)) : 0;
  const shown = closing ? 0 : 1 - progress;
  const glide = live ? undefined : PAGE_GLIDE;
  // The photos either side ride along with the swipe, a gap apart, so the next one slides in.
  const slots = frame.w > 0 ? [index - 1, index, index + 1].filter((i) => i >= 0 && i < photos.length) : [index];
  const label = photo.alt || t("ui.imageLightbox.title");

  return (
    <col id={`${id}-layer`} role="dialog" label={label} fixed inset={0} raise={layer.lightbox} modal={{ clickOutside: false }} onDismiss={close} enter={{ opacity: 0, dur: 0.22 }} exit={{ opacity: 0, dur: 0.18 }}>
      <box absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} fill="#000000" opacity={shown} motion={glide} instant={live} inert />
      <box
        id={`${id}-frame`}
        absolute={{ left: 0, top: 0, right: 0, bottom: 0 }}
        clip={0}
        onSize={(r) => {
          setFrame((f) => (f.w === r.w && f.h === r.h ? f : { w: r.w, h: r.h }));
          zoom.onFrame(r);
        }}
        onDoublePress={(at) => zoom.toggle(at)}
        onMagnify={onMagnify}
        onDrag={onDrag}
      >
        {slots.map((i) => {
          const p = photos[i]!;
          const current = i === index;
          return (
            <box
              key={`${i}:${p.src}`}
              absolute={{ left: 0, top: 0 }}
              w={frame.w || "full"}
              h={frame.h || "full"}
              center
              x={(i - index) * page + swipeX}
              y={current ? dismissY : 0}
              scale={current ? 1 - progress * 0.12 : 1}
              motion={glide}
              instant={live}
              inert
            >
              <image
                src={p.src}
                {...(p.referrer ? { referrer: p.referrer } : {})}
                fit="contain"
                w="full"
                h="full"
                label={p.alt}
                onSize={current ? zoom.onImage : undefined}
                scale={current ? zoom.view.scale : 1}
                x={current ? zoom.view.x : 0}
                y={current ? zoom.view.y : 0}
                motion={ZOOM_GLIDE}
                instant={current && zoom.live}
              />
            </box>
          );
        })}
      </box>
      <row absolute={{ left: 0, right: 0, top: safeTop + 6 }} h={44} px={12} align="center" opacity={zoom.view.scale > 1 ? 0 : shown} motion={glide} instant={live}>
        <box
          id={`${id}-close`}
          role="button"
          label={t("ui.imageLightbox.close")}
          focusable
          w={40}
          h={40}
          radius={20}
          center
          fill="#0000004d"
          backdropBlur={20}
          pressScale={0.92}
          onPress={close}
        >
          <Icon icon={Icons.stella.X} size={20} color="#ffffff" />
        </box>
        {photos.length > 1 ? (
          <row absolute={{ left: 0, right: 0, top: 8 }} justify="center" inert>
            <box h={28} px={12} radius={14} center fill="#0000004d" backdropBlur={20}>
              <text {...look(15, 600)} features="'tnum' 1" color="#ffffff">
                {`${index + 1} / ${photos.length}`}
              </text>
            </box>
          </row>
        ) : null}
      </row>
    </col>
  );
}
