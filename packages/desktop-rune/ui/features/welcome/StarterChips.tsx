import { memo, useCallback, useEffect, useState } from "react";
import { useComposerNotice } from "@/features/chat/composer-notice-store";
import { platformCapabilities } from "@/platform/capabilities";
import { STELLA_SEND_MESSAGE_EVENT } from "@/shared/lib/stella-send-message";
import { useT } from "@/shared/i18n";
import { DropdownMenu, Icon, Icons, MenuItem, withStroke, type IconData } from "../../kit";
import { derive, mixOklch, radius, useTokens } from "../../theme";

/**
 * Three starts over the composer of a chat the user hasn't written in yet. Each is something a
 * browser chatbot can't do: tidy a real folder, look inside this computer, and restyle Stella
 * itself. The first two send on tap; "Change how Stella looks" opens a menu of concrete
 * self-modifications so the user sees what Stella can change about itself.
 */
const DIRECT_STARTERS: readonly { id: "downloads" | "computer"; icon: IconData }[] = [
  { id: "downloads", icon: Icons.stella.FolderOpen },
  { id: "computer", icon: Icons.stella.Monitor },
];

const LOOK_CHOICES: readonly { id: "paper" | "terminal" | "tangerine" | "clock"; icon: IconData }[] = [
  { id: "paper", icon: Icons.stella.FileText },
  { id: "terminal", icon: Icons.stella.Code },
  { id: "tangerine", icon: Icons.stella.Sparkles },
  { id: "clock", icon: Icons.stella.Clock },
];

/** They touch this computer, so the website (which has none of its own) leaves them out. */
export const STARTER_CHIPS_AVAILABLE = platformCapabilities.localFiles;

/** Matches COMPOSER_NARROW_W and ComposerNotice so every row above the composer shifts together. */
const NARROW_W = 600;

function sendStarter(text: string) {
  window.dispatchEvent(new CustomEvent(STELLA_SEND_MESSAGE_EVENT, { detail: { text } }));
}

function useStarterLook() {
  const t = useTokens();
  return derive(t, "starter-chips", (k) => ({
    fill: mixOklch(k.c.foreground, k.dark ? 4 : 2, "transparent"),
    hover: mixOklch(k.c.foreground, k.dark ? 9 : 6, "transparent"),
    border: mixOklch(k.c.border, 80, "transparent"),
  }));
}

export const StarterChips = memo(function StarterChips({
  conversationId,
  onMenuOpenChange,
}: {
  conversationId: string | null;
  onMenuOpenChange?: (open: boolean) => void;
}) {
  const t = useT();
  const tokens = useTokens();
  const look = useStarterLook();
  const notice = useComposerNotice(conversationId);
  const [narrow, setNarrow] = useState(false);
  const [lookMenuOpen, setLookMenuOpen] = useState(false);
  const handleMenuOpenChange = useCallback(
    (open: boolean) => {
      setLookMenuOpen(open);
      onMenuOpenChange?.(open);
    },
    [onMenuOpenChange],
  );
  useEffect(() => {
    if (notice && lookMenuOpen) handleMenuOpenChange(false);
  }, [handleMenuOpenChange, lookMenuOpen, notice]);
  useEffect(() => () => onMenuOpenChange?.(false), [onMenuOpenChange]);
  if (notice) return null;

  const lookLabel = t("app.chat.starters.look.label");

  return (
    <row id="starter-chips" w="full" justify="center" px={narrow ? 8 : 48} mb={10} onSize={(r) => setNarrow(r.w < NARROW_W)}>
      <row role="group" label={t("app.chat.starters.label")} w="full" maxW={800} minW={0} justify="center" wrap gap={8} enter={{ opacity: 0, y: 6, dur: 0.24, bounce: 0 }} exit="fade">
        {DIRECT_STARTERS.map((starter) => {
          const label = t(`app.chat.starters.${starter.id}.label`);
          return (
            <row
              key={starter.id}
              id={`starter-chip-${starter.id}`}
              role="button"
              focusable
              hoverGroup
              cursor="pointer"
              label={label}
              h={34}
              px={13}
              align="center"
              gap={7}
              radius={radius.full}
              fill={look.fill}
              border={look.border}
              hoverFill={look.hover}
              focusFill={look.hover}
              hoverBorder={tokens.c.borderStrong}
              focusRing={{ width: 2, offset: 0, color: tokens.c.ring }}
              pressScale={0.97}
              onPress={() => sendStarter(t(`app.chat.starters.${starter.id}.prompt`))}
            >
              <Icon icon={starter.icon} size={14} strokeWidth={1.75} color={tokens.c.textWeak} hoverColor={tokens.c.textStrong} />
              <text size={13} lineHeight={17} weight={500} color={tokens.c.textBase} hoverColor={tokens.c.textStrong} nowrap>
                {label}
              </text>
            </row>
          );
        })}
        <DropdownMenu
          id="starter-chip-look"
          open={lookMenuOpen}
          onOpenChange={handleMenuOpenChange}
          side="top"
          align="center"
          sideOffset={8}
          minW={220}
          maxW={280}
          trigger={(trig) => (
            <row
              id={trig.id}
              role="button"
              expanded={trig.open}
              focusable
              hoverGroup
              cursor="pointer"
              label={lookLabel}
              h={34}
              pl={13}
              pr={11}
              align="center"
              gap={7}
              radius={radius.full}
              fill={trig.open ? look.hover : look.fill}
              border={trig.open ? tokens.c.borderStrong : look.border}
              hoverFill={look.hover}
              focusFill={look.hover}
              hoverBorder={tokens.c.borderStrong}
              focusRing={{ width: 2, offset: 0, color: tokens.c.ring }}
              pressScale={0.97}
              onPress={trig.toggle}
            >
              <Icon icon={Icons.stella.Palette} size={14} strokeWidth={1.75} color={trig.open ? tokens.c.textStrong : tokens.c.textWeak} hoverColor={tokens.c.textStrong} />
              <text size={13} lineHeight={17} weight={500} color={trig.open ? tokens.c.textStrong : tokens.c.textBase} hoverColor={tokens.c.textStrong} nowrap>
                {lookLabel}
              </text>
              <box w={14} h={14} center rotate={trig.open ? Math.PI : 0} motion={{ dur: 0.16 }}>
                <Icon icon={Icons.stella.ChevronDown} size={13} strokeWidth={1.75} color={trig.open ? tokens.c.textStrong : tokens.c.textWeaker} hoverColor={tokens.c.textStrong} />
              </box>
            </row>
          )}
        >
          {LOOK_CHOICES.map((choice) => (
            <MenuItem
              key={choice.id}
              id={`starter-look-${choice.id}`}
              icon={withStroke(choice.icon, 1.75)}
              onSelect={() => sendStarter(t(`app.chat.starters.look.options.${choice.id}.prompt`))}
            >
              {t(`app.chat.starters.look.options.${choice.id}.label`)}
            </MenuItem>
          ))}
        </DropdownMenu>
      </row>
    </row>
  );
});
