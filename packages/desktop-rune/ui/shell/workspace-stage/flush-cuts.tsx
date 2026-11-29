import { derive, mixOklch, type Tokens } from "../../theme";

/**
 * Flush cuts, the viewer filmstrip's grouping: the items of one set touch and make one rounded sheet,
 * sliced by 1 px cuts; sets sit 8 px apart; an item on its own is a bare rounded tile.
 */
export const FLUSH_SET_GAP = 8;

export type Corners = [number, number, number, number];

export const flushRadius = (tile: number) => Math.round((tile * 9) / 48);

/** The sheet's outer corners that fall on one tile (CSS order), so the selection ring follows the sheet's outline. */
export const flushCorners = (radius: number, at: number, count: number, vertical: boolean): Corners => {
  const first = at === 0 ? radius : 0;
  const last = at === count - 1 ? radius : 0;
  return vertical ? [first, first, last, last] : [first, last, last, first];
};

export const flushLook = (t: Tokens) =>
  derive(t, "viewer-strip-flush", (k) => ({
    edge: mixOklch(k.c.foreground, 14, "transparent"),
    cut: mixOklch(k.c.foreground, 16, k.c.background),
    ring: k.c.textStrong,
    knockout: k.c.background,
  }));

/** When a set arrived, as short as it can be: a time today, then "Yesterday", a weekday, a date. */
export const shortWhen = (ms: number, locale: string): string => {
  const date = new Date(ms);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const day = new Date(ms);
  day.setHours(0, 0, 0, 0);
  const days = Math.round((today.getTime() - day.getTime()) / 86_400_000);
  if (days <= 0) return date.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  if (days === 1) {
    const label = new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(-1, "day");
    return label.charAt(0).toLocaleUpperCase(locale) + label.slice(1);
  }
  if (days < 7) return date.toLocaleDateString(locale, { weekday: "short" });
  return date.toLocaleDateString(locale, { month: "short", day: "numeric", ...(date.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }) });
};

/** The cut on a tile's leading edge inside a sheet, and the selection: a crisp ring just inside the tile over a knockout line, readable on dark and light thumbnails. */
export function FlushTileMarks({ t, current, corners, cut, vertical }: { t: Tokens; current: boolean; corners: Corners; cut: boolean; vertical: boolean }) {
  const l = flushLook(t);
  return (
    <>
      {cut ? <box absolute={vertical ? { left: 0, right: 0, top: 0 } : { left: 0, top: 0, bottom: 0 }} w={vertical ? undefined : 1} h={vertical ? 1 : undefined} fill={l.cut} inert /> : null}
      {current ? (
        <>
          <box absolute={{ left: 2, top: 2, right: 2, bottom: 2 }} corners={corners.map((r) => Math.max(0, r - 2)) as Corners} border={l.knockout} borderWidth={1.5} inert />
          <box absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} corners={corners} border={l.ring} borderWidth={2} inert />
        </>
      ) : null}
    </>
  );
}

/** A sheet's outer hairline, drawn over its tiles so light thumbnails keep a crisp edge. */
export function FlushSheetEdge({ t, radius }: { t: Tokens; radius: number }) {
  return <box absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} radius={radius} border={flushLook(t).edge} borderWidth={1} inert />;
}
