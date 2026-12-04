// The account's Stella Views in the Apps section, newest first, from the account's view index
// (owner-store `viewIndex.list`, live): the Apps tab lists the ones that are apps, the Views tab
// the rest. Opening one runs it in the panel outside its chat; each row moves its view between
// Apps and Views in one press.
import { memo, useCallback, useMemo, useState } from "react";
import type { IndexedView } from "@stella/contracts/backend/view-index";
import { backendClient } from "@/platform/backend/backend-client";
import { contextMenu } from "@/platform/context-menu";
import { translateNow, useT } from "@/shared/i18n";
import { showToast } from "@/ui/toast";
import { Icon, IconButton, Icons, type IconData } from "../kit";
import { Press, T, tx } from "../kit/compat";
import { appsRowIconSize, useAppsSection } from "../global/shared/apps-section.styles";
import { iconNamed, useViewIcon } from "../views/ViewRenderer";
import { LibraryRows } from "./LibraryRows";
import { openIndexedView } from "./open-indexed-view";
import { setViewKind, viewKindOf } from "./view-kind";

const open = (view: IndexedView) => {
  openIndexedView(view).catch(() => showToast(translateNow("app.apps.viewOpenFailed")));
};

const hide = (view: IndexedView) => {
  backendClient.call("viewIndex.remove", { id: view.id }).catch(() => showToast(translateNow("app.apps.viewRemoveFailed")));
};

/** Add to Apps (a plus in a square, as a phone adds to its home screen) or Remove from Apps. */
export function useViewKindIcon(isApp: boolean) {
  return useViewIcon(isApp ? "square-minus" : "square-plus") ?? (isApp ? Icons.stella.Minus : Icons.stella.Plus);
}

type AppsStyles = ReturnType<typeof useAppsSection>;

const ViewCard = memo(function ViewCard({
  view,
  s,
  cardText,
  labelText,
  isApp,
  moveIcon,
  moveLabel,
  catalogReady,
}: {
  view: IndexedView;
  s: AppsStyles;
  cardText: ReturnType<typeof tx>;
  labelText: ReturnType<typeof tx>;
  isApp: boolean;
  moveIcon: IconData;
  moveLabel: string;
  catalogReady: boolean;
}) {
  const [hovered, setHovered] = useState(false);
  void catalogReady;
  const icon = (view.icon ? iconNamed(view.icon) : null) ?? Icons.stella.AppWindowMac;
  const key = useMemo(() => view.id.replace(/[^\w-]/gu, "_").slice(-60), [view.id]);
  const handleOpen = useCallback(() => open(view), [view]);
  const handleMove = useCallback(() => void setViewKind(view, isApp ? "view" : "app"), [view, isApp]);
  const onContextMenu = useMemo(
    () =>
      contextMenu(() => [
        [
          { label: translateNow("contextMenu.open"), run: () => open(view) },
          { label: moveLabel, run: () => void setViewKind(view, isApp ? "view" : "app") },
        ],
        [{ label: translateNow("app.apps.hideView"), run: () => hide(view) }],
      ]) as unknown as (at: { x: number; y: number }) => void,
    [view, isApp, moveLabel],
  );
  return (
    <row {...s.appsSectionCard} onHover={setHovered} onContextMenu={onContextMenu}>
      <Press id={`apps-view-${key}`} text={cardText} {...s.appsSectionCardOpen} label={view.title} title={view.conversationTitle ?? undefined} onPress={handleOpen}>
        <Icon icon={icon} size={appsRowIconSize()} strokeWidth={1.7} color={s.appsSectionCardIcon.color} />
        <T {...labelText} {...s.appsSectionCardLabel}>
          {view.title}
        </T>
      </Press>
      <box {...s.appsSectionCardAction} opacity={hovered ? 1 : 0} motion={{ dur: 0.12 }}>
        <IconButton id={`apps-view-move-${key}`} icon={moveIcon} label={moveLabel} size={26} onPress={handleMove} />
      </box>
    </row>
  );
});

export function ViewsLibrary({ views }: { views: readonly IndexedView[] }) {
  const s = useAppsSection();
  const t = useT();
  // Subscribe to icon catalog readiness once for the whole shelf instead of 2x per row.
  const plusFromCatalog = useViewIcon("square-plus");
  const minusFromCatalog = useViewIcon("square-minus");
  const catalogReady = plusFromCatalog !== null;
  const addIcon = plusFromCatalog ?? Icons.stella.Plus;
  const removeIcon = minusFromCatalog ?? Icons.stella.Minus;
  const addLabel = t("app.apps.addToApps");
  const removeLabel = t("app.apps.removeView");
  const cardText = useMemo(() => tx(s.appsSectionCard), [s.appsSectionCard]);
  const labelText = useMemo(() => tx(s.appsSectionCard, s.appsSectionCardOpen), [s.appsSectionCard, s.appsSectionCardOpen]);
  const cards = useMemo(
    () =>
      views.map((view) => {
        const isApp = viewKindOf(view) === "app";
        return (
          <ViewCard
            key={view.id}
            view={view}
            s={s}
            cardText={cardText}
            labelText={labelText}
            isApp={isApp}
            moveIcon={isApp ? removeIcon : addIcon}
            moveLabel={isApp ? removeLabel : addLabel}
            catalogReady={catalogReady}
          />
        );
      }),
    [views, s, cardText, labelText, addIcon, removeIcon, addLabel, removeLabel, catalogReady],
  );
  if (views.length === 0) return null;
  return (
    <col w="full" {...s.cloudAppsLibrary} borderSides={[0, 0, 0, 0]}>
      <col {...s.appsSectionGrid} {...s.cloudAppsLibraryGrid}>
        <LibraryRows height={40} gap={2}>
          {cards}
        </LibraryRows>
      </col>
    </col>
  );
}
