import { memo } from "react";
import { useT } from "@/shared/i18n";
import { useAppSourceState, useAutoUpdate, useAutoUpdateAvailable, versionOffer } from "@/features/app-source/app-source-store";
import { addOffer, useAppSourceAction } from "@/features/app-source/AppSourceCards";
import { contextMenu } from "../chat/context-menu";
import { Icon, Icons, type IconData } from "../kit";
import { Surface } from "../looks/seams";
import { useTokens } from "../theme";
import { chromeGlass, GlassSheen } from "./glass";
import { GroupIcon } from "./topbar/chrome";

const BUTTON_SIZE = 32;

const SPINNER: IconData = {
  name: "topbar/update-spinner",
  view: 24,
  body: '<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round"><circle cx="12" cy="12" r="8.5" opacity="0.24"/><path d="M20.5 12A8.5 8.5 0 0 0 12 3.5"/></g>',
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
  // An update is got ready (and a clashing one merged) out of sight: the button shows only once it can go in.
  if (offer?.byItself) return null;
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
