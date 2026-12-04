import { lookMaterial, Surface, useLook } from "../looks/seams";
import { chromeGlass, COMPOSER_GLASS_ID, composerGroupGlass } from "../shell/glass";
import { memo, useCallback, useEffect, useId, useRef, useState, type Dispatch, type SetStateAction } from "react";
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
import { DictationCancelButton, DictationRecordingBar } from "./DictationRecordingBar";
import { applyComposerModelMention, findComposerModelMentionTrigger, type ComposerModelMentionMenuHandle, type ComposerModelMentionOption, type ComposerModelMentionTrigger } from "@/app/chat/ComposerModelMentionMenu";
import { ComposerModelMentionMenu } from "./ComposerModelMentionMenu";
import { MiniModelPicker } from "./MiniModelPicker";
import { useUiState } from "@/context/ui-state";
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
import { COMPOSER_INBOX_SIZE, ComposerInboxButton } from "./ComposerActivityRow";
import { ComposerMicButton, ComposerRealtimeVoiceButton, ComposerSubmitButton, ComposerTextarea } from "./ComposerPrimitives";
import { ScreenshotPreviewOverlay, useScreenshotPreview } from "./ScreenshotPreview";
import { BrowserAttachmentTray } from "./BrowserAttachmentTray";
import { panelSurface } from "./surfaces";
import { attachPathsToContext } from "./attach-paths";
import { rune } from "./engine";
import { useComputerModelKnown } from "../settings/model-preferences";
import { CHAT_GLIDE } from "./glide";
import { estimateTextWidth } from "@stella/views/format";

const MemoComposerMicButton = memo(ComposerMicButton);
const MemoComposerSubmitButton = memo(ComposerSubmitButton);

export const COMPOSER_MAX_W = 800;
export const MIN_COMPOSER_SHELL_HEIGHT = 46;
const EXPANDED_RADIUS = 20;
/** The shell resizes on the timeline's growth spring, so the chat above glides in lockstep with it. */
const SHELL_SPRING = CHAT_GLIDE;
const LINE = fontSize.md * 1.5;
const PILL_INPUT_PAD_X = 4;
export const COMPOSER_NARROW_W = 600;
export const COMPOSER_PAD_TOP = 4;
export const COMPOSER_GAP = 8;
const COMPOSER_PAD_X = 24;

/** The extra inset `.composer-shell`'s `max-width: min(50rem, 100% - 48px)` puts inside the padded `.composer` column. */
const COMPOSER_SHELL_INSET = 24;
/**
 * The column's side padding where the shell is capped: the cap's `100% - 48px` is laid out as padding, not
 * worked out from a measured width, so the shell follows the window in the frame it resizes instead of a
 * bridge round trip later.
 */
export const COMPOSER_CAPPED_PAD_X = COMPOSER_PAD_X + COMPOSER_SHELL_INSET;
/** `.composer-shell` / `.composer-context-peek-anchor` max-width: `min(50rem, 100% - 48px)` of the padded `.composer` column. */
export const composerShellMaxW = (composerW: number, max = COMPOSER_MAX_W, padX = COMPOSER_CAPPED_PAD_X) => (composerW > 0 ? Math.min(max, composerW - padX * 2) : max);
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
};

/** `.composer-shell`'s look: panel surface, primary-tinted border while focused, a glow ring on file drag. */
export const composerShellLook = (t: ReturnType<typeof useTokens>) =>
  derive(t, "composer-shell", (k) =>
    lookMaterial(k, "composerShell", {
      ...panelSurface(k),
      focusBorder: mixOklch(k.c.primary, 18, k.c.border),
      dragBorder: mixOklch(k.c.primary, 42, k.c.border),
      dragRing: [
        { x: 0, y: 0, blur: 0, spread: 2, color: mixOklch(k.c.primary, 38, "transparent") },
        { x: 0, y: 0, blur: 0, spread: 6, color: mixOklch(k.c.primary, 10, "transparent") },
      ],
      dictationRule: mixOklch(k.c.border, 50, "transparent"),
    }),
  );

/**
 * How far before the pill field's right edge the composer already expands. The hidden copy's size
 * comes back a few frames after the text changed, while the field itself rewraps at once: measured
 * at the full width, the field showed the word that crossed the edge wrapped onto a hidden second
 * line (gone) for those frames before the composer grew. Two ems is more than a keystroke adds, so
 * typing expands while the field still has room for the next character.
 */
