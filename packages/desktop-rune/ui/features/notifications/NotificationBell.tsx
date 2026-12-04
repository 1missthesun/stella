import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useLocale, useT } from "@/shared/i18n";
import {
  clearNotifications,
  dismissNotification,
  endNotificationToast,
  openNotificationLink,
  runNotificationAction,
  setNotificationPanelOpen,
  useIsNotificationRunning,
  useNotificationPanelOpen,
  useNotifications,
  useNotificationToast,
  useUnseenNotificationCount,
  type AppNotification,
  type NotificationKind,
} from "@/features/notifications/notification-store";
import { useWindowFocus } from "@/shared/hooks/use-window-focus";
import { EmptyState, Icons, type IconData } from "../../kit";
import { BODY_TEXT } from "../../kit/compat";
import { useViewport } from "../../kit/viewport";
import { derive, fontSize, layer, mix, mixOklch, radius, useTokens } from "../../theme";
import { GroupIcon, Panel, TopbarButton } from "../../shell/topbar/chrome";

const KIND_ICON: Record<NotificationKind, IconData> = {
  "device-change": Icons.stella.Download,
  update: Icons.stella.RotateCcw,
  email: Icons.stella.Mail,
  "sign-in": Icons.stella.LogIn,
  plan: Icons.stella.Lock,
  problem: Icons.stella.AlertCircle,
  info: Icons.stella.Bell,
};

const TOAST_MS = 6000;
const TOAST_LEAVE_MS = 200;
/** The toast hangs 4px under the top bar (the bell's bottom sits 6px above the bar's) and juts 6px past the bell's right edge. */
const TOAST_GAP = 10;
const TOAST_OUTSET = 6;
const CLEAR_CONFIRM_MS = 4000;
const PANEL_INSET = 32;
const PANEL_GUTTER = 16;
const ROW_INSET = PANEL_INSET - PANEL_GUTTER;

const body = (size: number, weight: number, lineHeight = size * BODY_TEXT.lh, em = 0) => ({ family: BODY_TEXT.family, size, weight, lineHeight, tracking: size * em });
const HEAD = body(fontSize.base, 600, undefined, -0.01);
const TITLE = body(fontSize.base, 600, fontSize.base * 1.35);
const DETAIL = body(fontSize.sm, 400, fontSize.sm * 1.4);
const TIME = body(fontSize.xs, 400);
const BUTTON = body(fontSize.sm, 500, 22);
const MORE = body(fontSize.sm, 500, 20);
const GROUP = body(fontSize.xs, 500, fontSize.xs * 1.3);

let toastSpace = 0;
const toastSpaceListeners = new Set<() => void>();
const setToastSpace = (next: number) => {
  if (next === toastSpace) return;
  toastSpace = next;
  for (const listener of toastSpaceListeners) listener();
};

/** The room the notification toast takes under the top bar; the app's toast stack starts below it. */
export const useNotificationToastSpace = (): number =>
  useSyncExternalStore(
    (listener) => {
      toastSpaceListeners.add(listener);
      return () => toastSpaceListeners.delete(listener);
    },
    () => toastSpace,
  );

const PANEL_WINDOW_THRESHOLD = 24;
const PANEL_OVERSCAN_PX = 380;
const PANEL_MARGIN_PX = 120;
const EST_NOTIF_ROW_H = 82;
const EST_EARLIER_HEAD_H = 32;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const MAX_CLOCK_DELAY_MS = 30 * MINUTE_MS;

const currentTzKey = (now: number): string => {
  let tz = "";
  try {
    tz = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
  } catch {}
  return `${tz}|${new Date(now).getTimezoneOffset()}`;
};

type NotifFormatters = {
  relative: Intl.RelativeTimeFormat;
  sameYear: Intl.DateTimeFormat;
  otherYear: Intl.DateTimeFormat;
  full: Intl.DateTimeFormat;
};

let cachedFormatterKey = "";
let cachedFormatters: NotifFormatters | null = null;

const getFormatters = (locale: string, tzKey: string): NotifFormatters => {
  const key = `${locale}|${tzKey}`;
  if (cachedFormatters && cachedFormatterKey === key) return cachedFormatters;
  cachedFormatterKey = key;
  cachedFormatters = {
    relative: new Intl.RelativeTimeFormat(locale, { numeric: "auto" }),
    sameYear: new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }),
    otherYear: new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }),
    full: new Intl.DateTimeFormat(locale, { dateStyle: "full", timeStyle: "short" }),
  };
  return cachedFormatters;
};

