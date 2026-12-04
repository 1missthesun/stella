// The phone's composer, kept whole from rune/mobile-p2p when master's desktop composer was
// redesigned (D14 keystroke perf, looks, outer glass): the two share their primitives (ComposerPrimitives,
// ComposerAddMenu, DictationRecordingBar, ComposerLeadRow, ComposerContextRow) and differ in layout.
import { chromeGlass, COMPOSER_GLASS_ID, composerGroupGlass } from "../shell/glass";
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { ChatContext } from "@/shared/types/desktop";
import { useComposerModelPinned } from "@/features/chat/composer-model-pin-store";
import { useOptimisticStop } from "@/features/chat/hooks/use-optimistic-stop";
import { deriveComposerState, hasAttachedComposerChips } from "@/features/chat/composer-context";
import { attachPastedText, shouldAttachPastedText } from "@/features/chat/lib/paste-context";
import { PASTE_AS_ATTACHMENT_MIN_CHARS, PASTE_AS_ATTACHMENT_MIN_LINES } from "@stella/contracts/pasted-text";
import { findDelegatedModelMentions } from "@stella/contracts/model-mentions";
import { useDictation } from "@/features/dictation/hooks/use-dictation";
import type { VoiceSendTarget } from "@/features/dictation/services/voice-sends";
import type { SpokenEstimate } from "@stella/contracts/dictation-estimate";
import { useDictationPaste } from "@/features/dictation/hooks/use-dictation-paste";
import { nativeMicrophoneSupported } from "@/features/dictation/services/native-microphone";
import { DictationCancelButton, DictationRecordingBar } from "./DictationRecordingBar";
import { applyComposerModelMention, findComposerModelMentionTrigger, type ComposerModelMentionMenuHandle, type ComposerModelMentionOption, type ComposerModelMentionTrigger } from "@/app/chat/ComposerModelMentionMenu";
import { ComposerModelMentionMenu } from "./ComposerModelMentionMenu";
import { MiniModelPicker } from "./MiniModelPicker";
import { useStellaModelsSignIn } from "@/global/auth/hooks/use-stella-models-sign-in";
import { platformCapabilities } from "@/platform/capabilities";
import { useRealtimeVoiceOffered } from "@/shared/lib/realtime-voice-visibility";
import { useT } from "@/shared/i18n";
import type { InputKeyEvent } from "../../host/rune-jsx/props";
import { derive, fontSize, mixOklch, useTokens } from "../theme";
import { APP_TRACKING } from "../kit/compat";
import { ComposerContextRow } from "./ComposerContextRow";
import { ComposerLeadRow } from "./ComposerLeadRow";
import type { AssistantReplyPeekProps } from "./AssistantReplyPeek";
import { ComposerAddMenu } from "./ComposerAddMenu";
import { ComposerMicButton, ComposerRealtimeVoiceButton, ComposerSubmitButton, ComposerTextarea, PHONE_HIT_PAD } from "./ComposerPrimitives";
import { ScreenshotPreviewOverlay, useScreenshotPreview } from "./ScreenshotPreview";
import { BrowserAttachmentTray } from "./BrowserAttachmentTray";
import { panelSurface } from "./surfaces";
import { attachPathsToContext } from "./attach-paths";
import { rune } from "./engine";
import { notePhoneComposerPill, notePhoneMoment, onPhone } from "../shell/phone";
import { useFileViewer } from "@/features/workspace-display/file-viewer-store";
import { useRealtimeVoiceToggle } from "./realtime-voice-toggle";
import { useViewport } from "../kit/viewport";
import { useComputerModelKnown } from "../settings/model-preferences";

import { estimateTextWidth } from "@stella/views/format";
import { CHAT_GLIDE } from "./glide";
import { COMPOSER_INBOX_SIZE, ComposerInboxButton, PHONE_COMPOSER_INBOX_SIZE } from "./ComposerInboxButton";
const MemoComposerMicButton = memo(ComposerMicButton);
const MemoComposerSubmitButton = memo(ComposerSubmitButton);

