// A view's `<Map>`: Esri's keyless raster tiles (the light or dark gray Canvas with the theme, labels
// as a layer over it) drawn as images, with the route as a vector, pins and the user's location on top. Drag pans, the wheel
// zooms once the map has been pressed (so a page scrolling past it never gets caught), a double
// press or the buttons zoom too. The same file draws on the web through the DOM host.
import { useEffect, useMemo, useRef, useState } from "react";
import {
  MAP_ATTRIBUTION,
  cameraKey,
  clampZoom,
  initialCamera,
  LABELS_UP_TO,
  latLngOf,
  mapBasemap,
  mapLatLngAt,
  mapMarkers,
  mapPaper,
  mapPoint,
  mapRoute,
  mapTiles,
  panCamera,
  routePath,
  zoomCameraAt,
  type MapCamera,
} from "@stella/views/map";
import { Icon, Icons } from "../kit";
import { fontSize, look, mix, radius as radii, useTokens } from "../theme";
import type { SurfacePointer, SurfaceWheel } from "../rune";
import { iconNamed, type Paint } from "./ViewRenderer";

const LABEL = look(fontSize.xs, 500, { lh: 1.3 });
const RADIUS: Record<string, number> = { sm: radii.sm, md: radii.md, lg: radii.lg, xl: radii.xl, full: radii.full };
/** A press that moves less than this is a press, not a pan. */
const TAP_SLOP = 4;

type Fire = (name: string) => ((value?: unknown) => void) | undefined;

