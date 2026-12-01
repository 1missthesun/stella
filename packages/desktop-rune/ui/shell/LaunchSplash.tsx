import { useState } from "react";
import { font, look, useTokens } from "../theme";
import { useLaunchSplashPhase } from "./launch-splash";
import { LAUNCH_COLORS, launchMark } from "./launch-mark";

const BUTTON = {
  light: { border: "#0000002e", fill: "#0000000a", hover: "#00000014" },
  dark: { border: "#ffffff2e", fill: "#ffffff0f", hover: "#ffffff1f" },
};

const systemDark = () => window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;

/** index.html's `#stella-launch`: the mark, the name and three dots, a restart after 8 s, faded out when the shell is live. */
export function LaunchSplash() {
  const t = useTokens();
  const phase = useLaunchSplashPhase();
  const [restarting, setRestarting] = useState(false);
  if (phase === "gone") return null;
  const c = t.dark ? LAUNCH_COLORS.dark : LAUNCH_COLORS.light;
  const button = systemDark() ? BUTTON.dark : BUTTON.light;
  const hint = look(13, 400, { em: -0.03, family: font.sans });
  return (
    <col
      id="stella-launch"
      fixed
      absolute={{ left: 0, top: 0, right: 0, bottom: 0 }}
      center
      fill={c.bg}
      opacity={phase === "exiting" ? 0 : 1}
      motion={{ dur: 0.22 }}
      inert={phase !== "rescue"}
      label="Stella"
    >
      {launchMark(
        c.fg,
        <col mt={28} align="center" gap={10} opacity={phase === "rescue" ? 1 : 0} motion={{ dur: 0.26 }}>
          <text {...hint} color={c.fg} opacity={0.6}>Taking longer than usual</text>
          <row gap={8}>
            <box
              id="stella-launch-restart"
              role="button"
              px={14}
              h={32}
              radius={999}
              center
              border={button.border}
              fill={button.fill}
              hover={button.hover}
              opacity={restarting ? 0.5 : 1}
              onPress={restarting ? undefined : () => {
                setRestarting(true);
                window.electronAPI?.ui.relaunch?.();
              }}
            >
              <text {...look(13, 500, { em: -0.03, family: font.sans })} color={c.fg}>Restart app</text>
            </box>
          </row>
        </col>,
      )}
    </col>
  );
}
