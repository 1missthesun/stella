// The release history inside What's New (every release in one scroll, grouped under its day): its
// own module so the release catalogue loads when the dialog opens, not at boot.

import { useCallback, useEffect, useRef, useState } from "react";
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
import { DialogTitle, T } from "../../kit/compat";
import { Icon, Icons, withStroke } from "../../kit";
import { useLocale, useT } from "@/shared/i18n";
import { useWhatsNewSelected } from "@/features/whats-new/whats-new-store";
import { useSelfHostedServer } from "@/platform/backend/server-discovery";
import { useInterfacePreferences } from "@/shared/lib/interface-preferences";
import { prefersReducedMotion } from "@/shared/lib/device-perf";
import { demoPoster } from "./demo-posters.gen";
import { usePublishTimes } from "./publish-times";
import { useTokens } from "../../theme";
import { DEMO_RADIUS, DETAIL_WIDTH, DETAIL_PADDING, useWhatsNew } from "./whats-new.styles";

const PRODUCT_LABEL: Record<StellaReleaseProduct, string> = {
  Mobile: "shell.whatsNew.product.mobile",
  Launcher: "shell.whatsNew.product.launcher",
  Backend: "shell.whatsNew.product.backend",
};

const PANE_ID = "whats-new-scroll";
const itemId = (key: string) => `whats-new-item-${key}`;
/** Days drawn when What's New opens; more are added as the scroll nears its end. */
const FIRST_DAYS = 6;
const MORE_DAYS = 10;
const REVEAL_WITHIN_PX = 1200;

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
  // Until the first size notification, use the dialog's 8pt outer margins, its padding and the
  // frame's hairline so even a narrow opening frame has the right composition.
  const [width, setWidth] = useState(() => Math.min(DETAIL_WIDTH, window.innerWidth - 16 - 2 * DETAIL_PADDING) - 2);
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

/** One release under its day: when it went live, its title, its demo and its notes. */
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
  const chosen = useWhatsNewSelected();
  const releases = withPublishTimes(stellaReleases, usePublishTimes());
  const days = releaseDays(releases);
  // A release opened from its notification is drawn (with every day above it) and scrolled to.
  const chosenDay = chosen ? days.findIndex((day) => day.releases.some((release) => releaseKey(release) === chosen)) : -1;
  const [shown, setShown] = useState(FIRST_DAYS);
  const shownDays = Math.min(days.length, Math.max(shown, chosenDay + 1));
  const chosenShown = chosenDay >= 0 ? chosen : null;

  useEffect(() => {
    if (chosenShown) void stella.engine.scroll.intoView(itemId(chosenShown)).catch(() => {});
    else void stella.engine.scroll.to(PANE_ID, 0, { spring: 0 });
  }, [chosenShown]);

  // Each reveal waits for the scroll to grow past the last one, so a burst of scroll events near
  // the end adds one page, not several.
  const revealedAt = useRef(-1);
  const onScroll = useCallback(
    ({ y, maxY }: { y: number; maxY: number }) => {
      if (shownDays >= days.length || maxY <= revealedAt.current || maxY - y > REVEAL_WITHIN_PX) return;
      revealedAt.current = maxY;
      setShown(shownDays + MORE_DAYS);
    },
    [days.length, shownDays],
  );

  return (
    <col id={PANE_ID} {...s.whatsNewPane} onScroll={onScroll}>
      <col {...s.whatsNewColumn} role="feed" label={t("shell.whatsNew.releases")}>
        <DialogTitle {...s.whatsNewTitle}>{t("shell.whatsNew.title")}</DialogTitle>
        {days.slice(0, shownDays).map((day, index) => (
          <col key={day.key} {...s.whatsNewDay} {...(index > 0 ? s.whatsNewDayAfter : null)}>
            <T w="full" {...s.whatsNewDayTitle}>{releaseDayLabel(day, locale)}</T>
            <col w="full" {...s.whatsNewDayReleases}>
              {day.releases.map((release) => (
                <ReleaseEntry key={releaseKey(release)} release={release} />
              ))}
            </col>
          </col>
        ))}
      </col>
    </col>
  );
};
