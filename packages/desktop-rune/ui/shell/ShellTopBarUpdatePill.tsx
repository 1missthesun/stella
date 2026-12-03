import { memo, useState } from "react";
import { useLocale, useT } from "@/shared/i18n";
import { appSourceApi, formatPreparing, useAppSourceState, useAutoUpdate, usePreparing, versionOffer } from "@/features/app-source/app-source-store";
import { addOffer, useAppSourceAction } from "@/features/app-source/AppSourceCards";
import { DropdownMenu, Icon, Icons, MenuCheckboxItem, type IconData } from "../kit";
import { derive, fontSize, look, mixOklch, useTokens } from "../theme";
import { GroupIcon, topbarLook } from "./topbar/chrome";

/** `.app button` inherits weight and letter-spacing over the pill's semibold, so the label is 400 with the body's -0.15px. */
const LABEL = look(fontSize["2xs"], 400, { lh: 1, em: -0.15 / fontSize["2xs"] });

const SPINNER: IconData = {
  name: "topbar/update-spinner",
  view: 24,
  body: '<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="8.5" opacity="0.24"/><path d="M20.5 12A8.5 8.5 0 0 0 12 3.5"/></g>',
};

function pillLook(t: ReturnType<typeof useTokens>) {
  return derive(t, "update-pill", (t) => {
    const usesCardBubble = t.c.chatUserBubbleFill.toLowerCase() === t.c.card.toLowerCase();
    const fill = usesCardBubble ? t.c.primary : t.c.chatUserBubbleFill;
    const fg = usesCardBubble ? t.c.primaryForeground : t.c.chatUserBubbleText;
    return {
      fill,
      fg,
      hover: mixOklch(fg, 12, fill),
      press: mixOklch("#000000", 14, fill),
      preparingTrack: mixOklch(fill, t.dark ? 18 : 12, "transparent"),
      preparingFill: mixOklch(fill, t.dark ? 36 : 24, "transparent"),
    };
  });
}

/** While the new version is got ready: what is happening and how far, the capsule filling as it goes. */
const PreparingPill = ({ step, progress }: { step: "prepare" | "download"; progress: number }) => {
  const t = useT();
  const locale = useLocale();
  const tk = useTokens();
  const l = pillLook(tk);
  const label = step === "download" ? t("shell.appSource.downloadingUpdate") : t("shell.appSource.gettingUpdateReady");
  const percent = formatPreparing(progress, locale);
  return (
    <row
      id="shell-topbar-update-pill"
      h={26}
      align="center"
      radius={13}
      clip={13}
      fill={l.preparingTrack}
      pl={10}
      pr={10}
      gap={6}
      role="progressbar"
      label={`${label} ${percent}`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.min(99, Math.floor(progress * 100))}
      noWindowDrag
    >
      <box absolute={{ left: 0, top: 0, bottom: 0 }} w={`${Math.min(99, progress * 100)}%`} fill={l.preparingFill} motion={{ dur: 0.25 }} />
      <GroupIcon icon={Icons.stella.Download} size={13} strokeWidth={2} color={tk.c.textStrong} opacity={0.88} />
      <text {...LABEL} nowrap color={tk.c.textStrong}>{label}</text>
      <text {...LABEL} nowrap features="'tnum' 1" color={tk.c.textStrong} opacity={0.72}>{percent}</text>
    </row>
  );
};

/** The account's automatic-updates switch. Update itself has no choice of computers: it goes onto all of them. */
const UpdateMenu = () => {
  const t = useT();
  const tk = useTokens();
  const bar = topbarLook(tk);
  const auto = useAutoUpdate();
  const [open, setOpen] = useState(false);
  return (
    <DropdownMenu
      id="topbar-update-options"
      open={open}
      onOpenChange={setOpen}
      side="bottom"
      align="start"
      sideOffset={8}
      minW={200}
      trigger={(trigger) => (
        <box
          id={trigger.id}
          role="button"
          label={t("shell.appSource.updateOptions")}
          title={t("shell.appSource.updateOptions")}
          titleSide="bottom"
          focusable
          w={26}
          h={26}
          pr={2}
          radius={13}
          center
          noWindowDrag
          fill={open ? bar.open : undefined}
          hover={open ? bar.open : bar.hover}
          hoverGroup
          focusRing={{ width: 2, offset: 0, color: tk.c.ring, radius: 13 }}
          motion={{ dur: 0.12 }}
          onPress={trigger.toggle}
        >
          <GroupIcon icon={Icons.stella.ChevronDown} size={12} strokeWidth={2} color={open ? bar.strong : tk.c.textWeak} hoverColor={bar.strong} />
        </box>
      )}
    >
      <MenuCheckboxItem id="topbar-auto-update" keepOpen checked={auto.on} onCheckedChange={(checked) => auto.set(checked)}>
        {t("shell.appSource.autoUpdate.label")}
      </MenuCheckboxItem>
    </DropdownMenu>
  );
};

/** Top-bar Update control: circular accent download button + subtle bare options chevron for automatic updates. */
export const ShellTopBarUpdatePill = memo(function ShellTopBarUpdatePill() {
  const t = useT();
  const tk = useTokens();
  const l = pillLook(tk);
  const state = useAppSourceState();
  const { pending, run } = useAppSourceAction();
  const offer = state ? versionOffer(state) : null;
  const preparing = usePreparing(state);
  if (state && !offer && preparing) return <PreparingPill step={preparing.step} progress={preparing.progress} />;
  if (!state || !offer) return null;
  const updating = offer.adding || pending === offer.key || state.merging !== undefined;
  const held = state.heldForRecording || state.heldForReply;
  const label = updating
    ? state.heldForRecording
      ? t("shell.appSource.afterRecording")
      : state.heldForReply
        ? t("shell.appSource.afterReply")
        : t("shell.appSource.updating")
    : t("shell.appSource.update");
  const blocked = updating || state.busy || pending !== null;
  const menu = appSourceApi() !== null;

  return (
    <row id="shell-topbar-update-pill" h={26} align="center" gap={2} shrink={false} noWindowDrag>
      <box
        id="topbar-update-pill"
        role="button"
        label={label}
        title={updating ? label : t("shell.appSource.updateAvailable")}
        titleSide="bottom"
        disabled={blocked}
        focusable={!blocked}
        w={26}
        h={26}
        radius={13}
        center
        shrink={false}
        noWindowDrag
        fill={l.fill}
        hover={blocked ? undefined : l.hover}
        press={blocked ? undefined : l.press}
        pressScale={blocked ? undefined : 0.92}
        opacity={updating ? 0.72 : 1}
        cursor={blocked ? "notAllowed" : "default"}
        focusRing={{ width: 2, offset: 0, color: tk.c.ring, radius: 13 }}
        motion={{ dur: 0.12 }}
        onPress={blocked ? undefined : () => void run(offer.key, () => addOffer(offer))}
      >
        {updating && !held ? (
          <Icon icon={SPINNER} size={14} color={l.fg} spin={0.85} />
        ) : (
          <GroupIcon icon={Icons.stella.Download} size={14} strokeWidth={2.1} color={l.fg} />
        )}
      </box>
      {menu ? <UpdateMenu /> : null}
    </row>
  );
});