const COMPOSER_MAX_W = 800;
const MIN_COMPOSER_SHELL_HEIGHT = 46;
const PHONE_PILL_H = 56;
/** How far above the phone's Inbox circle a tap still opens it. */
const INBOX_HIT_TOP = 8;
/** A press that only keeps the tap from reaching the chat under the composer. */
const NO_PRESS = () => {};
/** How far the phone's composer text follows a larger system text size. */
const PHONE_TEXT_SCALE = 1.6;
const EXPANDED_RADIUS = 20;
/** The shell resizes on the timeline's growth spring, so the chat above glides in lockstep with it. */
const SHELL_SPRING = CHAT_GLIDE;
const LINE = fontSize.md * 1.5;
/** packages/mobile's composer TextInput: Manrope 16, -0.2 tracking, a 22 pt line in the pill and 24 once expanded. */
const PHONE_TEXT = { size: 16, tracking: -0.2, pillLine: 22, expandedLine: 24 } as const;
/** The field's text in the pill: the desktop's 14/1.5, or the phone's 16/22. */
const pillText = () =>
  onPhone() ? { size: PHONE_TEXT.size, lineHeight: PHONE_TEXT.pillLine, tracking: PHONE_TEXT.tracking } : { size: fontSize.md, lineHeight: LINE, tracking: APP_TRACKING };
const PILL_INPUT_PAD_X = 4;
/** How long after a dictation send's dictation ends its draft stays hidden if the send never clears it. */
const DICTATION_SEND_HOLD_MS = 1_500;
/** How long after the field loses focus a press on the mic still counts as made with the keyboard up
 * (binaries before `keepsKeyboard` end editing as the mic's tap lands, a moment before its press). */
const KEYBOARD_KEEP_MS = 400;
const COMPOSER_NARROW_W = 600;
const COMPOSER_PAD_TOP = 4;
const COMPOSER_GAP = 8;
const COMPOSER_PAD_X = 24;

/** The extra inset `.composer-shell`'s `max-width: min(50rem, 100% - 48px)` puts inside the padded `.composer` column. */
const COMPOSER_SHELL_INSET = 24;
/**
 * The column's side padding where the shell is capped: the cap's `100% - 48px` is laid out as padding, not
 * worked out from a measured width, so the shell follows the window in the frame it resizes instead of a
 * bridge round trip later.
 */
const COMPOSER_CAPPED_PAD_X = COMPOSER_PAD_X + COMPOSER_SHELL_INSET;
/** `.composer-shell` / `.composer-context-peek-anchor` max-width: `min(50rem, 100% - 48px)` of the padded `.composer` column. */
const composerShellMaxW = (composerW: number) => (composerW > 0 ? Math.min(COMPOSER_MAX_W, composerW - COMPOSER_CAPPED_PAD_X * 2) : COMPOSER_MAX_W);
const MENU_KEYS = ["ArrowUp", "ArrowDown", "Tab", "Escape", "Enter"];
const STOP_KEYS = ["Escape"];
const NO_KEYS: string[] = [];
const INPUT_MAX_H = 200;
const PASTE_AS_ATTACHMENT = { minChars: PASTE_AS_ATTACHMENT_MIN_CHARS, minLines: PASTE_AS_ATTACHMENT_MIN_LINES };

/** `.model-mention-inline` in the field: primary text on a 14% primary wash over the font's content area, 3pt corners. */
const useMentionMarks = (message: string, tokens: ReturnType<typeof useTokens>) => {
  const look = derive(tokens, "model-mention-inline", (k) => ({ color: k.c.primary, bg: mixOklch(k.c.primary, 14, "transparent") }));
  return findDelegatedModelMentions(message).map((mention) => ({ start: mention.start, end: mention.end, color: look.color, bg: look.bg, radius: 3, pad: 0, vpad: 0 }));
};

type ComposerProps = {
  message: string;
  setMessage: Dispatch<SetStateAction<string>>;
  chatContext: ChatContext | null;
  setChatContext: Dispatch<SetStateAction<ChatContext | null>>;
  selectedText: string | null;
  setSelectedText: Dispatch<SetStateAction<string | null>>;
  isStreaming: boolean;
  canSubmit: boolean;
  focusRequestId?: number;
  conversationId: string | null;
  onSend: () => void;
  /** Send pressed on a dictation: the draft goes as a sent voice bubble at once (`voiceSends`). */
  onSendVoice?: (spoken: SpokenEstimate) => VoiceSendTarget | null;
  onStop: () => void;
  isDragOver?: boolean;
  replyPeek?: AssistantReplyPeekProps | null;
  suggestionsActive?: boolean;
  /** `.chat-sidebar-composer` / `.chat-sidebar-form` (chat-sidebar.css); `sidebar-wide` is `.chat-panel-tab--wide`; `viewer` floats inside the phone full-bleed viewer. */
  variant?: ComposerVariant;
  /** Optional placeholder override (e.g. inside the phone file viewer). */
  placeholderOverride?: string;
  /** Hides the native text input overlay while its host bar fades out (e.g. phone immersive media mode). */
  inputHidden?: boolean;
};

export type ComposerVariant = "full" | "sidebar" | "sidebar-wide" | "viewer";

