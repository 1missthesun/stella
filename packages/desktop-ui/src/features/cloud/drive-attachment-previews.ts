import { steadyNow } from "@stella/contracts/server-clock";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { Attachment, MessageRecord } from "@stella/contracts/local-chat";
import {
  attachmentContentType,
  isGenericContentType,
} from "@stella/contracts/attachment-content-type";
import { chatAttachmentDisplayName } from "@stella/contracts/chat-attachments";
import {
  backendClient,
  readBackendAccountEpoch,
  subscribeBackendAccount,
} from "@/platform/backend/backend-client";
import {
  fetchWithInactivity,
  REQUEST_BUDGET_MS,
} from "@stella/contracts/request-deadline";

const DRIVE_ATTACHMENT_ID_PREFIX = "drive:";
const MAX_RESOLVED = 48;
const MAX_SENT = 32;
const MAX_CONCURRENT = 4;
const RETRY_MS = 30_000;
const MAX_FILE_PREVIEW_BYTES = 8 * 1024 * 1024;

type Resolved =
  | { status: "pending" }
  | { status: "ready"; url: string; mimeType: string; name: string; size: number }
  | { status: "failed"; at: number };

const resolved = new Map<string, Resolved>();
const sentPreviews = new Map<string, Attachment[]>();
/** Preview URLs taken over from the upload tray with a sent message: revoked when the message lets them go. */
const ownedPreviewUrls = new Set<string>();
const listeners = new Set<() => void>();
const queue: string[] = [];
let active = 0;
let epoch = readBackendAccountEpoch();

type Snapshot = {
  resolved: ReadonlyMap<string, Resolved>;
  sent: ReadonlyMap<string, Attachment[]>;
};

let snapshot: Snapshot = { resolved: new Map(), sent: new Map() };

const notify = () => {
  snapshot = { resolved: new Map(resolved), sent: new Map(sentPreviews) };
  for (const listener of listeners) listener();
};

const forget = (entry: Resolved | undefined) => {
  if (entry?.status === "ready" && entry.url) {
    URL.revokeObjectURL(entry.url);
  }
};

const letGoOfSent = (attachments: readonly Attachment[] | undefined, keep?: readonly Attachment[]) => {
  for (const attachment of attachments ?? []) {
    const url = attachment.url;
    if (!url || keep?.some((kept) => kept.url === url)) continue;
    if (ownedPreviewUrls.delete(url)) URL.revokeObjectURL(url);
  }
};

const clearAll = () => {
  for (const entry of resolved.values()) forget(entry);
  resolved.clear();
  for (const attachments of sentPreviews.values()) letGoOfSent(attachments);
  sentPreviews.clear();
  queue.length = 0;
  notify();
};

subscribeBackendAccount(() => {
  epoch = readBackendAccountEpoch();
  clearAll();
});

const remember = (path: string, entry: Resolved) => {
  resolved.delete(path);
  resolved.set(path, entry);
  while (resolved.size > MAX_RESOLVED) {
    const oldest = resolved.keys().next().value as string;
    forget(resolved.get(oldest));
    resolved.delete(oldest);
  }
};

const fetchPreview = async (path: string): Promise<Resolved> => {
  const file = await backendClient.call("drive.fileUrl", { path });
  const declared = attachmentContentType({
    declared: file.contentType,
    name: file.name || path,
  });
  if (
    !declared.toLowerCase().startsWith("image/") &&
    file.sizeBytes > MAX_FILE_PREVIEW_BYTES
  ) {
    return {
      status: "ready",
      url: "",
      mimeType: declared,
      name: file.name,
      size: file.sizeBytes,
    };
  }
  const response = await fetchWithInactivity(fetch, file.url, {}, {
    label: "Drive preview",
    idleMs: REQUEST_BUDGET_MS.transferIdle,
  });
  if (!response.ok) throw new Error(`drive file ${response.status}`);
  const blob = await response.blob();
  const mimeType = attachmentContentType({
    declared: isGenericContentType(file.contentType) ? blob.type : file.contentType,
    name: file.name || path,
  });
  const typed = blob.type === mimeType ? blob : new Blob([blob], { type: mimeType });
  return {
    status: "ready",
    url: URL.createObjectURL(typed),
    mimeType,
    name: file.name,
    size: file.sizeBytes,
  };
};

