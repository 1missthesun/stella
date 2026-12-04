import { useEffect, useState, useSyncExternalStore } from "react";
import { stellaUsageLimitOf, stripStellaUsageLimitMark } from "@stella/contracts/stella-usage-limit";
import { useT } from "@/shared/i18n";
import { browserAttachmentUploads, useBrowserAttachmentUploads } from "@/features/cloud/browser-chat-attachments";
import { removeNotSent, retryNotSent } from "@/features/chat/not-sent-recovery";
import { APP_TRACKING } from "../kit/compat";
import { radius, useTokens } from "../theme";

export const isBrowserUploadId = (id: string | undefined): id is string => Boolean(id?.startsWith("upload-"));

const MARK_TEXT = { size: 12, lineHeight: 17.4, tracking: APP_TRACKING };

export function UploadFailedMark({ uploadId, at = { left: 4, bottom: 4 } }: { uploadId: string; at?: { left: number; bottom: number } }) {
  const t = useTokens();
  const uploads = useBrowserAttachmentUploads();
  const upload = uploads.find((entry) => entry.id === uploadId);
  if (upload?.status !== "error") return null;
  return (
    <box
      absolute={at}
      raise={1}
      w={16}
      h={16}
      center
      radius={radius.full}
      border="#ffffff"
      borderWidth={1.5}
      fill={t.c.destructive}
      shadow={[1, 3, "#00000040"]}
      role="button"
      focusable
      cursor="pointer"
      title={`${upload.error ?? "Upload failed."} Click to retry.`}
      label={`Retry uploading ${upload.name}`}
      onPress={() => browserAttachmentUploads.retry(uploadId)}
    >
      <text size={10} weight={600} lineHeight={10} color="#ffffff">
        !
      </text>
    </box>
  );
}

function LinkButton({ label, onPress }: { label: string; onPress: () => void }) {
  const t = useTokens();
  return (
    <box role="button" focusable cursor="pointer" hoverGroup onPress={onPress}>
      <text {...MARK_TEXT} color={t.c.textMuted} hoverColor={t.c.foreground} underline>
        {label}
      </text>
    </box>
  );
}

/** A send usually is taken within a second: only one still waiting after this says so. */
const PENDING_MARK_DELAY_MS = 2_500;

const subscribeOnline = (listener: () => void) => {
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  return () => {
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
  };
};
const isOnline = () => typeof navigator === "undefined" || navigator.onLine !== false;

/** Under a message sent here that Stella hasn't taken yet: it is still being sent, or waits for the network. */
export function SendPendingMark() {
  const t = useTokens();
  const tr = useT();
  const online = useSyncExternalStore(subscribeOnline, isOnline, isOnline);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), PENDING_MARK_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!shown) return null;
  return (
    <row justify="end" align="center" gap={6} mt={4} role="status">
      <text {...MARK_TEXT} color={t.c.textMuted}>
        {online ? tr("global.sessionPaused.sending") : tr("app.chat.activityPill.offline")}
      </text>
    </row>
  );
}

export function SendFailedMark({ clientMsgId, reason }: { clientMsgId: string; reason: string }) {
  const t = useTokens();
  return (
    <row justify="end" align="center" gap={6} mt={4} title={stripStellaUsageLimitMark(reason)}>
      {stellaUsageLimitOf(reason) ? (
        <box w={6} h={6} radius={radius.full} fill={t.c.textMuted} opacity={0.6} />
      ) : (
        <box w={14} h={14} center radius={radius.full} fill={t.c.destructive}>
          <text size={9} weight={600} lineHeight={9} color="#ffffff">
            !
          </text>
        </box>
      )}
      <text {...MARK_TEXT} color={t.c.textMuted}>
        Not sent
      </text>
      <LinkButton label="Retry" onPress={() => retryNotSent(clientMsgId)} />
      <LinkButton label="Remove" onPress={() => removeNotSent(clientMsgId)} />
    </row>
  );
}
