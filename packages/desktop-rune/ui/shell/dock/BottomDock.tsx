import { memo, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import type { BrowserViewState } from "@stella/contracts/desktop/browser-view";
import type { DisplayTabPayload } from "@stella/contracts/desktop/display-payload";
import { isViewPath } from "@stella/views/paths";
import { useCloudConversationSession } from "@/global/auth/hooks/use-cloud-conversation-session";
import { useBackendValue } from "@/platform/backend/use-backend-view";
import { useFileViewer } from "@/features/workspace-display/file-viewer-store";
import { useDisplayPanelOpen, useDisplayTabList } from "@/features/workspace-display/tab-store";
import { useActiveSidebarSection } from "@/features/workspace-display/sidebar-sections";
import { displaySearchStore } from "@/features/workspace-display/display-search-store";
import { useFileEntries } from "@/features/workspace-display/files-index";
import { openDisplayPayloadTab } from "@/features/workspace-display/open-payload";
import { cloudDriveEntry } from "@/features/workspace-display/derive-conversation-files";
import { displayTabKindForPayload } from "@/features/workspace-display/payload-kind";
import { useCloudApps } from "@/features/cloud/use-cloud-apps";
import { openCloudAppPanel } from "@/features/cloud/open-cloud-app-panel";
import { useEmailFeature } from "@/features/email/email-feature";
import type { DisplayTabKind } from "@/features/workspace-display/types";
import { DisplayTabIcon } from "../../features/workspace-display/icons";
import { openIndexedView } from "../../apps/open-indexed-view";
import { useIndexedViews, viewKindOf } from "../../apps/view-kind";
import { useViewIcon } from "../../views/ViewRenderer";
import { Icons, type IconData } from "../../kit";
import { useViewport } from "../../kit/viewport";
import { derive, fontSize, look, mixOklch, useTokens, type Tokens } from "../../theme";
import { GroupIcon, Panel } from "../topbar/chrome";
import { chromeGlass, GlassSheen } from "../glass";
import { WorkList } from "../sidebar-sections/FilesSection";
import { useWindowKeys } from "../window-keys";
import { categoryOfSection, minimizedTray, sectionItemId, useMinimizedTray, type DockCategory } from "./minimized-tray-store";

const APPS_GRID_ICON: IconData = {
  name: "dock/apps-grid",
  view: 24,
  body: `<g fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="3.5" width="7" height="7" rx="1.75"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.75"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.75"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.75"/></g>`,
};

const DOCK_ITEMS: readonly { id: DockCategory; label: string; icon: IconData }[] = [
  { id: "files", label: "Files", icon: Icons.stella.Folder },
  { id: "apps", label: "Apps", icon: APPS_GRID_ICON },
  { id: "browser", label: "Browser", icon: Icons.stella.Globe },
  { id: "email", label: "Email", icon: Icons.stella.Mail },
  { id: "search", label: "Search", icon: Icons.stella.Search },
];

const SEARCH_SHORTCUTS = ["mod+k", "mod+t"];
const DRIVE_LIST_ARGS = { limit: 60 };
const POP_HEAD_TEXT = look(11, 600, { em: 0.01 });
const POP_ACTION_TEXT = look(11, 500);
const POP_ITEM_TEXT = look(12.5, 450, { lh: 1.3 });
const POP_META_TEXT = look(11, 400);

type DriveFile = { path: string; name: string; sizeBytes: number; contentType: string; updatedAt: number };

function dockLook(t: Tokens) {
  return derive(t, "bottom-dock", (t) => ({
    iconStrong: t.c.textStrong,
    hover: mixOklch(t.c.foreground, t.dark ? 7 : 5.5, "transparent"),
    open: mixOklch(t.c.foreground, t.dark ? 11 : 9, "transparent"),
    pillActive: mixOklch(t.c.foreground, t.dark ? 11.5 : 9, "transparent"),
    pillActiveHover: mixOklch(t.c.foreground, t.dark ? 14 : 11, "transparent"),
    sep: t.c.borderWeak,
  }));
}

function formatAge(ts: number): string {
  const diff = Math.max(0, Date.now() - ts);
  const mins = Math.round(diff / 60_000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.round(hrs / 24);
  return `${days}d ago`;
}

function PopoverHeader({ title, actionLabel, onAction }: { title: string; actionLabel?: string; onAction?: () => void }) {
  const t = useTokens();
  const l = dockLook(t);
  return (
    <row w="full" px={10} pt={8} pb={6} align="center" justify="between" gap={8}>
      <text {...POP_HEAD_TEXT} color={t.c.textWeak} nowrap>
        {title}
      </text>
      {actionLabel && onAction ? (
        <box role="button" focusable px={6} py={2} radius={5} hover={l.hover} hoverGroup onPress={onAction}>
          <text {...POP_ACTION_TEXT} color={t.c.textWeak} hoverColor={t.c.textStrong} nowrap>
            {actionLabel}
          </text>
        </box>
      ) : null}
    </row>
  );
}

function PopoverItem({
  id,
  icon,
  tabKind,
  title,
  meta,
  active,
  onPress,
}: {
  id: string;
  icon?: IconData;
  tabKind?: DisplayTabKind;
  title: string;
  meta?: string;
  active?: boolean;
  onPress: () => void;
}) {
  const t = useTokens();
  const l = dockLook(t);
  return (
    <row
      id={id}
      role="menuitem"
      focusable
      w="full"
      h={32}
      px={8}
      gap={8}
      align="center"
      radius={8}
      hover={l.hover}
      hoverGroup
      focusRing={{ width: 2, offset: 0, color: t.c.ring, radius: 8 }}
      onPress={onPress}
    >
      <box w={16} h={16} center shrink={false}>
        {tabKind ? (
          <DisplayTabIcon kind={tabKind} size={15} color={active ? t.c.textStrong : t.c.textWeak} />
        ) : (
          <GroupIcon icon={icon ?? Icons.stella.File} size={15} strokeWidth={1.65} color={active ? t.c.textStrong : t.c.textWeak} hoverColor={t.c.textStrong} />
        )}
      </box>
      <text {...POP_ITEM_TEXT} weight={active ? 500 : 450} color={active ? t.c.textStrong : t.c.textBase} hoverColor={t.c.textStrong} grow={1} shrink minW={0} nowrap truncate>
        {title}
      </text>
      {meta ? (
        <text {...POP_META_TEXT} color={active ? t.c.primary : t.c.textWeak} shrink={false} nowrap>
          {meta}
        </text>
      ) : null}
    </row>
  );
}

function FilesPopoverBody({ onClose }: { onClose: () => void }) {
  const t = useTokens();
  const { isCloudConversationReady } = useCloudConversationSession();
  const localEntries = useFileEntries();
  const driveFiles = (useBackendValue("drive.files", isCloudConversationReady ? DRIVE_LIST_ARGS : "skip") as DriveFile[] | undefined) ?? [];
  const viewer = useFileViewer();
  const { tabs: displayItems } = useDisplayTabList();
  const tray = useMinimizedTray();

  const minimizedIds = useMemo(
    () => new Set(tray.items.filter((item) => item.id !== tray.activeId).map((item) => item.id)),
    [tray.activeId, tray.items],
  );

  const rows = useMemo(() => {
    const out: { id: string; title: string; kind: DisplayTabKind; payload?: DisplayTabPayload; tabId?: string; meta: string; ts: number }[] = [];
    const seenPaths = new Set<string>();

    for (const tab of displayItems) {
      if (tab.kind === "chat" || tab.kind === "home" || tab.kind === "trash" || tab.kind === "app") continue;
      if (tab.payload?.kind === "canvas-html" && isViewPath(tab.payload.filePath)) continue;
      const isOpen = viewer.fileId === tab.id;
      const isMin = minimizedIds.has(tab.id);
      if (!isOpen && !isMin) continue;
      const p = tab.payload?.cloudDrivePath ?? (tab.payload && "filePath" in tab.payload ? String(tab.payload.filePath) : tab.id);
      seenPaths.add(p);
      out.push({
        id: tab.id,
        title: tab.title,
        kind: tab.kind,
        tabId: tab.id,
        meta: isOpen ? "Open" : "Minimized",
        ts: Date.now() + (isOpen ? 2 : 1),
      });
    }

    for (const entry of localEntries) {
      if (entry.filePath && isViewPath(entry.filePath)) continue;
      const key = entry.filePath || entry.id;
      if (seenPaths.has(key)) continue;
      seenPaths.add(key);
      out.push({
        id: entry.id,
        title: entry.title,
        kind: entry.kind,
        payload: entry.payload,
        meta: formatAge(entry.createdAt),
        ts: entry.createdAt,
      });
    }

    for (const file of driveFiles) {
      if (isViewPath(file.path) || seenPaths.has(file.path)) continue;
      seenPaths.add(file.path);
      const conv = cloudDriveEntry({ path: file.path, name: file.name, sizeBytes: file.sizeBytes, contentType: file.contentType }, file.updatedAt);
      const payload = { ...conv.payload, cloudDrivePath: file.path } as DisplayTabPayload;
      out.push({
        id: `drive:${file.path}`,
        title: file.name,
        kind: displayTabKindForPayload(payload),
        payload,
        meta: formatAge(file.updatedAt),
        ts: file.updatedAt,
      });
    }

    return out.sort((a, b) => b.ts - a.ts).slice(0, 12);
  }, [displayItems, driveFiles, localEntries, minimizedIds, viewer.fileId]);

  return (
    <col w="full" pad={8} gap={1}>
      <PopoverHeader
        title="Files"
        actionLabel="Browse all"
        onAction={() => {
          onClose();
          minimizedTray.openSection("files");
        }}
      />
      {rows.length === 0 ? (
        <text {...look(fontSize.xs, 400)} color={t.c.textWeak} px={10} py={10}>
          No files yet
        </text>
      ) : (
        <col w="full" maxH={310} scrollY gap={1}>
          {rows.map((row) => (
            <PopoverItem
              key={row.id}
              id={`dock-file-${row.id.replace(/[^\w-]/gu, "_").slice(-40)}`}
              tabKind={row.kind}
              title={row.title}
              meta={row.meta}
              active={row.meta === "Open"}
              onPress={() => {
                onClose();
                if (row.tabId) {
                  minimizedTray.openViewer(row.tabId);
                } else if (row.payload) {
                  openDisplayPayloadTab(row.payload);
                }
              }}
            />
          ))}
        </col>
      )}
    </col>
  );
}

function IndexedViewPopoverRow({
  view,
  status,
  onPick,
}: {
  view: NonNullable<ReturnType<typeof useIndexedViews>["value"]>[number];
  status?: string;
  onPick: () => void;
}) {
  const icon = useViewIcon(view.icon) ?? Icons.stella.AppWindowMac;
  return (
    <PopoverItem
      id={`dock-app-${view.id.replace(/[^\w-]/gu, "_").slice(-40)}`}
      icon={icon}
      title={view.title}
      meta={status}
      active={status === "Open"}
      onPress={onPick}
    />
  );
}

function AppsPopoverBody({ onClose }: { onClose: () => void }) {
  const t = useTokens();
  const l = dockLook(t);
  const views = useIndexedViews().value ?? [];
  const cloudApps = useCloudApps();
  const viewer = useFileViewer();
  const { tabs: displayItems } = useDisplayTabList();
  const tray = useMinimizedTray();

  const openPath = useMemo(() => {
    const active = displayItems.find((d) => d.id === viewer.fileId);
    return active?.payload?.kind === "canvas-html" ? active.payload.filePath : null;
  }, [displayItems, viewer.fileId]);

  const minimizedPaths = useMemo(() => {
    const set = new Set<string>();
    for (const item of tray.items) {
      if (item.kind !== "viewer" || item.id === tray.activeId) continue;
      const tab = displayItems.find((d) => d.id === item.id);
      if (tab?.payload?.kind === "canvas-html") set.add(tab.payload.filePath);
    }
    return set;
  }, [displayItems, tray.activeId, tray.items]);

  const appsList = useMemo(() => views.filter((v) => viewKindOf(v) === "app"), [views]);
  const viewsList = useMemo(() => views.filter((v) => viewKindOf(v) !== "app"), [views]);

  // Only show live window state ("Open" / "Minimized"); omit redundant "View" / "App" tags.
  const statusOf = (filePath: string): string | undefined =>
    openPath === filePath ? "Open" : minimizedPaths.has(filePath) ? "Minimized" : undefined;

  const hasAny = appsList.length > 0 || viewsList.length > 0 || cloudApps.apps.length > 0;

  return (
    <col w="full" pad={8} gap={1}>
      <PopoverHeader
        title="Apps & Views"
        actionLabel="Browse all"
        onAction={() => {
          onClose();
          minimizedTray.openSection("apps");
        }}
      />
      {!hasAny ? (
        <text {...look(fontSize.xs, 400)} color={t.c.textWeak} px={10} py={10}>
          No apps or views yet
        </text>
      ) : (
        <col w="full" maxH={320} scrollY gap={1}>
          {appsList.map((view) => (
            <IndexedViewPopoverRow
              key={view.id}
              view={view}
              status={statusOf(view.filePath)}
              onPick={() => {
                onClose();
                void openIndexedView(view);
              }}
            />
          ))}
          {cloudApps.apps.map((app) => (
            <PopoverItem
              key={app.appId}
              id={`dock-cloud-app-${app.appId}`}
              icon={Icons.stella.AppWindowMac}
              title={app.title}
              onPress={() => {
                onClose();
                openCloudAppPanel(app);
              }}
            />
          ))}
          {(appsList.length > 0 || cloudApps.apps.length > 0) && viewsList.length > 0 ? (
            <box w="full" h={1} my={4} fill={l.sep} />
          ) : null}
          {viewsList.map((view) => (
            <IndexedViewPopoverRow
              key={view.id}
              view={view}
              status={statusOf(view.filePath)}
              onPick={() => {
                onClose();
                void openIndexedView(view);
              }}
            />
          ))}
        </col>
      )}
    </col>
  );
}

function BrowserPopoverBody({ browserState, onClose }: { browserState: BrowserViewState | null; onClose: () => void }) {
  const panelOpen = useDisplayPanelOpen();
  const activeSection = useActiveSidebarSection();
  const isBrowserOpen = panelOpen && activeSection === "browser";
  const tabs = browserState?.tabs ?? [];

  return (
    <col w="full" pad={8} gap={1}>
      <PopoverHeader
        title="Browser"
        actionLabel={isBrowserOpen ? "Active" : "Open"}
        onAction={() => {
          onClose();
          minimizedTray.openSection("browser");
        }}
      />
      <col w="full" maxH={260} scrollY gap={1}>
        {tabs.map((tab) => {
          const isTabActive = browserState?.activeTabId === tab.id;
          return (
            <PopoverItem
              key={tab.id}
              id={`dock-browser-tab-${tab.id}`}
              icon={Icons.stella.Globe}
              title={tab.title || tab.url || "Tab"}
              meta={isTabActive ? "Active" : undefined}
              active={isTabActive && isBrowserOpen}
              onPress={() => {
                onClose();
                void window.electronAPI?.browserView?.selectTab?.({ tabId: tab.id, ownerId: tab.ownerId, activate: true });
                minimizedTray.openSection("browser");
              }}
            />
          );
        })}
      </col>
    </col>
  );
}

function DockActionGlassWrap({ children }: { children: ReactNode }) {
  const m = chromeGlass(useTokens()).controls;
  return (
    <row
      id="dock-actions-glass-pill"
      role="group"
      label="Workspace places"
      h={34}
      minH={34}
      maxH={34}
      radius={17}
      px={4}
      align="center"
      fx={m.fx}
      fill={m.fill}
      border={m.border}
      shadows={m.shadows}
    >
      <GlassSheen radius={17} />
      {children}
    </row>
  );
}

/**
 * Right-side above-composer Liquid Glass pill (`Files`, `Apps`, `Browser`, `Email`, `Search`) with
 * upward adjacent Liquid Glass popovers (`morphUnified: false`) and direct Email/Browser toggle.
 */
export const DockActionButtons = memo(function DockActionButtons({
  popoverAlign = "end",
}: {
  popoverAlign?: "start" | "center" | "end";
}) {
  const t = useTokens();
  const l = dockLook(t);
  const viewer = useFileViewer();
  const panelOpen = useDisplayPanelOpen();
  const activeSection = useActiveSidebarSection();
  const tray = useMinimizedTray();
  const emailOn = useEmailFeature();
  const [openMenu, setOpenMenu] = useState<Exclude<DockCategory, "email"> | null>(null);
  const [browserState, setBrowserState] = useState<BrowserViewState | null>(null);
  const searchW = useViewport((w) => Math.min(360, w - 24), openMenu === "search");
  const searchMaxH = useViewport((_, h) => Math.min(440, h - 140), openMenu === "search");

  useEffect(() => {
    const api = window.electronAPI?.browserView;
    if (!api) return;
    let live = true;
    void api
      .getState()
      .then((res) => {
        if (live && res) setBrowserState(res as BrowserViewState);
      })
      .catch(() => undefined);
    const unsub = api.onState?.((next) => {
      if (live && next) setBrowserState(next as BrowserViewState);
    });
    return () => {
      live = false;
      unsub?.();
    };
  }, []);

  const closeMenu = useCallback(() => {
    setOpenMenu(null);
    displaySearchStore.close();
  }, []);

  const toggleMenu = useCallback((id: Exclude<DockCategory, "email">) => {
    setOpenMenu((current) => {
      const next = current === id ? null : id;
      if (next === "search") displaySearchStore.open();
      else displaySearchStore.close();
      return next;
    });
  }, []);

  useWindowKeys(SEARCH_SHORTCUTS, () => {
    toggleMenu("search");
  });

  const openPermanentCategory = useMemo<DockCategory | null>(() => {
    if (!panelOpen || viewer.fileId) return null;
    return categoryOfSection(activeSection);
  }, [activeSection, panelOpen, viewer.fileId]);

  const visibleDockItems = useMemo(
    () => DOCK_ITEMS.filter((item) => item.id !== "email" || emailOn),
    [emailOn],
  );

  const hasBrowserTabs = (browserState?.tabs?.length ?? 0) > 0;

  const handleDockPress = useCallback(
    (id: DockCategory) => {
      if (id === "email") {
        closeMenu();
        if (tray.activeId === sectionItemId("email")) minimizedTray.minimizeSection("email");
        else minimizedTray.openSection("email");
        return;
      }
      if (id === "browser" && !hasBrowserTabs) {
        closeMenu();
        if (tray.activeId === sectionItemId("browser")) minimizedTray.minimizeSection("browser");
        else minimizedTray.openSection("browser");
        return;
      }
      toggleMenu(id);
    },
    [closeMenu, hasBrowserTabs, toggleMenu, tray.activeId],
  );

  return (
    <>
      <DockActionGlassWrap>
        <row id="bottom-dock-icons" align="center" gap={4} shrink={false}>
          {visibleDockItems.map((item) => {
            const sectionActive = openPermanentCategory === item.id;
            const menuActive = openMenu === item.id;
            const highlighted = sectionActive || menuActive;
            return (
              <box
                key={item.id}
                id={`bottom-dock-btn-${item.id}`}
                role="button"
                selected={sectionActive}
                label={item.label}
                title={item.id === "search" ? "Search (⌘K)" : item.label}
                titleSide="top"
                focusable
                noWindowDrag
                w={26}
                h={26}
                radius={13}
                center
                fill={sectionActive ? l.pillActive : menuActive ? l.open : undefined}
                hover={sectionActive ? l.pillActiveHover : menuActive ? l.open : l.hover}
                hoverGroup
                focusRing={{ width: 2, offset: 0, color: t.c.ring, radius: 13 }}
                motion={{ dur: 0.14 }}
                onPress={() => handleDockPress(item.id)}
              >
                <GroupIcon
                  icon={item.icon}
                  size={16}
                  strokeWidth={1.65}
                  color={highlighted ? l.iconStrong : t.c.textBase}
                  hoverColor={l.iconStrong}
                />
              </box>
            );
          })}
        </row>
      </DockActionGlassWrap>

      <Panel id="bottom-dock-popover-files" anchor="bottom-dock-btn-files" open={openMenu === "files"} onClose={closeMenu} side="top" align={popoverAlign} gap={8} w={300} label="Files">
        <FilesPopoverBody onClose={closeMenu} />
      </Panel>
      <Panel id="bottom-dock-popover-apps" anchor="bottom-dock-btn-apps" open={openMenu === "apps"} onClose={closeMenu} side="top" align={popoverAlign} gap={8} w={300} label="Apps">
        <AppsPopoverBody onClose={closeMenu} />
      </Panel>
      <Panel id="bottom-dock-popover-browser" anchor="bottom-dock-btn-browser" open={openMenu === "browser" && hasBrowserTabs} onClose={closeMenu} side="top" align={popoverAlign} gap={8} w={290} label="Browser">
        <BrowserPopoverBody browserState={browserState} onClose={closeMenu} />
      </Panel>
      <Panel id="bottom-dock-popover-search" anchor="bottom-dock-btn-search" open={openMenu === "search"} onClose={closeMenu} side="top" align={popoverAlign} gap={8} w={searchW} label="Search">
        <col id="bottom-dock-search-body" w="full" maxH={searchMaxH}>
          <WorkList section="home" embedded onPick={closeMenu} />
        </col>
      </Panel>
    </>
  );
});
