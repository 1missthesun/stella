import { memo, useEffect, useMemo, useState, type ReactNode } from "react";
import type { IndexedView } from "@stella/contracts/backend/view-index";
import { CloudAppsSync } from "@/features/cloud/CloudAppsSync";
import { openCloudAppPanel } from "@/features/cloud/open-cloud-app-panel";
import { useCloudApps, type CloudAppsState } from "@/features/cloud/use-cloud-apps";
import { useEmailFeature } from "@/features/email/email-feature";
import { useEmailUnseenCount } from "@/features/email/email-unseen";
import { translateNow, useT } from "@/shared/i18n";
import { showToast } from "@/ui/toast";
import { Icon } from "../../../../desktop-rune/ui/kit";
import { openIndexedView } from "../../../../desktop-rune/ui/apps/open-indexed-view";
import { setViewKind, useIndexedViews, viewKindOf } from "../../../../desktop-rune/ui/apps/view-kind";
import { contextMenu } from "../../../../desktop-rune/ui/chat/context-menu";
import { useViewIcon } from "../../../../desktop-rune/ui/views/ViewRenderer";
import { glyph } from "../icons";
import { useStartChatWith } from "../ask";
import { Dot, GUTTER, rt, TEXT, useRn } from "../rn";
import { topBarOverride } from "../topbar-override";
import { EmptyState } from "./EmptyState";
import { appsShelf, useAppsShelf } from "./apps-shelf";
import { EmailPage } from "./email/EmailPage";
import { emailTarget as emailTargetStore, useEmailTarget } from "./email/email-target";

// packages/mobile's Apps tab (AppsPage): Email at the top, then the account's apps (views kept as
// apps, and its cloud apps), every row in Email's big type with nothing between them, with its
// other views (reports, comparisons and other one-offs) under Views, chosen at the top bar's end,
// or the orbiting empty state. Holding a view moves it between Apps and Views.

const TITLE = rt(28, 700, -1, 34);
const ROW_H = 72;
const ICON = 27;
const EMOJI = rt(30, 400, 0, 38);

const openView = (view: IndexedView) => {
  openIndexedView(view).catch(() => showToast(translateNow("app.apps.viewOpenFailed")));
};

const viewMenuFor = (view: IndexedView) =>
  contextMenu(() => {
    const app = viewKindOf(view) === "app";
    return [[{ label: translateNow("contextMenu.open"), run: () => openView(view) }], [{ label: translateNow(app ? "app.apps.removeView" : "app.apps.addToApps"), run: () => setViewKind(view, app ? "view" : "app") }]];
  });

const AppRow = memo(function AppRow({ id, title, glyphNode, quiet = false, error, disabled = false, onPress, onContextMenu }: { id: string; title: string; glyphNode: ReactNode; quiet?: boolean; error?: string; disabled?: boolean; onPress: () => void; onContextMenu?: ReturnType<typeof contextMenu> }) {
  const c = useRn();
  return (
    <row id={id} role="button" label={title} focusable={!disabled} minH={ROW_H} py={9} gap={16} align="center" pressScale={0.985} onPress={disabled ? undefined : onPress} onContextMenu={onContextMenu}>
      <box w={36} center shrink={false}>
        {glyphNode}
      </box>
      <col grow={1} minW={0} gap={2}>
        <text {...TITLE} color={quiet ? c.textMuted : c.text} maxLines={1}>
          {title}
        </text>
        {error ? (
          <text {...TEXT.listDetail} color={c.danger} maxLines={3}>
            {error}
          </text>
        ) : null}
      </col>
    </row>
  );
});

function ViewRow({ view }: { view: IndexedView }) {
  const c = useRn();
  const icon = useViewIcon(view.icon) ?? glyph("apps");
  return <AppRow id={`phone-view-${view.id.replace(/[^\w-]/gu, "_").slice(-60)}`} title={view.title} glyphNode={<Icon icon={icon} size={ICON} color={c.text} />} onPress={() => openView(view)} onContextMenu={viewMenuFor(view)} />;
}

function EmailEntry({ onPress }: { onPress: () => void }) {
  const c = useRn();
  const t = useT();
  const unseen = useEmailUnseenCount();
  const title = t("email.title");
  return (
    <row id="phone-apps-email" role="button" label={unseen > 0 ? `${title}, ${unseen}` : title} focusable minH={ROW_H} py={9} gap={16} align="center" pressScale={0.985} onPress={onPress}>
      <box w={36} center shrink={false}>
        <Icon icon={glyph("mail")} size={ICON} color={c.text} />
      </box>
      <row grow={1} minW={0} gap={10} align="center">
        <text {...TITLE} color={c.text} maxLines={1} shrink>
          {title}
        </text>
        {unseen > 0 ? <Dot /> : null}
      </row>
      {unseen > 0 ? (
        <text {...TEXT.listTrailing} color={c.textMuted}>
          {unseen > 99 ? "99+" : String(unseen)}
        </text>
      ) : null}
    </row>
  );
}

