// The release history inside What's New (a rail of days, the chosen day's releases together): its
// own module so the release catalogue loads when the dialog opens, not at boot.

import { useEffect, useRef, useState } from "react";
import {
  noteProduct,
  noteText,
  releaseDayLabel,
  releaseDays,
  releaseHeadline,
  releaseDemoUrl,
  releaseKey,
  releaseTimeLabel,
  stellaReleases,
  withPublishTimes,
  type StellaRelease,
  type StellaReleaseDemo,
  type StellaReleaseNote,
  type StellaReleaseProduct,
} from "@stella/contracts/stella-releases";
import { DialogTitle, Press, T, tx } from "../../kit/compat";
import { Icon, Icons, withStroke } from "../../kit";
import { useLocale, useT } from "@/shared/i18n";
import { useWhatsNewSelected, whatsNewDialog } from "@/features/whats-new/whats-new-store";
import { useSelfHostedServer } from "@/platform/backend/server-discovery";
import { useInterfacePreferences } from "@/shared/lib/interface-preferences";
import { prefersReducedMotion } from "@/shared/lib/device-perf";
import { demoPoster } from "./demo-posters.gen";
import { usePublishTimes } from "./publish-times";
import { useTokens } from "../../theme";
import { DEMO_RADIUS, DETAIL_WIDTH, DETAIL_PADDING, RAIL_WIDTH, useWhatsNew } from "./whats-new.styles";

const PRODUCT_LABEL: Record<StellaReleaseProduct, string> = {
  Mobile: "shell.whatsNew.product.mobile",
  Launcher: "shell.whatsNew.product.launcher",
  Backend: "shell.whatsNew.product.backend",
};

const LIST_KEYS = ["ArrowDown", "ArrowUp", "Home", "End"];
const LIST_ID = "whats-new-list";
const PANE_ID = "whats-new-detail";
const dayId = (key: string) => `whats-new-day-${key}`;
const itemId = (key: string) => `whats-new-item-${key}`;

const Notes = ({ notes, variant }: { notes: readonly StellaReleaseNote[]; variant: "highlights" | "more" }) => {
  const s = useWhatsNew();
  const t = useT();
  const text = variant === "highlights" ? s.whatsNewNoteHighlightText : s.whatsNewNoteMoreText;
  return (
    <col w="full" {...(variant === "highlights" ? s.whatsNewNotesHighlights : s.whatsNewNotesMore)} role="list">
      {notes.map((note, index) => {
        const product = noteProduct(note);
        return (
          <row key={index} {...s.whatsNewNote} role="listitem">
            <box {...(variant === "highlights" ? s.whatsNewDotHighlight : s.whatsNewDotMore)} />
            <T {...text}>
              {product ? <T {...s.whatsNewProduct}>{`${t(PRODUCT_LABEL[product])} `}</T> : null}
              {noteText(note)}
            </T>
          </row>
        );
      })}
    </col>
  );
};

const DEMO_ORIGIN = import.meta.env.VITE_STELLA_WEB_URL?.trim() || undefined;
const DEMO_LOAD_TRIES = 3;
/** How long a loaded page has to answer that it's a working demo (not an error page) before it's hidden. */
const DEMO_READY_MS = 4000;

/**
 * A release's short demo: a small page from stella.sh (`packages/website/whats-new-demos`), loaded
 * only while its release is shown. It plays on screen in the app's look, holds still under Reduce
 * motion, and leaves no gap when it can't load.
 */
const ReleaseDemo = ({ demo }: { demo: StellaReleaseDemo }) => {
  const tokens = useTokens();
  const { reduceMotion } = useInterfacePreferences();
  const theme = tokens.dark ? "dark" : "light";
  const reduced = reduceMotion === "on" || (reduceMotion === "system" && prefersReducedMotion());
  const url = releaseDemoUrl(demo, { ...(DEMO_ORIGIN ? { origin: DEMO_ORIGIN } : {}), theme, motion: reduced ? "reduce" : "full" });
  return <DemoFrame key={url} demo={demo} url={`${url}&play=on-show`} theme={theme} reduced={reduced} />;
};