/** `.composer-shell`'s look: panel surface, primary-tinted border while focused, a glow ring on file drag. */
const composerShellLook = (t: ReturnType<typeof useTokens>) =>
  derive(t, "composer-shell", (k) => ({
    ...panelSurface(k),
    focusBorder: mixOklch(k.c.primary, 18, k.c.border),
    dragBorder: mixOklch(k.c.primary, 42, k.c.border),
    dragRing: [
      { x: 0, y: 0, blur: 0, spread: 2, color: mixOklch(k.c.primary, 38, "transparent") },
      { x: 0, y: 0, blur: 0, spread: 6, color: mixOklch(k.c.primary, 10, "transparent") },
    ],
    dictationRule: mixOklch(k.c.border, 50, "transparent"),
  }));

/**
 * desktop-ui's `updateComposerTextareaExpansion`: the field expands once its text would take more
 * than one line in the pill layout, measured by a hidden copy at the pill field's width.
 */
/**
 * How far before the pill field's right edge the composer already expands, in ems (master
 * 7c621aec7). The hidden copy's size comes back a few frames after the text changed, while the
 * field itself rewraps at once: measured at the full width, the phone's field showed the word that
 * crossed the edge wrapped onto a clipped second line for five frames before the composer grew.
 * Two ems is more than a keystroke adds, so typing expands while the field still has room for the
 * next character; text that is plainly more than a line (a newline, a paste) expands in the same
 * render, without waiting for the measurement.
 */
const PILL_EXPAND_EARLY_EM = 2;

function usePillExpansion(message: string) {
  // The field's width matters only while there is text to measure: an empty composer keeps it
  // aside, so a window resize doesn't render the composer on every step.
  const fieldW = useRef(0);
  const [pillFieldW, setPillFieldW] = useState(0);
  const [pillTextH, setPillTextH] = useState(0);
  const typing = message.length > 0;
  if (typing && pillFieldW !== fieldW.current) setPillFieldW(fieldW.current);
  // The hidden copy goes with the text, and its last height with it: kept from a long draft that
  // was sent or cleared, it expanded the composer on the next draft's first keystroke and shut it
  // again a frame later, when the copy measured the one letter.
  if (!typing && pillTextH !== 0) setPillTextH(0);
  const notePillFieldW = (w: number) => {
    fieldW.current = w;
    if (typing) setPillFieldW(w);
  };
  const text = pillText();
  const measureW = Math.max(1, pillFieldW - PILL_INPUT_PAD_X * 2 - text.size * PILL_EXPAND_EARLY_EM);
  const plainlyMultiline = message.includes("\n") || estimateTextWidth(message, text.size) > measureW * 1.25;
  const overflows = message.length > 0 && pillFieldW > 0 && (plainlyMultiline || pillTextH > text.lineHeight + 0.5);
  // packages/mobile's composer, once expanded, stays expanded until its draft is empty
  // (`useEffect(() => { if (expanded && draftEmpty) setExpanded(false) })`), so deleting back
  // to one line doesn't fold it back into the pill mid-edit.
  const [held, setHeld] = useState(false);
  const phone = onPhone();
  const empty = message.length === 0;
  useEffect(() => {
    if (!phone) return;
    if (overflows) setHeld(true);
    else if (empty) setHeld(false);
  }, [phone, overflows, empty]);
  const expanded = phone ? !empty && (overflows || held) : overflows;
  const measure =
    pillFieldW > 0 && message.length > 0 ? (
      <text absolute={{ left: 0, top: 0 }} w={measureW} size={text.size} lineHeight={text.lineHeight} tracking={text.tracking} hidden inert onSize={(r) => setPillTextH(r.h)}>
        {message.endsWith("\n") ? `${message} ` : message}
      </text>
    ) : null;
  return { expanded, measure, notePillFieldW };
}

/** How far ahead of the text the expanded field opens its next line (as `PILL_EXPAND_EARLY_EM` for the pill). */
const WRAP_AHEAD = "MM";
/** The expanded field's text inset (`px`) and the room above and below its lines (`pt`, `pb`). */
const FIELD_PAD_X = 16;
const FIELD_PAD_TOP = 10;
const FIELD_PAD_BOTTOM = 2;
const FIELD_MIN_H = 36;
/** The expanded field's text: the desktop's 14/1.5, or the phone's 16/24. */
const expandedText = () =>
  onPhone() ? { size: PHONE_TEXT.size, lineHeight: PHONE_TEXT.expandedLine, tracking: PHONE_TEXT.tracking } : { size: fontSize.md, lineHeight: LINE, tracking: APP_TRACKING };

