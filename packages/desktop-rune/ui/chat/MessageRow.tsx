import { Fragment, memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { serverNow } from "@stella/contracts/server-clock";
import { EMAIL_PAGE_CANVAS } from "@stella/contracts/email-page";
import type { DisplayPayload } from "@stella/contracts/desktop/display-payload";
import { dropAttachmentOnlyLines, extractFileLinkTargets, isAbsoluteLocalFilePath } from "@stella/contracts/local-file-links";
import { driveLinkPath } from "@stella/contracts/cloud-world-paths";
import { replyAttachmentPlacement } from "@stella/contracts/reply-attachments";
import { isHtmlPagePath } from "@stella/contracts/page-preview";
import { presentAssistantText } from "@stella/contracts/assistant-internal-text";
import { extractStellaAppLinkSlugs } from "@stella/contracts/workspace-apps";
import type { ReplyRef } from "@stella/contracts/reply-refs";
import { pastedTextPreview, type PastedTextDescriptor } from "@/features/chat/lib/paste-context";
import type { Attachment, ChannelEnvelope } from "@/features/chat/lib/event-transforms";
import { localFilePathForPayload } from "@/features/workspace-display/path-to-viewer";
import { cloudDriveEntry, withDriveOwner, type ConversationFileEntry } from "@/features/workspace-display/derive-conversation-files";
import { openConversationFile } from "@/features/cloud/use-cloud-drive-open";
import { driveAttachmentPath } from "@/features/cloud/drive-attachment-previews";
import { browserAttachmentUploads } from "@/features/cloud/browser-chat-attachments";
import { isRemoteConversation } from "@stella/contracts/remote-conversations";
import { evidenceCardDrivePath, useDriveEvidenceCards } from "@/features/chat/hooks/use-drive-evidence-cards";
import { sanitizeAttachmentImageUrl } from "@/shared/lib/url-safety";
import { useReducedMotion } from "@/shared/lib/interface-preferences";
import { useMessageReply } from "@/app/chat/message-reply-context";
import { useReplyHandoffController } from "@/app/chat/reply-handoff";
import { truncateChipLabel } from "@/features/chat/composer-context";
import { primaryCopyAttachment } from "@/app/chat/message-copy-attachment";
import { messageMenu } from "@/app/chat/message-context-menu";
import { contextMenu } from "./context-menu";
import { HeldBubble } from "./held-bubble";
import { onPhone } from "../shell/phone";
import { markdownPlainText } from "./markdown-plain-text";
import { shouldUseBoundedMarkdownPlaintext } from "@/features/chat/streaming/markdown-chunks";
import { useT } from "@/shared/i18n";
import { eventRowEqual } from "@/features/chat/lib/row-equality";
import { assistantRowHasVisibleContent, shownAgentLabelIds } from "@/features/chat/lib/assistant-row-content";
import type { AssistantRowViewModel, UserRowViewModel } from "@/features/chat/conversation-row-types";
import { derive, fontSize, radius, useTokens } from "../theme";
import { markdownHasTable, PhotoGallery } from "../kit";
import { ContextPill, FileAttachmentChip, ImageAttachmentChip, fileAttachmentTypeLabelKey } from "./ComposerContextChips";
import { AttachmentTileRow, PastedTextTile, type AttachmentTileItem } from "./AttachmentTiles";
import { ChipPreview, useHoverPreview } from "./HoverPreview";
import { ChatTextColor, useChatSurfaceLook } from "./chat-text";
import { ReplyBody } from "./ReplyBody";
import { hasInlineViews, stripInlineViews } from "./inline-views";
import { MessageActions } from "./MessageActions";
import { USER_MESSAGE_TOGGLE_H, UserMessageBody, UserMessageMeasure, type UserMessageSize } from "./UserMessageBody";
import { useVoiceMorph, VoiceFailedMark, VoicePlaceholder } from "./VoiceSendBubble";
import { CHAT_GLIDE } from "./glide";
import { isBrowserUploadId, SendFailedMark, UploadFailedMark } from "./SendFailureMarks";
import { ReplyPreview } from "./ReplyPreview";
import { UserAskRecordCard } from "./UserAskRecordCard";
import { VoiceSessionCard } from "./VoiceSessionCard";
import { ScheduleNotices } from "./cards/ScheduleNotices";
import { ReminderFireCard } from "./cards/ReminderFireCard";
import { WelcomeMessage } from "../features/welcome/WelcomeMessage";
import { ConnectPlanChoices } from "../features/connect-plan/ConnectPlanChoices";
import { MessageAttachments, type LeadTile } from "./evidence/MessageAttachments";
import { FilePills } from "./FilePills";
import { AppPreviewCard } from "./cards/AppPreviewCard";
import { AgentUpdateCard } from "@/features/app-source/AppSourceCards";
import { MapRouteCards } from "./cards/MapRouteCard";
import { OfficePreviewCard } from "./cards/OfficePreviewCard";
import { InlineGeneratedImageStrip } from "./cards/InlineGeneratedImageCard";
import { SourceDiffEndResource } from "./cards/SourceDiffEndResource";
import { isViewFile } from "../views/ViewTabContent";
import { VIEW_TILE_W, ViewPreviewCard } from "../views/ViewPreviewCard";
import { getDisplayPayloadTitle } from "@stella/contracts/desktop/display-payload";
import { openDisplayPayloadTab } from "@/features/workspace-display/open-payload";
import { previewCard, pillColors } from "./surfaces";
import { useBubblePop } from "./bubble-pop";


type Translate = ReturnType<typeof useT>;

export const PART_GAP = 8;
/** Between consecutive assistant bubbles, and between answered question cards and the bubble beside them. */
export const ASSISTANT_RUN_GAP = 6;
const BUBBLE_MAX_FRACTION = 0.85;
const CHIP_GAP = 6;

const getAttachmentLabel = (attachment: Attachment, index: number, t: Translate) => {
  if (attachment.name) return attachment.name;
  if (attachment.kind) {
    const normalized = attachment.kind.replace(/[_-]+/g, " ").trim();
    if (normalized.length > 0) return normalized[0]!.toUpperCase() + normalized.slice(1);
  }
  if (attachment.mimeType) return attachment.mimeType;
  return t("app.chat.messageRow.attachmentFallback", { index: index + 1 });
};

const IMAGE_FILE_EXT_RE = /\.(?:png|jpe?g|gif|webp|svg|avif|bmp|ico|tiff?|heic|heif)$/i;

const isImageAttachment = (attachment: Attachment, safeUrl: string): boolean => {
  if (attachment.kind === "file") return false;
  const mimeType = attachment.mimeType?.trim().toLowerCase();
  if (mimeType) return mimeType.startsWith("image/");
  if (safeUrl.startsWith("data:")) return /^data:image\//i.test(safeUrl);
  if (attachment.name && /\.[a-z0-9]+$/i.test(attachment.name)) return IMAGE_FILE_EXT_RE.test(attachment.name);
  return true;
};

/** Where a sent file sits in the Drive: a stored message's Drive ref, an upload from this device once it finished, or the Drive path a pending prompt or a kept sent preview carries. Read at the tap, when an upload may have finished since the row drew. */
const sentFileDrivePath = (attachment: Attachment): string | null => {
  const fromRef = driveAttachmentPath(attachment.id);
  if (fromRef) return fromRef;
  if (isBrowserUploadId(attachment.id)) {
    const upload = browserAttachmentUploads.getSnapshot().find((entry) => entry.id === attachment.id);
    if (upload?.status === "ready" && upload.path) return upload.path;
    if (upload) return null;
  }
  return attachment.path && !isAbsoluteLocalFilePath(attachment.path) ? attachment.path : null;
};

/** Opens a sent file kept in the Drive in Stella's viewer (as the Files list does); a file on this computer opens from its `path` instead. */
const openSentDriveFile = (attachment: Attachment, name: string) => {
  const path = sentFileDrivePath(attachment);
  if (!path) return;
  void openConversationFile(cloudDriveEntry({ path, name, sizeBytes: attachment.size ?? 0, contentType: attachment.mimeType ?? "application/octet-stream" }, serverNow()));
};

const getFileAttachmentName = (attachment: Attachment, t: Translate): string => {
  if (attachment.name) return attachment.name;
  if (attachment.kind && attachment.kind !== "file") {
    const normalized = attachment.kind.replace(/[_-]+/g, " ").trim();
    if (normalized.length > 0) return normalized[0]!.toUpperCase() + normalized.slice(1);
  }
  return t(fileAttachmentTypeLabelKey(attachment.mimeType));
};

const formatChannelKind = (kind: ChannelEnvelope["kind"], t: Translate) => {
  if (kind === "message") return t("app.chat.messageRow.channelKind.message");
  if (kind === "reaction") return t("app.chat.messageRow.channelKind.reaction");
  if (kind === "edit") return t("app.chat.messageRow.channelKind.edited");
  if (kind === "delete") return t("app.chat.messageRow.channelKind.deleted");
  return t("app.chat.messageRow.channelKind.system");
};

const formatProvider = (provider: string) =>
  provider
    .replace(/[_-]+/g, " ")
    .split(" ")
    .filter(Boolean)
    .map((part) => part[0]!.toUpperCase() + part.slice(1))
    .join(" ");

const summarizeReactions = (envelope: ChannelEnvelope, t: Translate): string | null => {
  const reactions = envelope.reactions ?? [];
  if (reactions.length === 0) return null;
  const labels = reactions.slice(0, 3).map((reaction) => `${reaction.action === "remove" ? "-" : "+"}${reaction.emoji}`);
  const suffix = reactions.length > 3 ? ` +${reactions.length - 3}` : "";
  return t("app.chat.messageRow.reactionsSummary", { reactions: `${labels.join(" ")}${suffix}` });
};

/** `.event-channel-badge`: the chip look with text only (provider, kind, reactions). */
function ChannelBadge({ label, weight = 500, upper }: { label: string; weight?: number; upper?: boolean }) {
  const t = useTokens();
  const c = pillColors(t);
  return (
    <box shrink={false} maxW={340} py={4 + 1} px={10 + 1} radius={radius.md} fill={c.fill} border={c.border}>
      <text size={fontSize.sm} weight={weight} lineHeight={15.6} tracking={upper ? fontSize.sm * 0.05 : 0} textCase={upper ? "upper" : undefined} color={c.text} nowrap truncate>
        {label}
      </text>
    </box>
  );
}

function HoverChip({ kind, label, title, children, previewW, previewMaxH, previewPad }: { kind: "window" | "selected-text"; label: string; title?: string; children?: ReactNode; previewW?: number; previewMaxH?: number; previewPad?: [number, number] }) {
  const tokens = useTokens();
  const id = useId();
  const hover = useHoverPreview();
  return (
    <box id={`hover-chip:${id}`} maxW={340} minW={0} onHover={children ? hover.onHover : undefined} onFocus={children ? hover.onFocus : undefined} focusable={Boolean(children)}>
      <ContextPill kind={kind} label={label} title={children ? undefined : title} hovered={hover.open} />
      {children ? (
        <ChipPreview anchor={`hover-chip:${id}`} open={hover.open} interactive={kind === "selected-text"} onHover={hover.onHover} w={previewW} maxH={previewMaxH} py={previewPad?.[0]} px={previewPad?.[1]} radius={12} clip={12} {...previewCard(tokens)}>
          {children}
        </ChipPreview>
      ) : null}
    </box>
  );
}

function UserWindowContextChip({ label, previewImageUrl }: { label: string; previewImageUrl?: string }) {
  const t = useT();
  return (
    <HoverChip kind="window" label={label} previewPad={[6 + 1, 6 + 1]}>
      {previewImageUrl ? <image src={previewImageUrl} maxW={448} maxH={280} fit="contain" radius={radius.md} fill={useTokens().c.surfaceInset} label={t("app.chat.messageRow.windowPreviewAlt")} /> : null}
    </HoverChip>
  );
}

function UserQuotedTextChip({ quotedText }: { quotedText: string }) {
  const t = useT();
  const tokens = useTokens();
  const preview = quotedText.trim();
  const label = truncateChipLabel(preview.replace(/\s+/g, " "), 48);
  return (
    <HoverChip kind="selected-text" label={preview ? `"${label}"` : t("app.chat.messageRow.quotedTextLabel")} title={t("app.chat.messageRow.quotedTextLabel")} previewW={460} previewMaxH={220} previewPad={[12 + 1, 14 + 1]}>
      {preview ? (
        <col scrollY grow={1} shrink minW={0} minH={0}>
          <text size={fontSize.sm} lineHeight={18} tracking={fontSize.sm * 0.01} color={tokens.c.textStrong} selectable>
            {preview}
          </text>
        </col>
      ) : null}
    </HoverChip>
  );
}

type ContextChip = { key: string; node: ReactNode };

function UserContextChips({ chips }: { chips: ContextChip[] }) {
  const t = useT();
  const tokens = useTokens();
  const id = useId();
  const [columnW, setColumnW] = useState(0);
  const [widths, setWidths] = useState<Record<string, number>>({});
  const [overflowW, setOverflowW] = useState(36);
  const hover = useHoverPreview();
  const c = pillColors(tokens);
  const available = columnW * BUBBLE_MAX_FRACTION;
  let visibleCount = chips.length;
  if (columnW > 0 && chips.length > 1 && chips.every((chip) => widths[chip.key])) {
    const total = chips.reduce((sum, chip, index) => sum + widths[chip.key]! + (index > 0 ? CHIP_GAP : 0), 0);
    if (total > available) {
      const reserve = overflowW + CHIP_GAP;
      let used = 0;
      let count = 0;
      for (let index = 0; index < chips.length; index += 1) {
        const width = widths[chips[index]!.key]! + (index > 0 ? CHIP_GAP : 0);
        if (used + width + reserve <= available) {
          used += width;
          count += 1;
        } else break;
      }
      visibleCount = Math.max(1, count);
    }
  }
  const hidden = chips.slice(visibleCount);
  return (
    <row w="full" justify="end" align="center" gap={CHIP_GAP} minW={0} onSize={(r) => setColumnW(r.w)}>
      {chips.map((chip, index) => (
        <box
          key={chip.key}
          shrink={false}
          absolute={index >= visibleCount ? { left: 0, top: 0 } : undefined}
          hidden={index >= visibleCount}
          inert={index >= visibleCount}
          onSize={(r) => setWidths((prev) => (prev[chip.key] === Math.round(r.w) ? prev : { ...prev, [chip.key]: Math.round(r.w) }))}
        >
          {chip.node}
        </box>
      ))}
      {hidden.length > 0 ? (
        <>
          <box
            id={`chips-more:${id}`}
            role="button"
            focusable
            label={t("app.chat.messageRow.showMoreChips", { count: hidden.length })}
            shrink={false}
            py={4 + 1}
            px={10 + 1}
            radius={radius.md}
            fill={hover.open ? c.hoverFill : c.fill}
            border={hover.open ? c.hoverBorder : c.border}
            center
            onHover={hover.onHover}
            onFocus={hover.onFocus}
            onSize={(r) => setOverflowW(Math.round(r.w))}
          >
            <text size={fontSize.sm} weight={600} lineHeight={15.6} features="'tnum' 1" color={c.text}>
              {`+${hidden.length}`}
            </text>
          </box>
          <ChipPreview anchor={`chips-more:${id}`} open={hover.open} align="start" gap={6} pad={8 + 1} radius={12} maxW={360} {...previewCard(tokens)}>
            <col align="start" gap={6}>
              {hidden.map((chip) => (
                <Fragment key={chip.key}>{chip.node}</Fragment>
              ))}
            </col>
          </ChipPreview>
        </>
      ) : null}
    </row>
  );
}

function AttachmentImage({ attachment, index, safeUrl }: { attachment: Attachment; index: number; safeUrl: string }) {
  const t = useT();
  const label = getAttachmentLabel(attachment, index, t);
  return <ImageAttachmentChip thumbnailUrl={safeUrl} fullImageUrl={safeUrl} alt={attachment.name ?? t("app.chat.messageRow.attachmentAlt")} title={t("app.chat.messageRow.clickToEnlarge", { label })} />;
}

/** desktop-ui pops a sent bubble from its bottom right (`transform-origin: right bottom`) and a reply from its bottom left. */
const USER_POP_ORIGIN: [number, number] = [1, 1];
/** A sent dictation's text fading in once its field has faded out (`useVoiceMorph`). */
const TEXT_IN = { opacity: 0, dur: 0.2, bounce: 0 } as const;
/** A sent dictation's bubble settling from its expected size to its text's (`useVoiceMorph`). */
const VOICE_RESIZE_MS = 320;
/** How long a dictated bubble rests at its text's size before it stops being one (its measure may still land late). */
const SETTLE_GRACE_MS = 200;
/** How far from its size a growing bubble still is when its text starts to fade in (px). */
const TEXT_WAITS_PX = 24;
const TEXT_IN_MOTION = { dur: 0.2, bounce: 0 } as const;
/** Its frame follows the size it is given each frame rather than springing to it again. */
const FRAME_AS_SET = { dur: 0, bounce: 0 } as const;
const ASSISTANT_POP_ORIGIN: [number, number] = [0, 1];

const reactionLook = (t: ReturnType<typeof useTokens>) => derive(t, "reaction", (k) => ({ fill: k.c.surfaceInset, border: k.c.background }));

export const UserMessageRow = memo(
  function UserMessageRow({ row }: { row: UserRowViewModel }) {
    const t = useT();
    const tokens = useTokens();
    const surface = useChatSurfaceLook();
    // Opaque from its first frame: a sent bubble rises over the composer's notice and glass
    // (`useSentRowRising`), and fading in would show them through it. It only grows in.
    const pop = useBubblePop(row.arrivedAt, USER_POP_ORIGIN, false);
    // A dictation sent before its transcript (`voiceSends`): its bubble is laid out at the size
    // its message is expected to have, plain at first; the dither field fades in only if the
    // transcript is slow (`useVoiceMorph`), and fades out where it is once it lands; then the text fades in. It stays one bubble throughout: when the guess
    // was off, it eases to the text's size frame by frame (a chat row snaps the heights inside it,
    // and a layout spring restarted every frame by the height would stall), sized from a copy of
    // its contents laid out beside it but not drawn, while the text keeps its final width.
    const voice = row.voice;
    // What it was laid out with stays while it fades out, after the row has its text.
    const voiceShape = useLastDefined(row.voiceShape) ?? "";
    const { wasVoice, showsVoice, waveShown, waveFading } = useVoiceMorph(voice);
    // Its size comes from a copy of its contents measured beside it (`UserMessageMeasure`), of the
    // text from when the transcript lands: the bubble starts settling while the field fades out, and
    // its size is known before the text shows.
    const [measure, setMeasure] = useState<UserMessageSize | null>(null);
    // A failed one is never smaller than its Retry.
    const [retrySize, setRetrySize] = useState<{ w: number; h: number } | null>(null);
    // Once the text's bubble has settled at its size, the row is an ordinary message: no copy
    // measured beside it, its size its own (a later resize or Show more isn't eased or clamped).
    const [settled, setSettled] = useState(false);
    const morphing = wasVoice && !settled;
    const reducedMotion = useReducedMotion();
    const failed = voice === "failed";
    const fit = measure ? { w: measure.w + surface.user.px * 2, h: measure.h + (measure.overflows ? USER_MESSAGE_TOGGLE_H : 0) + surface.user.py * 2 } : null;
    const natural = fit && failed && retrySize ? { w: Math.max(fit.w, retrySize.w + surface.user.px * 2), h: Math.max(fit.h, retrySize.h + surface.user.py * 2) } : fit;
    const eased = useEasedSize(morphing && natural ? natural : undefined, reducedMotion ? 0 : VOICE_RESIZE_MS);
    const sized = eased !== undefined && (showsVoice || eased.moving);
    const atRest = morphing && !showsVoice && eased !== undefined && !eased.moving;
    useEffect(() => {
      if (!atRest) return undefined;
      const timer = setTimeout(() => setSettled(true), SETTLE_GRACE_MS);
      return () => clearTimeout(timer);
    }, [atRest]);
    // Growing to its text, the bubble would cut the text off at its edge: the text waits until the
    // bubble is nearly its size, then fades in as it gets there.
    const growing = !showsVoice && sized && natural !== null && (natural.w - eased.w > TEXT_WAITS_PX || natural.h - eased.h > TEXT_WAITS_PX / 4);
    const reply = useMessageReply();
    const { text, windowLabel, attachments, channelEnvelope } = row;
    const copyAttachment = useMemo(() => primaryCopyAttachment(attachments), [attachments]);
    const appSelectionLabels = (row.appSelectionLabels ?? []).map((label) => label.trim()).filter((label) => label.length > 0);
    const activityLabel = row.activityLabel?.trim();
    const pastedTexts: PastedTextDescriptor[] = row.pastedTexts ?? [];
    const windowPreviewImageUrl = sanitizeAttachmentImageUrl(row.windowPreviewImageUrl);
    const reactionSummary = channelEnvelope ? summarizeReactions(channelEnvelope, t) : null;
    const chips: ContextChip[] = [];
    const imageTiles: AttachmentTileItem[] = [];
    const photoUrls: string[] = [];
    const fileTiles: AttachmentTileItem[] = [];
    attachments.forEach((attachment, index) => {
      const safeUrl = sanitizeAttachmentImageUrl(attachment.url);
      const key = attachment.id ?? `attachment-${index}`;
      const withUploadMark = (node: ReactNode) =>
        isBrowserUploadId(attachment.id) ? (
          <box>
            {node}
            <UploadFailedMark uploadId={attachment.id} />
          </box>
        ) : (
          node
        );
      if (safeUrl && isImageAttachment(attachment, safeUrl)) {
        photoUrls.push(safeUrl);
        imageTiles.push({ key, node: withUploadMark(<AttachmentImage attachment={attachment} index={index} safeUrl={safeUrl} />) });
        return;
      }
      const name = getFileAttachmentName(attachment, t);
      const localPath = attachment.path && isAbsoluteLocalFilePath(attachment.path) ? attachment.path : undefined;
      const inDrive = !localPath && (driveAttachmentPath(attachment.id) !== null || isBrowserUploadId(attachment.id) || Boolean(attachment.path));
      fileTiles.push({
        key,
        node: withUploadMark(
          <FileAttachmentChip name={name} size={attachment.size} mimeType={attachment.mimeType} path={localPath} onOpen={inDrive ? () => openSentDriveFile(attachment, name) : undefined} />,
        ),
      });
    });
    if (windowLabel) chips.push({ key: "window", node: <UserWindowContextChip label={windowLabel} previewImageUrl={windowPreviewImageUrl ?? undefined} /> });
    const emailPrefix = t("email.brief.chip", { title: "" });
    appSelectionLabels.forEach((label, index) => {
      chips.push({ key: `app-selection-${index}`, node: <ContextPill kind={label.startsWith(emailPrefix) ? "email" : "app-selection"} label={label} /> });
    });
    if (row.canvasAction) chips.push({ key: "canvas-action", node: <ContextPill kind={row.canvasAction.canvas === EMAIL_PAGE_CANVAS ? "email" : "canvas"} label={row.canvasAction.chip} /> });
    if (activityLabel) chips.push({ key: "activity", node: <ContextPill kind="activity" label={activityLabel} /> });
    if (row.quotedText?.trim()) chips.push({ key: "quoted-text", node: <UserQuotedTextChip quotedText={row.quotedText} /> });
    if (channelEnvelope?.provider) chips.push({ key: "channel-provider", node: <ChannelBadge label={formatProvider(channelEnvelope.provider)} weight={600} /> });
    if (channelEnvelope && channelEnvelope.kind !== "message") chips.push({ key: "channel-kind", node: <ChannelBadge label={formatChannelKind(channelEnvelope.kind, t)} upper /> });
    if (channelEnvelope && reactionSummary) chips.push({ key: "channel-reaction", node: <ChannelBadge label={reactionSummary} /> });
    const tiles: AttachmentTileItem[] = [...imageTiles, ...fileTiles];
    pastedTexts.forEach((descriptor, index) => {
      tiles.push({ key: `pasted-text-${index}`, node: <PastedTextTile text={descriptor.text ?? ""} preview={pastedTextPreview(descriptor)} label={t("app.chat.messageRow.pastedTextLabel")} /> });
    });
    const reaction = row.reaction;
    const freshReaction = Boolean(reaction && row.reactionAt && serverNow() - row.reactionAt < 10_000);
    const userMenu = contextMenu(messageMenu({ text, messageKey: row.id, copyAttachment, onReply: reply, sendFailed: Boolean(row.sendFailed) }));
    return (
      <col
        w="full"
        gap={PART_GAP}
        hoverGroup
      >
        {chips.length > 0 ? <UserContextChips chips={chips} /> : null}
        <PhotoGallery.Provider value={photoUrls}>
          <AttachmentTileRow items={tiles} align="end" maxW="85%" />
        </PhotoGallery.Provider>
        {text.trim() || voice || chips.length > 0 || tiles.length > 0 ? (
          <row w="full" minW={0} justify="end" align="start" gap={4}>
            {morphing ? (
              <col absolute={{ top: 0, right: 0 }} maxW={surface.user.maxW} w="fit" minW={0} px={surface.user.px} hidden inert>
                <UserMessageMeasure text={voice ? voiceShape || "message" : text} onMeasure={setMeasure} />
              </col>
            ) : null}
            {onPhone() || showsVoice ? null : <MessageActions text={text} messageKey={row.id} align="end" timestampMs={row.timestampMs} copyAttachment={copyAttachment ?? undefined} onReply={reply ?? undefined} />}
            {text.trim() || voice ? (
              <HeldBubble
                message={{ role: "user", messageKey: row.id, text: voice ? "" : text, shown: text, onReply: reply, readAloud: false }}
                bubble={{
                  maxW: surface.user.maxW,
                  minW: 0,
                  w: sized ? eased.w : "fit",
                  h: sized ? eased.h : undefined,
                  mt: reaction ? 14 : 0,
                  py: surface.user.py,
                  px: surface.user.px,
                  radius: surface.user.radius,
                  fill: tokens.c.chatUserBubbleFill,
                  loop: pop.loop,
                  clip: sized && !reaction ? surface.user.radius : undefined,
                  opacity: voice === "leaving" || (voice && !sized) ? 0 : 1,
                  scale: voice === "leaving" ? 0.84 : 1,
                  origin: USER_POP_ORIGIN,
                  motion: voice === "leaving" ? CHAT_GLIDE : sized ? FRAME_AS_SET : undefined,
                  onContextMenu: onPhone() || voice ? undefined : userMenu,
                }}
              >
                {(lifted) =>
                  showsVoice ? (
                    <box key="voice" w="full" minW={0} shrink={false}>
                      <VoicePlaceholder
                        id={row.id}
                        shape={voiceShape}
                        h={sized ? eased.h - surface.user.py * 2 : undefined}
                        size={sized ? { w: eased.w - surface.user.px * 2, h: eased.h - surface.user.py * 2 } : undefined}
                        overflows={measure?.overflows}
                        shown={waveShown}
                        fading={waveFading}
                        failed={failed}
                        onRetrySize={setRetrySize}
                      />
                    </box>
                  ) : (
                    <>
                      {reaction && !lifted ? (
                        <box
                          key={reaction}
                          absolute={{ top: -14, left: -12 }}
                          raise={1}
                          minW={28}
                          h={28}
                          px={5}
                          center
                          radius={radius.full}
                          fill={reactionLook(tokens).fill}
                          border={reactionLook(tokens).border}
                          borderWidth={2}
                          shadow={[1, 3, "#0000001f"]}
                          role="img"
                          label={t("app.chat.messageRow.stellaReaction", { emoji: reaction })}
                          title={t("app.chat.messageRow.stellaReaction", { emoji: reaction })}
                          enter={freshReaction ? { opacity: 0, scale: 0.4, dur: 0.32, bounce: 0.15 } : undefined}
                        >
                          <text size={15} lineHeight={15}>
                            {reaction}
                          </text>
                        </box>
                      ) : null}
                      <box key="text" w={sized && natural ? natural.w - surface.user.px * 2 : "full"} minW={0} shrink={false} enter={wasVoice && !lifted ? TEXT_IN : undefined} opacity={growing && !lifted ? 0 : 1} motion={wasVoice ? TEXT_IN_MOTION : undefined}>
                        <ChatTextColor.Provider value={tokens.c.chatUserBubbleText}>
                          <UserMessageBody text={text} overflows={morphing ? measure?.overflows : undefined} />
                        </ChatTextColor.Provider>
                      </box>
                    </>
                  )
                }
              </HeldBubble>
            ) : null}
          </row>
        ) : null}
        {voice === "failed" ? <VoiceFailedMark id={row.id} /> : null}
        {row.sendFailed ? <SendFailedMark clientMsgId={row.id} reason={row.sendFailed} /> : null}
      </col>
    );
  },
  (prev, next) => eventRowEqual(prev.row, next.row),
);

/** The latest value that wasn't undefined. */
function useLastDefined<T>(value: T | undefined): T | undefined {
  const [kept, setKept] = useState(value);
  if (value !== undefined && value !== kept) setKept(value);
  return value ?? kept;
}

/**
 * `target`, eased there over `durMs` one frame at a time (an ease-out cubic), and whether it is
 * still on its way. It jumps when it had no size before.
 */
function useEasedSize(target: { w: number; h: number } | undefined, durMs: number): { w: number; h: number; moving: boolean } | undefined {
  const [shown, setShown] = useState(target);
  const shownRef = useRef(target);
  shownRef.current = shown;
  const tw = target?.w;
  const th = target?.h;
  useEffect(() => {
    const start = shownRef.current;
    if (tw === undefined || th === undefined || !start) {
      setShown(tw === undefined || th === undefined ? undefined : { w: tw, h: th });
      return undefined;
    }
    if (start.w === tw && start.h === th) return undefined;
    if (durMs <= 0) {
      setShown({ w: tw, h: th });
      return undefined;
    }
    const t0 = performance.now();
    let frame = 0;
    const step = () => {
      const p = Math.min(1, (performance.now() - t0) / durMs);
      const k = 1 - (1 - p) ** 3;
      setShown(p < 1 ? { w: start.w + (tw - start.w) * k, h: start.h + (th - start.h) * k } : { w: tw, h: th });
      if (p < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [tw, th, durMs]);
  if (!target) return undefined;
  const now = durMs <= 0 ? target : (shown ?? target);
  return { w: now.w, h: now.h, moving: now.w !== target.w || now.h !== target.h };
}

/** desktop-ui's `useReplyHandoffArrival`: a final reply that just landed takes the working indicator's place. */
/**
 * Tells the working indicator the reply it was holding a place for has landed, in the commit that
 * first lays the reply out: from a layout effect, the indicator's handoff commits with it and both
 * reach the engine as one frame, where a later microtask left a frame with the reply laid out under
 * a still-standing indicator (the pinned list jumping up by the reply's height, then back).
 */
function useReplyArrival(justArrived: boolean, finalAnswer: boolean) {
  const controller = useReplyHandoffController();
  const announced = useRef(false);
  const due = !announced.current && justArrived && finalAnswer && controller !== null;
  useLayoutEffect(() => {
    if (!due || announced.current || !controller) return;
    announced.current = true;
    controller.replyArrived();
  });
}

/** The Stella Views a reply made or changed, one per file, in the order it first touched them. */
export const rowViewPayloads = (row: AssistantRowViewModel): DisplayPayload[] =>
  row.viewPayloads ?? (row.resourcePayload?.kind === "canvas-html" && isViewFile(row.resourcePayload.filePath) ? [row.resourcePayload] : []);

/**
 * The most a reply bubble's text may take, for a reply with a table: the row's width at the
 * bubble's `maxW`, less its padding. The bubble fits its content, so it can't be measured itself
 * (a table sized to it would hold it at that width); the row is always the column's full width.
 * Only a reply with a table listens, so resizing the window doesn't re-render every reply.
 */
function useBubbleTableWidth(text: string, bubble: { maxW: `${number}%`; px: number }): { onSize?: (s: { w: number }) => void; textWidth?: number } {
  const hasTable = useMemo(() => markdownHasTable(text), [text]);
  const [rowW, setRowW] = useState(0);
  const onSize = useCallback((s: { w: number }) => setRowW(s.w), []);
  if (!hasTable) return {};
  return { onSize, textWidth: rowW > 0 ? (rowW * Number.parseFloat(bubble.maxW)) / 100 - 2 * bubble.px : undefined };
}

export const AssistantMessageRow = memo(
  function AssistantMessageRow({ row, conversationId, latestMedia = false, liveViews = "" }: { row: AssistantRowViewModel; conversationId?: string | null; latestMedia?: boolean; /** The files of the views this reply shows live (newline-separated): those it was the newest to touch. */ liveViews?: string }) {
    const tokens = useTokens();
    const surface = useChatSurfaceLook();
    const reply = useMessageReply();
    const pop = useBubblePop(row.arrivedAt, ASSISTANT_POP_ORIGIN);
    useReplyArrival(pop.fresh, !row.isIntraTurn);
    const text = row.text;
    const hasText = text.trim().length > 0;
    const hasMapArtifacts = (row.mapArtifacts?.length ?? 0) > 0;
    const labelIds = shownAgentLabelIds(row);
    const pillCompletions = [...new Map((row.agentCompletion?.sections ?? []).filter((section) => labelIds.includes(section.agentId)).map((section) => [section.agentId, section] as const)).values()];
    const pillRefs: ReplyRef[] = [
      ...(row.replyRefs ?? []).filter((ref) => ref.kind === "message"),
      ...labelIds
        .filter((threadId) => !pillCompletions.some((section) => section.agentId === threadId))
        .map(
          (threadId): ReplyRef => ({
            kind: "agent",
            threadId,
            title:
              row.backgroundWork?.descriptions?.[threadId] ??
              row.replyRefs?.find((ref): ref is Extract<ReplyRef, { kind: "agent" }> => ref.kind === "agent" && ref.threadId === threadId)?.title ??
              "",
          }),
        ),
    ];
    const driveOwner = isRemoteConversation(conversationId) ? conversationId! : null;
    const linkedFiles = withDriveOwner(row.linkedFiles ?? [], driveOwner);
    const linkTargets = hasText ? extractFileLinkTargets(text) : [];
    const resourcePayload = row.resourcePayload;
    const canvasPage = resourcePayload?.kind === "canvas-html" && isHtmlPagePath(resourcePayload.filePath) ? resourcePayload : null;
    // Each view the reply made: a card with a still of it, like a file's, where this is the newest reply to touch it; a chip otherwise.
    const livePaths = new Set(liveViews ? liveViews.split("\n") : []);
    const views = rowViewPayloads(row).filter((payload): payload is Extract<DisplayPayload, { kind: "canvas-html" }> => payload.kind === "canvas-html");
    const viewCards = globalThis.stella.views ? views.filter((payload) => !payload.driveBacked && livePaths.has(payload.filePath)) : [];
    const viewChips: ConversationFileEntry[] = views
      .filter((payload) => !viewCards.includes(payload))
      .flatMap((payload) => {
        const path = localFilePathForPayload(payload);
        return path ? [{ path, timestamp: payload.createdAt ?? row.timestampMs ?? 0, payload } as ConversationFileEntry] : [];
      });
    const canvasDrivePath = canvasPage?.driveBacked ? canvasPage.filePath.replace(/^\/+/, "") : null;
    const canvasLocalPath = canvasPage && !canvasPage.driveBacked ? canvasPage.filePath : null;
    const evidencePaths = [...new Set([...linkTargets.filter((target) => !driveLinkPath(target)), ...(canvasLocalPath ? [canvasLocalPath] : [])])];
    const evidencePathSet = new Set(evidencePaths);
    const linkedDrivePaths = [
      ...new Set([
        ...linkTargets.flatMap((target) => {
          const drivePath = driveLinkPath(target);
          return drivePath ? [drivePath] : [];
        }),
        ...(canvasDrivePath ? [canvasDrivePath] : []),
        // The Drive files the reply made or linked: its pictures, videos and pages get cards
        // under it like the ones its text links to (as the RN app shows its artifacts), the rest
        // stay pills.
        ...linkedFiles.flatMap((file) => (file.cloudDriveFile ? [file.cloudDriveFile.path.replace(/^\/+/, "")] : [])),
      ]),
    ];
    // A picture, video, recording or page linked from the Drive is a card under the reply. While its
    // card is read, its place in the row is already there: never a pill that turns into a card.
    const { cards: driveCards, pending: pendingDrivePaths } = useDriveEvidenceCards(
      linkedDrivePaths.filter((drivePath) => replyAttachmentPlacement(drivePath) === "media"),
      driveOwner,
    );
    const previewedDrivePaths = new Set([
      ...driveCards.flatMap((card) => {
        const drivePath = evidenceCardDrivePath(card);
        return drivePath ? [drivePath] : [];
      }),
      ...pendingDrivePaths,
    ]);
    // The reply's views open its media row, each the size of the images and pages beside it.
    const viewTiles: LeadTile[] = viewCards.map((payload) => ({
      key: `view:${payload.filePath}`,
      width: VIEW_TILE_W,
      node: <ViewPreviewCard filePath={payload.filePath} title={getDisplayPayloadTitle(payload)} version={payload.createdAt ?? row.timestampMs ?? 0} onOpen={() => openDisplayPayloadTab(payload)} />,
    }));
    const hasMedia = evidencePaths.length > 0 || driveCards.length > 0 || pendingDrivePaths.length > 0 || viewTiles.length > 0;
    const unpreviewableFiles = linkedFiles.filter((file) => file.cloudDriveFile || !evidencePathSet.has(file.path));
    const resourceShownElsewhere =
      !resourcePayload ||
      resourcePayload.kind === "source-diff" ||
      canvasLocalPath !== null ||
      (resourcePayload.kind === "canvas-html" && isViewFile(resourcePayload.filePath)) ||
      (canvasDrivePath !== null && previewedDrivePaths.has(canvasDrivePath)) ||
      (resourcePayload.kind === "media" && resourcePayload.presentation === "inline-image") ||
      (resourcePayload.kind === "office" && Boolean(row.officePreviewRef));
    const resourceFilePath = resourcePayload && !resourceShownElsewhere ? localFilePathForPayload(resourcePayload) : null;
    const attachedFiles: ConversationFileEntry[] = [
      ...unpreviewableFiles,
      ...viewChips,
      ...(resourcePayload && resourceFilePath
        ? [{ path: resourceFilePath, timestamp: ("createdAt" in resourcePayload ? resourcePayload.createdAt : undefined) ?? row.timestampMs ?? 0, payload: resourcePayload } as ConversationFileEntry]
        : []),
    ];
    const fileKey = (file: ConversationFileEntry) => (file.cloudDriveFile ? `cloud:${file.cloudDriveFile.path}` : `local:${file.path}`);
    const replyFiles = attachedFiles.filter(
      (file, index, all) => (file.cloudDriveFile ? !previewedDrivePaths.has(file.cloudDriveFile.path) : !evidencePathSet.has(file.path)) && all.findIndex((other) => fileKey(other) === fileKey(file)) === index,
    );
    const hiddenFileKeys = linkedFiles
      .map(fileKey)
      .concat(evidencePaths.map((filePath) => `local:${filePath}`))
      .concat(linkedDrivePaths.map((drivePath) => `cloud:${drivePath}`));
    const hiddenFileKeySet = new Set(hiddenFileKeys);
    const bodyText = hasText
      ? dropAttachmentOnlyLines(presentAssistantText(text), (filePath) => {
          const drivePath = driveLinkPath(filePath);
          return hiddenFileKeySet.has(`local:${filePath}`) || (drivePath !== null && hiddenFileKeySet.has(`cloud:${drivePath}`));
        })
      : text;
    // A Drive link written into a sentence stays where it was written, a link in the text; only one on
    // a line of nothing but links leaves the text, for its pill (or card) under it.
    const inlineDrivePaths = new Set(
      hasText
        ? extractFileLinkTargets(bodyText).flatMap((target) => {
            const drivePath = driveLinkPath(target);
            return drivePath ? [drivePath] : [];
          })
        : [],
    );
    const pillFiles = replyFiles.filter((file) => !(file.cloudDriveFile && inlineDrivePaths.has(file.cloudDriveFile.path)));
    const tableWidth = useBubbleTableWidth(bodyText, surface.assistant);
    const hasBody = !row.reminder && bodyText.trim().length > 0;
    // A reply with widgets in it takes the bubble's full width, which they size to.
    const widgets = hasBody && hasInlineViews(bodyText);
    // What copying, replying to or reading the reply aloud takes: its prose, without its widgets' source.
    const prose = widgets ? stripInlineViews(bodyText) : bodyText;
    const copyText = widgets ? stripInlineViews(text) : text;
    const inlineImages = (row.inlineImagePayloads ?? []).filter(
      (payload): payload is Extract<DisplayPayload, { kind: "media" }> => payload.kind === "media" && payload.presentation === "inline-image" && payload.asset.kind === "image",
    );
    const inlineImageStrip = inlineImages.length > 0 ? <InlineGeneratedImageStrip conversationId={conversationId} payloads={inlineImages} /> : null;
    if (!assistantRowHasVisibleContent(row)) return null;
    const menu = contextMenu(messageMenu({ text: hasBody ? copyText : "", messageKey: row.id, renderedText: () => (!hasBody ? null : shouldUseBoundedMarkdownPlaintext(prose.length) ? prose : markdownPlainText(prose)), onReply: row.isIntraTurn ? null : reply, readAloud: !row.isIntraTurn }));
    const phone = onPhone();
    return (
      <col w="full" hoverGroup>
        <col w="full" gap={PART_GAP} loop={pop.loop}>
          {row.voiceSession ? <VoiceSessionCard durationMs={row.voiceSession.durationMs} /> : null}
          {conversationId && (pillRefs.length > 0 || pillCompletions.length > 0) ? <ReplyPreview refs={pillRefs} completions={pillCompletions} conversationId={conversationId} /> : null}
          {row.askRecords?.length ? (
            <col w="full" gap={ASSISTANT_RUN_GAP} mb={hasBody && !row.scheduleNotice ? ASSISTANT_RUN_GAP - PART_GAP : 0}>
              {row.askRecords.map((record) => (
                <UserAskRecordCard key={record.id} record={record} />
              ))}
            </col>
          ) : null}
          {row.scheduleNotice ? <ScheduleNotices first={row.scheduleNotice} run={row.scheduleNoticeRun} /> : null}
          {hasBody ? (
            <row w="full" minW={0} align="start" gap={4} onSize={tableWidth.onSize}>
              <HeldBubble
                message={{
                  role: "assistant",
                  messageKey: row.id,
                  text: copyText,
                  shown: prose,
                  onReply: row.isIntraTurn ? null : reply,
                  readAloud: !row.isIntraTurn,
                  report: conversationId && !row.welcome ? { conversationId, messageId: row.sourceMessageId ?? row.id } : null,
                }}
                bubble={{ w: widgets ? "full" : "fit", maxW: surface.assistant.maxW, minW: 0, py: surface.assistant.py, px: surface.assistant.px, radius: surface.assistant.radius, fill: tokens.c.chatAssistantBubbleFillTop, gradient: tokens.gradient.assistantBubble, onContextMenu: phone ? undefined : menu }}
              >
                {(lifted) => (
                  <ChatTextColor.Provider value={tokens.c.chatAssistantBubbleText}>
                    {row.welcome ? <WelcomeMessage mark={row.welcome} conversationId={conversationId ?? null} /> : <ReplyBody text={bodyText} messageKey={row.sourceMessageId ?? row.id} cacheKey={lifted ? `${row.cacheKey ?? row.id}:held` : row.cacheKey} hiddenFilePaths={hiddenFileKeys} onContextMenu={phone ? undefined : menu} textWidth={tableWidth.textWidth} driveOwner={driveOwner} />}
                    {evidencePaths.length > 0 ? <MessageAttachments filePaths={evidencePaths} conversationId={conversationId} part="documents" /> : null}
                    {pillFiles.length > 0 ? <FilePills files={pillFiles} variant="bubble" /> : null}
                  </ChatTextColor.Provider>
                )}
              </HeldBubble>
              {!row.isIntraTurn && !phone ? <MessageActions text={copyText} messageKey={row.id} showReadAloud align="start" timestampMs={row.timestampMs} onReply={reply ?? undefined} /> : null}
            </row>
          ) : null}
          {row.reminder ? <ReminderFireCard mark={row.reminder} text={text} firedAtMs={row.timestampMs} /> : null}
          {hasBody && (inlineImageStrip || hasMedia) ? (
            <col w="full" gap={PART_GAP}>
              {inlineImageStrip}
              {hasMedia ? <MessageAttachments filePaths={evidencePaths} conversationId={conversationId} part="media" driveCards={driveCards} pending={pendingDrivePaths} lead={viewTiles} expansionKey={row.id} expandedByDefault={latestMedia} /> : null}
            </col>
          ) : null}
          {!hasBody && hasMedia ? (
            <col w="full" gap={PART_GAP}>
              <MessageAttachments filePaths={evidencePaths} conversationId={conversationId} part="media" driveCards={driveCards} pending={pendingDrivePaths} lead={viewTiles} expansionKey={row.id} expandedByDefault={latestMedia} />
              <MessageAttachments filePaths={evidencePaths} conversationId={conversationId} part="documents" />
            </col>
          ) : null}
          {!hasBody && pillFiles.length > 0 ? <FilePills files={pillFiles} /> : null}
          {hasText ? extractStellaAppLinkSlugs(text).map((slug) => <AppPreviewCard key={`app:${slug}`} slug={slug} />) : null}
          {row.agentCompletion?.sections.map((section) => <AgentUpdateCard key={`update:${section.agentId}`} agentId={section.agentId} />)}
          {hasMapArtifacts && row.mapArtifacts ? <MapRouteCards cards={row.mapArtifacts} /> : null}
          {row.connectPlan ? <ConnectPlanChoices conversationId={conversationId ?? null} {...(row.connectPlan.recommended ? { recommended: row.connectPlan.recommended } : {})} continueAfter /> : null}
          {row.officePreviewRef ? <OfficePreviewCard previewRef={row.officePreviewRef} /> : null}
          {hasBody ? null : inlineImageStrip}
          {row.sourceDiffPayloads && row.sourceDiffPayloads.length > 0 ? <SourceDiffEndResource batchId={row.id} payloads={row.sourceDiffPayloads} /> : null}
        </col>
      </col>
    );
  },
  (prev, next) => prev.conversationId === next.conversationId && prev.latestMedia === next.latestMedia && prev.liveViews === next.liveViews && eventRowEqual(prev.row, next.row),
);