const DemoFrame = ({ demo, url, theme, reduced }: { demo: StellaReleaseDemo; url: string; theme: "dark" | "light"; reduced: boolean }) => {
  const s = useWhatsNew();
  // Until the first size notification, use the dialog's 8pt outer margins, rail,
  // detail padding and hairline so even a narrow opening frame has the right composition.
  const [width, setWidth] = useState(() => Math.min(DETAIL_WIDTH, window.innerWidth - 16 - RAIL_WIDTH - 2 * DETAIL_PADDING) - 2);
  const poster = demoPoster(demo.id, theme, reduced, width);
  const [failed, setFailed] = useState(false);
  const [gone, setGone] = useState(false);
  // A page that never answers (or fails its last load) gives way to its poster, still in place;
  // without one the demo leaves.
  const [stopped, setStopped] = useState(false);
  const giveUp = () => (poster ? setStopped(true) : setGone(true));
  const documentReady = useRef(false);
  const painted = useRef(false);
  const [shown, setShown] = useState(false);
  const readyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(readyTimer.current), []);
  // A frame mounted while its window is still opening (What's New restored at launch) fails once.
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (attempt === 0) return;
    const timer = setTimeout(() => setFailed(false), 600);
    return () => clearTimeout(timer);
  }, [attempt]);
  const frameId = `whats-new-demo-${demo.id}-${attempt}`;
  useEffect(() => {
    if (shown) void stella.engine.webview.post(frameId, { stellaDemo: "show" });
  }, [shown, frameId]);
  if (gone) return null;
  return (
    <box {...s.whatsNewDemo} onSize={({ w }) => setWidth(w - 2)}>
      {/* Keep the actual first frame behind the webview, including the compositor's
          gap between releasing an overlaid cover and presenting the first page surface. */}
      {poster ? <image src={poster} absolute={{ left: 1, top: 1, right: 1, bottom: 1 }} fit="stretch" radius={DEMO_RADIUS - 1} enter={{}} exit={{}} inert /> : null}
      {!failed && !stopped && <webview
        key={attempt}
        id={frameId}
        // Inset by the frame's hairline, which the page would otherwise cover.
        absolute={{ left: 1, top: 1, right: 1, bottom: 1 }}
        corners={[DEMO_RADIUS - 1, DEMO_RADIUS - 1, DEMO_RADIUS - 1, DEMO_RADIUS - 1]}
        url={url}
        label={demo.label}
        transparent
        onLoad={(e) => {
          if (e.phase !== "finished") return;
          // A native webview can finish twice for the same URL. Handshake with
          // each document without restoring the cover over an already visible one.
          void stella.engine.webview.post(frameId, { stellaDemo: "ping" });
          clearTimeout(readyTimer.current);
          if (!documentReady.current) readyTimer.current = setTimeout(() => {
            if (!documentReady.current) giveUp();
          }, DEMO_READY_MS);
        }}
        onMessage={(m) => {
          const phase = (m.data as { stellaDemo?: unknown } | null)?.stellaDemo;
          if (phase === "ready") {
            // A clipped or offscreen page can answer ping while its frame callbacks
            // are suspended. Keep it mounted behind the poster until it can paint.
            documentReady.current = true;
            clearTimeout(readyTimer.current);
            void stella.engine.webview.post(frameId, { stellaDemo: "prepare" });
            return;
          }
          if (phase !== "painted") return;
          if (painted.current) void stella.engine.webview.post(frameId, { stellaDemo: "show" });
          documentReady.current = true;
          painted.current = true;
          clearTimeout(readyTimer.current);
          setShown(true);
        }}
        onError={() => {
          documentReady.current = false;
          painted.current = false;
          setShown(false);
          clearTimeout(readyTimer.current);
          if (attempt + 1 < DEMO_LOAD_TRIES) {
            setFailed(true);
            setAttempt(attempt + 1);
          } else giveUp();
        }}
      />}
      {/* A cover: the pointer and wheel stay with the notes, as the site's frame takes none, and it
          hides the page until it has painted its first frame. It stops a point short of the page's
          bottom edge while it covers: the engine hides a native view that one element covers
          entirely, and a hidden page draws no frames to report. That row is the page's own
          background, the cover's colour. */}
      <box absolute={{ left: 1, top: 1, right: 1, bottom: shown || stopped ? 1 : 2 }} {...(!shown ? { fill: s.whatsNewDemo.fill, radius: DEMO_RADIUS - 1, clip: DEMO_RADIUS - 1 } : {})}>
        {!shown && poster ? <image src={poster} absolute={{ left: 0, top: 0, right: 0, bottom: stopped ? 0 : -1 }} fit="stretch" radius={DEMO_RADIUS - 1} enter={{}} exit={{}} inert /> : null}
      </box>
    </box>
  );
};

/**
 * On Linux a web frame is a Wayland subsurface on the engine's own connection, and before engine
 * feature `webview-sync-safe` NVIDIA's explicit sync made the first page shown a protocol error
 * that closed that connection: opening a release with a demo took Stella down. Older engines on
 * Linux get the notes without demos.
 */
const DEMO_FRAMES_SAFE =
  typeof process === "undefined" ||
  process.platform !== "linux" ||
  (process.env.STELLA_RUNE_ENGINE_FEATURES ?? "").split(/[\s,]+/).includes("webview-sync-safe");

const MoreNotes = ({ notes }: { notes: readonly StellaReleaseNote[] }) => {
  const s = useWhatsNew();
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <col {...s.whatsNewMore}>
      <row
        role="button"
        label={t("shell.whatsNew.moreInRelease")}
        focusable
        expanded={open}
        hoverGroup
        {...s.whatsNewMoreToggle}
        onPress={() => setOpen((value) => !value)}
      >
        <T {...s.whatsNewMoreTitle}>{t("shell.whatsNew.moreInRelease")}</T>
        <T {...s.whatsNewMoreCount}>{String(notes.length)}</T>
        <box shrink={false} rotate={open ? Math.PI : 0} motion={{ dur: 0.2, bounce: 0 }}>
          <Icon icon={withStroke(Icons.stella.ChevronDown, 2)} size={13} color={s.whatsNewMoreCount.color} />
        </box>
      </row>
      {open ? (
        <col w="full" pt={6} enter={{ opacity: 0, dur: 0.2, bounce: 0 }} exit={{ opacity: 0, dur: 0.16, bounce: 0 }}>
          <Notes notes={notes} variant="more" />
        </col>
      ) : null}
    </col>
  );
};

