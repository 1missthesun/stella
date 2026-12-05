import { memo, type ReactNode } from "react";
import { Icon, Icons, type IconData } from "../../../../../desktop-rune/ui/kit";
import { StellaCharacter } from "../../../../../desktop-rune/ui/kit/StellaCharacter";
import { alpha, font, useTokens } from "../../../../../desktop-rune/ui/theme";
import type { Presence } from "../../../../../desktop-rune/host/rune-jsx/props";
import { glyph } from "../../icons";
import { disabledPrimary, rt } from "../../kit";
import { onboardingGlyph } from "../glyphs";
import { useOnboardingColors } from "../card";
import type { ShowcaseIcon } from "./chapters";

// packages/mobile's showcase MiniChat: a small Stella thread drawn inside the demo's stage.

export const THREAD_ENTER: Presence = { opacity: 0, y: 8, dur: 0.34, bounce: 0.1 };
export const SNAPPY = { dur: 0.3, bounce: 0.25 } as const;
export const SOFT = { dur: 0.42, bounce: 0.1 } as const;

const MINI_TEXT = rt(13, 400, 0.1, 18);

export const showcaseIcon = (name: ShowcaseIcon): IconData => {
  switch (name) {
    case "globe":
      return Icons.stella.Globe;
    case "clock":
      return glyph("clock");
    case "check":
      return glyph("check");
    case "file-text":
      return Icons.stella.FileText;
    case "artifacts":
      return Icons.stella.Presentation;
    case "search":
      return glyph("search");
  }
};

export function MiniUserBubble({ children }: { children: string }) {
  const c = useOnboardingColors();
  return (
    <col selfAlign="end" maxW="84%" px={11} py={7} radius={16} fill={c.userBubbleFill} enter={THREAD_ENTER}>
      <text {...MINI_TEXT} color={c.userBubbleText}>
        {children}
      </text>
    </col>
  );
}

export function MiniAssistantBubble({ children }: { children: string }) {
  const c = useOnboardingColors();
  const t = useTokens();
  return (
    <col selfAlign="start" maxW="88%" px={11} py={7} radius={16} fill={t.c.chatAssistantBubbleFillTop} gradient={t.gradient.assistantBubble} enter={THREAD_ENTER}>
      <text {...MINI_TEXT} color={c.assistantBubbleText}>
        {children}
      </text>
    </col>
  );
}

export function MiniWorking({ label, animating }: { label: string; animating: boolean }) {
  const c = useOnboardingColors();
  return (
    <row selfAlign="start" align="center" gap={6} pl={5} pr={10} py={3} radius={14} fill={c.card} border={c.border} borderWidth={0.5} enter={{ opacity: 0, dur: 0.24, bounce: 0 }} exit={{ opacity: 0, dur: 0.14, bounce: 0 }}>
      <box w={20} h={20} center>
        <StellaCharacter size={18} state="working" eyeColor={c.card} paused={!animating} />
      </box>
      <text {...rt(12, 500, -0.1)} color={c.text} maxLines={1}>
        {label}
      </text>
    </row>
  );
}

export function MiniReceipt({ icon, label, done, shown }: { icon: ShowcaseIcon; label: string; done: boolean; shown: boolean }) {
  const c = useOnboardingColors();
  return (
    <row selfAlign="start" maxW="100%" align="center" gap={6} pl={2} opacity={shown ? 1 : 0} y={shown ? 0 : 8} motion={SOFT} enter={{ opacity: 0, y: 8, ...SOFT }}>
      <box w={12} h={12}>
        <box absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} center opacity={done ? 0 : 1} scale={done ? 0.6 : 1} rotate={done ? Math.PI / 2 : 0} motion={SNAPPY}>
          <Icon icon={onboardingGlyph("star")} size={11} color={c.text} />
        </box>
        <box absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} center opacity={done ? 1 : 0} scale={done ? 1 : 0.5} motion={SNAPPY}>
          <Icon icon={glyph("check")} size={11} color={c.ok} />
        </box>
      </box>
      <Icon icon={showcaseIcon(icon)} size={11} color={c.textMuted} />
      <text {...rt(11.5, 500, -0.1)} color={c.textBase} maxLines={1} shrink>
        {label}
      </text>
    </row>
  );
}