/** `tiles={false}` (an inline view, which loads nothing from outside): the map's paper with its route and pins, no Esri tiles. */
export function ViewMap({ id, p, paint, fire, tiles: withTiles = true }: { id: string; p: Record<string, unknown>; paint: Paint; fire: Fire; tiles?: boolean }) {
  const t = useTokens();
  const height = typeof p.height === "number" ? p.height : 280;
  const [w, setW] = useState(0);
  const [h, setH] = useState(height);
  const key = cameraKey(p);
  const [camera, setCamera] = useState<MapCamera | null>(null);
  const placedFor = useRef<string | null>(null);
  // The view's camera props (or what its markers fit) place the map once it has a size, and again
  // whenever they change; the user's pans and zooms in between stay.
  useEffect(() => {
    if (w <= 0 || h <= 0 || placedFor.current === key) return;
    placedFor.current = key;
    setCamera(initialCamera(p, w, h));
  }, [key, w, h]);
  const cam = camera ?? (w > 0 ? initialCamera(p, w, h) : null);

  const basemap = mapBasemap(p.basemap, t.dark);
  const markers = useMemo(() => mapMarkers(p.markers), [p.markers]);
  const route = useMemo(() => mapRoute(p.route), [p.route]);
  const you = latLngOf(p.userLocation);
  const selected = p.selected;
  const press = fire("onPress");
  const markerPress = fire("onMarkerPress");
  const regionChange = fire("onRegionChange");

  const [engaged, setEngaged] = useState(false);
  const drag = useRef<{ x: number; y: number; camera: MapCamera; moved: boolean } | null>(null);
  const latest = useRef(cam);
  latest.current = cam;
  const settle = (next: MapCamera) => regionChange?.({ center: next.center, zoom: Math.round(next.zoom * 100) / 100 });
  const zoomBy = (dz: number, x = w / 2, y = h / 2) => {
    const now = latest.current;
    if (!now) return;
    const next = zoomCameraAt(now, w, h, clampZoom(now.zoom + dz), x, y);
    setCamera(next);
    return next;
  };
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (settleTimer.current && clearTimeout(settleTimer.current)), []);

  const onPointer = (e: SurfacePointer) => {
    const now = latest.current;
    if (!now) return;
    if (e.kind === "down") {
      if (e.button !== "left") return;
      setEngaged(true);
      drag.current = { x: e.x, y: e.y, camera: now, moved: false };
      if (e.clicks === 2) {
        drag.current = null;
        const next = zoomBy(1, e.x, e.y);
        if (next) settle(next);
      }
      return;
    }
    if (e.kind === "leave") {
      setEngaged(false);
      return;
    }
    const d = drag.current;
    if (!d) return;
    const dx = e.x - d.x;
    const dy = e.y - d.y;
    if (e.kind === "move") {
      if (!d.moved && Math.hypot(dx, dy) < TAP_SLOP) return;
      d.moved = true;
      setCamera(panCamera(d.camera, h, dx, dy));
      return;
    }
    // up
    drag.current = null;
    if (d.moved) settle(panCamera(d.camera, h, dx, dy));
    else press?.(mapLatLngAt(now, w, h, e.x, e.y));
  };
  const onWheel = (e: SurfaceWheel) => {
    const pinch = e.mods?.ctrl || e.mods?.meta;
    const dz = e.mode === "line" ? e.dy * 0.4 : e.dy / (pinch ? 60 : 240);
    if (!dz) return;
    zoomBy(dz, e.x, e.y);
    if (settleTimer.current) clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(() => latest.current && settle(latest.current), 250);
  };

  const r = typeof p.radius === "number" ? p.radius : typeof p.radius === "string" ? (RADIUS[p.radius] ?? radii.lg) : radii.lg;
  const width = typeof p.width === "number" || p.width === "full" || (typeof p.width === "string" && /%$/u.test(p.width)) ? (p.width as number | "full") : "full";
  const accent = t.c.interactive;
  const routeColor = paint(p.routeColor) ?? accent;
  const ring = t.dark ? "#0d0f12" : "#ffffff";

  const tiles = cam && withTiles ? mapTiles(cam, w, h, basemap) : [];
  const body = cam ? (
    <>
      {/* The tile zoom below the one shown, under it: what the map last drew stays while new tiles load. */}
      {(withTiles ? mapTiles({ center: cam.center, zoom: cam.zoom }, w, h, basemap, Math.max(0, Math.round(cam.zoom) - 1), false) : []).map((tile) => (
        <image key={`b${tile.key}`} src={tile.url} fit="stretch" absolute={{ left: tile.left, top: tile.top }} w={tile.size + 0.5} h={tile.size + 0.5} inert />
      ))}
      {tiles.map((tile) => (
        <image key={tile.key} src={tile.url} fit="stretch" absolute={{ left: tile.left, top: tile.top }} w={tile.size + 0.5} h={tile.size + 0.5} inert />
      ))}
      {/* Labels after every base tile, so a neighbour's base never covers a name that crosses into it. */}
      {tiles.map((tile) => (tile.labels ? <image key={`l${tile.key}`} src={tile.labels} fit="stretch" absolute={{ left: tile.left, top: tile.top }} w={tile.size} h={tile.size} inert /> : null))}
      <surface id={`${id}-input`} absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} touch="none" cursor={drag.current?.moved ? "grabbing" : "grab"} onPointer={onPointer} {...(engaged ? { onWheel } : {})} />
      {route.length > 1 ? (
        <vector
          absolute={{ left: 0, top: 0 }}
          w={w}
          h={h}
          viewBox={[w, h]}
          inert
          paths={(() => {
            const d = routePath(cam, w, h, route);
            return [
              { d, stroke: ring, strokeWidth: 7, cap: "round" as const, opacity: 0.9 },
              { d, stroke: routeColor, strokeWidth: 4, cap: "round" as const },
            ];
          })()}
        />
      ) : null}
      {you
        ? (() => {
            const at = mapPoint(cam, w, h, you);
            return (
              <box absolute={{ left: at.x - 14, top: at.y - 14 }} w={28} h={28} radius={14} fill={mix("#2f80ed", 22, "transparent")} center inert>
                <box w={14} h={14} radius={7} fill="#2f80ed" border={ring} borderWidth={2.5} shadows={t.shadow.sm} />
              </box>
            );
          })()
        : null}
      {markers.map((m) => {
        const at = mapPoint(cam, w, h, m);
        if (at.x < -80 || at.y < -40 || at.x > w + 80 || at.y > h + 40) return null;
        const chosen = selected !== undefined && selected !== null && (Array.isArray(p.markers) ? (p.markers[m.index] as { id?: unknown } | undefined)?.id === selected : false);
        const color = paint(m.color) ?? accent;
        const icon = m.icon ? iconNamed(m.icon) : null;
        const size = icon ? (chosen ? 30 : 24) : chosen ? 18 : 14;
        const showLabel = !!m.label && (chosen || markers.length <= LABELS_UP_TO);
        return (
          <row
            key={`m${m.index}`}
            id={`${id}-m${m.index}`}
            absolute={{ left: at.x - size / 2, top: at.y - size / 2 }}
            gap={6}
            align="center"
            raise={chosen ? 2 : 1}
            {...(markerPress ? { onPress: () => markerPress(m.index), cursor: "pointer" as const } : {})}
            {...(m.label && !showLabel ? { title: m.label } : {})}
          >
            <box w={size} h={size} radius={size / 2} fill={color} border={ring} borderWidth={2} shadows={t.shadow.sm} center>
              {icon ? <Icon icon={icon} size={size * 0.55} color="#ffffff" /> : null}
            </box>
            {showLabel ? (
              <col px={6} py={2} radius={6} fill={mix(t.c.background, 88, "transparent")} shadows={t.shadow.sm}>
                <text {...LABEL} weight={chosen ? 600 : 500} color={t.c.foreground} nowrap>
                  {m.label}
                </text>
              </col>
            ) : null}
          </row>
        );
      })}
      <col absolute={{ right: 8, top: 8 }} raise={3} radius={8} fill={mix(t.c.background, 92, "transparent")} border={t.c.border} shadows={t.shadow.sm} clip={8}>
        <box id={`${id}-zoom-in`} w={28} h={28} center cursor="pointer" hoverFill={mix(t.c.foreground, 6, "transparent")} role="button" label="Zoom in" onPress={() => zoomBy(1)}>
          <Icon icon={Icons.stella.Plus} size={14} color={t.c.foreground} />
        </box>
        <box h={1} w={28} fill={t.c.border} />
        <box id={`${id}-zoom-out`} w={28} h={28} center cursor="pointer" hoverFill={mix(t.c.foreground, 6, "transparent")} role="button" label="Zoom out" onPress={() => zoomBy(-1)}>
          <Icon icon={Icons.stella.Minus} size={14} color={t.c.foreground} />
        </box>
      </col>
      {withTiles ? <col absolute={{ right: 0, bottom: 0 }} raise={3} px={5} py={1} corners={[4, 0, 0, 0]} fill={mix(t.c.background, 70, "transparent")} inert>
        <text size={9} lineHeight={12} color={t.c.textWeak} nowrap>
          {MAP_ATTRIBUTION}
        </text>
      </col> : null}
      {/* The hairline over the tiles (a border under them would be covered). */}
      <box absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} raise={3} radius={r} border={t.c.border} borderWidth={1} inert />
    </>
  ) : null;

  return (
    <col
      id={id}
      w={width}
      h={height}
      radius={r}
      clip={r}
      fill={mapPaper(basemap)}
      role="img"
      label={markers.length ? `Map: ${markers.map((m) => m.label).filter(Boolean).join(", ")}` : "Map"}
      onSize={(s: { w: number; h: number }) => {
        setW(s.w);
        setH(s.h);
      }}
    >
      {body}
    </col>
  );
}
