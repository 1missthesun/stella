// The account's Stella Views in the Apps section, newest first, from the account's view index
// (owner-store `viewIndex.list`, live): the Apps tab lists the ones that are apps, the Views tab
// the rest. Opening one runs it in the panel outside its chat; each row moves its view between
// Apps and Views in one press.
import { useState } from "react";
import type { IndexedView } from "@stella/contracts/backend/view-index";
import { backendClient } from "@/platform/backend/backend-client";
import { contextMenu } from "@/platform/context-menu";
import { translateNow, useT } from "@/shared/i18n";
import { showToast } from "@/ui/toast";
import { Icon, IconButton, Icons } from "../kit";
import { Press, T, tx } from "../kit/compat";
import { useAppsSection } from "../global/shared/apps-section.styles";
import { useViewIcon } from "../views/ViewRenderer";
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

function ViewCard({ view }: { view: IndexedView }) {
  const s = useAppsSection();
  const t = useT();
  const [hovered, setHovered] = useState(false);
  const icon = useViewIcon(view.icon) ?? Icons.stella.AppWindowMac;
  const isApp = viewKindOf(view) === "app";
  const moveIcon = useViewKindIcon(isApp);
  const moveLabel = t(isApp ? "app.apps.removeView" : "app.apps.addToApps");
  const key = view.id.replace(/[^\w-]/gu, "_").slice(-60);
  const move = () => void setViewKind(view, isApp ? "view" : "app");
  return (
    <row
      {...s.appsSectionCard}
      onHover={setHovered}
      onContextMenu={contextMenu(() => [
        [
          { label: translateNow("contextMenu.open"), run: () => open(view) },
          { label: moveLabel, run: move },
        ],
        [{ label: translateNow("app.apps.hideView"), run: () => hide(view) }],
      ]) as unknown as (at: { x: number; y: number }) => void}
    >
      <Press id={`apps-view-${key}`} text={tx(s.appsSectionCard)} {...s.appsSectionCardOpen} label={view.title} title={view.conversationTitle ?? undefined} onPress={() => open(view)}>
        <Icon icon={icon} size={16} strokeWidth={1.7} color={s.appsSectionCardIcon.color} />
        <T {...tx(s.appsSectionCard, s.appsSectionCardOpen)} {...s.appsSectionCardLabel}>
          {view.title}
        </T>
      </Press>
      <box {...s.appsSectionCardAction} opacity={hovered ? 1 : 0} motion={{ dur: 0.12 }}>
        <IconButton id={`apps-view-move-${key}`} icon={moveIcon} label={moveLabel} size={26} onPress={move} />
      </box>
    </row>
  );
}

export function ViewsLibrary({ views }: { views: readonly IndexedView[] }) {
  const s = useAppsSection();
  if (views.length === 0) return null;
  return (
    <col w="full" {...s.cloudAppsLibrary} borderSides={[0, 0, 0, 0]}>
      <col {...s.appsSectionGrid} {...s.cloudAppsLibraryGrid}>
        <LibraryRows height={40} gap={2}>
          {views.map((view) => <ViewCard key={view.id} view={view} />)}
        </LibraryRows>
      </col>
    </col>
  );
}
