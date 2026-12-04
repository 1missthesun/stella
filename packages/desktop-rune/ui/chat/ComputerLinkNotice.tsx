import { useNavigate } from "../app/route-store";
import { useT } from "@/shared/i18n";
import { useHeldRemoteSend, useRemoteAway } from "@/features/cloud/use-remote-away";
import { useRemoteStop } from "@/features/cloud/remote-turn-stops";
import { withdrawHeldRemoteSends } from "@/features/cloud/conversation-outbox";
import { useChatComputer } from "../global/devices/use-devices";
import { APP_TRACKING } from "../kit/compat";
import { Icon, Icons } from "../kit";
import { radius, useTokens } from "../theme";
import { useState } from "react";
import { ComputerMemoryDialog } from "./ComputerMemoryDialog";
import { floatingCard } from "./surfaces";

/** Above the composer of another computer's chat: whose chat this is, and that it waits while that computer is away. */
export function ComputerLinkNotice({ conversationId }: { conversationId: string | null }) {
  const t = useT();
  const tokens = useTokens();
  const navigate = useNavigate();
  const computer = useChatComputer(conversationId);
  const held = useHeldRemoteSend(conversationId);
  // Online on the link but not yet answering on this link's version: nothing goes to it yet.
  const unreachable = useRemoteAway(conversationId);
  const stop = useRemoteStop(conversationId);
  const [memoryOpen, setMemoryOpen] = useState(false);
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
  // Away or stopping, it is an opaque notice; otherwise legible glass, so the chat scrolling behind never reads through.
  const glass = floatingCard(tokens);
  const surface = emphasized ? { border: tokens.c.border, fill: tokens.c.surfaceInset } : { fx: glass.fx, fill: glass.fill, border: glass.border, shadows: glass.shadows };

  return (
    <row w="full" justify="center" px={48} mb={10}>
      <row
        role="status"
        w="full"
        maxW={800}
        align="center"
        gap={10}
        py={emphasized ? 10 : 7}
        pl={14}
        pr={8}
        radius={radius["2xl"]}
        {...surface}
      >
        <Icon icon={Icons.stella.Monitor} size={15} color={tokens.c.textWeak} />
        <text grow={1} shrink minW={0} size={12.5} lineHeight={18} tracking={APP_TRACKING} color={emphasized ? tokens.c.textStrong : tokens.c.textWeak} maxLines={2} truncate>
          {text}
        </text>
        {!away && conversationId ? (
          <box
            role="button"
            focusable
            cursor="pointer"
            px={10}
            h={26}
            center
            radius={radius.full}
            hoverFill={tokens.c.surfaceInset}
            label={t("settings.memory.title")}
            onPress={() => setMemoryOpen(true)}
          >
            <text size={12} weight={500} tracking={APP_TRACKING} color={tokens.c.textBase} nowrap>
              {t("settings.memory.title")}
            </text>
          </box>
        ) : null}
        {away && held && conversationId ? (
          <box
            role="button"
            focusable
            cursor="pointer"
            px={10}
            h={26}
            center
            radius={radius.full}
            hoverFill={tokens.c.surfaceInset}
            label={t("devices.chat.dontSend")}
            onPress={() => withdrawHeldRemoteSends(conversationId)}
          >
            <text size={12} weight={500} tracking={APP_TRACKING} color={tokens.c.textBase} nowrap>
              {t("devices.chat.dontSend")}
            </text>
          </box>
        ) : null}
        <box
          role="button"
          focusable
          cursor="pointer"
          px={10}
          h={26}
          center
          radius={radius.full}
          hoverFill={tokens.c.surfaceInset}
          label={t("devices.chat.back")}
          onPress={() => void navigate({ to: "/chat", search: {} })}
        >
          <text size={12} weight={500} tracking={APP_TRACKING} color={tokens.c.textBase} nowrap>
            {t("devices.chat.back")}
          </text>
        </box>
      </row>
      {memoryOpen && conversationId ? <ComputerMemoryDialog conversationId={conversationId} name={computer.name} onClose={() => setMemoryOpen(false)} /> : null}
    </row>
  );
}