const pump = () => {
  while (active < MAX_CONCURRENT && queue.length > 0) {
    const path = queue.shift()!;
    const startedEpoch = epoch;
    active += 1;
    void fetchPreview(path)
      .catch((): Resolved => ({ status: "failed", at: steadyNow() }))
      .then((entry) => {
        active -= 1;
        if (startedEpoch !== epoch) {
          forget(entry);
        } else {
          remember(path, entry);
          notify();
        }
        pump();
      });
  }
};

const request = (path: string) => {
  const current = resolved.get(path);
  if (current?.status === "ready" || current?.status === "pending") return;
  if (current?.status === "failed" && steadyNow() - current.at < RETRY_MS) return;
  resolved.set(path, { status: "pending" });
  queue.push(path);
  pump();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const readSnapshot = () => snapshot;

export const driveAttachmentRef = (path: string): Attachment => ({
  id: `${DRIVE_ATTACHMENT_ID_PREFIX}${path}`,
  providerMeta: { drivePath: path },
});

/** The Drive path a shown attachment stands for, from its `driveAttachmentRef` id (kept when it is presented). */
export const driveAttachmentPath = (id: string | undefined): string | null =>
  id?.startsWith(DRIVE_ATTACHMENT_ID_PREFIX)
    ? id.slice(DRIVE_ATTACHMENT_ID_PREFIX.length) || null
    : null;

const drivePathOf = (attachment: Attachment): string | null => {
  const meta = attachment.providerMeta as { drivePath?: unknown } | undefined;
  return typeof meta?.drivePath === "string" &&
    attachment.id === `${DRIVE_ATTACHMENT_ID_PREFIX}${meta.drivePath}`
    ? meta.drivePath
    : null;
};

/**
 * What a sent message's bubble showed for its attachments, kept so the stored message (with its
 * Drive refs) shows the same tiles: the same ids and picture URLs, so nothing reloads, resizes or
 * blinks out while Drive is asked. `ownsUrls`: the URLs came from the upload tray, which leaves
 * them to this store (`sentPreviewHolds`) and they are revoked once the message lets them go.
 */
export const rememberSentAttachmentPreviews = (
  userMessageId: string,
  attachments: readonly Attachment[],
  options?: { ownsUrls?: boolean },
) => {
  if (!userMessageId || attachments.length === 0) return;
  const current = sentPreviews.get(userMessageId);
  if (current && signatureOf(current) === signatureOf(attachments)) return;
  letGoOfSent(current, attachments);
  if (options?.ownsUrls) {
    for (const attachment of attachments) {
      if (attachment.url?.startsWith("blob:")) ownedPreviewUrls.add(attachment.url);
    }
  }
  sentPreviews.delete(userMessageId);
  sentPreviews.set(userMessageId, [...attachments]);
  while (sentPreviews.size > MAX_SENT) {
    const oldest = sentPreviews.keys().next().value as string;
    letGoOfSent(sentPreviews.get(oldest));
    sentPreviews.delete(oldest);
  }
  notify();
};

/** Whether a sent message still shows this preview URL, so the upload tray must not revoke it. */
export const sentPreviewHolds = (url: string): boolean => ownedPreviewUrls.has(url);

const attachmentsOf = (message: MessageRecord): Attachment[] | null => {
  if (message.type !== "user_message") return null;
  const attachments = (message.payload as { attachments?: unknown } | undefined)
    ?.attachments;
  if (!Array.isArray(attachments)) return null;
  return (attachments as Attachment[]).some((entry) => drivePathOf(entry))
    ? (attachments as Attachment[])
    : null;
};

const sentFor = (state: Snapshot, message: MessageRecord) => {
  const origin = (message.payload as { originUserMessageId?: unknown } | undefined)
    ?.originUserMessageId;
  return (
    state.sent.get(message._id) ??
    (typeof origin === "string" ? state.sent.get(origin) : undefined)
  );
};

const presentDrive = (state: Snapshot, attachment: Attachment): Attachment | null => {
  const path = drivePathOf(attachment);
  if (!path) return attachment;
  const entry = state.resolved.get(path);
  if (entry?.status === "ready") {
    return {
      id: attachment.id,
      ...(entry.url ? { url: entry.url } : {}),
      mimeType: entry.mimeType,
      name: chatAttachmentDisplayName(path, entry.name),
      size: entry.size,
      ...(entry.mimeType.toLowerCase().startsWith("image/") ? {} : { kind: "file" }),
    };
  }
  if (entry?.status === "failed") {
    return { id: attachment.id, kind: "file", name: chatAttachmentDisplayName(path) };
  }
  return null;
};

const fileNameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/**
 * Whether a stored Drive ref is the file a sent preview showed: the same path, the browser upload
 * whose id ends the stored name's prefix (`browserAttachmentDrivePath`), or the same file name.
 */
const sentMatches = (preview: Attachment, path: string): boolean => {
  if (preview.id === path || preview.path === path || driveAttachmentPath(preview.id) === path) return true;
  const name = fileNameOf(path);
  if (preview.id?.startsWith("upload-") && name.startsWith(`${preview.id.slice(-8)}-`)) return true;
  return Boolean(preview.name) && (name === preview.name || name.endsWith(`-${preview.name}`));
};

/** Each stored Drive ref's sent preview: by identity first, then in order. */
const pairSent = (sent: readonly Attachment[], attachments: readonly Attachment[]) => {
  const pairs = new Map<Attachment, Attachment>();
  const used = new Set<Attachment>();
  const refs = attachments.filter((entry) => drivePathOf(entry));
  for (const ref of refs) {
    const path = drivePathOf(ref)!;
    const preview = sent.find((entry) => !used.has(entry) && sentMatches(entry, path));
    if (!preview) continue;
    used.add(preview);
    pairs.set(ref, preview);
  }
  const rest = sent.filter((entry) => !used.has(entry));
  for (const ref of refs) {
    if (pairs.has(ref)) continue;
    const preview = rest.shift();
    if (!preview) break;
    used.add(preview);
    pairs.set(ref, preview);
  }
  return { pairs, unpaired: sent.filter((entry) => !used.has(entry)) };
};

const presentAttachments = (
  state: Snapshot,
  message: MessageRecord,
  attachments: Attachment[],
) => {
  const sent = sentFor(state, message);
  if (sent) {
    // The tile the bubble drew from its first frame stays (its id keys it, its URL is already
    // decoded); it only learns where the file now sits in the Drive, so a tap opens it from there.
    const { pairs, unpaired } = pairSent(sent, attachments);
    return [
      ...attachments.flatMap((entry) => {
        const preview = pairs.get(entry);
        if (!preview) {
          if (!drivePathOf(entry)) return [entry];
          const shown = presentDrive(state, entry);
          return shown ? [shown] : [];
        }
        return [preview.path ? preview : { ...preview, path: drivePathOf(entry)! }];
      }),
      ...unpaired,
    ];
  }
  return attachments.flatMap((entry) => {
    const shown = presentDrive(state, entry);
    return shown ? [shown] : [];
  });
};

const signatureOf = (attachments: readonly Attachment[]) =>
  attachments.map((entry) => `${entry.id ?? ""}\u001f${entry.url ?? ""}`).join("\u001e");

const presented = new WeakMap<MessageRecord, { signature: string; message: MessageRecord }>();

export const useDriveAttachmentPreviews = (
  messages: MessageRecord[],
): MessageRecord[] => {
  const state = useSyncExternalStore(subscribe, readSnapshot);

  const pathsKey = useMemo(() => {
    const paths = new Set<string>();
    for (const message of messages) {
      const attachments = attachmentsOf(message);
      if (!attachments) continue;
      const sent = sentFor(state, message);
      const paired = sent ? pairSent(sent, attachments).pairs : null;
      for (const attachment of attachments) {
        if (paired?.has(attachment)) continue;
        const path = drivePathOf(attachment);
        if (path) paths.add(path);
      }
    }
    return [...paths].sort().join("\n");
  }, [messages, state]);

  useEffect(() => {
    if (!pathsKey) return;
    for (const path of pathsKey.split("\n")) request(path);
  }, [pathsKey, state]);

  return useMemo(() => {
    if (!messages.some((message) => attachmentsOf(message))) return messages;
    return messages.map((message) => {
      const attachments = attachmentsOf(message);
      if (!attachments) return message;
      const shown = presentAttachments(state, message, attachments);
      const signature = signatureOf(shown);
      const cached = presented.get(message);
      if (cached && cached.signature === signature) return cached.message;
      const replaced: MessageRecord = {
        ...message,
        payload: { ...message.payload, attachments: shown },
      };
      presented.set(message, { signature, message: replaced });
      return replaced;
    });
  }, [messages, state]);
};