const startOfDay = (time: number) => {
  const date = new Date(time);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
};

const nextNotifTickDelayMs = (items: readonly AppNotification[], now: number): number | null => {
  if (items.length === 0) return null;
  const dayStart = startOfDay(now);
  const nextMidnight = dayStart + 24 * HOUR_MS;
  let minDelay = Number.POSITIVE_INFINITY;
  for (const item of items) {
    const age = now - item.createdAt;
    if (age < HOUR_MS) {
      const rem = ((age - 30_000) % MINUTE_MS + MINUTE_MS) % MINUTE_MS;
      minDelay = Math.min(minDelay, Math.max(1_000, MINUTE_MS - rem + 250));
    } else if (item.createdAt >= dayStart) {
      const rem = age % HOUR_MS;
      minDelay = Math.min(minDelay, Math.max(5_000, Math.min(HOUR_MS - rem + 500, nextMidnight - now + 1_000)));
    }
  }
  if (!Number.isFinite(minDelay)) return null;
  return Math.min(minDelay, MAX_CLOCK_DELAY_MS);
};

const useNotificationClock = (items: readonly AppNotification[]) => {
  const [clock, setClock] = useState(() => {
    const now = Date.now();
    return { now, tzKey: currentTzKey(now) };
  });
  useEffect(() => {
    let timer: number | null = null;
    const isVisible = () => typeof document === "undefined" || document.visibilityState === "visible";
    const schedule = (current: number) => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      if (!isVisible()) return;
      const delay = nextNotifTickDelayMs(items, current);
      if (delay === null) return;
      timer = window.setTimeout(() => {
        timer = null;
        const next = Date.now();
        setClock({ now: next, tzKey: currentTzKey(next) });
        schedule(next);
      }, delay);
    };
    const now = Date.now();
    const tzKey = currentTzKey(now);
    setClock((prev) => (Math.abs(now - prev.now) < 1_000 && prev.tzKey === tzKey ? prev : { now, tzKey }));
    schedule(now);
    const onWake = () => {
      if (!isVisible()) {
        if (timer !== null) {
          window.clearTimeout(timer);
          timer = null;
        }
        return;
      }
      const next = Date.now();
      setClock({ now: next, tzKey: currentTzKey(next) });
      schedule(next);
    };
    document.addEventListener("visibilitychange", onWake);
    window.addEventListener("focus", onWake);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onWake);
      window.removeEventListener("focus", onWake);
    };
  }, [items]);
  return clock;
};

const whenText = (
  t: ReturnType<typeof useT>,
  formatters: NotifFormatters,
  date: number,
  now: number,
  todayStart: number,
  nowYear: number,
) => {
  const minutes = Math.round((date - now) / MINUTE_MS);
  if (minutes > -1) return t("shell.notifications.justNow");
  if (Math.abs(minutes) < 60) return formatters.relative.format(minutes, "minute");
  if (date >= todayStart) return formatters.relative.format(Math.round(minutes / 60), "hour");
  const sameYear = new Date(date).getFullYear() === nowYear;
  return (sameYear ? formatters.sameYear : formatters.otherYear).format(date);
};

function looks(t: ReturnType<typeof useTokens>) {
  return derive(t, "notifications", (t) => ({
    iconFill: mixOklch(t.c.foreground, 6, "transparent"),
    iconFillRead: mixOklch(t.c.foreground, 4, "transparent"),
    closeHover: mixOklch(t.c.foreground, 8, "transparent"),
    primaryHover: mix(t.c.foreground, 10, t.c.ring),
    interactiveForeground: t.c.interactiveForeground,
  }));
}

function RowButton({ id, label, primary, disabled, strong, onPress }: { id: string; label: string; primary?: boolean; disabled?: boolean; strong?: boolean; onPress: () => void }) {
  const t = useTokens();
  const l = looks(t);
  return (
    <box
      id={id}
      role="button"
      focusable={!disabled}
      disabled={disabled}
      px={primary ? 11 : 6}
      mx={primary ? 0 : -6}
      h={22}
      center
      radius={999}
      fill={primary ? t.c.ring : undefined}
      hover={primary && !disabled ? l.primaryHover : undefined}
      hoverGroup
      opacity={disabled ? 0.55 : 1}
      focusRing={{ width: 2, offset: 0, color: t.c.ring, radius: 999 }}
      onPress={disabled ? undefined : onPress}
    >
      <text {...BUTTON} nowrap color={primary ? l.interactiveForeground : strong ? t.c.textStrong : t.c.textWeak} hoverColor={primary || disabled ? undefined : t.c.textStrong}>{label}</text>
    </box>
  );
}

