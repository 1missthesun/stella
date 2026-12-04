import { memo } from "react";
import { useLocale, useT } from "@/shared/i18n";
import { formatPreparing, useAppSourceState, useAutoUpdate, useAutoUpdateAvailable, usePreparing, versionOffer } from "@/features/app-source/app-source-store";
import { addOffer, useAppSourceAction } from "@/features/app-source/AppSourceCards";
import { contextMenu } from "../chat/context-menu";
import { Icon, Icons, type IconData } from "../kit";
import { Surface } from "../looks/seams";
import { derive, fontSize, look, mixOklch, useTokens } from "../theme";
import { chromeGlass, GlassSheen } from "./glass";
import { GroupIcon } from "./topbar/chrome";

const BUTTON_SIZE = 32;

/** `.app button` inherits weight and letter-spacing over the pill's semibold, so the label is 400 with the body's -0.15px. */
const LABEL = look(fontSize["2xs"], 400, { lh: 1, em: -0.15 / fontSize["2xs"] });

const SPINNER: IconData = {
  name: "topbar/update-spinner",
  view: 24,
  body: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round"><circle cx="12" cy="12" r="8.5" opacity="0.24"/><path d="M20.5 12A8.5 8.5 0 0 0 12 3.5"/></g>',
};

function preparingLook(t: ReturnType<typeof useTokens>) {
  return derive(t, "update-preparing", (t) => ({
    progress: mixOklch(t.c.foreground, t.dark ? 11 : 7, "transparent"),
  }));
}

/** While the new version is got ready: standalone Liquid Glass capsule filling smoothly as progress advances. */
const PreparingPill = ({ step, progress }: { step: "prepare" | "download"; progress: number }) => {
  const t = useT();
  const locale = useLocale();
  const tk = useTokens();
  const m = chromeGlass(tk).controls;
  const l = preparingLook(tk);
  const label = step === "download" ? t("shell.appSource.downloadingUpdate") : t("shell.appSource.gettingUpdateReady");
  const percent = formatPreparing(progress, locale);
  const r = BUTTON_SIZE / 2;
  return (
    <Surface
      slot="topbar.capsule"
      as="row"
      variant="window"
      id="shell-topbar-update-pill"
      h={BUTTON_SIZE}
      align="center"
      radius={r}
      clip={r}
      fx={m.fx}
      fill={m.fill}
      border={m.border}
      shadows={m.shadows}
      pl={12}
      pr={12}
      gap={6}
      shrink={false}
      role="progressbar"
      label={`${label} ${percent}`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.min(99, Math.floor(progress * 100))}
      noWindowDrag
    >
      <GlassSheen radius={r} />
      <box absolute={{ left: 0, top: 0, bottom: 0 }} w={`${Math.min(99, progress * 100)}%`} fill={l.progress} motion={{ dur: 0.25 }} inert />
      <GroupIcon icon={Icons.stella.Download} size={14} strokeWidth={1.85} color={tk.c.textBase} />
      <text {...LABEL} nowrap color={tk.c.textStrong}>{label}</text>
      <text {...LABEL} nowrap features="'tnum' 1" color={tk.c.textWeak}>{percent}</text>
    </Surface>
  );
};

/** Top-bar Update control: standalone circular Liquid Glass button matching WindowControls; right-click toggles automatic updates. */
export const ShellTopBarUpdatePill = memo(function ShellTopBarUpdatePill() {
  const t = useT();
  const tk = useTokens();
  const m = chromeGlass(tk).controls;
  const state = useAppSourceState();
  const auto = useAutoUpdate();
  const canAutoUpdate = useAutoUpdateAvailable();
  const { pending, run } = useAppSourceAction();
  const offer = state ? versionOffer(state) : null;
  const preparing = usePreparing(state);
  // Being merged by an automatic update: nothing to show or press until it is ready to go in.
  if (offer?.byItself) return null;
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
  const r = BUTTON_SIZE / 2;

  return (
    <Surface
      slot="topbar.capsule"
      as="box"
      variant="window"
      id="topbar-update-pill"
      role="button"
      label={label}
      title={updating ? label : t("shell.appSource.updateAvailable")}
      titleSide="bottom"
      disabled={blocked}
      focusable={!blocked}
      noWindowDrag
      w={BUTTON_SIZE}
      h={BUTTON_SIZE}
      center
      shrink={false}
      radius={r}
      fx={m.fx}
      fill={m.fill}
      border={m.border}
      shadows={m.shadows}
      opacity={updating ? 0.72 : 1}
      cursor={blocked ? "notAllowed" : "default"}
      hoverGroup
      focusRing={{ width: 2, offset: 0, color: tk.c.ring, radius: r }}
      onPress={blocked ? undefined : () => void run(offer.key, () => addOffer(offer))}
      onContextMenu={
        canAutoUpdate
          ? contextMenu(() => [
              [
                {
                  label: t("shell.appSource.autoUpdate.label"),
                  checked: auto.on,
                  run: () => auto.set(!auto.on),
                },
              ],
            ])
          : undefined
      }
    >
      <GlassSheen radius={r} />
      {updating && !held ? (
        <Icon icon={SPINNER} size={15} color={tk.c.textBase} spin={0.85} />
      ) : (
        <GroupIcon icon={Icons.stella.Download} size={15} strokeWidth={1.85} color={tk.c.textBase} hoverColor={tk.c.textStrong} />
      )}
    </Surface>
  );
});
