import { memo, useEffect, useRef, useState } from "react";
import { useT } from "@/shared/i18n";
import { Icon, Icons } from "../kit";
import type { KeyEvent } from "../rune";
import { chromeGlass } from "../shell/glass";
import { derive, mixOklch, useOwnTokens, type Tokens } from "../theme";
import { lookEntry } from "./registry";
import { dismissKeptNotice, keepLook, stepTryOn, undoTryOn, useLookState } from "./store";

/** The id the "Change how Stella looks" chip and this pill share, so one grows out of the other. */
export const TRY_ON_MATCH = "look-try-on";

const H = 42;
const STEP = 30;
const NAME_W = 132;

/** Matches the starter chips' row, which this pill takes the place of. */
const NARROW_W = 600;

const pillLook = (t: Tokens) =>
  derive(t, "look-try-on", (k) => ({
    hover: mixOklch(k.c.foreground, k.dark ? 12 : 8, "transparent"),
    press: mixOklch(k.c.foreground, k.dark ? 18 : 12, "transparent"),
    rule: mixOklch(k.c.foreground, k.dark ? 18 : 14, "transparent"),
    keep: k.c.textStrong,
    keepHover: mixOklch(k.c.textStrong, 86, k.c.background),
    keepText: k.c.background,
  }));

/** The i18n key of a look's name; Stella's own look for null. */
export const lookNameKey = (id: string | null) => lookEntry(id)?.nameKey ?? "app.looks.names.original";

/**
 * Trying looks on, like watch faces: step with the arrows, then keep the one being worn or undo
 * back to how Stella was. It sits where the starter chips were and stays Stella's own glass under
 * every look, so the control that changes everything is the one thing that doesn't change.
 */
const TryOnPill = memo(function TryOnPill({ narrow }: { narrow: boolean }) {
  const t = useT();
  const tokens = useOwnTokens();
  const { worn, tryOn, keptAt } = useLookState();
  const glass = chromeGlass(tokens).controls;
  const c = pillLook(tokens);
  const focused = useRef(false);

  // The line after Keep leaves when the user gets on with something.
  useEffect(() => {
    if (keptAt === null) return;
    return () => dismissKeptNotice();
  }, [keptAt]);

  if (!tryOn && keptAt === null) return null;

  const frame = { fx: glass.fx, fill: glass.fill, border: glass.border, shadows: glass.shadows };

  if (!tryOn) {
    return (
      <>
        <row
          id="look-kept"
          noLook
          role="status"
          matched={TRY_ON_MATCH}
          h={H}
          maxW="full"
          minW={0}
          pl={14}
          pr={18}
          gap={9}
          align="center"
          radius={H / 2}
          {...frame}
          enter={{ scale: 0.96, dur: 0.2 }}
          cursor="pointer"
          onPress={dismissKeptNotice}
        >
          <Icon icon={Icons.stella.Check} size={15} strokeWidth={2} color={tokens.c.textStrong} />
          <text noLook size={13} lineHeight={18} weight={500} color={tokens.c.textStrong} family="Manrope" truncate>
            {t("app.looks.kept")}
          </text>
        </row>
      </>
    );
  }

  const name = t(lookNameKey(worn));
  const onKey = (e: KeyEvent) => {
    if (e.key === "ArrowLeft") void stepTryOn(-1);
    else if (e.key === "ArrowRight") void stepTryOn(1);
    else if (e.key === "Escape") void undoTryOn();
    else if (e.key === "Enter" && focused.current) void keepLook();
  };

  const step = (by: 1 | -1) => (
    <box
      id={by === 1 ? "look-next" : "look-previous"}
      noLook
      role="button"
      focusable
      cursor="pointer"
      label={t(by === 1 ? "app.looks.next" : "app.looks.previous")}
      w={STEP}
      h={STEP}
      center
      radius={STEP / 2}
      hoverFill={c.hover}
      pressFill={c.press}
      focusFill={c.hover}
      pressScale={0.9}
      focusRing={{ width: 2, offset: 0, color: tokens.c.ring }}
      onPress={() => void stepTryOn(by)}
    >
      <Icon icon={by === 1 ? Icons.stella.ChevronRight : Icons.stella.ChevronLeft} size={17} strokeWidth={2} color={tokens.c.textStrong} />
    </box>
  );

  return (
    <>
      <row
        id="look-try-on"
        noLook
        role="group"
        label={t("app.looks.tryingOn")}
        matched={TRY_ON_MATCH}
        h={H}
        px={6}
        gap={2}
        align="center"
        radius={H / 2}
        {...frame}
        enter={{ scale: 0.96, dur: 0.2 }}
        keys={["ArrowLeft", "ArrowRight", "Escape"]}
        onKey={onKey}
        onFocusWithin={(within) => (focused.current = within)}
      >
        {step(-1)}
        <box noLook w={narrow ? 104 : NAME_W} h={H} center clip={0}>
          <text key={worn ?? "original"} noLook size={13.5} lineHeight={18} weight={600} color={tokens.c.textStrong} family="Manrope" nowrap truncate enter={{ opacity: 0, y: 4, dur: 0.22, bounce: 0 }}>
            {name}
          </text>
        </box>
        {step(1)}
        <box noLook w={1} h={18} mx={8} fill={c.rule} />
        <row
          id="look-keep"
          noLook
          role="button"
          focusable
          cursor="pointer"
          label={t("app.looks.keep")}
          h={STEP}
          px={14}
          center
          radius={STEP / 2}
          fill={c.keep}
          hoverFill={c.keepHover}
          pressScale={0.96}
          focusRing={{ width: 2, offset: 1, color: tokens.c.ring }}
          onPress={() => void keepLook()}
        >
          <text noLook size={13} lineHeight={18} weight={600} color={c.keepText} family="Manrope" nowrap>
            {t("app.looks.keep")}
          </text>
        </row>
        <row
          id="look-undo"
          noLook
          role="button"
          focusable
          cursor="pointer"
          label={t("app.looks.undo")}
          h={STEP}
          px={12}
          center
          radius={STEP / 2}
          hoverFill={c.hover}
          pressFill={c.press}
          focusFill={c.hover}
          pressScale={0.96}
          focusRing={{ width: 2, offset: 0, color: tokens.c.ring }}
          onPress={() => void undoTryOn()}
        >
          <text noLook size={13} lineHeight={18} weight={500} color={tokens.c.textBase} family="Manrope" nowrap>
            {t("app.looks.undo")}
          </text>
        </row>
      </row>
    </>
  );
});

/** The pill in the above-composer stack, at the starter chips' own margins. */
export function TryOnRow() {
  const [narrow, setNarrow] = useState(false);
  return (
    <row id="look-try-on-row" w="full" justify="center" px={narrow ? 8 : 48} mb={10} onSize={(r) => setNarrow(r.w < NARROW_W)}>
      <TryOnPill narrow={narrow} />
    </row>
  );
}
