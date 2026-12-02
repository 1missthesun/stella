import { memo, useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useUiState } from "@/context/ui-state";
import { readAloudPrefStore, setReadAloudEnabled } from "@/features/voice/services/read-aloud/read-aloud-pref";
import { useDocumentVisible } from "@/shared/hooks/use-document-visible";
import { Icon, Icons, Switch, withStroke, type IconData } from "../../kit";
import { StellaCharacter } from "../../kit/StellaCharacter";
import { derive, fontSize, look, mixOklch, useTokens, type Tokens } from "../../theme";
import { chromeGlass, GlassSheen } from "../glass";
import { Panel } from "./chrome";

/** Slightly larger-than-normal circular Liquid Glass bubble at top-center (38pt vs 32pt normal pills). */
const BUBBLE_SIZE = 38;
const MARK_SIZE = 22;
const MENU_W = 240;

const ROW_LABEL = look(fontSize.sm, 450, { lh: 1.3 });

const PET_ICON: IconData = {
  name: "stella-bubble/pet",
  view: 24,
  body: `<g fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3z"/><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z"/></g>`,
};

function bubbleLook(t: Tokens) {
  return derive(t, "topbar-stella-bubble", (t) => ({
    hover: mixOklch(t.c.foreground, t.dark ? 7 : 5.5, "transparent"),
  }));
}

function ToggleRow({
  id,
  icon,
  label,
  checked,
  disabled = false,
  onToggle,
}: {
  id: string;
  icon: IconData;
  label: string;
  checked: boolean;
  disabled?: boolean;
  onToggle: () => void;
}) {
  const tk = useTokens();
  const l = bubbleLook(tk);
  return (
    <row
      id={id}
      role="menuitemcheckbox"
      checked={checked}
      disabled={disabled}
      focusable={!disabled}
      w="full"
      h={36}
      px={10}
      gap={10}
      align="center"
      justify="between"
      radius={10}
      hover={disabled ? undefined : l.hover}
      opacity={disabled ? 0.5 : 1}
      hoverGroup
      focusRing={{ width: 2, offset: 0, color: tk.c.ring, radius: 10 }}
      onPress={disabled ? undefined : onToggle}
    >
      <row align="center" gap={10} minW={0} shrink>
        <box w={16} h={16} center shrink={false}>
          <Icon icon={withStroke(icon, 1.75)} size={15} color={checked ? tk.c.textStrong : tk.c.textWeak} hoverColor={tk.c.textStrong} />
        </box>
        <text {...ROW_LABEL} color={tk.c.textStrong} nowrap truncate>
          {label}
        </text>
      </row>
      <Switch
        id={`${id}-switch`}
        label={label}
        hideLabel
        checked={checked}
        disabled={disabled}
        onCheckedChange={onToggle}
      />
    </row>
  );
}

/**
 * Top-center circular Liquid Glass Stella bubble: always displays only the Stella mark
 * (never status text). Clicking morphs in place into a compact Liquid Glass toggle menu:
 * Show pet, Live voice, and Read replies aloud.
 */
export const ShellTopBarStellaBubble = memo(function ShellTopBarStellaBubble() {
  const tk = useTokens();
  const m = chromeGlass(tk).controls;
  const windowVisible = useDocumentVisible();
  const { state: uiState } = useUiState();
  const [open, setOpen] = useState(false);
  const [petVisible, setPetVisible] = useState(false);
  const [petPending, setPetPending] = useState(false);
  const readAloudEnabled = useSyncExternalStore(
    readAloudPrefStore.subscribe,
    readAloudPrefStore.getSnapshot,
    readAloudPrefStore.getServerSnapshot,
  );
  const voiceActive = Boolean(uiState.isVoiceRtcActive);

  useEffect(() => {
    const companion = window.desktop?.companion;
    if (!companion) return;
    let live = true;
    void companion
      .getVisible()
      .then((res) => {
        if (live) setPetVisible(Boolean(res?.visible));
      })
      .catch(() => undefined);
    const unsub = companion.onVisibleChanged((res) => {
      if (live) setPetVisible(Boolean(res?.visible));
    });
    return () => {
      live = false;
      unsub();
    };
  }, []);

  const togglePet = useCallback(() => {
    const companion = window.desktop?.companion;
    if (!companion || petPending) return;
    const next = !petVisible;
    setPetVisible(next);
    setPetPending(true);
    void companion
      .setVisible(next)
      .then((res) => {
        if (res && typeof res.visible === "boolean") setPetVisible(res.visible);
      })
      .catch(() => {
        setPetVisible(!next);
      })
      .finally(() => setPetPending(false));
  }, [petPending, petVisible]);

  const toggleVoice = useCallback(() => {
    window.desktop?.voice?.toggleRtc?.();
  }, []);

  const toggleReadAloud = useCallback(() => {
    void setReadAloudEnabled(!readAloudEnabled);
  }, [readAloudEnabled]);

  const markState = voiceActive ? "speaking" : "idle";

  return (
    <>
      <box
        id="shell-topbar-stella-bubble"
        role="button"
        label="Stella"
        title="Stella"
        titleSide="bottom"
        focusable
        noWindowDrag
        w={BUBBLE_SIZE}
        h={BUBBLE_SIZE}
        center
        shrink={false}
        radius={BUBBLE_SIZE / 2}
        fx={m.fx}
        fill={m.fill}
        border={m.border}
        shadows={m.shadows}
        focusRing={{ width: 2, offset: 0, color: tk.c.ring, radius: BUBBLE_SIZE / 2 }}
        onPress={() => setOpen((v) => !v)}
      >
        <GlassSheen radius={BUBBLE_SIZE / 2} />
        <box w={MARK_SIZE} h={MARK_SIZE} center shrink={false}>
          <StellaCharacter
            size={MARK_SIZE}
            state={markState}
            eyeColor={tk.c.surfaceBase}
            paused={!windowVisible}
          />
        </box>
      </box>
      <Panel
        id="shell-topbar-stella-menu"
        anchor="shell-topbar-stella-bubble"
        open={open}
        onClose={() => setOpen(false)}
        side="bottom"
        align="center"
        gap={-BUBBLE_SIZE}
        replace
        w={MENU_W}
        label="Stella"
      >
        <col w="full" pad={8} gap={2}>
          <ToggleRow
            id="stella-menu-pet"
            icon={PET_ICON}
            label="Show pet"
            checked={petVisible}
            disabled={!window.desktop?.companion}
            onToggle={togglePet}
          />
          <ToggleRow
            id="stella-menu-voice"
            icon={Icons.stella.AudioLines}
            label="Live voice"
            checked={voiceActive}
            disabled={!window.desktop?.voice?.toggleRtc}
            onToggle={toggleVoice}
          />
          <ToggleRow
            id="stella-menu-read-aloud"
            icon={Icons.stella.Volume2}
            label="Read replies aloud"
            checked={readAloudEnabled}
            onToggle={toggleReadAloud}
          />
        </col>
      </Panel>
    </>
  );
});
