// The phone's stand-in for desktop-rune/ui/chat/ComposerAddMenu.tsx: the composer's + opens
// Messages' glass add panel (ui/phone/AddPanel.tsx) instead of the desktop's dropdown; the phone
// has no hidden file input to keep.
import { memo, type Dispatch, type SetStateAction } from "react";
import { useT } from "@/shared/i18n";
import type { ChatContext } from "@/shared/types/electron";
import { PhoneAddMenu } from "../../../../ui/phone/AddPanel";

type ComposerAddMenuProps = {
  setChatContext: Dispatch<SetStateAction<ChatContext | null>>;
  conversationId?: string | null;
  title?: string;
  allowCapture?: boolean;
  buttonHidden?: boolean;
};

export const ComposerAddMenu = memo(function ComposerAddMenu({ setChatContext, conversationId, title, buttonHidden = false }: ComposerAddMenuProps) {
  const t = useT();
  if (buttonHidden) return null;
  return <PhoneAddMenu setChatContext={setChatContext} conversationId={conversationId} title={title ?? t("app.chat.addMenu.add")} />;
});
