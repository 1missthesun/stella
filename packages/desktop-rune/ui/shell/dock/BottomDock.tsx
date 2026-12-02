import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import type { DisplayTabKind } from "@/features/workspace-display/types";
import { DisplayTabIcon } from "../../features/workspace-display/icons";
import { openIndexedView } from "../../apps/open-indexed-view";
import { useIndexedViews, viewKindOf } from "../../apps/view-kind";
import { useViewIcon } from "../../views/ViewRenderer";
import { Icons, type IconData } from "../../kit";
import { useViewport } from "../../kit/viewport";
import { addMenuTriggerPress } from "../../kit/menu-switch-registry";
import { derive, fontSize, look, mixOklch, useTokens, type Tokens } from "../../theme";
import { GroupIcon, Panel } from "../topbar/chrome";
import { chromeGlass, GlassSheen } from "../glass";
import { WorkList } from "../sidebar-sections/FilesSection";
import { useWindowKeys } from "../window-keys";
import { STELLA_MARK_ICON, STELLA_OPTIONS_MENU_W, StellaOptionsMenuBody } from "./StellaOptionsMenu";
import { categoryOfSection, minimizedTray, sectionItemId, useMinimizedTray, type DockCategory } from "./minimized-tray-store";

const APPS_GRID_ICON: IconData = {
  name: "dock/apps-grid",
  view: 24,
  body: `<g fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="3.5" width="7" height="7" rx="1.75"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.75"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.75"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.75"/></g>`,
};

/** Rail place slots: dock categories plus the Stella options menu (pet, live voice, read aloud). */
type DockSlot = DockCategory | "stella";
type DockMenu = Exclude<DockSlot, "email">;

const DOCK_ITEMS: readonly { id: DockSlot; label: string; icon: IconData }[] = [
  { id: "files", label: "Files", icon: Icons.stella.Folder },
  { id: "apps", label: "Apps", icon: APPS_GRID_ICON },
  { id: "stella", label: "Stella", icon: STELLA_MARK_ICON },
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
      if (tab.kind === "trash" || tab.kind === "app") continue;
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
                void window.desktop?.browserView?.selectTab?.({ tabId: tab.id, ownerId: tab.ownerId, activate: true });
                minimizedTray.openSection("browser");
              }}
            />
          );
        })}
      </col>
    </col>
  );
}

const RAIL_LEFT = 16;
/** Invisible proximity hitbox around the pill: entering it expands the rail. */
const RAIL_PROXIMITY = 22;
const RAIL_PAD = 6;
const RAIL_ITEM = 32;
const RAIL_GAP = 4;
const RAIL_W = RAIL_ITEM + RAIL_PAD * 2;
const RAIL_EXPANDED_W = 124;
const RAIL_RADIUS = RAIL_W / 2;
const RAIL_LABEL_TEXT = look(13, 500, { lh: 1.3, em: -0.008 });

/** Left rail slots: the dock categories plus the Stella options menu (the Inbox lives beside the composer). */
type RailSlot = DockSlot;
type RailMenu = DockMenu;

const RAIL_ITEMS = DOCK_ITEMS;
const RAIL_H = RAIL_ITEMS.length * RAIL_ITEM + (RAIL_ITEMS.length - 1) * RAIL_GAP + RAIL_PAD * 2;

/**
 * One floating vertical Liquid Glass rail on the window's left edge, vertically centred: `Files`, `Apps`, Stella
 * options and `Search`. The pointer entering a slim proximity zone around it widens the pill
 * in place (same height and position) to show each label; each item opens its popover to the rail's right.
 */