function CloseButton({ id, label, onPress, visible = true }: { id: string; label: string; onPress?: () => void; visible?: boolean }) {
  const tk = useTokens();
  const l = looks(tk);
  return (
    <box id={id} role="button" label={label} title={label} w={22} h={22} radius={6} center hover={l.closeHover} hoverGroup opacity={visible ? 1 : 0} motion={{ dur: 0.12 }} onPress={onPress}>
      <GroupIcon icon={Icons.stella.X} size={13} color={tk.c.textWeak} hoverColor={tk.c.textStrong} />
    </box>
  );
}

const NotificationRow = memo(function NotificationRow({
  item,
  variant,
  now,
  tzKey,
  todayStart,
  nowYear,
  onClose,
}: {
  item: AppNotification;
  variant: "panel" | "toast";
  now?: number;
  tzKey?: string;
  todayStart?: number;
  nowYear?: number;
  onClose?: () => void;
}) {
  const t = useT();
  const tk = useTokens();
  const l = looks(tk);
  const locale = useLocale();
  const [hovered, setHovered] = useState(false);
  const [focusWithin, setFocusWithin] = useState(false);
  const running = useIsNotificationRunning(item.id);
  const busy = running || item.busy === true;
  const actions = (item.actions ?? []).filter((action) => variant === "panel" || !action.panelOnly);
  const more = item.more;
  const panel = variant === "panel";
  const unread = panel && item.unread === true;
  const title = panel && !unread ? { ...TITLE, weight: 500 } : TITLE;
  const formatters = panel ? getFormatters(locale, tzKey ?? "") : null;
  return (
    <row
      id={`notification-${variant}-${item.id}`}
      w="full"
      gap={10}
      {...(panel ? { py: 12, px: ROW_INSET } : { pad: 10 })}
      align="start"
      minW={0}
      onHover={panel ? setHovered : undefined}
      onFocusWithin={panel ? setFocusWithin : undefined}
    >
      {unread ? <box absolute={{ top: 23, left: 0 }} w={6} h={6} radius={3} fill={tk.c.ring} inert /> : null}
      <box w={28} h={28} radius={8} center shrink={false} fill={panel && !unread ? l.iconFillRead : l.iconFill}>
        <GroupIcon icon={KIND_ICON[item.kind]} size={15} strokeWidth={1.9} color={tk.c.textWeak} />
      </box>
      <col grow={1} shrink minW={0}>
        <text {...title} pr={panel ? 22 : 0} color={tk.c.textStrong} selectable label={unread ? `${t("shell.notifications.unread")}, ${item.title}` : undefined}>{item.title}</text>
        {more ? (
          <row mt={2} gap={8} align="end" minW={0}>
            {item.detail ? <text {...DETAIL} grow={1} shrink minW={0} truncate nowrap color={tk.c.textWeak}>{item.detail}</text> : null}
            <box
              id={`notification-more-${variant}-${item.id}`}
              role="button"
              px={6}
              mr={-6}
              radius={999}
              shrink={false}
              hover={l.closeHover}
              focusRing={{ width: 2, offset: 0, color: tk.c.ring, radius: 999 }}
              onPress={() => {
                if (variant === "toast") onClose?.();
                else setNotificationPanelOpen(false);
                openNotificationLink(item.id, more);
              }}
            >
              <text {...MORE} nowrap color={tk.c.textStrong}>{more.label}</text>
            </box>
          </row>
        ) : item.detail ? (
          <text {...DETAIL} mt={2} color={tk.c.textWeak} maxLines={3}>{item.detail}</text>
        ) : null}
        {panel || actions.length > 0 ? (
          <row {...(actions.length > 0 ? { mt: 8, minH: 22 } : { mt: 4 })} gap={10} align="center" justify={panel ? "between" : "end"}>
            {panel && formatters && now !== undefined ? (
              <text {...TIME} color={tk.c.textWeak} truncate nowrap shrink minW={0} title={formatters.full.format(item.createdAt)}>
                {whenText(t, formatters, item.createdAt, now, todayStart ?? startOfDay(now), nowYear ?? new Date(now).getFullYear())}
              </text>
            ) : null}
            {actions.length > 0 ? (
              <row gap={12} align="center" shrink={false}>
                {actions.map((action) => (
                  <RowButton
                    key={action.label}
                    id={`notification-action-${variant}-${item.id}-${action.label}`}
                    label={busy && action.primary && item.busyLabel ? item.busyLabel : action.label}
                    primary={action.primary}
                    disabled={busy || action.disabled}
                    onPress={() => {
                      if (variant === "toast") onClose?.();
                      void runNotificationAction(item.id, action);
                    }}
                  />
                ))}
              </row>
            ) : null}
          </row>
        ) : null}
      </col>
      {panel ? (
        <box absolute={{ top: 10, right: ROW_INSET - 4 }}>
          <CloseButton id={`notification-dismiss-${item.id}`} label={t("shell.notifications.dismiss")} visible={hovered || focusWithin} onPress={() => dismissNotification(item.id)} />
        </box>
      ) : (
        <box mt={-2} mr={-4} shrink={false}>
          <CloseButton id={`notification-toast-close-${item.id}`} label={t("shell.notifications.later")} onPress={onClose} />
        </box>
      )}
    </row>
  );
});

