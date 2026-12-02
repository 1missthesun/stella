// #66: the Stella bubble widens while a task runs, and opens into the Working and Done panel.
import { at, boxSpring, BUBBLE, chatBubble, demo, div, EASE_OUT, font, GLASS_CLOSE, GLASS_OPEN, icon, LAYOUT, measure, panelSurface, press, spinner, text, topBar, v, WINDOW, type Box } from "../kit";

const TASK = "Compare five budget laptops under $700";
const PANEL = { w: 424, h: 92 };

demo({
  camera: { x: 260, y: 0, w: 680, h: 425 },
  focus: { y: 170 },
  build(scene) {
    const { root, marks, reduced, win } = scene;
    PANEL.w = Math.min(424, win.w - 16);
    const bar = topBar(root, marks, reduced);
    const ask = chatBubble(root, "user", "Find the best laptops under $700 and compare them on one page", 150);
    const reply = chatBubble(root, "assistant", "On it. I'll check current prices and put the best five side by side.", ask.y + ask.h + 26);
    const done = chatBubble(root, "assistant", "Here's your comparison. The Acer Swift Go 14 is the best value.", reply.y + reply.h + 16);
    for (const b of [ask, reply, done]) b.el.style.opacity = "0";

    // The panel the bubble opens into (activity-rows ACTIVITY_SCALE.desktop: 424 wide, 14/12 text).
    const working = div(
      { ...at(0, 0, PANEL.w, PANEL.h) },
      text("Working 1", { ...at(22, 13), ...font(12, 400, 16), color: v("text-weak") }),
      div({ ...at(26, 44, 15, 15) }, spinner(15, reduced)),
      text(TASK, { ...at(51, 41), ...font(14, 500, 20), color: v("text-strong") }),
    );
    const finished = div(
      { ...at(0, 0, PANEL.w, PANEL.h), opacity: "0" },
      text("Nothing currently in progress", { ...at(30, 22), ...font(13, 400, 18), color: v("text-base") }),
      div({ ...at(22, 45), display: "flex", alignItems: "center", gap: 4, color: v("text-weak") }, text("Done 1", { ...font(12, 400, 18) }), icon("ChevronDown", 12)),
      text("Clear done", { ...at(PANEL.w - 22 - measure("Clear done", 12), 45), ...font(12, 400, 18), color: v("text-base") }),
    );
    const content = div({ ...at(0, 0, PANEL.w, PANEL.h), opacity: "0" }, working, finished);
    const panel = div({ ...at(0, 0, 0, 0), ...panelSurface(), display: "none", zIndex: "6" }, content);
    root.append(panel);
    return { bar, ask, reply, done, panel, content, working, finished };
  },
  async play({ clock }, r) {
    const bubble = r.bar.bubble;
    const pop = (el: HTMLElement) =>
      clock.animate(el, [{ opacity: 0, transform: "translateY(10px) scale(0.96)" }, { opacity: 1, transform: "none" }], { duration: 380, easing: EASE_OUT });

    await clock.wait(250);
    pop(r.ask.el);
    await clock.wait(600);
    pop(r.reply.el);
    await clock.wait(400);

    // A task starts: the bubble widens into "✦ 1 task running" (layout 0.26 s).
    const label = "1 task running";
    bubble.label.textContent = label;
    const wide = 9 + BUBBLE.mark + 8 + measure(label, 13, 500) + 15;
    const round: Box = { x: WINDOW.w / 2 - BUBBLE.size / 2, y: BUBBLE.y, w: BUBBLE.size, h: BUBBLE.size, r: BUBBLE.size / 2 };
    const pill: Box = { x: WINDOW.w / 2 - wide / 2, y: BUBBLE.y, w: wide, h: BUBBLE.size, r: BUBBLE.size / 2 };
    bubble.mark.setState("working");
    const grow = boxSpring(round, pill, LAYOUT);
    clock.animate(bubble.el, grow.frames, { duration: grow.duration });
    clock.animate(bubble.label, [{ opacity: 0 }, { opacity: 1 }], { duration: 220, delay: 90, easing: "ease-out" });
    await clock.wait(950);

    // Click: the glass squeezes, then the bubble itself becomes the panel (replace-morph, 252 ms open spring).
    press(clock, bubble.el);
    await clock.wait(110);
    const open: Box = { x: WINDOW.w / 2 - PANEL.w / 2, y: BUBBLE.y, w: PANEL.w, h: PANEL.h, r: 20 };
    r.panel.style.display = "block";
    clock.animate(bubble.el, [{ opacity: 1 }, { opacity: 0 }], { duration: 60 });
    const morph = boxSpring(pill, open, GLASS_OPEN);
    clock.animate(r.panel, morph.frames, { duration: morph.duration });
    clock.animate(r.content, [{ opacity: 0, transform: "scale(0.98)" }, { opacity: 1, transform: "none" }], { duration: 170, delay: 70, easing: "ease-out" });
    // Under reduced motion the demo holds still here, on what it's about.
    if (clock.reduced) return;
    await clock.wait(1300);

    // The task finishes: its row leaves Working and Done counts it.
    clock.animate(r.working, [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(6px)" }], { duration: 220, easing: "ease-in" });
    clock.animate(r.finished, [{ opacity: 0, transform: "translateY(-4px)" }, { opacity: 1, transform: "none" }], { duration: 260, delay: 160, easing: "ease-out" });
    bubble.mark.setState("idle");
    await clock.wait(1000);

    // The panel folds back into the round, idle bubble (close spring, jelly landing).
    // Its content is gone before the glass narrows enough to cut it.
    clock.animate(r.content, [{ opacity: 1 }, { opacity: 0 }], { duration: 70, easing: "ease-out" });
    await clock.wait(45);
    const close = boxSpring(open, round, GLASS_CLOSE);
    clock.animate(r.panel, close.frames, { duration: close.duration });
    clock.animate(bubble.label, [{ opacity: 1 }, { opacity: 0 }], { duration: 1 });
    clock.animate(bubble.el, [{ ...frameOf(round), opacity: 0 }, { ...frameOf(round), opacity: 0 }], { duration: 1 });
    await clock.wait(close.duration * 0.72);
    clock.animate(bubble.el, [{ ...frameOf(round), opacity: 0 }, { ...frameOf(round), opacity: 1 }], { duration: 120 });
    clock.animate(r.panel, [{ opacity: 1 }, { opacity: 0 }], { duration: 120 });
    await clock.wait(300);
    pop(r.done.el);
    await clock.wait(600);
  },
});

function frameOf(b: Box): Keyframe {
  return { left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px`, borderRadius: `${b.r}px` };
}

