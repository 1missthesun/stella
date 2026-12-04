import { memo, useCallback, useState } from "react";
import { useAppSourceState, versionOffer } from "@/features/app-source/app-source-store";
import { whatsNewDialog } from "@/features/whats-new/whats-new-store";
import { Icons } from "../../kit";
import { useViewport } from "../../kit/viewport";
import { fontSize, look, mixOklch, useTokens } from "../../theme";
import { GroupIcon, Panel, TopbarButton } from "./chrome";
import { UpdatesSection } from "../sidebar-sections/UpdatesSection";
import { ScheduleSection } from "../sidebar-sections/ScheduleSection";
import { minimizedTray } from "../dock/minimized-tray-store";

const HEAD = look(fontSize.base, 600, { em: -0.01 });
const ACTION = look(fontSize.xs, 500);

export const TopBarUpdatesControl = memo(function TopBarUpdatesControl({
  roomy = false,
  align = "start",
}: {
  roomy?: boolean;
  align?: "start" | "end";
}) {
  const tk = useTokens();
  const state = useAppSourceState();
  const [open, setOpen] = useState(false);
  const hasOffer = Boolean(state && versionOffer(state));
  const panelW = useViewport((w) => Math.min(368, w - 24), open);
  const panelMaxH = useViewport((_, h) => Math.min(460, h - 84), open);
  const toggle = useCallback(() => setOpen((v) => !v), []);
  const close = useCallback(() => setOpen(false), []);
  const hover = mixOklch(tk.c.foreground, 6, "transparent");

  return (
    <>
      <TopbarButton
        id="topbar-updates-button"
        label="Updates"
        title="Updates"
        active={open}
        roomy={roomy}
        onPress={toggle}
      >
        {(color) => (
          <>
            <GroupIcon icon={Icons.stella.RotateCcw} size={17} strokeWidth={1.6} color={color} hoverColor={tk.c.textStrong} />
            {hasOffer ? (
              <box absolute={{ top: 4, right: roomy ? 7 : 4 }} w={6} h={6} radius={3} fill={tk.c.primary} shadows={[{ spread: 1.5, color: tk.c.background }]} inert />
            ) : null}
          </>
        )}
      </TopbarButton>
      <Panel
        id="topbar-updates-panel"
        anchor="topbar-updates-button"
        open={open}
        onClose={close}
        side="bottom"
        align={align}
        w={panelW}
        maxH={panelMaxH}
        label="Updates"
      >
        <row w="full" pt={12} px={16} pb={10} align="center" justify="between" gap={10} shrink={false}>
          <text {...HEAD} color={tk.c.textStrong}>Updates</text>
          {!state || state.recent.length === 0 ? (
            <box
              id="topbar-updates-whats-new"
              role="button"
              focusable
              px={7}
              py={3}
              radius={6}
              hover={hover}
              hoverGroup
              onPress={() => {
                setOpen(false);
                whatsNewDialog.open();
              }}
            >
              <text {...ACTION} color={tk.c.textWeak} hoverColor={tk.c.textStrong} nowrap>
                What's New
              </text>
            </box>
          ) : null}
        </row>
        <box w="full" h={1} fill={tk.c.borderWeak} shrink={false} />
        <col w="full" minH={160} maxH={panelMaxH - 44} grow={1} clip={0}>
          <UpdatesSection compact />
        </col>
      </Panel>
    </>
  );
});

export const TopBarScheduleControl = memo(function TopBarScheduleControl({
  roomy = false,
  align = "start",
}: {
  roomy?: boolean;
  align?: "start" | "end";
}) {
  const tk = useTokens();
  const [open, setOpen] = useState(false);
  const panelW = useViewport((w) => Math.min(392, w - 24), open);
  const panelMaxH = useViewport((_, h) => Math.min(480, h - 84), open);
  const toggle = useCallback(() => setOpen((v) => !v), []);
  const close = useCallback(() => setOpen(false), []);
  const hover = mixOklch(tk.c.foreground, 6, "transparent");

  return (
    <>
      <TopbarButton
        id="topbar-schedule-button"
        label="Schedule"
        title="Schedule"
        active={open}
        roomy={roomy}
        onPress={toggle}
      >
        {(color) => (
          <GroupIcon icon={Icons.stella.Clock} size={17} strokeWidth={1.6} color={color} hoverColor={tk.c.textStrong} />
        )}
      </TopbarButton>
      <Panel
        id="topbar-schedule-panel"
        anchor="topbar-schedule-button"
        open={open}
        onClose={close}
        side="bottom"
        align={align}
        w={panelW}
        maxH={panelMaxH}
        label="Schedule"
      >
        <row w="full" pt={12} px={16} pb={10} align="center" justify="between" gap={10} shrink={false}>
          <text {...HEAD} color={tk.c.textStrong}>Schedule</text>
          <box
            id="topbar-schedule-expand"
            role="button"
            label="Open full schedule"
            title="Open full schedule"
            focusable
            w={24}
            h={24}
            radius={6}
            center
            hover={hover}
            hoverGroup
            onPress={() => {
              setOpen(false);
              minimizedTray.openSection("schedule");
            }}
          >
            <GroupIcon icon={Icons.stella.Maximize2} size={13} strokeWidth={1.8} color={tk.c.textWeak} hoverColor={tk.c.textStrong} />
          </box>
        </row>
        <box w="full" h={1} fill={tk.c.borderWeak} shrink={false} />
        <col w="full" minH={180} maxH={panelMaxH - 44} grow={1} clip={0}>
          <ScheduleSection active={open} compact />
        </col>
      </Panel>
    </>
  );
});