export function MiniAgentWindow({ title, icon, live, children }: { title: string; icon: ShowcaseIcon; live: boolean; children: ReactNode }) {
  const c = useOnboardingColors();
  return (
    <col w="full" radius={14} clip={14} fill={c.card} border={c.border} borderWidth={0.5} enter={THREAD_ENTER}>
      <row w="full" align="center" gap={5} px={9} py={5} fill={c.muted}>
        <Icon icon={showcaseIcon(icon)} size={10} color={c.textMuted} />
        <text {...rt(10, 400, 0, undefined, font.mono)} color={c.textMuted} grow={1} minW={0} maxLines={1}>
          {title}
        </text>
        <box w={6} h={6} radius={3} fill={live ? c.ok : c.textWeaker} motion={{ dur: 0.2, bounce: 0 }} />
      </row>
      <col w="full" pad={9}>
        {children}
      </col>
    </col>
  );
}

export function MiniConfirm({ title, detail, amount, action, doneLabel, pressed, done }: { title: string; detail: string; amount: string; action: string; doneLabel: string; pressed: boolean; done: boolean }) {
  const c = useOnboardingColors();
  const pressing = pressed && !done;
  const label = rt(11.5, 600, -0.1);
  return (
    <row w="full" align="center" gap={8} px={9} py={8} radius={14} fill={c.card} border={c.border} borderWidth={0.5} enter={THREAD_ENTER}>
      <box w={22} h={22} radius={11} center shrink={false} fill={c.accentSoft}>
        <Icon icon={done ? glyph("check") : Icons.stella.CreditCard} size={12} color={done ? c.ok : c.accent} />
      </box>
      <col grow={1} minW={0}>
        <text {...rt(12, 600, -0.15)} color={c.text} maxLines={1}>
          {title}
        </text>
        <text {...rt(11, 400)} color={c.textMuted} maxLines={1}>
          {detail} · {amount}
        </text>
      </col>
      <box>
        <box absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} radius={13} fill={c.accent} opacity={pressing ? 0.5 : 0} scale={pressing ? 1.35 : 1} motion={SNAPPY} inert />
        <box h={26} minW={78} px={10} radius={13} center fill={done ? alpha(c.ok, 0.16) : c.accent} scale={pressing ? 0.9 : 1} motion={SNAPPY}>
          <text {...label} color={c.accentForeground} maxLines={1} opacity={done ? 0 : 1} motion={SNAPPY}>
            {action}
          </text>
          <row absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} center gap={3} opacity={done ? 1 : 0} scale={done ? 1 : 0.7} motion={SNAPPY}>
            <Icon icon={glyph("check")} size={10} color={c.ok} />
            <text {...label} color={c.ok} maxLines={1}>
              {doneLabel}
            </text>
          </row>
        </box>
      </box>
    </row>
  );
}

export const MiniComposer = memo(function MiniComposer({ text, placeholder, sent }: { text: string; placeholder: string; sent: boolean }) {
  const c = useOnboardingColors();
  const off = disabledPrimary(useTokens());
  const ready = !sent;
  return (
    <row h={36} mx={8} my={8} pl={12} pr={5} gap={6} align="center" radius={18} fill={c.card} border={c.border} borderWidth={0.5}>
      <row grow={1} minW={0} align="center">
        {sent ? (
          <text {...rt(13, 400)} color={alpha(c.textMuted, 0.6)} maxLines={1}>
            {placeholder}
          </text>
        ) : (
          <text {...rt(13, 400)} color={c.text} maxLines={1} truncate="head" shrink>
            {text}
          </text>
        )}
      </row>
      <box w={26} h={26} radius={13} center fill={ready ? c.accent : off.fill} scale={ready ? 1 : 0.86} motion={SNAPPY}>
        <Icon icon={onboardingGlyph("arrow-up")} size={11} color={ready ? c.accentForeground : off.text} />
      </box>
    </row>
  );
});