/**
 * The expanded field's height, a line ahead of its text. The composer's bottom edge stays put, so
 * a new line can only open by the top edge rising, and a field that grew only once a word had
 * wrapped showed the word leaving the end of its line, then rising back in from under the bottom
 * of the field as the composer caught up: the line being typed dropped and climbed. A hidden copy
 * of the text with a couple of letters more says when the next word will wrap, and the field
 * opens that line while the word is still being typed: the composer's top glides up with the
 * text, and the wrap lands in a line that is already there, with nothing moving.
 */
function useWrapReserve(message: string, expanded: boolean) {
  const [fieldW, setFieldW] = useState(0);
  const [aheadH, setAheadH] = useState(0);
  const active = expanded && message.length > 0;
  if (!active && aheadH !== 0) setAheadH(0);
  const textW = fieldW - FIELD_PAD_X * 2;
  const text = expandedText();
  const maxLines = Math.floor((INPUT_MAX_H - FIELD_PAD_TOP - FIELD_PAD_BOTTOM) / text.lineHeight);
  const measure =
    active && textW > 0 ? (
      <text absolute={{ left: 0, top: 0 }} w={textW} size={text.size} lineHeight={text.lineHeight} tracking={text.tracking} hidden inert onSize={(r) => setAheadH(r.h)}>
        {`${message}${WRAP_AHEAD}`}
      </text>
    ) : null;
  // Lines, not a height: the field's own viewport has to hold the open line too, or the wrapped
  // word is drawn into a viewport still one line tall and wiped in as that viewport opens.
  const minLines = active && aheadH > 0 ? Math.max(1, Math.min(maxLines, Math.round(aheadH / text.lineHeight))) : 1;
  return { measure, minLines, noteFieldW: (w: number) => setFieldW((prev) => (Math.abs(prev - w) < 0.5 ? prev : w)) };
}