const PILL_EXPAND_EARLY = fontSize.md * 2;

/**
 * desktop-ui's `updateComposerTextareaExpansion`: the field expands once its text would take more
 * than one line in the pill layout, measured by a hidden copy a little narrower than the pill
 * field. Text that is plainly more than a line (a newline, a paste, a dictated transcript) expands
 * in the same render, without waiting for the measurement.
 */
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
  const measureW = Math.max(1, pillFieldW - PILL_INPUT_PAD_X * 2 - PILL_EXPAND_EARLY);
  const plainlyMultiline = message.includes("\n") || estimateTextWidth(message, fontSize.md) > measureW * 1.25;
  const expanded = message.length > 0 && pillFieldW > 0 && (plainlyMultiline || pillTextH > LINE + 0.5);
  const measure =
    pillFieldW > 0 && message.length > 0 ? (
      <text absolute={{ left: 0, top: 0 }} w={measureW} size={fontSize.md} lineHeight={LINE} tracking={APP_TRACKING} hidden inert onSize={(r) => setPillTextH(r.h)}>
        {message.endsWith("\n") ? `${message} ` : message}
      </text>
    ) : null;
  return { expanded, measure, notePillFieldW };
}

/** How far ahead of the text the expanded field opens its next line (as `PILL_EXPAND_EARLY` for the pill). */
const WRAP_AHEAD = "MM";
/** The expanded field's text inset (`px`) and the room above and below its lines (`pt`, `pb`). */
const FIELD_PAD_X = 16;
const FIELD_PAD_TOP = 10;
const FIELD_PAD_BOTTOM = 2;
const FIELD_MIN_H = 36;
const MAX_LINES = Math.floor((INPUT_MAX_H - FIELD_PAD_TOP - FIELD_PAD_BOTTOM) / LINE);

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
  const measure =
    active && textW > 0 ? (
      <text absolute={{ left: 0, top: 0 }} w={textW} size={fontSize.md} lineHeight={LINE} tracking={APP_TRACKING} hidden inert onSize={(r) => setAheadH(r.h)}>
        {`${message}${WRAP_AHEAD}`}
      </text>
    ) : null;
  // Lines, not a height: the field's own viewport has to hold the open line too, or the wrapped
  // word is drawn into a viewport still one line tall and wiped in as that viewport opens.
  const minLines = active && aheadH > 0 ? Math.max(1, Math.min(MAX_LINES, Math.round(aheadH / LINE))) : 1;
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
  suggestionsActive = true,
}: ComposerProps) {
  const t = useT();
  const tokens = useTokens();
  const { state: uiState } = useUiState();
  const voiceVisible = useRealtimeVoiceOffered();
  const inputId = `composer-input:${useId()}`;
  const modelMentionMenuRef = useRef<ComposerModelMentionMenuHandle | null>(null);
  const [modelMentionTrigger, setModelMentionTrigger] = useState<ComposerModelMentionTrigger | null>(null);
  const [narrow, setNarrow] = useState(false);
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

  const dictation = useDictation({
    setMessage,
    onTranscriptCommitted: focusInput,
    onCommit: () => onSendRef.current(),
    onSendVoice: (spoken) => onSendVoiceRef.current?.(spoken) ?? null,
  });

  const submitComposer = () => {
    if (!canSubmit && !dictation.isRecording && !dictation.isTranscribing) return;
    if (dictation.isRecording || dictation.isTranscribing) {
      dictation.commitAndSend();
      return;
    }
    onSend();
  };

  const composerState = deriveComposerState({ message, chatContext, selectedText, conversationId, requireConversationId: true });
  const placeholder = t(composerState.placeholderKey);
  const dictationInFlight = dictation.isRecording || dictation.isTranscribing;
  // Send pressed mid-dictation: the message goes the moment the transcript lands (filled in and
  // cleared in one commit), so until then the composer already shows itself as sent, the empty
  // pill. Drawing the transcribing state instead held it in a two-row shape for those frames and
  // then snapped it to the pill as the send landed: an expand-then-collapse flicker.
  const sentFromDictation = dictation.isSendPending;
  const dictationShown = dictationInFlight && !sentFromDictation;
  const transcribingShown = dictation.isTranscribing && !sentFromDictation;
  const canSubmitWithDictation = canSubmit || dictationShown;
  useDictationPaste({ active: dictationInFlight, setMessage, setChatContext });
  const hasText = message.trim().length > 0;
  const dictationBelow = dictation.isRecordingVisible && !sentFromDictation;
  const dictationOwnsControls = dictationBelow && dictation.showControls;
  const modelPinned = useComposerModelPinned();
  // Another computer's chat shows the model that computer runs, once it has said which.
  const computerChat = useComputerModelKnown(conversationId);
  // Transcribing keeps the dictation's expanded shape until the text lands, so a long transcript
  // doesn't collapse the composer to the pill and grow it straight back a moment later.
  const boxed = useLook()?.layout?.chat?.composer === "box";
  const isExpanded = pill.expanded || dictationBelow || transcribingShown || modelPinned || boxed;
  const wrap = useWrapReserve(message, isExpanded);

  useEffect(() => {
    if (!focusRequestId || dictation.isRecording) return;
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
  const toggleRealtimeVoice = useCallback(() => {
    window.desktop?.voice?.toggleRtc?.();
  }, []);

  const onKey = (event: InputKeyEvent) => {
    if (modelMentionTrigger && modelMentionMenuRef.current?.handleKeyDown({ key: event.key, preventDefault: () => {} } as never) === true) return;
    if (event.key === "Escape" && canStop && !modelMentionTrigger && !dictationInFlight) requestStop();
  };

  const onPaste = (paste: { files: string[]; image: string | null; text: string }) => {
    const paths = [...paste.files, ...(paste.image ? [paste.image] : [])];
    if (paths.length > 0) {
      void attachPathsToContext(paths, setChatContext, { inline: paste.image ? [paste.image] : [] });
      return;
    }
    if (paste.text && shouldAttachPastedText(paste.text)) attachPastedText(paste.text, setChatContext);
  };

  const look = composerShellLook(tokens);
  const wornLook = useLook();
  const mentionMarks = useMentionMarks(message, tokens);
  const capped = !narrow;
  const shellMaxW = capped ? (wornLook?.layout?.chat?.composerMaxW ?? COMPOSER_MAX_W) : undefined;
  const column = { gap: COMPOSER_GAP, pt: COMPOSER_PAD_TOP, pb: 4, px: capped ? (wornLook?.layout?.chat?.composerPadX ?? COMPOSER_CAPPED_PAD_X) : 8 };
  const radius = isExpanded || hasAttachedChips ? EXPANDED_RADIUS : MIN_COMPOSER_SHELL_HEIGHT / 2;
  const addMenu = <ComposerAddMenu title={t("app.chat.composer.add")} setChatContext={setChatContext} />;
  const hiddenFileInput = <ComposerAddMenu setChatContext={setChatContext} buttonHidden />;
  const field = (
    <box key="field" grow={1} minW={0} w={isExpanded ? "full" : undefined} selfAlign={isExpanded ? "stretch" : "center"} onSize={(r) => (isExpanded ? wrap.noteFieldW(r.w) : pill.notePillFieldW(r.w))}>
      {pill.measure}
      {wrap.measure}
      <ComposerTextarea
        id={inputId}
        value={message}
        placeholder={placeholder}
        disabled={!conversationId && !platformCapabilities.website}
        minH={isExpanded ? FIELD_MIN_H : 28}
        minLines={isExpanded ? wrap.minLines : undefined}
        pt={isExpanded ? FIELD_PAD_TOP : 3.5}
        pb={isExpanded ? FIELD_PAD_BOTTOM : 3.5}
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
          if (isFocused) dictation.prewarm();
          else setModelMentionTrigger(null);
        }}
      />
    </box>
  );
  // The controls move between the pill row and the expanded bottom row (a remount): `matched`
  // carries each from where it was drawn on the shell's spring, so it never jumps a frame ahead.
  // While dictation owns the controls this row is empty: matched from there, the buttons would
  // grow out of a zero-width frame, so they fade in where they land instead.
  const rightControls = (
    <row key="right" shrink={false} align="center" gap={8} matched={dictationOwnsControls ? undefined : `${inputId}-right`} matchedInPlace motion={SHELL_SPRING}>
      {modelPinned || computerChat ? <MiniModelPicker /> : null}
      {dictationOwnsControls ? null : (
        <>
          <row align="center" gap={2}>
            {transcribingShown ? <DictationCancelButton onClick={dictation.cancel} /> : null}
            {platformCapabilities.dictation ? (
              <MemoComposerMicButton
                isTranscribing={transcribingShown}
                disabled={transcribingShown}
                onPress={dictation.toggle}
                onHover={(inside) => inside && dictation.prewarm({ microphone: true })}
                onFocus={(isFocused) => isFocused && dictation.prewarm({ microphone: true })}
                title={dictation.error ? t("app.chat.composer.dictationError", { error: dictation.error }) : undefined}
              />
            ) : null}
            {showRealtimeVoice ? <ComposerRealtimeVoiceButton active={Boolean(uiState.isVoiceRtcActive)} onPress={toggleRealtimeVoice} /> : null}
          </row>
          {showRealtimeVoice ? null : <MemoComposerSubmitButton disabled={!canSubmitWithDictation} animated onPress={submitComposer} />}
        </>
      )}
    </row>
  );

  return (
    <col w="full" shrink={false} align="center" justify="end" {...column} onSize={(r) => setNarrow(r.w > 0 && r.w < COMPOSER_NARROW_W)}>
      <ComposerLeadRow replyPeek={replyPeek} maxW={shellMaxW} />
      <row w="full" maxW={shellMaxW} align="end" gap={10}>
        <box key="outer-inbox" shrink={false} pb={(MIN_COMPOSER_SHELL_HEIGHT - COMPOSER_INBOX_SIZE) / 2}>
          <ComposerInboxButton />
        </box>
        <Surface slot="composer" as="col"
          id={COMPOSER_GLASS_ID}
          grow={1}
          minW={0}
          minH={MIN_COMPOSER_SHELL_HEIGHT}
          pad={1}
          radius={radius}
          fx={composerGroupGlass(tokens)}
          fill={chromeGlass(tokens).composer.fill}
          border={isDragOver ? look.dragBorder : chromeGlass(tokens).composer.border}
          shadows={isDragOver ? look.dragRing : undefined}
          motion={SHELL_SPRING}
          layout={SHELL_SPRING.dur}
        >
          {hasAttachedChips ? (
            <row w="full" wrap pt={8} px={14}>
              <ComposerContextRow chatContext={chatContext} selectedText={selectedText} setChatContext={setChatContext} setSelectedText={setSelectedText} onPreviewScreenshot={setPreviewScreenshotIndex} />
            </row>
          ) : null}
          <BrowserAttachmentTray />
          <col w="full" gap={isExpanded ? 8 : 0} role="form" label="chat-composer">
            <row
              w="full"
              align="center"
              gap={8}
              minH={isExpanded ? undefined : 44}
              py={isExpanded ? 0 : 5}
              px={isExpanded ? 0 : 8}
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
            {/* `enter="none"`: this row mounts as the composer expands, and Rune's default fade-in
                would carry the matched + and send buttons in it from nothing. */}
            {isExpanded ? (
              <row w="full" align="center" justify="between" pt={2} px={8} pb={6} enter="none" exit="none">
                <row align="center" gap={4} matched={`${inputId}-add`} matchedInPlace motion={SHELL_SPRING}>
                  {addMenu}
                </row>
                {rightControls}
              </row>
            ) : null}
            {/* `exit="none"`: fading out, the bar kept its room while the shell shrank, so it
                drew below the glass and the shell snapped shut when it went. */}
            {isExpanded && dictationBelow ? (
              <row w="full" align="center" gap={8} pt={6 + 1} px={12} pb={8} borderSides={[1, 0, 0, 0]} border={look.dictationRule} exit="none">
                <DictationRecordingBar
                  readLevel={dictation.readLevel}
                  elapsedMs={dictation.elapsedMs}
                  onCancel={dictation.cancel}
                  onConfirm={dictation.toggle}
                  onSend={dictation.commitAndSend}
                  showControls={dictation.showControls}
                />
              </row>
            ) : null}
          </col>
        </Surface>
      </row>
      {previewScreenshot && previewScreenshotIndex !== null ? <ScreenshotPreviewOverlay screenshot={previewScreenshot} index={previewScreenshotIndex} onClose={() => setPreviewScreenshotIndex(null)} /> : null}
      {modelMentionTrigger && suggestionsActive ? (
        <ComposerModelMentionMenu ref={modelMentionMenuRef} trigger={modelMentionTrigger} anchorTo={`${inputId}-box`} onSelect={selectModelMention} onDismiss={() => setModelMentionTrigger(null)} />
      ) : null}
    </col>
  );
}

export const Composer = memo(ComposerImpl);
