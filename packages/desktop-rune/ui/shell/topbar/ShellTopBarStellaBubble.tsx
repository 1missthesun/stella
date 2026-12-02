import { memo, useCallback, useMemo } from "react";
import { useChatRuntime } from "@/context/use-chat-runtime";
import { useUiState } from "@/context/ui-state";
import { deriveRunningActivityIndicatorEntries } from "@/features/chat/lib/event-transforms";
import { useDocumentVisible } from "@/shared/hooks/use-document-visible";
import { BODY_TEXT, TextScope } from "../../kit/compat";
import { StellaCharacter } from "../../kit/StellaCharacter";
import { useViewport } from "../../kit/viewport";
import { useMenuTriggerPress } from "../../kit/menu-switch";
import { look, useTokens } from "../../theme";
import { chromeGlass, GlassSheen } from "../glass";
import { ActivityOverview } from "../sidebar-sections/HomeSection";
import { ACTIVITY_SCALE, ActivityScaleScope, activityMenuSize } from "../workspace/activity-rows";
import { Panel } from "./chrome";
import { stellaBubbleMenu } from "./stella-bubble-menu";

/** Slightly larger-than-normal Liquid Glass bubble at top-center (38pt vs 32pt normal pills). */
const BUBBLE_SIZE = 38;
const MARK_SIZE = 22;
const COUNT_TEXT = look(13, 500, { lh: 1.3, em: -0.008 });

/**
 * Top-center Liquid Glass Stella bubble. Idle it is the round Stella mark; while background tasks run
 * it widens into `✦ N tasks running`. Pressing it morphs the glass bubble itself
 * into the Working and Done activity panel (Liquid Glass replace-morph) and back.
 */
export const ShellTopBarStellaBubble = memo(function ShellTopBarStellaBubble() {
  const tk = useTokens();
  const m = chromeGlass(tk).controls;
  const windowVisible = useDocumentVisible();
  const { state: uiState } = useUiState();
  const chat = useChatRuntime();
  const tasks = chat.conversation.tasks;
  const runningCount = useMemo(() => deriveRunningActivityIndicatorEntries(tasks).length, [tasks]);
  const open = stellaBubbleMenu.use();
  const setOpen = stellaBubbleMenu.set;
  const close = useCallback(() => setOpen(false), [setOpen]);
  useMenuTriggerPress("shell-topbar-stella-bubble", () => setOpen(true));
  const menuW = useViewport((w, h) => activityMenuSize(ACTIVITY_SCALE.desktop, w, h).w, open);
  const menuMaxH = useViewport((w, h) => activityMenuSize(ACTIVITY_SCALE.desktop, w, h).maxH, open);

  const voiceActive = Boolean(uiState.isVoiceRtcActive);
  const markState = voiceActive ? "speaking" : runningCount > 0 ? "working" : "idle";
  const running = runningCount > 0;
  const countLabel = `${runningCount} ${runningCount === 1 ? "task" : "tasks"} running`;
  const radius = BUBBLE_SIZE / 2;

  return (
    <>
      <row
        id="shell-topbar-stella-bubble"
        role="button"
        label={running ? `Stella, ${countLabel}` : "Stella"}
        title={running ? undefined : "Stella"}
        titleSide="bottom"
        focusable
        noWindowDrag
        h={BUBBLE_SIZE}
        minW={BUBBLE_SIZE}
        pl={running ? 9 : 0}
        pr={running ? 15 : 0}
        gap={running ? 8 : 0}
        align="center"
        justify="center"
        shrink={false}
        radius={radius}
        fx={m.fx}
        fill={m.fill}
        border={m.border}
        shadows={m.shadows}
        layout={0.26}
        focusRing={{ width: 2, offset: 0, color: tk.c.ring, radius }}
        onPress={() => setOpen((v) => !v)}
      >
        <GlassSheen radius={radius} />
        <box w={MARK_SIZE} h={MARK_SIZE} center shrink={false}>
          <StellaCharacter size={MARK_SIZE} state={markState} eyeColor={tk.c.surfaceBase} paused={!windowVisible} />
        </box>
        {running ? (
          <text {...COUNT_TEXT} color={tk.c.textStrong} nowrap>
            {countLabel}
          </text>
        ) : null}
      </row>
      <Panel
        id="shell-topbar-stella-menu"
        anchor="shell-topbar-stella-bubble"
        open={open}
        onClose={close}
        side="bottom"
        align="center"
        gap={-BUBBLE_SIZE}
        modal
        replace
        w={menuW}
        maxH={menuMaxH}
        label="Progress"
      >
        <col w="full" maxH={menuMaxH} shrink minH={0} clip={0}>
          <TextScope base={BODY_TEXT}>
            <ActivityScaleScope scale={ACTIVITY_SCALE.desktop}>
              <ActivityOverview onNavigate={close} focus="progress" />
            </ActivityScaleScope>
          </TextScope>
        </col>
      </Panel>
    </>
  );
});
