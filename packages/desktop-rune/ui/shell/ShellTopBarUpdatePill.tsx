import { memo, useState } from "react";
import { useLocale, useT } from "@/shared/i18n";
import { appSourceApi, formatPreparing, useAppSourceState, useAutoUpdate, usePreparing, versionOffer } from "@/features/app-source/app-source-store";
import { addOffer, useAppSourceAction } from "@/features/app-source/AppSourceCards";
import { DropdownMenu, Icons, MenuCheckboxItem } from "../kit";
import { derive, fontSize, look, mixOklch, useTokens } from "../theme";
import { GroupIcon } from "./topbar/chrome";

/** `.app button` inherits weight and letter-spacing over the pill's semibold, so the label is 400 with the body's -0.15px. */
const LABEL = look(fontSize["2xs"], 400, { lh: 1, em: -0.15 / fontSize["2xs"] });

function pillLook(t: ReturnType<typeof useTokens>) {
  return derive(t, "update-pill", (t) => ({
    readyFill: mixOklch(t.c.primary, 12, "transparent"),
    readyBorder: mixOklch(t.c.primary, 36, "transparent"),
    hoverFill: mixOklch(t.c.foreground, 10, "transparent"),
    hoverBorder: mixOklch(t.c.foreground, 16, "transparent"),
    split: mixOklch(t.c.primary, 26, "transparent"),
    moreHover: mixOklch(t.c.primary, 10, "transparent"),
    progress: mixOklch(t.c.primary, 26, "transparent"),
  }));
}

/** While the new version is got ready: what is happening and how far, the pill filling as it goes. */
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
      h={22}
      align="center"
      radius={999}
      clip={999}
      fill={l.readyFill}
      border={l.readyBorder}
      pl={13}
      pr={13}
      gap={6}
      role="progressbar"
      label={`${label} ${percent}`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.min(99, Math.floor(progress * 100))}
      noWindowDrag
    >
      <box absolute={{ left: 0, top: 0, bottom: 0 }} w={`${Math.min(99, progress * 100)}%`} fill={l.progress} motion={{ dur: 0.25 }} />
      <GroupIcon icon={Icons.stella.Download} size={12} strokeWidth={2} color={tk.c.textStrong} opacity={0.88} />
      <text {...LABEL} nowrap color={tk.c.textStrong}>{label}</text>
      <text {...LABEL} nowrap features="'tnum' 1" color={tk.c.textStrong} opacity={0.72}>{percent}</text>
    </row>
  );
};

/** The account's automatic-updates switch. Update itself has no choice of computers: it goes onto all of them. */
const UpdateMenu = ({ onOpenChange }: { onOpenChange: (open: boolean) => void }) => {
  const t = useT();
  const tk = useTokens();
  const l = pillLook(tk);
  const auto = useAutoUpdate();
  const [open, setOpen] = useState(false);
  return (
    <DropdownMenu
      id="topbar-update-options"
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        onOpenChange(next);
      }}
      align="end"
      minW={200}
      trigger={(trigger) => (
        <box
          id={trigger.id}
          role="button"
          label={t("shell.appSource.updateOptions")}
          title={t("shell.appSource.updateOptions")}
          focusable
          w={20}
          h="full"
          pl={2}
          pr={4}
          center
          borderSides={[0, 0, 0, 1]}
          border={l.split}
          fill={open ? l.moreHover : undefined}
          hover={l.moreHover}
          opacity={open ? 1 : 0.72}
          motion={{ dur: 0.12 }}
          onPress={trigger.toggle}
        >
          <GroupIcon icon={Icons.stella.ChevronDown} size={11} strokeWidth={2.2} color={tk.c.textStrong} />
        </box>
      )}
    >
      <MenuCheckboxItem id="topbar-auto-update" keepOpen checked={auto.on} onCheckedChange={(checked) => auto.set(checked)}>
        {t("shell.appSource.autoUpdate.label")}
      </MenuCheckboxItem>
    </DropdownMenu>
  );
};

/** desktop-ui's `ShellTopBarUpdatePill`: Update (onto every computer on the account), or what holds it, and the automatic-update switch. */
export const ShellTopBarUpdatePill = memo(function ShellTopBarUpdatePill() {
  const t = useT();
  const tk = useTokens();
  const l = pillLook(tk);
  const state = useAppSourceState();
  const { pending, run } = useAppSourceAction();
  const offer = state ? versionOffer(state) : null;
  const [menuOpen, setMenuOpen] = useState(false);
  const preparing = usePreparing(state);
  if (state && !offer && preparing) return <PreparingPill step={preparing.step} progress={preparing.progress} />;
  if (!state || !offer) return null;
  const updating = offer.adding || pending === offer.key || state.merging !== undefined;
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
    <row
      id="shell-topbar-update-pill"
      h={22}
      align="stretch"
      radius={999}
      clip={999}
      fill={menuOpen && !updating ? l.hoverFill : l.readyFill}
      border={menuOpen && !updating ? l.hoverBorder : l.readyBorder}
      hoverFill={updating ? undefined : l.hoverFill}
      hoverBorder={updating ? undefined : l.hoverBorder}
      opacity={updating ? 0.7 : 1}
      noWindowDrag
      motion={{ dur: 0.12 }}
    >
      <row
        id="topbar-update-pill"
        role="button"
        label={label}
        title={t("shell.appSource.updateAvailable")}
        disabled={blocked}
        focusable={!blocked}
        h="full"
        pl={13}
        pr={menu ? 9 : 16}
        gap={6}
        align="center"
        focusRing={{ width: 2, offset: 0, color: tk.c.ring, radius: 999 }}
        onPress={blocked ? undefined : () => void run(offer.key, () => addOffer(offer))}
      >
        <GroupIcon icon={Icons.stella.Download} size={12} strokeWidth={2} color={tk.c.textStrong} opacity={0.88} />
        <text {...LABEL} nowrap color={tk.c.textStrong}>{label}</text>
      </row>
      {menu ? <UpdateMenu onOpenChange={setMenuOpen} /> : null}
    </row>
  );
});
