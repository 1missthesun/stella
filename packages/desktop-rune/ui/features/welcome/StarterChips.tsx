import { memo, useState } from "react";
import { useComposerNotice } from "@/features/chat/composer-notice-store";
import { platformCapabilities } from "@/platform/capabilities";
import { STELLA_SEND_MESSAGE_EVENT } from "@/shared/lib/stella-send-message";
import { useT } from "@/shared/i18n";
import { Icon, Icons, type IconData } from "../../kit";
import { derive, mixOklch, radius, useTokens } from "../../theme";

/**
 * Three one-tap starts over the composer of a chat the user hasn't written in yet. Each is
 * something a browser chatbot can't do: tidy a real folder, look inside this computer, and
 * restyle Stella itself. A tap sends it as the user's own message; once they've said
 * anything, the row is gone.
 */
const STARTERS: readonly { id: "downloads" | "computer" | "look"; icon: IconData }[] = [
  { id: "downloads", icon: Icons.stella.FolderOpen },
  { id: "computer", icon: Icons.stella.Monitor },
  { id: "look", icon: Icons.stella.Palette },
];

/** They touch this computer, so the website (which has none of its own) leaves them out. */
export const STARTER_CHIPS_AVAILABLE = platformCapabilities.localFiles;

const NARROW_W = 560;

function useStarterLook() {
  const t = useTokens();
  return derive(t, "starter-chips", (k) => ({
    fill: mixOklch(k.c.foreground, k.dark ? 4 : 2, "transparent"),
    hover: mixOklch(k.c.foreground, k.dark ? 9 : 6, "transparent"),
    border: mixOklch(k.c.border, 80, "transparent"),
  }));
}

export const StarterChips = memo(function StarterChips({ conversationId }: { conversationId: string | null }) {
  const t = useT();
  const tokens = useTokens();
  const look = useStarterLook();
  const notice = useComposerNotice(conversationId);
  const [narrow, setNarrow] = useState(false);
  if (notice) return null;
  return (
    <row id="starter-chips" w="full" justify="center" px={narrow ? 8 : 48} mb={10} onSize={(r) => setNarrow(r.w < NARROW_W)}>
      <row role="group" label={t("app.chat.starters.label")} w="full" maxW={800} minW={0} justify="center" wrap gap={8} enter={{ opacity: 0, y: 6, dur: 0.24, bounce: 0 }} exit="fade">
        {STARTERS.map((starter) => {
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
              onPress={() =>
                window.dispatchEvent(new CustomEvent(STELLA_SEND_MESSAGE_EVENT, { detail: { text: t(`app.chat.starters.${starter.id}.prompt`) } }))
              }
            >
              <Icon icon={starter.icon} size={14} strokeWidth={1.75} color={tokens.c.textWeak} hoverColor={tokens.c.textStrong} />
              <text size={13} lineHeight={17} weight={500} color={tokens.c.textBase} hoverColor={tokens.c.textStrong} nowrap>
                {label}
              </text>
            </row>
          );
        })}
      </row>
    </row>
  );
});