/** One release in its day's pane: when it went live, its title, its demo and its notes. */
const ReleaseEntry = ({ release }: { release: StellaRelease }) => {
  const s = useWhatsNew();
  const locale = useLocale();
  const highlights = release.highlights ?? [];
  const more = release.more ?? [];
  const demos = useSelfHostedServer() || !DEMO_FRAMES_SAFE ? [] : (release.demos ?? []);
  const time = releaseTimeLabel(release, locale);
  return (
    <col id={itemId(releaseKey(release))} w="full" {...s.whatsNewRelease}>
      {time ? <T {...s.whatsNewReleaseTime}>{time}</T> : null}
      <T w="full" {...s.whatsNewReleaseTitle}>{releaseHeadline(release)}</T>
      {demos.map((demo) => (
        <ReleaseDemo key={`${releaseKey(release)}:${demo.id}`} demo={demo} />
      ))}
      {highlights.length > 0 ? <Notes notes={highlights} variant="highlights" /> : null}
      {more.length > 0 ? highlights.length > 0 ? <MoreNotes notes={more} /> : <Notes notes={more} variant="more" /> : null}
    </col>
  );
};

export const ReleaseHistory = () => {
  const s = useWhatsNew();
  const t = useT();
  const locale = useLocale();
  // A day's key (chosen on the rail) or a release's (opened from its notification).
  const chosen = useWhatsNewSelected();
  const releases = withPublishTimes(stellaReleases, usePublishTimes());
  const days = releaseDays(releases);
  const selected =
    days.find((day) => day.key === chosen || day.releases.some((release) => releaseKey(release) === chosen)) ?? days[0];
  const selectedKey = selected?.key ?? null;
  // The release to bring into view in the pane: the one opened, unless it leads its day.
  const target = selected && chosen && chosen !== selected.key && releaseKey(selected.releases[0]!) !== chosen ? chosen : null;
  const firstRender = useRef(true);

  useEffect(() => {
    if (target) void stella.engine.scroll.intoView(itemId(target)).catch(() => {});
    else void stella.engine.scroll.to(PANE_ID, 0, { spring: 0 });
  }, [selectedKey, target]);

  useEffect(() => {
    if (!selectedKey) return;
    if (firstRender.current) {
      firstRender.current = false;
      void stella.engine.focus(dayId(selectedKey));
    }
    void stella.engine.scroll.intoView(dayId(selectedKey));
  }, [selectedKey]);

  const move = (key: string) => {
    if (!selected) return;
    const index = days.indexOf(selected);
    const next = days[{ ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: days.length - 1 }[key] ?? -1];
    if (!next) return;
    whatsNewDialog.select(next.key);
    void stella.engine.focus(dayId(next.key), true);
  };

  return (
    <row {...s.whatsNew}>
      <col {...s.whatsNewRail} role="navigation" label={t("shell.whatsNew.releases")}>
        <DialogTitle {...s.whatsNewTitle}>{t("shell.whatsNew.title")}</DialogTitle>
        <col id={LIST_ID} w="full" {...s.whatsNewList} role="tablist" keys={LIST_KEYS} onKey={({ key }) => move(key)}>
          {days.map((day) => {
            const active = day.key === selectedKey;
            const date = releaseDayLabel(day, locale, "short");
            const titles = day.releases.map(releaseHeadline).join(" · ");
            return (
              <Press
                key={day.key}
                id={dayId(day.key)}
                role="tab"
                selected={active}
                label={`${date}: ${titles}`}
                tabIndex={active ? 0 : -1}
                {...s.whatsNewItem}
                {...(active ? s.whatsNewItemActive : null)}
                onPress={() => whatsNewDialog.select(day.key)}
              >
                <col w="full" gap={2}>
                  <T w="full" {...tx(s.whatsNewItem, active ? s.whatsNewItemActive : null)} {...s.whatsNewItemTitle}>{date}</T>
                  <T w="full" {...s.whatsNewItemDate} {...(active ? s.whatsNewItemDateActive : null)}>{titles}</T>
                </col>
              </Press>
            );
          })}
        </col>
      </col>
      <col id={PANE_ID} role="tabpanel" {...s.whatsNewPane}>
        {selected ? (
          <col {...s.whatsNewDetail}>
            <T w="full" {...s.whatsNewDayTitle}>{releaseDayLabel(selected, locale)}</T>
            {selected.releases.map((release, index) => (
              <col key={releaseKey(release)} w="full">
                {index > 0 ? <box {...s.whatsNewDivider} /> : null}
                <ReleaseEntry release={release} />
              </col>
            ))}
          </col>
        ) : null}
      </col>
    </row>
  );
};