function ComposerImpl({
  message,
  setMessage,
  chatContext,
  setChatContext,
  selectedText,
  setSelectedText,
  isStreaming,
  canSubmit,
  focusRequestId,
  conversationId,
  onSend,
  onSendVoice,
  onStop,
  isDragOver = false,
  replyPeek,
  suggestionsActive: suggestionsRequested = true,
  variant = "full",
  placeholderOverride,
  inputHidden = false,
}: ComposerProps) {
  const viewer = variant === "viewer";
  const sidebar = variant === "sidebar" || variant === "sidebar-wide";
  // The phone's chat composer over a file or view (a window layer of its own, ChatColumn): glass
  // on its own there, as the chat's glass group has nothing under it to read.
  const overViewer = Boolean(useFileViewer().fileId) && variant === "full" && onPhone();
  const loneGlass = viewer || sidebar || overViewer;
  const suggestionsActive = suggestionsRequested && !sidebar && !viewer;
  const t = useT();
  const tokens = useTokens();
  const voiceVisible = useRealtimeVoiceOffered() && !sidebar;
  const inputId = `composer-input:${useId()}`;
  const modelMentionMenuRef = useRef<ComposerModelMentionMenuHandle | null>(null);
  const [modelMentionTrigger, setModelMentionTrigger] = useState<ComposerModelMentionTrigger | null>(null);
  const [narrow, setNarrow] = useState(false);
  const narrowWindow = useViewport((w) => w <= COMPOSER_NARROW_W);
  const caretRef = useRef<number | null>(null);
  const valueRef = useRef(message);
  valueRef.current = message;
  const { canStop, requestStop } = useOptimisticStop(isStreaming, onStop);
  const { screenshot: previewScreenshot, previewIndex: previewScreenshotIndex, setPreviewIndex: setPreviewScreenshotIndex } = useScreenshotPreview(chatContext);
  const pill = usePillExpansion(message);

  const onSendRef = useRef(onSend);
  onSendRef.current = onSend;
  const onSendVoiceRef = useRef(onSendVoice);
  onSendVoiceRef.current = onSendVoice;
  const focusInput = useCallback(() => void rune().focus(inputId), [inputId]);

  // packages/mobile's composer never takes the keyboard back after dictation.
  const dictation = useDictation({
    setMessage,
    onTranscriptCommitted: onPhone() ? undefined : focusInput,
    onCommit: () => onSendRef.current(),
    onSendVoice: (spoken) => onSendVoiceRef.current?.(spoken) ?? null,
  });

  // On the phone, dictating and sending leave the keyboard as it was, as Messages does: up stays
  // up, down stays down (a dictation sent with the keyboard down never opens it). The mic, send
  // and the dictation bar's controls are `keepsKeyboard`, so a tap on them doesn't end editing. Binaries from before that prop end editing on any tap outside the field, the mic's
  // included, so a press that comes with (or just after) the field losing focus takes the
  // keyboard straight back.
  const fieldFocus = useRef({ focused: false, blurredAt: 0 });
  const keepKeyboard = useCallback(
    (action: () => void) => () => {
      const f = fieldFocus.current;
      if (onPhone() && (f.focused || Date.now() - f.blurredAt < KEYBOARD_KEEP_MS)) focusInput();
      action();
    },
    [focusInput],
  );
  const toggleDictation = useMemo(() => keepKeyboard(dictation.toggle), [keepKeyboard, dictation.toggle]);
  const cancelDictation = useMemo(() => keepKeyboard(dictation.cancel), [keepKeyboard, dictation.cancel]);

  const sendDictation = useMemo(() => keepKeyboard(dictation.commitAndSend), [keepKeyboard, dictation.commitAndSend]);

  const submitComposer = () => {
    if (!canSubmit && !dictation.isRecording && !dictation.isTranscribing) return;
    if (onPhone()) notePhoneMoment("send", 1.5);
    if (dictation.isRecording || dictation.isTranscribing) {
      dictation.commitAndSend();
      return;
    }
    onSend();
  };

  const composerState = deriveComposerState({ message, chatContext, selectedText, conversationId, requireConversationId: !sidebar });
  // The phone says what packages/mobile's chat does ("Message Stella") where the desktop says "Do anything".
  const placeholder =
    placeholderOverride ??
    t(onPhone() && composerState.placeholderKey === "app.chat.composer.placeholder.default" ? "mobile.chat.composerPlaceholder" : composerState.placeholderKey);
  const dictationInFlight = dictation.isRecording || dictation.isTranscribing;
  // Send pressed mid-dictation: the message goes the moment the transcript lands (filled in and
  // cleared in one commit), so until then the composer already shows itself as sent, the empty
  // pill. Drawing the transcribing state instead held it in a two-row shape for those frames and
  // then snapped it to the pill as the send landed: an expand-then-collapse flicker.
  //
  // The transcript lands in the draft a render or more before the send clears it (the send runs
  // once dictation is idle), and drawn there it showed the text and opened the composer for those
  // frames. So a dictation send keeps the composer empty from the press until its draft is cleared
  // (or, if the send never clears it, for at most DICTATION_SEND_HOLD_MS after dictation ends).
  const [sendingDictation, setSendingDictation] = useState(false);
  if (dictation.isSendPending && !sendingDictation) setSendingDictation(true);
  if (sendingDictation && !dictation.isSendPending && message.length === 0) setSendingDictation(false);
  useEffect(() => {
    if (!sendingDictation || dictation.isSendPending) return;
    const timer = setTimeout(() => setSendingDictation(false), DICTATION_SEND_HOLD_MS);
    return () => clearTimeout(timer);
  }, [sendingDictation, dictation.isSendPending]);
  const sentFromDictation = sendingDictation || dictation.isSendPending;
  const dictationShown = dictationInFlight && !sentFromDictation;
  const transcribingShown = dictation.isTranscribing && !sentFromDictation;
  const canSubmitWithDictation = canSubmit || dictationShown;
  useDictationPaste({ active: dictationInFlight, setMessage, setChatContext });
  const hasText = message.trim().length > 0;
  const dictationBelow = dictation.isRecordingVisible && !sentFromDictation;
  const dictationOwnsControls = dictationBelow && dictation.showControls;
  const modelPinned = useComposerModelPinned() && !sidebar;
  // Another computer's chat shows the model that computer runs, once it has said which.
  const computerChat = useComputerModelKnown(conversationId) && !sidebar;
  // Transcribing keeps the dictation's expanded shape until the text lands, so a long transcript
  // doesn't collapse the composer to the pill and grow it straight back a moment later. Sent from
  // dictation, it is the empty pill from the press on, whatever the transcript's length: the text
  // goes straight to the sent bubble and never opens the composer.
  const isExpanded = sentFromDictation ? modelPinned : pill.expanded || dictationBelow || transcribingShown || modelPinned;
  const wrap = useWrapReserve(message, isExpanded);

  const focusedRequest = useRef(0);
  useEffect(() => {
    if (!focusRequestId || focusRequestId === focusedRequest.current || dictation.isRecording) return;
    focusedRequest.current = focusRequestId;
    focusInput();
  }, [dictation.isRecording, focusInput, focusRequestId]);

  useEffect(() => {
    if (!suggestionsActive || !message) setModelMentionTrigger(null);
  }, [message, suggestionsActive]);

  const refreshModelMentionTrigger = useCallback(
    (value: string, caret: number | null) => {
      if (!suggestionsActive) {
        setModelMentionTrigger(null);
        return;
      }
      setModelMentionTrigger(findComposerModelMentionTrigger(value, caret));
    },
    [suggestionsActive],
  );

  const askToSignInForStella = useStellaModelsSignIn();
  const selectModelMention = useCallback(
    (option: ComposerModelMentionOption) => {
      if (!modelMentionTrigger) return;
      const next = applyComposerModelMention(message, modelMentionTrigger, option.value);
      setMessage(next.value);
      setModelMentionTrigger(null);
      if (option.value === "stella" && askToSignInForStella(() => undefined)) return;
      void rune().focus(inputId);
      void rune().input.select(inputId, next.caret, next.caret);
    },
    [askToSignInForStella, inputId, message, modelMentionTrigger, setMessage],
  );

  const hasAttachedChips = hasAttachedComposerChips(chatContext, selectedText);
  const showRealtimeVoice = voiceVisible && Boolean(conversationId) && !hasText && !hasAttachedChips && !dictationShown;
  const realtimeVoice = useRealtimeVoiceToggle(conversationId);

  const onKey = (event: InputKeyEvent) => {
    if (modelMentionTrigger && modelMentionMenuRef.current?.handleKeyDown({ key: event.key, preventDefault: () => {} } as never) === true) return;
    if (event.key === "Escape" && canStop && !modelMentionTrigger && !dictationInFlight) requestStop();
  };

  const onPaste = (paste: { files: string[]; image: string | null; text: string }) => {
    const paths = [...paste.files, ...(paste.image ? [paste.image] : [])];
    if (paths.length > 0) {
      void attachPathsToContext(paths, setChatContext, { inline: paste.image ? [paste.image] : [], conversationId });
      return;
    }
    if (paste.text && shouldAttachPastedText(paste.text)) attachPastedText(paste.text, setChatContext);
  };

  const look = composerShellLook(tokens);
  const mentionMarks = useMentionMarks(message, tokens);
  const capped = !(viewer || variant === "sidebar" || (variant === "full" && narrow));
  const shellMaxW = capped ? COMPOSER_MAX_W : undefined;
  const phone = onPhone();
  const column = viewer
    ? { gap: 6, pt: 0, pb: 0, px: 8 }
    : sidebar
      ? { gap: 6, pt: 4, pb: 8, px: capped ? COMPOSER_CAPPED_PAD_X : narrowWindow ? 6 : 12 }
      : { gap: COMPOSER_GAP, pt: COMPOSER_PAD_TOP, pb: phone ? 10 : 4, px: capped ? COMPOSER_CAPPED_PAD_X : 8 };
  // packages/mobile's pill is 56 pt tall (formPill: minHeight 56, 11 pt above and below its 32 pt controls).
  const pillH = phone ? PHONE_PILL_H : MIN_COMPOSER_SHELL_HEIGHT;
  const inbox = variant === "full";
  const radius = isExpanded || hasAttachedChips ? EXPANDED_RADIUS : pillH / 2;
  // The desktop's + is a raised glass droplet inside the pill; the phone's keeps the pill's own glass.
  const insetGlassAdd = !sidebar && !viewer && !phone;
  const addMenu = <ComposerAddMenu title={t("app.chat.composer.add")} setChatContext={setChatContext} conversationId={conversationId} insetGlass={insetGlassAdd} />;
  const hiddenFileInput = <ComposerAddMenu setChatContext={setChatContext} conversationId={conversationId} buttonHidden />;
  const field = (
    <box key="field" grow={1} minW={0} w={isExpanded ? "full" : undefined} selfAlign={isExpanded ? "stretch" : "center"} onSize={(r) => (isExpanded ? wrap.noteFieldW(r.w) : pill.notePillFieldW(r.w))}>
      {pill.measure}
      {wrap.measure}
      {inputHidden ? null : (
        <ComposerTextarea
          id={inputId}
          value={sentFromDictation ? "" : message}
          placeholder={placeholder}
          disabled={!conversationId && !platformCapabilities.website}
          text={phone ? (isExpanded ? { size: PHONE_TEXT.size, lineHeight: PHONE_TEXT.expandedLine, tracking: PHONE_TEXT.tracking } : pillText()) : undefined}
          minH={isExpanded ? FIELD_MIN_H : sidebar ? 26 : 28}
          minLines={isExpanded ? wrap.minLines : undefined}
          pt={isExpanded ? FIELD_PAD_TOP : sidebar ? 2 : phone ? 3 : 3.5}
          pb={isExpanded ? FIELD_PAD_BOTTOM : sidebar ? 2 : phone ? 3 : 3.5}
          px={isExpanded ? FIELD_PAD_X : PILL_INPUT_PAD_X}
          maxH={INPUT_MAX_H}
          marks={mentionMarks}
          pasteAsEvent={PASTE_AS_ATTACHMENT}
          keys={modelMentionTrigger ? MENU_KEYS : canStop && !dictationInFlight ? STOP_KEYS : NO_KEYS}
          onKey={onKey}
          onInput={(value) => {
            valueRef.current = value;
            setMessage(value);
            refreshModelMentionTrigger(value, caretRef.current ?? value.length);
          }}
          onSelection={(sel) => {
            caretRef.current = sel.start;
            refreshModelMentionTrigger(valueRef.current, sel.start);
          }}
          onSubmit={() => {
            if (modelMentionTrigger) return;
            submitComposer();
          }}
          onPaste={onPaste}
          onFocus={(isFocused) => {
            fieldFocus.current = { focused: isFocused, blurredAt: isFocused ? 0 : Date.now() };
            if (isFocused) dictation.prewarm();
            else setModelMentionTrigger(null);
          }}
        />
      )}
    </box>
  );
  // The controls move between the pill row and the expanded bottom row (a remount): `matched`
  // carries each from where it was drawn on the shell's spring, so it never jumps a frame ahead.
  // While dictation owns the controls this row is empty: matched from there, the buttons would
  // grow out of a zero-width frame, so they fade in where they land instead.
  const rightControls = (
    // On the phone the mic and send sit a 44 pt pitch apart, so each one's 44 pt press box
    // (PHONE_HIT_PAD) ends where the other's starts and neither reaches the other's circle.
    <row key="right" shrink={false} align="center" gap={phone ? 2 * PHONE_HIT_PAD : 8} matched={dictationOwnsControls ? undefined : `${inputId}-right`} matchedInPlace motion={SHELL_SPRING}>
      {modelPinned || computerChat ? <MiniModelPicker /> : null}
      {dictationOwnsControls ? null : (
        <>
          <row align="center" gap={2}>
            {transcribingShown ? <DictationCancelButton onClick={cancelDictation} /> : null}
            {nativeMicrophoneSupported() ? (
              <MemoComposerMicButton
                isTranscribing={transcribingShown}
                disabled={transcribingShown}
                onPress={toggleDictation}
                keepsKeyboard={phone}
                onHover={(inside) => inside && dictation.prewarm()}
                onFocus={(isFocused) => isFocused && dictation.prewarm()}
                title={dictation.error ? t("app.chat.composer.dictationError", { error: dictation.error }) : undefined}
              />
            ) : null}
            {showRealtimeVoice ? <ComposerRealtimeVoiceButton active={realtimeVoice.active} onPress={realtimeVoice.toggle} /> : null}
          </row>
          {/* packages/mobile's pill composer shows its send button only once there is something to send. */}
          {showRealtimeVoice || (onPhone() && !isExpanded && !canSubmitWithDictation) ? null : <MemoComposerSubmitButton disabled={!canSubmitWithDictation} animated onPress={phone ? keepKeyboard(submitComposer) : submitComposer} keepsKeyboard={phone} />}
        </>
      )}
    </row>
  );

  return (
    <col w="full" shrink={false} align="center" justify="end" {...column} textScale={PHONE_TEXT_SCALE} onSize={(r) => setNarrow(r.w > 0 && r.w < COMPOSER_NARROW_W)}>
      <ComposerLeadRow replyPeek={replyPeek} maxW={shellMaxW} />
      {/* The chat's composer has its Inbox outside the pill's left edge (desktop master's layout),
          bottom-aligned with the pill as it grows; the + stays inside the pill. */}
      <row w="full" maxW={shellMaxW} align="end" gap={phone ? 8 : 10}>
      {inbox ? (
        <box key="outer-inbox" shrink={false} pb={(pillH - (phone ? PHONE_COMPOSER_INBOX_SIZE : COMPOSER_INBOX_SIZE)) / 2}>
          {/* On the phone the Inbox answers over the room around it: out to the screen's edge, across
              the gap to the pill, a little above it and down to the composer's bottom edge. */}
          <ComposerInboxButton
            hitPad={phone ? { left: column.px, top: INBOX_HIT_TOP, right: 8, bottom: (pillH - PHONE_COMPOSER_INBOX_SIZE) / 2 + column.pb } : undefined}
          />
        </box>
      ) : null}
      <col
        id={viewer ? "viewer-composer-glass" : sidebar ? undefined : COMPOSER_GLASS_ID}
        grow={1}
        minW={0}
        minH={pillH}
        pad={1}
        radius={radius}
        fx={loneGlass ? chromeGlass(tokens).composer.fx : composerGroupGlass(tokens)}
        fill={chromeGlass(tokens).composer.fill ?? (viewer || overViewer ? "transparent" : undefined)}
        border={isDragOver ? look.dragBorder : chromeGlass(tokens).composer.border}
        shadows={isDragOver ? look.dragRing : undefined}
        // The shell grows and shrinks on the chat's glide (glide.ts), the end-clearance row above
        // it on the same spring, so the messages move with its top edge. On the phone the field
        // is a native text view placed at its drawn box every frame (NativeFields), so it rides
        // the spring with the glass: its text stays put against the bottom while the top edge
        // rises over it.
        motion={SHELL_SPRING}
        layout={SHELL_SPRING.dur}
        onSize={phone && variant === "full" ? (r) => notePhoneComposerPill(r.h + column.pb) : undefined}
        // On the phone a tap anywhere on the pill (its padding above and below the text, the room
        // between its controls) puts the caret in the field, as Messages' does; while dictation
        // holds the pill it only keeps the tap from reaching the chat under the glass.
        onPress={phone ? (inputHidden || dictationBelow ? NO_PRESS : focusInput) : undefined}
      >
        {hasAttachedChips ? (
          <row w="full" wrap pt={8} px={14}>
            <ComposerContextRow chatContext={chatContext} selectedText={selectedText} setChatContext={setChatContext} setSelectedText={setSelectedText} onPreviewScreenshot={setPreviewScreenshotIndex} />
          </row>
        ) : null}
        <BrowserAttachmentTray />
        {/* The controls move between the pill row and the expanded toolbar (a remount): `matched`
            carries each from where it was drawn on the shell's spring, so it never jumps a frame
            ahead of the glass or fades out under a shell that has already changed. */}
        <col w="full" gap={isExpanded ? 8 : 0} role="form" label="chat-composer">
          <row
            w="full"
            align="center"
            gap={8}
            minH={isExpanded ? undefined : pillH - 2}
            py={isExpanded ? 0 : phone ? 11 : insetGlassAdd ? 5 : 6}
            pl={isExpanded ? 0 : insetGlassAdd ? 5 : sidebar ? 6 : 8}
            pr={isExpanded ? 0 : sidebar ? 6 : 8}
          >
            {isExpanded ? hiddenFileInput : (
              <box key="add" matched={`${inputId}-add`} matchedInPlace motion={SHELL_SPRING}>
                {addMenu}
              </box>
            )}
            {field}
            {isExpanded ? null : hiddenFileInput}
            {isExpanded ? null : rightControls}
          </row>
          {/* packages/mobile's dictation takes the toolbar's place: no plus, its own controls in one row. */}
          {/* `enter="none"`: this row mounts as the composer expands, and Rune's default fade-in
              would carry the matched + and send buttons in it from nothing. */}
          {isExpanded && !(phone && dictationBelow) ? (
            <row w="full" align="center" justify="between" pt={2} px={8} pb={6} enter="none" exit="none">
              <row align="center" gap={4} matched={`${inputId}-add`} matchedInPlace motion={SHELL_SPRING}>
                {addMenu}
              </row>
              {rightControls}
            </row>
          ) : null}
          {isExpanded && dictationBelow ? (
            // `exit="none"`: fading out, the bar kept its room while the shell shrank, so it drew
            // below the glass and the shell snapped shut when it went.
            <row w="full" align="center" gap={8} pt={6 + 1} px={12} pb={8} borderSides={[1, 0, 0, 0]} border={look.dictationRule} exit="none">
              <DictationRecordingBar
                readLevel={dictation.readLevel}
                elapsedMs={dictation.elapsedMs}
                onCancel={cancelDictation}
                onConfirm={toggleDictation}
                onSend={sendDictation}
                showControls={dictation.showControls}
              />
            </row>
          ) : null}
        </col>
      </col>
      </row>
      {previewScreenshot && previewScreenshotIndex !== null ? <ScreenshotPreviewOverlay screenshot={previewScreenshot} index={previewScreenshotIndex} onClose={() => setPreviewScreenshotIndex(null)} /> : null}
      {modelMentionTrigger && suggestionsActive ? (
        <ComposerModelMentionMenu ref={modelMentionMenuRef} trigger={modelMentionTrigger} anchorTo={`${inputId}-box`} onSelect={selectModelMention} onDismiss={() => setModelMentionTrigger(null)} />
      ) : null}
    </col>
  );
}

/**
 * The phone's composer (Mobile Rune): packages/mobile's 16 pt pill with 44 pt touch targets, the
 * Inbox button, a keyboard that stays up through sends and dictation, the native text field locked
 * to its capsule every frame, Live Voice, and the `viewer` variant floating in the full-bleed
 * viewer. `Composer` (./Composer) hands the phone here; the desktop keeps master's composer.
 */
export const PhoneComposer = memo(ComposerImpl);
