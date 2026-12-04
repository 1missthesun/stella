// The phone's stand-in for desktop-rune/ui/chat/ComputerLinkNotice.tsx: the same notice above the
// composer of a computer's chat (whose chat this is, that it waits while that computer is away,
// and a stop it hasn't confirmed yet), at the phone's width, after any messages the app this one
// replaced hadn't sent (ui/phone/LegacyUnsentNotice.tsx), and where shares from other apps
// come into the composer (ui/phone/ShareInbox.tsx). "Don't send" withdraws what waits for
// the computer; Leave only goes back to the phone's own Stella, and what waits still sends.
import { useT } from "@/shared/i18n";
import { useHeldRemoteSend, useRemoteAway } from "@/features/cloud/use-remote-away";
import { withdrawHeldRemoteSends } from "@/features/cloud/conversation-outbox";
import { useRemoteStop } from "@/features/cloud/remote-turn-stops";
import { useChatComputer } from "../../../../../desktop-rune/ui/global/devices/use-devices";
import { APP_TRACKING } from "../../../../../desktop-rune/ui/kit/compat";
import { Icon, Icons } from "../../../../../desktop-rune/ui/kit";
import { radius, useTokens } from "../../../../../desktop-rune/ui/theme";
import { computerMode } from "../../../../ui/computer/computer-mode";
import { LegacyUnsentNotice } from "../../../../ui/phone/LegacyUnsentNotice";
import { ShareInboxSink } from "../../../../ui/phone/ShareInbox";

export function ComputerLinkNotice({ conversationId }: { conversationId: string | null }) {
  return (
    <>
      <ShareInboxSink conversationId={conversationId} />
      <LegacyUnsentNotice conversationId={conversationId} />
      <ComputerNotice conversationId={conversationId} />
    </>
  );
}

function ComputerNotice({ conversationId }: { conversationId: string | null }) {
  const t = useT();
  const tokens = useTokens();
  const computer = useChatComputer(conversationId);
  const held = useHeldRemoteSend(conversationId);
  // Online on the link but not yet answering on this link's version: nothing goes to it yet.
  const unreachable = useRemoteAway(conversationId);
  const stop = useRemoteStop(conversationId);
  if (!computer) return null;

  const state = computer.link.state;
  const update = state === "online" ? computer.update : undefined;
  const away = state !== "online" || Boolean(update) || unreachable;
  const gone = state === "revoked" || state === "not_paired";
  const text = gone
    ? t("devices.chat.unpaired", { name: computer.name })
    : update
      ? t(update === "computer" ? "devices.chat.updateComputer" : "devices.chat.updateDevice", { name: computer.name })
      : stop === "requested"
        ? t("devices.chat.stopRequested", { name: computer.name })
        : stop === "stopped"
          ? t("devices.chat.stopped", { name: computer.name })
          : away
            ? held && state !== "online"
              ? t("devices.chat.held", { name: computer.name })
              : state === "offline"
                ? t("devices.chat.offline", { name: computer.name })
                : t("devices.chat.connecting", { name: computer.name })
            : t("devices.computerChat", { name: computer.name });
  const emphasized = away || stop !== null;
  const pill = {
    role: "button",
    focusable: true,
    px: 12,
    h: 30,
    center: true,
    radius: radius.full,
    pressFill: tokens.c.surfaceInset,
  } as const;

  return (
    <row id="phone-computer-notice" w="full" justify="center" px={8} mb={8}>
      <row
        role="status"
        w="full"
        align="center"
        gap={10}
        py={emphasized ? 10 : 7}
        pl={14}
        pr={6}
        radius={radius["2xl"]}
        border={tokens.c.border}
        fill={emphasized ? tokens.c.surfaceInset : undefined}
      >
        <Icon icon={Icons.stella.Monitor} size={15} color={tokens.c.textWeak} />
        <text grow={1} shrink minW={0} size={13} lineHeight={18} tracking={APP_TRACKING} color={emphasized ? tokens.c.textStrong : tokens.c.textWeak} maxLines={2} truncate>
          {text}
        </text>
        {away && held && conversationId ? (
          <box id="phone-computer-withdraw" {...pill} label={t("devices.chat.dontSend")} onPress={() => withdrawHeldRemoteSends(conversationId)}>
            <text size={13} weight={500} tracking={APP_TRACKING} color={tokens.c.textBase} nowrap>
              {t("devices.chat.dontSend")}
            </text>
          </box>
        ) : null}
        <box
          id="phone-computer-leave"
          {...pill}
          label={t("mobile.p2p.leave")}
          onPress={() => void computerMode.leave()}
        >
          <text size={13} weight={500} tracking={APP_TRACKING} color={tokens.c.textBase} nowrap>
            {t("mobile.p2p.leave")}
          </text>
        </box>
      </row>
    </row>
  );
}