export const LeftGlassRail = memo(function LeftGlassRail() {
  const t = useTokens();
  const l = dockLook(t);
  const m = chromeGlass(t).controls;
  const viewer = useFileViewer();
  const panelOpen = useDisplayPanelOpen();
  const activeSection = useActiveSidebarSection();
  const tray = useMinimizedTray();
  const [openMenu, setOpenMenu] = useState<RailMenu | null>(null);
  const [near, setNear] = useState(false);
  const [browserState, setBrowserState] = useState<BrowserViewState | null>(null);
  const top = useViewport((_, h) => Math.max(8, Math.round((h - RAIL_H) / 2)));
  const searchW = useViewport((w) => Math.min(360, w - 24), openMenu === "search");
  const searchMaxH = useViewport((_, h) => Math.min(440, h - 140), openMenu === "search");
  const expanded = near || openMenu !== null;

  useEffect(() => {
    const api = window.desktop?.browserView;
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

  const toggleMenu = useCallback((id: RailMenu) => {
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

  const hasBrowserTabs = (browserState?.tabs?.length ?? 0) > 0;

  const handlePress = useCallback(
    (id: RailSlot) => {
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

  // Rail buttons as menu triggers: pressing one while another menu is open switches in one press.
  const railPress = useRef(handlePress);
  railPress.current = handlePress;
  useEffect(() => {
    const offs = RAIL_ITEMS.map((item) => addMenuTriggerPress(`left-rail-btn-${item.id}`, { current: () => railPress.current(item.id) }));
    return () => offs.forEach((off) => off());
  }, []);

  const panel = (id: RailMenu) => ({
    id: `left-rail-popover-${id}`,
    anchor: `left-rail-btn-${id}`,
    open: openMenu === id,
    onClose: closeMenu,
    side: "right" as const,
    align: "start" as const,
    gap: RAIL_PAD + 10,
  });

  return (
    <>
      <box
        id="left-rail-proximity"
        absolute={{ left: RAIL_LEFT - RAIL_PROXIMITY, top: top - RAIL_PROXIMITY }}
        pad={RAIL_PROXIMITY}
        raise={3}
        noWindowDrag
        onHover={setNear}
      >
        <col
          id="left-glass-rail"
          role="toolbar"
          label="Places"
          w={expanded ? RAIL_EXPANDED_W : RAIL_W}
          h={RAIL_H}
          minH={RAIL_H}
          maxH={RAIL_H}
          pad={RAIL_PAD}
          gap={RAIL_GAP}
          radius={RAIL_RADIUS}
          clip={RAIL_RADIUS}
          fx={m.fx}
          fill={m.fill}
          border={m.border}
          shadows={m.shadows}
          motion={{ dur: 0.32, bounce: 0.08 }}
        >
          <GlassSheen radius={RAIL_RADIUS} />
          {RAIL_ITEMS.map((item) => {
            const sectionActive = openPermanentCategory === item.id;
            const menuActive = openMenu === item.id;
            const highlighted = sectionActive || menuActive;
            return (
              <row
                key={item.id}
                id={`left-rail-btn-${item.id}`}
                role="button"
                selected={sectionActive}
                label={item.label}
                title={expanded ? undefined : item.id === "search" ? "Search (⌘K)" : item.label}
                titleSide="right"
                focusable
                noWindowDrag
                w="full"
                h={RAIL_ITEM}
                minH={RAIL_ITEM}
                pl={8}
                gap={10}
                align="center"
                shrink={false}
                radius={RAIL_ITEM / 2}
                fill={sectionActive ? l.pillActive : menuActive ? l.open : undefined}
                hover={sectionActive ? l.pillActiveHover : menuActive ? l.open : l.hover}
                hoverGroup
                focusRing={{ width: 2, offset: 0, color: t.c.ring, radius: RAIL_ITEM / 2 }}
                motion={{ dur: 0.14 }}
                onPress={() => handlePress(item.id)}
              >
                <box w={16} h={16} center shrink={false}>
                  <GroupIcon icon={item.icon} size={16} strokeWidth={1.65} color={highlighted ? l.iconStrong : t.c.textBase} hoverColor={l.iconStrong} />
                </box>
                <text
                  {...RAIL_LABEL_TEXT}
                  color={highlighted ? l.iconStrong : t.c.textBase}
                  hoverColor={l.iconStrong}
                  opacity={expanded ? 1 : 0}
                  motion={{ dur: 0.22 }}
                  shrink={false}
                  nowrap
                >
                  {item.label}
                </text>
              </row>
            );
          })}
        </col>
      </box>

      <Panel {...panel("files")} w={300} label="Files">
        <FilesPopoverBody onClose={closeMenu} />
      </Panel>
      <Panel {...panel("apps")} w={300} label="Apps">
        <AppsPopoverBody onClose={closeMenu} />
      </Panel>
      <Panel {...panel("browser")} open={openMenu === "browser" && hasBrowserTabs} w={290} label="Browser">
        <BrowserPopoverBody browserState={browserState} onClose={closeMenu} />
      </Panel>
      <Panel {...panel("stella")} w={STELLA_OPTIONS_MENU_W} label="Stella">
        <StellaOptionsMenuBody />
      </Panel>
      <Panel {...panel("search")} w={searchW} label="Search">
        <col id="left-rail-search-body" w="full" maxH={searchMaxH}>
          <WorkList section="home" embedded onPick={closeMenu} />
        </col>
      </Panel>
    </>
  );
});