function NotificationToast({ align = "end" }: { align?: "start" | "end" }) {
  const item = useNotificationToast();
  const tk = useTokens();
  const toastW = useViewport((w) => Math.min(340, w - 16), item !== null);
  const windowFocused = useWindowFocus();
  const [held, setHeld] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const remaining = useRef(TOAST_MS);
  const id = item?.id ?? null;

  useEffect(() => {
    remaining.current = TOAST_MS;
    setLeaving(false);
    setHeld(false);
  }, [id]);

  const leave = () => {
    if (!id) return;
    setLeaving(true);
    window.setTimeout(() => endNotificationToast(id), TOAST_LEAVE_MS);
  };
  const leaveRef = useRef(leave);
  leaveRef.current = leave;

  const paused = held || !windowFocused || leaving;
  useEffect(() => {
    if (!id || paused) return;
    const started = performance.now();
    const timer = window.setTimeout(() => leaveRef.current(), remaining.current);
    return () => {
      window.clearTimeout(timer);
      remaining.current = Math.max(1200, remaining.current - (performance.now() - started));
    };
  }, [id, paused]);

  useEffect(() => {
    if (!id) setToastSpace(0);
    return () => setToastSpace(0);
  }, [id]);

  if (!item) return null;
  return (
    <col
      id="notification-toast"
      key={item.id}
      role="status"
      anchor={{ to: "notification-bell", side: "bottom", align, gap: TOAST_GAP }}
      x={align === "start" ? -TOAST_OUTSET : TOAST_OUTSET}
      raise={layer.toast}
      w={toastW}
      radius={radius.lg}
      border={tk.c.borderBase}
      fill={tk.c.overlayTop}
      gradient={tk.gradient.overlay}
      shadows={tk.shadow.overlay}
      pad={1}
      noWindowDrag
      origin={[align === "start" ? 0 : 1, 0]}
      enter={{ opacity: 0, y: -6, scale: 0.98, dur: 0.18 }}
      opacity={leaving ? 0 : 1}
      y={leaving ? -6 : 0}
      scale={leaving ? 0.96 : 1}
      motion={{ dur: 0.2 }}
      onHover={setHeld}
      onFocusWithin={setHeld}
      onSize={(r) => setToastSpace(Math.round(r.h) + 8)}
    >
      <NotificationRow item={item} variant="toast" onClose={leave} />
    </col>
  );
}

function ClearAllButton() {
  const t = useT();
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    if (!confirming) return;
    const timer = window.setTimeout(() => setConfirming(false), CLEAR_CONFIRM_MS);
    return () => window.clearTimeout(timer);
  }, [confirming]);
  return (
    <RowButton
      id="notification-clear"
      strong={confirming}
      label={confirming ? t("shell.notifications.clearConfirm") : t("shell.notifications.clear")}
      onPress={() => {
        if (!confirming) {
          setConfirming(true);
          return;
        }
        setConfirming(false);
        clearNotifications();
      }}
    />
  );
}

const findOffsetIndex = (offsets: readonly number[], target: number): number => {
  let lo = 0;
  let hi = offsets.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (offsets[mid]! <= target) lo = mid;
    else hi = mid - 1;
  }
  return lo;
};

