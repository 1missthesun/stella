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
import { fontSize } from "../../../../desktop-rune/ui/theme";
import { useStartChatWith } from "../ask";
import { Dot, GUTTER, rt, TEXT, useRn } from "../kit";
import { topBarOverride } from "../topbar-override";
import { EmptyState } from "./EmptyState";
import { MusicLibraryList, MusicSection } from "../../../../desktop-rune/ui/shell/sidebar-sections/MusicSection";
import { EmailPage } from "./email/EmailPage";
import { emailTarget as emailTargetStore, useEmailTarget } from "./email/email-target";

// packages/mobile's Apps tab (AppsPage): Email and Music at the top, then the account's apps (views kept as
// apps, and its cloud apps), every row in Email's big type with nothing between them, or the
// orbiting empty state. Other views (reports, comparisons, one-offs) live in the Files tab;
// holding an app here moves it back there.

const TITLE = TEXT.rowLabel;
const ROW_H = 56;
const ICON = 22;
const EMOJI = rt(fontSize["2xl"], 400, 0, 26);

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
    <row id={id} role="button" label={title} focusable={!disabled} minH={ROW_H} py={9} gap={14} align="center" pressScale={0.985} onPress={disabled ? undefined : onPress} onContextMenu={onContextMenu}>
      <box w={28} center shrink={false}>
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
      <Icon icon={glyph("chevron-right")} size={15} color={c.textWeaker} />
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
    <row id="phone-apps-email" role="button" label={unseen > 0 ? `${title}, ${unseen}` : title} focusable minH={ROW_H} py={9} gap={14} align="center" pressScale={0.985} onPress={onPress}>
      <box w={28} center shrink={false}>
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
      <Icon icon={glyph("chevron-right")} size={15} color={c.textWeaker} />
    </row>
  );
}

function MusicEntry({ onPress }: { onPress: () => void }) {
  const c = useRn();
  const t = useT();
  return <AppRow id="phone-apps-music" title={t("music.title")} glyphNode={<Icon icon={glyph("music")} size={ICON} color={c.text} />} onPress={onPress} />;
}

function AppsList({ state, views, active, bottom, onEmail, onMusic }: { state: CloudAppsState; views: readonly IndexedView[] | undefined; active: boolean; bottom: number; onEmail: (() => void) | null; onMusic: () => void }) {
  const c = useRn();
  const t = useT();
  const startChatWith = useStartChatWith();
  const appViews = useMemo(() => views?.filter((view) => viewKindOf(view) === "app") ?? [], [views]);
  const apps = state.phase === "ready" || state.apps.length > 0 ? state.apps : state.phase === "loading" ? null : [];
  const error = state.phase === "error" ? state.error : null;
  const email = (
    <>
      {onEmail ? <EmailEntry onPress={onEmail} /> : null}
      <MusicEntry onPress={onMusic} />
    </>
  );
  const empty = state.signedIn && views !== undefined && appViews.length === 0 && apps?.length === 0 && !error;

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
        <col px={GUTTER}>{email}</col>
        <EmptyState id="phone-apps-empty" motif="apps" message={t("mobile.apps.empty")} action={{ label: t("mobile.apps.emptyAction"), onPress: () => startChatWith(t("mobile.apps.emptyActionPrompt")) }} live={active} bottom={bottom} />
      </col>
    );
  }
  return (
    <col id="phone-apps-list" role="list" grow={1} minH={0} scrollY px={GUTTER} pb={bottom + 32}>
      <box h={8} />
      {email}
      {appViews.map((view) => (
        <ViewRow key={view.id} view={view} />
      ))}
      {error ? (
        <text role="alert" {...TEXT.listDetail} color={c.danger} py={12}>
          {error}
        </text>
      ) : null}
      {apps?.map((app) => (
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
  // Music, like Email, is a page pushed over the list. Once opened it stays mounted, so a song goes
  // on playing when you go back to the list, to another tab, or out of the app.
  const [musicOpen, setMusicOpen] = useState(false);
  const [musicSeen, setMusicSeen] = useState(false);
  const showMusic = musicOpen && !showEmail;
  // The Music library is a page pushed over Music, as a folder is in Files; picking a song plays it and comes back.
  const [musicLibrary, setMusicLibrary] = useState(false);
  const showMusicLibrary = showMusic && musicLibrary;
  // A notification or the Inbox opens Email over the list (EmailView then shows the item it's about, if any).
  const emailTarget = useEmailTarget();
  useEffect(() => {
    if (!emailTarget) return;
    setEmail(true);
    if (emailTarget.itemId === null) emailTargetStore.done(null);
  }, [emailTarget]);

  // Email and Music are pages pushed over the list: the top bar titles them and its back button returns.
  useEffect(() => {
    if (showEmail) {
      topBarOverride.set("apps", { title: t("email.title"), back: { label: t("mobile.nav.apps"), onPress: () => setEmail(false) } });
    } else if (showMusicLibrary) {
      topBarOverride.set("apps", { title: t("music.library"), back: { label: t("music.title"), onPress: () => setMusicLibrary(false) } });
    } else if (showMusic) {
      topBarOverride.set("apps", { title: t("music.title"), back: { label: t("mobile.nav.apps"), onPress: () => setMusicOpen(false) } });
    } else {
      topBarOverride.set("apps", null);
    }
  }, [showEmail, showMusic, showMusicLibrary, t]);
  useEffect(
    () =>
      topBarOverride.onReset("apps", () => {
        setEmail(false);
        setMusicOpen(false);
        setMusicLibrary(false);
      }),
    [],
  );
  useEffect(() => {
    if (showEmail) setEmailSeen(true);
  }, [showEmail]);
  useEffect(() => {
    if (showMusic) setMusicSeen(true);
  }, [showMusic]);

  return (
    <col w="full" grow={1} minH={0}>
      <col w="full" grow={1} minH={0} hidden={showEmail || showMusic}>
        <AppsList state={cloudApps} views={views.value} active={active && !showEmail && !showMusic} bottom={bottom} onEmail={emailOn ? () => setEmail(true) : null} onMusic={() => setMusicOpen(true)} />
      </col>
      {musicSeen ? (
        <col id="phone-music-page" absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} hidden={!showMusic} x={showMusic ? 0 : 40} opacity={showMusic ? 1 : 0} motion={{ dur: 0.3, bounce: 0 }} pb={bottom}>
          <col w="full" grow={1} minH={0} hidden={showMusicLibrary}>
            <MusicSection active={active && showMusic && !showMusicLibrary} onOpenLibrary={() => setMusicLibrary(true)} />
          </col>
          <col id="phone-music-library" absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} hidden={!showMusicLibrary} x={showMusicLibrary ? 0 : 40} opacity={showMusicLibrary ? 1 : 0} motion={{ dur: 0.3, bounce: 0 }}>
            <col w="full" grow={1} minH={0} scrollY px={GUTTER - 12} pt={8} pb={32}>
              <MusicLibraryList onPicked={() => setMusicLibrary(false)} />
            </col>
          </col>
        </col>
      ) : null}
      {emailSeen && emailOn ? (
        <col id="phone-email-page" absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} hidden={!showEmail} x={showEmail ? 0 : 40} opacity={showEmail ? 1 : 0} motion={{ dur: 0.3, bounce: 0 }}>
          <EmailPage active={active && showEmail} bottom={bottom} />
        </col>
      ) : null}
      <CloudAppsSync state={cloudApps} />
    </col>
  );
}
