import { memo, useCallback, useId, useState, type Dispatch, type SetStateAction } from "react";
import { useT } from "@/shared/i18n";
import type { ChatContext } from "@/shared/types/electron";
import { Icon, Icons, withStroke, type IconData } from "../../../desktop-rune/ui/kit";
import { alpha, layer, useTokens } from "../../../desktop-rune/ui/theme";
import { GlassSheen } from "../../../desktop-rune/ui/shell/glass";
import { Panel } from "../../../desktop-rune/ui/shell/topbar/chrome";
import { attachPathsToContext } from "../../../desktop-rune/ui/chat/attach-paths";
import { currentBrowserAttachmentOwner } from "@/features/cloud/browser-chat-attachments";
import { rune } from "../../../desktop-rune/ui/chat/engine";
import { glyph } from "./icons";
import { phoneGlass, rt, useRn } from "./rn";
import { blurMaterial } from "./stage";

// The composer's + as Messages' on iOS 26: a glass button that opens, in its own place, into one
// large glass panel over the blurred chat, its rows a round coloured icon and a large label. The
// rows are packages/mobile's AddContextSheet's (Camera, Photos, Files); a pick or a tap outside
// closes the panel back into the button.

const BUTTON = 32;
const PANEL_W = 264;
const RADIUS = 30;
const ROW_H = 60;
const ICON_D = 40;
const LABEL = rt(19, 500, -0.3);
const VEIL_RAISE = layer.popover - 1;

type Source = "camera" | "photos" | "files";
type Row = { source: Source; label: string; icon: IconData; fill: string; gradient?: { angle: number; stops: [number, string][] } };

export const PhoneAddMenu = memo(function PhoneAddMenu({
  setChatContext,
  conversationId,
  title,
}: {
  setChatContext: Dispatch<SetStateAction<ChatContext | null>>;
  conversationId?: string | null;
  title: string;
}) {
  const t = useT();
  const tk = useTokens();
  const c = useRn();
  const m = phoneGlass(tk);
  const id = `composer-add:${useId()}`;
  const [open, setOpen] = useState(false);

  const attach = useCallback(
    async (source: Source) => {
      // The chat this is picked for is the one open now: switching chats while the picker is up
      // doesn't move the picks into the other chat.
      const owner = currentBrowserAttachmentOwner();
      const paths = await rune().dialog.openFile({ multi: source !== "camera", source });
      if (paths?.length) await attachPathsToContext(paths, setChatContext, { conversationId, owner });
    },
    [setChatContext, conversationId],
  );
  const pick = (source: Source) => {
    setOpen(false);
    void attach(source);
  };

  const rows: Row[] = [
    { source: "camera", label: t("chat.attachments.camera"), icon: Icons.stella.Camera, fill: "#8E8E93" },
    { source: "photos", label: t("chat.attachments.photos"), icon: Icons.stella.Image, fill: "#FF9F0A", gradient: { angle: 160, stops: [[0, "#FFCC00"], [0.5, "#FF9500"], [1, "#FF2D55"]] } },
    { source: "files", label: t("chat.attachments.files"), icon: Icons.stella.Folder, fill: "#0A84FF" },
  ];
  const veil = blurMaterial(tk.dark);

  return (
    <>
      <box
        id={id}
        role="button"
        label={title}
        focusable
        shrink={false}
        w={BUTTON}
        h={BUTTON}
        radius={BUTTON / 2}
        center
        fx={m.fx}
        fill={m.fill}
        border={m.border}
        pressScale={0.92}
        onPress={() => setOpen((o) => !o)}
      >
        <GlassSheen radius={BUTTON / 2} />
        <Icon icon={glyph("plus")} size={17} color={c.text} />
      </box>
      {open ? (
        <box
          id="phone-add-veil"
          fixed
          inset={0}
          raise={VEIL_RAISE}
          backdropBlur={veil.sigma * 0.3}
          fill={alpha(veil.tint, 0.6)}
          enter={{ opacity: 0, dur: 0.25 }}
          exit={{ opacity: 0, dur: 0.2 }}
          inert
        />
      ) : null}
      <Panel id="phone-add-panel" anchor={id} open={open} onClose={() => setOpen(false)} side="top" align="start" gap={-BUTTON} w={PANEL_W} radius={RADIUS} label={t("chat.attachments.sheetTitle")}>
        <col w="full" py={10} px={8}>
          {rows.map((row) => (
            <row
              key={row.source}
              id={`phone-add-${row.source}`}
              role="button"
              label={row.label}
              focusable
              h={ROW_H}
              px={10}
              gap={14}
              align="center"
              radius={ROW_H / 2}
              pressScale={0.97}
              pressFill={alpha(c.text, 0.08)}
              onPress={() => pick(row.source)}
            >
              <box w={ICON_D} h={ICON_D} radius={ICON_D / 2} center shrink={false} fill={row.fill} gradient={row.gradient}>
                <Icon icon={withStroke(row.icon, 2)} size={20} color="#FFFFFF" />
              </box>
              <text {...LABEL} color={c.text} maxLines={1} grow={1} shrink minW={0}>
                {row.label}
              </text>
            </row>
          ))}
        </col>
      </Panel>
    </>
  );
});
