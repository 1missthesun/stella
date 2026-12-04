import { memo, useCallback, useEffect, useState } from "react";
import { DRIVE_TRASH_RETENTION_DAYS, type DriveTrashEntry } from "@stella/contracts/backend/drive";
import { useCloudConversationSession } from "@/global/auth/hooks/use-cloud-conversation-session";
import { useBackendView, useLocalOwnerMode } from "@/platform/backend/use-backend-view";
import { kindForPath } from "@/features/workspace-display/path-to-viewer";
import { deleteFromDriveForever, restoreToDrive } from "@/features/cloud/drive-trash";
import { DisplayTabIcon } from "../../features/workspace-display/icons";
import { Button, EmptyState, Icon, Icons, withStroke } from "../../kit";
import { derive, look, mixOklch, useTokens, type Tokens } from "../../theme";
import { PreviewProblem } from "./preview-states";

const TRASH_ARGS = { limit: 500 };
const ROW_NAME = look(13, 500, { em: -0.005 });
const ROW_META = look(12, 400);

const trashLook = (t: Tokens) =>
  derive(t, "drive-trash-tab", (k) => ({
    rule: mixOklch(k.c.foreground, 6, "transparent"),
    actionHover: mixOklch(k.c.foreground, 8, "transparent"),
  }));

const formatSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
};

const ago = (ms: number): string => {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
};

const daysLeft = (ms: number): string => {
  const days = Math.max(0, Math.ceil(ms / 86_400_000));
  return days <= 1 ? "goes today" : `${days} days left`;
};

const folderOf = (path: string): string => {
  const slash = path.lastIndexOf("/");
  return slash > 0 ? path.slice(0, slash) : "";
};

/** One deleted file or folder: where it was, its size, and Restore or Delete forever (armed on the first click). */
const TrashRow = memo(function TrashRow({ entry, now, last }: { entry: DriveTrashEntry; now: number; last: boolean }) {
  const tk = useTokens();
  const l = trashLook(tk);
  const [busy, setBusy] = useState(false);
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 4_000);
    return () => clearTimeout(timer);
  }, [armed]);
  const restore = useCallback(() => {
    setBusy(true);
    void restoreToDrive([entry.id]).finally(() => setBusy(false));
  }, [entry.id]);
  const forget = useCallback(() => {
    if (!armed) {
      setArmed(true);
      return;
    }
    setBusy(true);
    void deleteFromDriveForever([entry.id]).finally(() => setBusy(false));
  }, [armed, entry.id]);
  const folder = folderOf(entry.path);
  const meta = [
    entry.kind === "folder" ? `${entry.files} file${entry.files === 1 ? "" : "s"}` : null,
    formatSize(entry.sizeBytes),
    `deleted ${ago(now - entry.deletedAt)}`,
    daysLeft(entry.purgeAt - now),
  ].filter(Boolean).join(" · ");
  return (
    <row id={`drive-trash-row-${entry.id}`} role="listitem" align="center" gap={12} py={11} border={last ? undefined : l.rule} borderSides={[0, 0, 1, 0]} hoverGroup>
      <row shrink={false}>
        {entry.kind === "folder" ? <Icon icon={Icons.stella.Folder} size={18} color={tk.c.textWeak} /> : <DisplayTabIcon kind={kindForPath(entry.path) ?? "download"} size={18} color={tk.c.textWeak} />}
      </row>
      <col grow={1} minW={0} gap={2}>
        <text {...ROW_NAME} color={tk.c.textStrong} nowrap truncate title={entry.path}>
          {entry.name}
        </text>
        <text {...ROW_META} color={tk.c.textWeak} nowrap truncate title={entry.path}>
          {folder ? `${folder} · ${meta}` : meta}
        </text>
      </col>
      <row shrink={false} gap={4} align="center">
        <Button id={`drive-trash-restore-${entry.id}`} size="small" disabled={busy} onPress={restore}>
          Restore
        </Button>
        {armed ? (
          <Button id={`drive-trash-forget-${entry.id}`} size="small" variant="ghost" disabled={busy} onPress={forget}>
            Delete forever
          </Button>
        ) : (
          <row
            id={`drive-trash-forget-${entry.id}`}
            role="button"
            label={`Delete ${entry.name} forever`}
            title="Delete forever"
            focusable
            w={24}
            h={24}
            center
            radius={6}
            hover={l.actionHover}
            onPress={forget}
          >
            <Icon icon={withStroke(Icons.stella.Trash2, 1.75)} size={14} color={tk.c.textMuted} />
          </row>
        )}
      </row>
    </row>
  );
});

/** Recently deleted in Stella Drive: what was deleted, restorable until it goes for good. */
export const DriveTrashTabContent = () => {
  const tk = useTokens();
  const { isCloudConversationReady } = useCloudConversationSession();
  const localOwner = useLocalOwnerMode();
  const view = useBackendView("drive.trash", isCloudConversationReady || localOwner ? TRASH_ARGS : "skip");
  const listing = view.value;
  const [now, setNow] = useState(() => Date.now());
  const [emptyArmed, setEmptyArmed] = useState(false);
  const [emptying, setEmptying] = useState(false);
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(tick);
  }, []);
  useEffect(() => {
    if (!emptyArmed) return;
    const timer = setTimeout(() => setEmptyArmed(false), 4_000);
    return () => clearTimeout(timer);
  }, [emptyArmed]);
  const emptyAll = useCallback(() => {
    if (!emptyArmed) {
      setEmptyArmed(true);
      return;
    }
    setEmptying(true);
    setEmptyArmed(false);
    void deleteFromDriveForever("all").finally(() => setEmptying(false));
  }, [emptyArmed]);

  const entries = listing?.entries ?? [];
  const header = (
    <row id="drive-trash-header" shrink={false} align="center" justify="between" gap={12}>
      <col minW={0}>
        <text role="heading" {...look(15, 600, { em: -0.01 })} color={tk.c.textStrong}>
          Recently deleted
        </text>
        <text {...look(12, 400, { lh: 1.4 })} pt={2} color={tk.c.textWeak}>
          {listing && listing.files > 0
            ? `${listing.files} file${listing.files === 1 ? "" : "s"} · ${formatSize(listing.sizeBytes)} · kept ${DRIVE_TRASH_RETENTION_DAYS} days, then deleted for good`
            : `Kept ${DRIVE_TRASH_RETENTION_DAYS} days, then deleted for good`}
        </text>
      </col>
      {entries.length > 0 ? (
        <Button id="drive-trash-empty" size="small" variant="ghost" disabled={emptying} onPress={emptyAll}>
          {emptying ? "Emptying…" : emptyArmed ? "Click again to empty" : "Empty"}
        </Button>
      ) : null}
    </row>
  );

  const body =
    view.error && !listing ? (
      <PreviewProblem title="Couldn't load Recently deleted" error={view.error.message} />
    ) : !listing ? (
      <text {...look(12, 400)} color={tk.c.textWeak}>
        Loading…
      </text>
    ) : entries.length === 0 ? (
      <EmptyState id="drive-trash-empty-state" motif="trash" size="compact" title="Nothing here" body="Files you delete from Stella Drive wait here before they go." />
    ) : (
      <col role="list" shrink={false}>
        {entries.map((entry, index) => (
          <TrashRow key={entry.id} entry={entry} now={now} last={index === entries.length - 1} />
        ))}
      </col>
    );

  return (
    <col id="drive-trash-tab" h="full" gap={16} pt={22} px={18} pb={28} scrollY>
      {header}
      {body}
    </col>
  );
};