function AppsList({ state, views, active, bottom, onEmail, topBar }: { state: CloudAppsState; views: readonly IndexedView[] | undefined; active: boolean; bottom: number; onEmail: (() => void) | null; topBar: boolean }) {
  const c = useRn();
  const t = useT();
  const startChatWith = useStartChatWith();
  const shelf = useAppsShelf();
  const hasViews = (views?.length ?? 0) > 0;
  const appViews = useMemo(() => views?.filter((view) => viewKindOf(view) === "app") ?? [], [views]);
  const otherViews = useMemo(() => views?.filter((view) => viewKindOf(view) !== "app") ?? [], [views]);
  const apps = state.phase === "ready" || state.apps.length > 0 ? state.apps : state.phase === "loading" ? null : [];
  const error = state.phase === "error" ? state.error : null;
  const email = onEmail ? <EmailEntry onPress={onEmail} /> : null;
  const empty = state.signedIn && !hasViews && views !== undefined && apps?.length === 0 && !error;
  // The switch shows at the top bar's end once there are views to switch to (Views only has one
  // then; before that Apps is all there is), and not over the Email page.
  const switchable = state.signedIn && hasViews && !empty && topBar;
  useEffect(() => {
    appsShelf.showToggle(switchable);
  }, [switchable]);
  useEffect(() => () => appsShelf.showToggle(false), []);

  if (!state.signedIn) {
    return (
      <col grow={1} minH={0} px={GUTTER}>
        <text {...TEXT.listDetail} color={c.textMuted} pt={14}>
          {t("mobile.sidebar.signedOutHint")}
        </text>
      </col>
    );
  }
  if (empty) {
    return (
      <col grow={1} minH={0}>
        {email ? <col px={GUTTER}>{email}</col> : null}
        <EmptyState id="phone-apps-empty" motif="apps" message={t("mobile.apps.empty")} action={{ label: t("mobile.apps.emptyAction"), onPress: () => startChatWith(t("mobile.apps.emptyActionPrompt")) }} live={active} bottom={bottom} />
      </col>
    );
  }
  const on = hasViews ? shelf : "apps";
  const shown = on === "apps" ? appViews : otherViews;
  const cloud = on === "apps" ? apps : null;
  const emptyShelf = on === "views" ? otherViews.length === 0 : appViews.length === 0 && apps?.length === 0 && !error;
  return (
    <col id="phone-apps-list" role="list" grow={1} minH={0} scrollY px={GUTTER} pb={bottom + 32}>
      <box h={8} />
      {email}
      {emptyShelf ? (
        <text {...TEXT.listDetail} color={c.textMuted} pt={14}>
          {t(on === "views" ? "app.apps.viewsEmptyBody" : "app.apps.emptyBodyWithViews")}
        </text>
      ) : null}
      {shown.map((view) => (
        <ViewRow key={view.id} view={view} />
      ))}
      {error && on === "apps" ? (
        <text role="alert" {...TEXT.listDetail} color={c.danger} py={12}>
          {error}
        </text>
      ) : null}
      {cloud?.map((app) => (
        <AppRow
          key={app.appId}
          id={`phone-app-${app.slug}`}
          title={app.title}
          quiet={app.status !== "ready"}
          error={app.error}
          disabled={app.status !== "ready"}
          glyphNode={
            app.icon ? (
              <text {...EMOJI} maxLines={1}>
                {app.icon}
              </text>
            ) : (
              <Icon icon={glyph("apps")} size={ICON} color={c.text} />
            )
          }
          onPress={() => openCloudAppPanel(app)}
        />
      ))}
    </col>
  );
}

export function AppsPage({ active, bottom }: { active: boolean; bottom: number }) {
  const t = useT();
  const cloudApps = useCloudApps();
  const views = useIndexedViews();
  const emailOn = useEmailFeature();
  const [email, setEmail] = useState(false);
  const [emailSeen, setEmailSeen] = useState(false);
  const showEmail = email && emailOn;
  // A notification or the Inbox opens Email over the list (EmailView then shows the item it's about, if any).
  const emailTarget = useEmailTarget();
  useEffect(() => {
    if (!emailTarget) return;
    setEmail(true);
    if (emailTarget.itemId === null) emailTargetStore.done(null);
  }, [emailTarget]);

  // Email is a page pushed over the list: the top bar titles it and its back button returns.
  useEffect(() => {
    if (!showEmail) {
      topBarOverride.set("apps", null);
      return;
    }
    topBarOverride.set("apps", { title: t("email.title"), back: { label: t("mobile.nav.apps"), onPress: () => setEmail(false) } });
  }, [showEmail, t]);
  useEffect(() => topBarOverride.onReset("apps", () => setEmail(false)), []);
  useEffect(() => {
    if (showEmail) setEmailSeen(true);
  }, [showEmail]);

  return (
    <col w="full" grow={1} minH={0}>
      <col w="full" grow={1} minH={0} hidden={showEmail}>
        <AppsList state={cloudApps} views={views.value} active={active && !showEmail} bottom={bottom} onEmail={emailOn ? () => setEmail(true) : null} topBar={!showEmail} />
      </col>
      {emailSeen && emailOn ? (
        <col id="phone-email-page" absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} hidden={!showEmail} x={showEmail ? 0 : 40} opacity={showEmail ? 1 : 0} motion={{ dur: 0.3, bounce: 0 }}>
          <EmailPage active={active && showEmail} bottom={bottom} />
        </col>
      ) : null}
      <CloudAppsSync state={cloudApps} />
    </col>
  );
}
