// Runs one What's New demo: a short, looping animation of Stella's real interface, drawn at the
// app's own sizes in a 1200×750 window and framed by a camera on the part the release is about.
// It plays only while it is on screen, holds its last frame under reduced motion (the system
// setting, or the app's own Reduce motion as `?motion=reduce|full`), and follows `?theme=dark|light`.

import type { StellaMarkHandle } from "../../../desktop-rune/ui/ui/stella-character/rig";
import { createClock, type Clock } from "./motion";
import { applyTheme, type Mode } from "./theme";
import { div, setWindow, type Marks } from "./ui";

export * from "./motion";
export * from "./ui";
export { v } from "./theme";
export type { IconName } from "./icons";

export type Camera = { x: number; y: number; w: number; h: number };

export type Scene = {
  root: HTMLDivElement;
  clock: Clock;
  marks: Marks;
  reduced: boolean;
  mode: Mode;
  /** The demo's window: the wide one, or a narrow one on a phone. */
  win: { w: number; h: number };
};

export type DemoSpec<R> = {
  world?: { w: number; h: number };
  /** The part of the wide window to show (16:10 is what the app and stella.sh frame). */
  camera: Camera;
  /** The height to keep in view on a narrow screen, where the window itself narrows. */
  focus?: { y: number };
  build(scene: Scene): R;
  play(scene: Scene, refs: R): Promise<void>;
};

const HOLD_MS = 2200;
/** Text is never drawn smaller than this share of its size. */
const MIN_SCALE = 0.72;
/** Narrowest window a phone frame lays out (Stella's own narrow window, reflowed). */
const NARROW_MIN_W = 400;

export function demo<R>(spec: DemoSpec<R>) {
  const params = new URLSearchParams(location.search);
  const mode: Mode = params.get("theme") === "light" ? "light" : "dark";
  const motion = params.get("motion");
  const reduced = motion === "reduce" || (motion !== "full" && matchMedia("(prefers-reduced-motion: reduce)").matches);
  applyTheme(mode);

  const wide = spec.world ?? { w: 1200, h: 750 };
  // A frame too narrow for the camera at a readable size shows the app in a narrow window instead
  // of cropping through the wide one: the chat, the message box and the panels reflow as they do.
  const isNarrow = () => window.innerWidth < spec.camera.w * MIN_SCALE;
  const narrow = isNarrow();
  const narrowScale = Math.min(0.9, Math.max(MIN_SCALE, window.innerWidth / 420));
  const world = narrow ? { w: Math.max(NARROW_MIN_W, Math.round(window.innerWidth / narrowScale)), h: wide.h } : wide;
  setWindow(world.w, world.h);
  const stage = div({ position: "absolute", left: "0", top: "0", width: `${world.w}px`, height: `${world.h}px`, transformOrigin: "0 0", overflow: "hidden" });
  document.body.append(stage);

  const fit = () => {
    if (isNarrow() !== narrow) return location.reload();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const clamp = (t: number, view: number, size: number, scale: number) => (view >= size * scale ? (view - size * scale) / 2 : Math.min(0, Math.max(view - size * scale, t)));
    let scale: number;
    let cx: number;
    let cy: number;
    if (narrow) {
      scale = vw / world.w;
      cx = world.w / 2;
      cy = spec.focus?.y ?? spec.camera.y + spec.camera.h / 2;
    } else {
      const cam = spec.camera;
      scale = Math.max(Math.min(vw / cam.w, vh / cam.h), MIN_SCALE);
      cx = cam.x + cam.w / 2;
      cy = vh / scale < cam.h && spec.focus ? spec.focus.y : cam.y + cam.h / 2;
    }
    const tx = clamp(vw / 2 - cx * scale, vw, world.w, scale);
    const ty = clamp(vh / 2 - cy * scale, vh, world.h, scale);
    stage.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
  };
  fit();
  addEventListener("resize", fit);

  // The app's What's New asks each page it loads whether it's a working demo, and hides one that
  // doesn't answer (an error page, say).
  addEventListener("message", (e) => {
    if ((e.data as { stellaDemo?: unknown } | null)?.stellaDemo === "ping") window.parent.postMessage({ stellaDemo: "ready" }, "*");
  });

  let inView = true;
  if ("IntersectionObserver" in window) {
    inView = false;
    new IntersectionObserver((entries) => {
      for (const e of entries) inView = e.isIntersecting;
    }, { threshold: 0.35 }).observe(document.documentElement);
  }
  const running = () => inView && document.visibilityState === "visible";

  const start = async () => {
    await document.fonts?.load("400 15px Manrope").catch(() => undefined);
    for (let first = true; ; first = false) {
      const all: StellaMarkHandle[] = [];
      const marks: Marks = { all, add: (m) => (all.push(m), m) };
      const clock = createClock(reduced, running);
      const root = div({ position: "absolute", inset: "0", opacity: first ? "1" : "0" });
      stage.replaceChildren(root);
      const scene: Scene = { root, clock, marks, reduced, mode, win: world };
      const refs = spec.build(scene);
      const gate = setInterval(() => all.forEach((m) => (running() ? m.resume() : m.pause())), 250);
      if (!first) clock.animate(root, [{ opacity: 0 }, { opacity: 1 }], { duration: 320, easing: "ease-out" });
      await spec.play(scene, refs);
      if (reduced) {
        clearInterval(gate);
        all.forEach((m) => m.pause());
        document.documentElement.dataset.done = "1";
        return;
      }
      await clock.wait(HOLD_MS);
      clock.animate(root, [{ opacity: 1 }, { opacity: 0 }], { duration: 360, easing: "ease-in" });
      await clock.wait(380);
      clearInterval(gate);
      clock.cancel();
      all.forEach((m) => m.destroy());
    }
  };
  void start();
}
