// #61: models you run on your own computer (Ollama, LM Studio) show up in the model picker by themselves.
import { at, demo, div, EASE_OUT, font, icon, press, text, topBar, v, WINDOW, type IconName } from "../kit";

const PICKER = { w: 379, h: 474 };
const QUERY = "llama";

function section(name: IconName, label: string, open: boolean) {
  const chev = icon("ChevronDown", 12, v("text-weaker"));
  if (open) chev.style.transform = "rotate(180deg)";
  return div(
    { position: "relative", height: 40, display: "flex", alignItems: "center", gap: 8, padding: "0 18px 0 26px" },
    icon(name, 12),
    text(label, { ...font(11.5, 600, 16), letterSpacing: "0.05em", textTransform: "uppercase", color: v("text-weak"), flex: "1" }),
    chev,
  );
}
const item = (label: string) => div({ height: 31, margin: "0 8px", display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 22px 0 30px", ...font(13, 500, 18), color: v("text-strong"), position: "relative", borderRadius: 8 }, text(label));

demo({
  camera: { x: 560, y: 0, w: 640, h: 400 },
  focus: { y: 200 },
  build(scene) {
    const { root, marks, reduced } = scene;
    const bar = topBar(root, marks, reduced, "right");
    const ai = bar.right.firstElementChild as HTMLElement;
    const right = WINDOW.w - 16 - 32 - 9 - 151 + 58;

    const row = (name: IconName, label: string, checked: boolean) =>
      div({ height: 31, display: "flex", alignItems: "center", gap: 13, padding: "0 22px", ...font(13, 400, 18), color: v("text-base") }, icon(name, 14), text(label, { flex: "1" }), checked ? icon("Check", 14, v("text-strong")) : null);
    const seg = div(
      { margin: "8px 12px 0", height: 28, borderRadius: 10, background: v("hover"), display: "flex", padding: "1px" },
      div({ flex: "1", borderRadius: 9, display: "flex", alignItems: "center", justifyContent: "center", background: v("bg"), boxShadow: `inset 0 0 0 1px ${v("border")}`, ...font(12.5, 500), color: v("text-strong") }, text("Assistant")),
      div({ flex: "1", display: "flex", alignItems: "center", justifyContent: "center", ...font(12.5, 500), color: v("text-base") }, text("Image")),
    );
    const typed = text("", { ...font(12.5, 400, 17), color: v("text-strong") });
    const placeholder = text("Search models…", { ...font(12.5, 400, 17), color: v("text-weaker"), position: "absolute", left: "31px", top: "3.5px" });
    const caret = div({ width: 1, height: 14, background: v("text-strong"), marginLeft: "-7px" });
    const search = div(
      { margin: "24px 14px 0 26px", display: "flex", alignItems: "center", gap: 12 },
      div({ flex: "1", height: 24, borderRadius: 12, background: v("hover"), display: "flex", alignItems: "center", gap: 8, padding: "0 11px", position: "relative" }, icon("Search", 12, v("text-weak")), typed, caret, placeholder),
      icon("Refresh", 13, v("text-weak")),
    );
    // The full list, and what's left once you type: Ollama's llama3.2 under Local.
    const all = div({ paddingTop: "10px" }, section("stellaMark", "Stella", true), item("GPT-6.1 Terra"), item("Muse Ember"), section("claude", "Claude Code", false), section("openai", "ChatGPT", false), section("gemini", "Gemini", false), section("Box", "Local", false));
    const pick = item("llama3.2:3b");
    const check = icon("Check", 14, v("text-strong"));
    check.style.opacity = "0";
    pick.append(check);
    const found = div({ paddingTop: "10px", position: "absolute", left: "0", right: "0", top: "0", opacity: "0" }, section("Box", "Local", true), pick, item("qwen3:8b"));
    const list = div({ position: "relative" }, all, found);
    const picker = div(
      { ...at(Math.max(8, right - PICKER.w), 49, Math.min(PICKER.w, WINDOW.w - 16), PICKER.h), borderRadius: 18, background: v("panel"), boxShadow: `inset 0 0 0 1px ${v("panel-rim")}, ${v("panel-shadow")}`, overflow: "hidden", opacity: "0", transformOrigin: "85% 0", zIndex: "8" },
      text("Where Stella works", { display: "block", padding: "18px 22px 6px", ...font(11.5, 500, 16), color: v("text-weak") }),
      row("Monitor", "This computer", true),
      row("Cloud", "Cloud", false),
      div({ height: 1, margin: "8px 12px 0", background: v("border"), opacity: "0.6" }),
      seg,
      search,
      list,
    );
    root.append(picker);
    return { ai, picker, typed, caret, placeholder, all, found, pick, check };
  },
  async play({ clock, reduced }, r) {
    await clock.wait(500);
    press(clock, r.ai);
    await clock.wait(120);
    clock.animate(r.picker, [{ opacity: 0, transform: "scale(0.96) translateY(-6px)" }, { opacity: 1, transform: "none" }], { duration: 240, easing: EASE_OUT });
    await clock.wait(900);

    // Search: Ollama's models were found on their own.
    r.placeholder.style.opacity = "0";
    for (let i = 1; i <= QUERY.length; i++) {
      r.typed.textContent = QUERY.slice(0, i);
      if (!reduced) await clock.wait(75);
    }
    clock.animate(r.all, [{ opacity: 1 }, { opacity: 0 }], { duration: 140, easing: "ease-in" });
    clock.animate(r.found, [{ opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }], { duration: 220, delay: 100, easing: EASE_OUT });
    await clock.wait(1100);

    // Pick it: Stella now chats with the model running on this computer.
    r.pick.style.background = v("hover");
    press(clock, r.pick);
    clock.animate(r.check, [{ opacity: 0, transform: "scale(0.6)" }, { opacity: 1, transform: "none" }], { duration: 220, delay: 80, easing: EASE_OUT });
    await clock.wait(1300);
  },
});