function NotificationPanelContent() {
  const t = useT();
  const tk = useTokens();
  const items = useNotifications();
  const { ordered, unreadCount } = useMemo(() => {
    const unreadItems: AppNotification[] = [];
    const readItems: AppNotification[] = [];
    for (const item of items) {
      if (item.unread) unreadItems.push(item);
      else readItems.push(item);
    }
    return {
      unreadCount: unreadItems.length,
      ordered: unreadItems.length > 0 ? [...unreadItems, ...readItems] : items,
    };
  }, [items]);

  const windowed = ordered.length > PANEL_WINDOW_THRESHOLD;
  const scrollYRef = useRef(0);
  const viewHRef = useRef(440);
  const heightsRef = useRef<Map<string, number>>(new Map());
  const [measureVersion, setMeasureVersion] = useState(0);
  const [range, setRange] = useState<[number, number]>([0, 14]);
  const measureTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (measureTimerRef.current !== null) clearTimeout(measureTimerRef.current);
    },
    [],
  );

  const { offsets, totalHeight } = useMemo(() => {
    if (!windowed || ordered.length === 0) return { offsets: [] as number[], totalHeight: 0 };
    void measureVersion;
    const pos = new Array<number>(ordered.length);
    const heights = heightsRef.current;
    let y = 0;
    for (let i = 0; i < ordered.length; i++) {
      pos[i] = y;
      const item = ordered[i]!;
      const earlierStart = i > 0 && i === unreadCount;
      const h = heights.get(item.id) ?? (EST_NOTIF_ROW_H + (earlierStart ? EST_EARLIER_HEAD_H : 0));
      y += h;
    }
    return { offsets: pos, totalHeight: y };
  }, [windowed, ordered, unreadCount, measureVersion]);

  const offsetsRef = useRef(offsets);
  offsetsRef.current = offsets;
  const lenRef = useRef(ordered.length);
  lenRef.current = ordered.length;

  const syncWindow = useCallback((force = false) => {
    const pos = offsetsRef.current;
    const len = lenRef.current;
    if (len === 0 || pos.length === 0) return;
    const scrollY = scrollYRef.current;
    const viewH = viewHRef.current > 0 ? viewHRef.current : 440;
    const needStart = findOffsetIndex(pos, Math.max(0, scrollY - PANEL_MARGIN_PX));
    const needEnd = Math.min(len - 1, findOffsetIndex(pos, scrollY + viewH + PANEL_MARGIN_PX) + 1);
    setRange((prev) => {
      if (!force && prev[0] <= needStart && prev[1] >= needEnd && prev[1] < len) {
        return prev;
      }
      const start = findOffsetIndex(pos, Math.max(0, scrollY - PANEL_OVERSCAN_PX));
      const end = Math.min(len - 1, findOffsetIndex(pos, scrollY + viewH + PANEL_OVERSCAN_PX) + 1);
      return prev[0] === start && prev[1] === end ? prev : [start, end];
    });
  }, []);

  useEffect(() => {
    if (windowed) syncWindow(true);
  }, [windowed, offsets, syncWindow]);

  const startIdx = windowed ? Math.max(0, Math.min(range[0], Math.max(0, ordered.length - 1))) : 0;
  const endIdx = windowed ? Math.max(startIdx, Math.min(range[1], Math.max(0, ordered.length - 1))) : Math.max(0, ordered.length - 1);
  const visibleItems = useMemo(
    () => (ordered.length === 0 ? ordered : windowed ? ordered.slice(startIdx, endIdx + 1) : ordered),
    [ordered, windowed, startIdx, endIdx],
  );
  const clock = useNotificationClock(visibleItems);
  const todayStart = useMemo(() => startOfDay(clock.now), [clock.now]);
  const nowYear = useMemo(() => new Date(clock.now).getFullYear(), [clock.now]);

  const topSpacer = windowed && ordered.length > 0 ? (offsets[startIdx] ?? 0) : 0;
  const lastVisible = windowed && ordered.length > 0 ? ordered[endIdx] : undefined;
  const lastH =
    lastVisible
      ? (heightsRef.current.get(lastVisible.id) ?? (EST_NOTIF_ROW_H + (endIdx > 0 && endIdx === unreadCount ? EST_EARLIER_HEAD_H : 0)))
      : 0;
  const bottomSpacer = windowed && ordered.length > 0 ? Math.max(0, totalHeight - ((offsets[endIdx] ?? 0) + lastH)) : 0;

  return (
    <>
      <row w="full" pt={12} px={PANEL_INSET} pb={6} gap={12} align="center" justify="between">
        <text {...HEAD} color={tk.c.textStrong}>{t("shell.notifications.title")}</text>
        {items.length > 1 ? <ClearAllButton /> : null}
      </row>
      {items.length === 0 ? (
        <EmptyState id="notifications-empty" motif="notifications" size="compact" title={t("shell.notifications.empty")} />
      ) : (
        <col
          id="notification-panel-list"
          w="full"
          pl={PANEL_GUTTER}
          pr={PANEL_GUTTER}
          pb={6}
          scrollY
          grow={1}
          shrink
          minH={0}
          onLayout={(r) => {
            if (Math.abs(viewHRef.current - r.h) > 1) {
              viewHRef.current = r.h;
              if (windowed) syncWindow();
            }
          }}
          onScroll={(p) => {
            scrollYRef.current = p.y;
            if (windowed) syncWindow();
          }}
        >
          {topSpacer > 0 ? <box h={topSpacer} shrink={false} inert /> : null}
          {visibleItems.map((item, offset) => {
            const index = startIdx + offset;
            const earlierStart = index > 0 && index === unreadCount;
            const divided = index > 0 && !earlierStart;
            return (
              <col
                key={item.id}
                w="full"
                pt={divided ? 1 : 0}
                borderSides={divided ? [1, 0, 0, 0] : undefined}
                border={divided ? tk.c.borderWeak : undefined}
                onLayout={
                  windowed
                    ? (r) => {
                        if (!Number.isFinite(r.h) || r.h <= 0) return;
                        const prev = heightsRef.current.get(item.id);
                        if (prev !== undefined && Math.abs(prev - r.h) <= 2) return;
                        heightsRef.current.set(item.id, r.h);
                        if (measureTimerRef.current === null) {
                          measureTimerRef.current = setTimeout(() => {
                            measureTimerRef.current = null;
                            setMeasureVersion((v) => v + 1);
                          }, 60);
                        }
                      }
                    : undefined
                }
              >
                {earlierStart ? (
                  <text {...GROUP} role="heading" pt={14} pb={2} pl={ROW_INSET} color={tk.c.textWeak}>{t("shell.notifications.earlier")}</text>
                ) : null}
                <NotificationRow item={item} variant="panel" now={clock.now} tzKey={clock.tzKey} todayStart={todayStart} nowYear={nowYear} />
              </col>
            );
          })}
          {bottomSpacer > 0 ? <box h={bottomSpacer} shrink={false} inert /> : null}
        </col>
      )}
    </>
  );
}

