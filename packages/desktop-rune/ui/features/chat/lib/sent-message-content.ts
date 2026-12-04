import type { ChatContext } from "@/shared/types/desktop";
import type { MessageMetadata } from "@/features/chat/lib/event-transforms";
import { getComposerAppSelections } from "../composer-context";
import { toPastedTextDescriptor } from "./paste-context";
import { buildAllLocalAttachments, type LocalAttachment } from "../streaming/message-context";

const QUOTED_TEXT_PREVIEW_MAX_CHARS = 4_000;

export const buildContextMessageMetadata = (
  chatContext: ChatContext | null,
  selectedText: string | null | undefined,
  base?: MessageMetadata,
): MessageMetadata | undefined => {
  const appSelectionLabels = getComposerAppSelections(chatContext)
    .map((selection) => selection.label?.trim() ?? "")
    .filter((label) => label.length > 0);
  const appSelectionLabel =
    appSelectionLabels.length > 0 ? appSelectionLabels.join(", ") : undefined;
  const activityLabel = chatContext?.activity?.label?.trim();
  const pastedTexts = (chatContext?.pastedTexts ?? [])
    .map((text) => text?.trim() ?? "")
    .filter((text) => text.length > 0)
    .map(toPastedTextDescriptor);
  const quotedSource =
    selectedText?.trim() || chatContext?.selectedText?.trim() || "";
  const quotedText = quotedSource
    ? quotedSource.slice(0, QUOTED_TEXT_PREVIEW_MAX_CHARS)
    : undefined;
  if (
    !appSelectionLabel &&
    !activityLabel &&
    pastedTexts.length === 0 &&
    !quotedText
  ) {
    return base;
  }

  return {
    ...(base ?? {}),
    context: {
      ...(base?.context ?? {}),
      ...(appSelectionLabel ? { appSelectionLabel } : {}),
      ...(appSelectionLabels.length > 0 ? { appSelectionLabels } : {}),
      ...(activityLabel ? { activityLabel } : {}),
      ...(pastedTexts.length > 0 ? { pastedTexts } : {}),
      ...(quotedText ? { quotedText } : {}),
    },
  };
};

/**
 * What a sent message shows besides its text: its attached images and files, and the context
 * chips. A typed send and a dictation's bubble (`voiceSends`) both build it here, so a dictation
 * shows its attachments from the frame it appears, as a typed send does.
 */
export const sentMessageContent = (
  chatContext: ChatContext | null,
  selectedText: string | null | undefined,
  base: MessageMetadata | undefined,
  isLocalStorage: boolean,
): { attachments: LocalAttachment[]; metadata: MessageMetadata | undefined } => ({
  attachments:
    isLocalStorage && (chatContext?.regionScreenshots?.length || chatContext?.files?.length)
      ? buildAllLocalAttachments(chatContext)
      : [],
  metadata: buildContextMessageMetadata(chatContext, selectedText, base),
});
