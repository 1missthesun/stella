// 11-30: when a job needs a stronger AI, Stella puts the connect buttons right in the chat. One tap
// signs in, and the same request carries on with that plan.
import { at, CHAT, chatBubble, COMPOSER, composer, demo, div, EASE_OUT, font, icon, INBOX, mark, press, spinner, text, v, type IconName } from "../kit";

const WIN = { w: 640, h: 460 };
const NOTICE_H = 166;

function choice(brand: IconName, label: string, style: Record<string, string | number> = {}) {
  return div(
    { display: "flex", alignItems: "center", justifyContent: "center", gap: 8, height: 38, flex: "1 1 0", minWidth: 0, borderRadius: 10, boxShadow: `inset 0 0 0 1px ${v("border")}`, background: v("choice-fill"), position: "relative", ...style },
    icon(brand, 17),
    text(label, { ...font(13, 600), color: v("text-strong") }),
  );
}

demo({
  world: WIN,
  camera: { x: 0, y: 60, w: 640, h: 400 },
  focus: { y: 260 },
  build(scene) {
    const { root, marks, reduced } = scene;
    const chat = div({ position: "absolute", inset: "0" });
    root.append(chat);
    const ask = chatBubble(chat, "user", "Research the five best budget laptops under $700 and write me a one-page comparison", 92, 440);
    const reply = chatBubble(chat, "assistant", "This one needs a stronger AI. Connect your plan below and I'll carry on with it.", ask.y + ask.h + 14, 470);
    const gpt = choice("openai", "ChatGPT");
    const choicesY = reply.y + reply.h + 10;
    const choices = div({ ...at(CHAT.x, choicesY, Math.min(420, CHAT.w), 38), display: "flex", gap: 8 }, gpt, choice("claude", "Claude"), choice("gemini", "Gemini"));
    chat.append(choices);
    const again = chatBubble(chat, "user", "I connected ChatGPT. Go ahead.", choicesY, 440);
    const onIt = chatBubble(chat, "assistant", "Thanks. I'm comparing current prices now and will put the best five on one page.", again.y + again.h + 12, 470);
    for (const el of [ask.el, reply.el, choices, again.el, onIt.el]) el.style.opacity = "0";

    const c = composer(root);
    const NOTICE = { x: INBOX.x, w: COMPOSER.x + COMPOSER.w - INBOX.x, h: NOTICE_H, y: COMPOSER.y - 10 - NOTICE_H };
    // The chat scrolls up just enough to keep the buttons above the notice.
    const shift = Math.max(0, choicesY + 38 + 14 - NOTICE.y);

    // The connect notice over the message box (ComposerNotice, connect-plan).
    const plug = div({ ...at(14, 14, 34, 34), borderRadius: 9, background: v("hover"), display: "flex", alignItems: "center", justifyContent: "center", color: v("text-base") }, icon("Plug", 16));
    const pending = spinner(15, reduced, v("primary"));
    const stella = mark(marks, 15, "idle", reduced);
    const buttons = div(
      { ...at(14, 62, NOTICE.w - 28, 40), display: "flex", gap: 8 },
      div({ display: "flex", alignItems: "center", justifyContent: "center", gap: 8, height: 40, flex: "1 1 0", borderRadius: 10, background: v("hover"), boxShadow: `inset 0 0 0 1px ${v("border")}` }, pending, text("ChatGPT", { ...font(13, 600), color: v("text-strong") })),
      choice("claude", "Claude", { height: 40, opacity: 0.45, boxShadow: "none", background: v("hover") }),
      choice("gemini", "Gemini", { height: 40, opacity: 0.45, boxShadow: "none", background: v("hover") }),
      div({ display: "flex", alignItems: "center", justifyContent: "center", gap: 8, height: 40, flex: "1 1 0", borderRadius: 10, background: v("primary") }, stella.el, text("Stella", { ...font(13, 600), color: "#fff" })),
    );
    const notice = div(
      { ...at(NOTICE.x, NOTICE.y, NOTICE.w, NOTICE.h), borderRadius: 16, background: v("card"), boxShadow: `inset 0 0 0 1px ${v("border")}, 0 12px 30px -14px rgba(0,0,0,0.5)`, opacity: "0", zIndex: "6" },
      plug,
      text("Connect your AI plan", { ...at(60, 15), ...font(13, 600, 18), color: v("text-strong") }),
      text("Stella runs free on it.", { ...at(60, 33), ...font(12.5, 400, 17), color: v("text-weak") }),
      div({ ...at(NOTICE.w - 30, 12, 16, 16), color: v("text-weak") }, icon("X", 14)),
      buttons,
      div({ ...at(14, 114), display: "flex", gap: 4, ...font(12.5, 400, 17) }, text("Finish signing in in your browser.", { color: v("text-base") }), text("Cancel", { color: v("link") })),
      text("Use an API key or a local model", { ...at(14, 140), ...font(12.5, 400, 17), color: v("text-base") }),
    );
    root.append(notice);
    return { chat, ask, reply, choices, gpt, again, onIt, notice, c, shift };
  },
  async play({ clock }, r) {
    const pop = (el: HTMLElement) =>
      clock.animate(el, [{ opacity: 0, transform: "translateY(10px) scale(0.96)" }, { opacity: 1, transform: "none" }], { duration: 380, easing: EASE_OUT });
    const fadeIn = (el: HTMLElement, delay = 0) =>
      clock.animate(el, [{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: 300, delay, easing: EASE_OUT });

    await clock.wait(250);
    pop(r.ask.el);
    await clock.wait(650);
    pop(r.reply.el);
    fadeIn(r.choices, 260);
    await clock.wait(1100);

    // Tap ChatGPT: its sign-in starts in the notice over the message box, and the chat makes room.
    press(clock, r.gpt);
    await clock.wait(140);
    clock.animate(r.notice, [{ opacity: 0, transform: "translateY(14px) scale(0.98)" }, { opacity: 1, transform: "none" }], { duration: 300, easing: EASE_OUT });
    clock.animate(r.chat, [{ transform: "none" }, { transform: `translateY(${-r.shift}px)` }], { duration: 320, easing: EASE_OUT });
    await clock.wait(1500);

    // Signed in: the notice goes, and the request carries on with ChatGPT.
    clock.animate(r.notice, [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(10px) scale(0.98)" }], { duration: 220, easing: "ease-in" });
    clock.animate(r.chat, [{ transform: `translateY(${-r.shift}px)` }, { transform: "none" }], { duration: 320, delay: 80, easing: EASE_OUT });
    clock.animate(r.choices, [{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: "ease-in" });
    await clock.wait(300);
    pop(r.again.el);
    await clock.wait(700);
    pop(r.onIt.el);
    await clock.wait(500);
  },
});