/** desktop-ui's `NotificationBell`: the bell, its dot, the history panel (unread first, then Earlier), and a toast under it. */
export const NotificationBell = memo(function NotificationBell({ align = "end", roomy = false }: { align?: "start" | "end"; roomy?: boolean }) {
  const t = useT();
  const tk = useTokens();
  const unseen = useUnseenNotificationCount();
  const open = useNotificationPanelOpen();
  const panelW = useViewport((w) => Math.min(392, w - 16), open);
  const panelMaxH = useViewport((_, h) => Math.min(480, h - 64), open);
  const label = unseen > 0 ? t("shell.notifications.bellNew", { count: unseen }) : t("shell.notifications.title");

  return (
    <>
      <TopbarButton id="notification-bell" label={label} title={t("shell.notifications.title")} active={open} roomy={roomy} onPress={() => setNotificationPanelOpen(!open)}>
        {(color) => (
          <>
            <GroupIcon icon={Icons.stella.Bell} size={17} strokeWidth={1.6} color={color} hoverColor={tk.c.textStrong} />
            {unseen > 0 ? <box absolute={{ top: 4, right: roomy ? 7 : 4 }} w={6} h={6} radius={3} fill={tk.c.ring} shadows={[{ spread: 1.5, color: tk.c.background }]} inert /> : null}
          </>
        )}
      </TopbarButton>
      <Panel id="notification-panel" anchor="notification-bell" align={align} focusSelf open={open} onClose={() => setNotificationPanelOpen(false)} w={panelW} maxH={panelMaxH} label={t("shell.notifications.title")}>
        {open ? <NotificationPanelContent /> : null}
      </Panel>
      <NotificationToast align={align} />
    </>
  );
});
