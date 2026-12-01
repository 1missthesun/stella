import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useT } from "@/shared/i18n";
import { Icons } from "../kit";
import { mixOklch, useTokens, derive } from "../theme";
import { chromeGlass, GlassSheen } from "./glass";
import { GroupIcon } from "./topbar/chrome";

const MAXIMIZE_STATE_SYNC_DELAY_MS = 50;
const CAPSULE_H = 32;

/** Windows caption controls integrated into a floating Liquid Glass capsule matching the top bar. */
export function WindowControls({ useWindowsIcons }: { useWindowsIcons: boolean }) {
  const t = useT();
  const tk = useTokens();
  const m = chromeGlass(tk).controls;
  const [isMaximized, setIsMaximized] = useState(false);
  const look = derive(tk, "wc", (tk) => ({ hover: mixOklch(tk.c.foreground, 8, "transparent") }));

  const updateMaximizedState = useCallback(() => {
    const promise = window.electronAPI?.window.isMaximized?.();
    if (!promise) return;
    void promise.then((maximized) => setIsMaximized(Boolean(maximized)));
  }, []);

  useEffect(() => updateMaximizedState(), [updateMaximizedState]);

  const button = (id: string, label: string, onPress: () => void, glyph: ReactNode, close = false) => (
    <box
      id={id}
      role="button"
      label={label}
      title={label}
      titleSide="bottom"
      focusable
      noWindowDrag
      w={26}
      h={26}
      center
      radius={13}
      hover={close ? tk.c.destructive : look.hover}
      hoverGroup
      focusRing={{ width: 2, offset: 0, color: tk.c.ring, radius: 13 }}
      motion={{ dur: 0.12 }}
      onPress={onPress}
    >
      {glyph}
    </box>
  );
  const color = tk.c.textBase;
  const strong = tk.c.textStrong;
  const maxIcon = useWindowsIcons ? (isMaximized ? Icons.window.WindowsRestoreIcon : Icons.window.WindowsMaximizeIcon) : isMaximized ? Icons.stella.Square : Icons.stella.Maximize2;

  return (
    <row
      id="shell-topbar-window-controls"
      h={CAPSULE_H}
      radius={CAPSULE_H / 2}
      align="center"
      gap={2}
      px={3}
      noWindowDrag
      fx={m.fx}
      fill={m.fill}
      border={m.border}
      shadows={m.shadows}
    >
      <GlassSheen radius={CAPSULE_H / 2} />
      {button("wc-minimize", t("shell.windowControls.minimize"), () => window.electronAPI?.window.minimize?.(), <GroupIcon icon={Icons.stella.Minus} size={13} strokeWidth={1.8} color={color} hoverColor={strong} />)}
      {button(
        "wc-maximize",
        isMaximized ? t("shell.windowControls.restore") : t("shell.windowControls.maximize"),
        () => {
          window.electronAPI?.window.maximize?.();
          window.setTimeout(updateMaximizedState, MAXIMIZE_STATE_SYNC_DELAY_MS);
        },
        <GroupIcon icon={maxIcon} size={useWindowsIcons ? 11 : isMaximized ? 11 : 12} strokeWidth={useWindowsIcons ? undefined : 1.8} color={color} hoverColor={strong} />,
      )}
      {button("wc-close", t("common.close"), () => window.electronAPI?.window.close?.(), <GroupIcon icon={Icons.stella.X} size={13} strokeWidth={1.8} color={color} hoverColor={tk.c.primaryForeground} />, true)}
    </row>
  );
}
