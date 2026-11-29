//! `<webview>`: lazy OS WebViews (wry) placed on their slot's drawn rect. Nothing WebView-related
//! exists until one mounts. macOS: WKWebView subview; Windows: WebView2 child HWND; Linux:
//! WebKitGTK child of the X11 window (the engine runs on X11/XWayland while webviews are built
//! in; see `main::linux_backend`).
//!
//! Pages keep working as they did in an Electron `<iframe>`: `window.parent.postMessage` and
//! `window.top.postMessage` reach TS as `message` events, and TS posts back with
//! `webview.post`, which the page hears as a `message` event. Custom schemes are answered by TS
//! (`request` event → `webview.respond`).

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use rune::{El, el};
use serde_json::json;
use wry::dpi::{LogicalPosition, LogicalSize, PhysicalPosition, PhysicalSize};
use wry::http::{Request, Response};
use wry::{PageLoadEvent, Rect, RequestAsyncResponder, WebView, WebViewBuilder};

use crate::engine::{self, element_event};
use crate::props::Props;
use crate::windows::Win;

struct View {
    view: WebView,
    window: u32,
    /// The node it was created for, which its page's events and scheme requests name.
    born: u32,
    /// The element's `id` and the props fixed at creation, which a remount must match to keep it.
    key: Option<String>,
    baked: Baked,
    protocols: Arc<[String]>,
    url: Option<String>,
    html: Option<String>,
    rect: [f32; 4],
    visible: bool,
    corners: [f32; 4],
    /// An overlay (a modal layer, a popover, a menu) covers it: the native view is hidden and its
    /// slot draws the page's last snapshot, so engine-drawn layers above it stay on top.
    covered: bool,
    /// A layer that leaves the page live overlaps it: its slot draws the page's snapshot under
    /// the live view, for what that layer and the elements cut into the page blur and blend over.
    backed: bool,
    /// What of it shows, as last applied to the native view, with the rect, corners and scale
    /// it was applied for.
    applied: Option<(Shape, [f32; 4], [f32; 4], f32)>,
    /// The page zoom TS asked for (`webview.zoom`), and the window scale and UI zoom it was
    /// applied at.
    zoom: f64,
    zoomed_at: (f32, f32),
    #[cfg(target_os = "linux")]
    backdrop: Option<[u8; 4]>,
}

/// The part of a placed webview that shows, in window coordinates: inside its clipping
/// ancestors (`vis`, rounded by `round` where a rounded clip's corner reaches it), less the
/// elements painted over it (`cuts`: rect and corner radii). `hits`: boxes over it that draw
/// nothing but take the pointer, as CSS boxes over a page do.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Shape {
    pub vis: [f32; 4],
    pub round: [f32; 4],
    pub cuts: Vec<Cut>,
    pub hits: Vec<Cut>,
}

/// A rect over a view and its corner radii.
pub type Cut = ([f32; 4], [f32; 4]);

/// The clipped area of a view at `r` inside its clipping ancestors `chain`: the rect and the
/// radius of each of its corners that a rounded clip's corner cuts (top-left, top-right,
/// bottom-right, bottom-left). `None` when nothing of it is inside.
fn clipped(r: [f32; 4], chain: &[u32]) -> Option<([f32; 4], [f32; 4])> {
    let clips: Vec<([f32; 4], f32)> = CLIPS.with(|m| chain.iter().filter_map(|c| m.borrow().get(c).copied()).collect());
    let mut vis = r;
    for (c, _) in &clips {
        vis = intersect(vis, *c)?;
    }
    let mut round = [0.0f32; 4];
    for (c, radius) in clips.iter().filter(|(_, radius)| *radius > 0.0) {
        let corners = [(vis[0] - c[0], vis[1] - c[1]), (c[0] + c[2] - vis[0] - vis[2], vis[1] - c[1]), (c[0] + c[2] - vis[0] - vis[2], c[1] + c[3] - vis[1] - vis[3]), (vis[0] - c[0], c[1] + c[3] - vis[1] - vis[3])];
        for (i, (dx, dy)) in corners.into_iter().enumerate() {
            let inset = dx.max(dy);
            if inset < *radius {
                round[i] = round[i].max(radius - inset);
            }
        }
    }
    Some((vis, round))
}

/// An element painted over a window's webviews, by node: where it was drawn, and the window
/// build that last made it one (an older build's entry no longer applies).
struct Over {
    window: u32,
    rect: Option<[f32; 4]>,
    corners: [f32; 4],
    build: u64,
    paints: bool,
    /// Whether it shows (Rune's `on_drawn_shows`): one that paints but doesn't (faded out, a
    /// hover-only control at rest) still takes the pointer, as CSS's does, but shows the page.
    shows: bool,
    /// The page under it shows through it (a blur or a translucent fill): the view it is cut
    /// into draws the page's snapshot under it (`backed`).
    sees: bool,
}

/// Props a native view takes only when it is created.
#[derive(Clone, PartialEq)]
struct Baked {
    protocols: Vec<String>,
    preload: Option<String>,
    user_agent: Option<String>,
    microphone: bool,
    transparent: bool,
    devtools: bool,
}

fn baked(p: &Props) -> Baked {
    Baked { protocols: p.protocols.clone(), preload: p.preload.clone(), user_agent: p.user_agent.clone(), microphone: p.microphone, transparent: p.transparent, devtools: p.devtools }
}

/// What a page has told its element so far, replayed to the element that keeps it.
#[derive(Default)]
struct Page {
    node: u32,
    title: Option<String>,
    loaded: Option<String>,
}

/// Pages by the node their view was born for.
static PAGES: Mutex<Option<HashMap<u32, Page>>> = Mutex::new(None);

fn pages<R>(f: impl FnOnce(&mut HashMap<u32, Page>) -> R) -> R {
    f(PAGES.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new))
}

/// The node now holding the view born for `born`.
fn live(born: u32) -> u32 {
    pages(|p| p.get(&born).map(|x| x.node)).unwrap_or(born)
}

/// An event of the page born for `born`, sent to the element holding it now.
fn page_event(born: u32, name: &str, extra: serde_json::Value) {
    let node = pages(|p| {
        let page = p.entry(born).or_insert_with(|| Page { node: born, ..Page::default() });
        match name {
            "title" => page.title = extra.get("title").and_then(|t| t.as_str()).map(str::to_owned),
            "load" if extra.get("phase").and_then(|v| v.as_str()) == Some("finished") => page.loaded = extra.get("url").and_then(|u| u.as_str()).map(str::to_owned),
            "load" => page.loaded = None,
            _ => {}
        }
        page.node
    });
    element_event(node, name, extra, None);
}

thread_local! {
    static VIEWS: RefCell<HashMap<u32, View>> = RefCell::new(HashMap::new());
    /// Views placed before their window had a native handle, with where they go.
    static WAITING: RefCell<HashMap<u32, (u32, [f32; 4])>> = RefCell::new(HashMap::new());
    /// Views started at their slot's laid-out rect before it was drawn there (`slot`), with their
    /// window and that rect: they load hidden while the slot is on its way (a viewer opening).
    static EARLY: RefCell<HashMap<u32, (u32, [f32; 4])>> = RefCell::new(HashMap::new());
    /// Where each frame draws each webview's slot (`El::drawn_rect_into`), read when its page loads.
    static DRAWN: RefCell<HashMap<u32, rune::Live<[f32; 4]>>> = RefCell::new(HashMap::new());
}

static PENDING: Mutex<Option<HashMap<u64, RequestAsyncResponder>>> = Mutex::new(None);
static NEXT_RID: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

const PARENT_SHIM: &str = r#"(() => {
  if (window.__stellaBridge) return;
  const post = (data, targetOrigin) => window.ipc.postMessage(JSON.stringify({ data, targetOrigin: targetOrigin ?? "*" }));
  const host = { postMessage: post };
  window.__stellaBridge = { post, receive(data, origin) { window.dispatchEvent(new MessageEvent("message", { data, origin: origin ?? "stella://host" })); } };
  if (window.parent === window) {
    try { Object.defineProperty(window, "parent", { get: () => host, configurable: true }); } catch {}
    try { Object.defineProperty(window, "top", { get: () => host, configurable: true }); } catch {}
  }
})();"#;

/// Tells the engine when the page scrolls, once a frame, for a snapshot under the elements
/// over it (`reback`).
const SCROLL_SHIM: &str = r#"(() => {
  if (!window.ipc || window.__stellaScrolls) return;
  window.__stellaScrolls = true;
  let queued = false;
  addEventListener("scroll", () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; window.ipc.postMessage('{"stellaScroll":true}'); });
  }, { capture: true, passive: true });
})();"#;

thread_local! {
    /// Drawn rects of the scroll viewports and clipping boxes webviews sit in, with the radius
    /// they round their clip to.
    static CLIPS: RefCell<HashMap<u32, ([f32; 4], f32)>> = RefCell::new(HashMap::new());
    static OVER: RefCell<HashMap<u32, Over>> = RefCell::new(HashMap::new());
    /// Each window's view build count.
    static BUILDS: RefCell<HashMap<u32, u64>> = RefCell::new(HashMap::new());
}

/// Starts a build of `window`'s view: elements over its webviews mark themselves again.
pub fn begin_build(window: u32) {
    BUILDS.with(|b| *b.borrow_mut().entry(window).or_default() += 1);
}

fn build_of(window: u32) -> u64 {
    BUILDS.with(|b| b.borrow().get(&window).copied().unwrap_or(0))
}

/// An element over a webview: the native view leaves its drawn rect (rounded by its corners)
/// to the engine, in what takes the pointer and, when the element `paints`, in what shows.
pub fn over(e: El, window: u32, n: u32, corners: [f32; 4], paints: bool, sees: bool) -> El {
    let build = build_of(window);
    OVER.with(|o| {
        let mut o = o.borrow_mut();
        let entry = o.entry(n).or_insert(Over { window, rect: None, corners, build, paints, shows: false, sees });
        entry.window = window;
        entry.corners = corners;
        entry.build = build;
        entry.paints = paints;
        entry.sees = sees;
    });
    e.on_drawn_layout_tx(move |s: &mut Win, r: [f32; 4], tx: &mut rune::Tx| {
        tx.live_only();
        OVER.with(|o| {
            if let Some(entry) = o.borrow_mut().get_mut(&n) {
                entry.rect = Some(r);
            }
        });
        refresh(s.node);
        if BACKERS.with(|b| b.borrow().contains(&n)) || OVER.with(|o| o.borrow().get(&n).is_some_and(|x| x.sees)) {
            reconcile(s.node);
        }
    })
    .on_drawn_shows(move |s: &mut Win, on: bool, tx: &mut rune::Tx| {
        tx.live_only();
        let sees = OVER.with(|o| {
            o.borrow_mut().get_mut(&n).map(|entry| {
                entry.shows = on;
                entry.sees
            })
        });
        refresh(s.node);
        if sees == Some(true) {
            reconcile(s.node);
        }
    })
}

pub fn forget_over(n: u32) {
    if let Some(gone) = OVER.with(|o| o.borrow_mut().remove(&n)) {
        refresh(gone.window);
        reconcile(gone.window);
    }
}

/// Re-places `window`'s views (every window's with `None`) whose shape changed.
pub fn refresh_all() {
    let views: Vec<(u32, u32, [f32; 4])> = VIEWS.with(|v| v.borrow().iter().map(|(n, x)| (*n, x.window, x.rect)).collect());
    for (n, window, r) in views {
        place(n, window, r);
    }
}

fn refresh(window: u32) {
    let views: Vec<(u32, [f32; 4])> = VIEWS.with(|v| v.borrow().iter().filter(|(_, x)| x.window == window).map(|(n, x)| (*n, x.rect)).collect());
    for (n, r) in views {
        place(n, window, r);
    }
}

fn intersect(a: [f32; 4], b: [f32; 4]) -> Option<[f32; 4]> {
    let (x0, y0) = (a[0].max(b[0]), a[1].max(b[1]));
    let (x1, y1) = ((a[0] + a[2]).min(b[0] + b[2]), (a[1] + a[3]).min(b[1] + b[3]));
    (x1 - x0 >= 0.5 && y1 - y0 >= 0.5).then_some([x0, y0, x1 - x0, y1 - y0])
}

fn contains(outer: [f32; 4], inner: [f32; 4]) -> bool {
    let eps = 0.5;
    inner[0] >= outer[0] - eps && inner[1] >= outer[1] - eps && inner[0] + inner[2] <= outer[0] + outer[2] + eps && inner[1] + inner[3] <= outer[1] + outer[3] + eps
}

/// Whether window point (x, y) falls on what shows of a view with this shape.
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn shows(s: &Shape, x: f32, y: f32) -> bool {
    let within = |r: [f32; 4]| x >= r[0] && y >= r[1] && x < r[0] + r[2] && y < r[1] + r[3];
    within(s.vis) && in_corners(x - s.vis[0], y - s.vis[1], s.vis[2], s.vis[3], s.round) && !s.cuts.iter().chain(&s.hits).any(|(r, c)| within(*r) && in_corners(x - r[0], y - r[1], r[2], r[3], *c))
}

/// Whether (x, y) inside a w×h box lies within its corner radii (top-left, top-right,
/// bottom-right, bottom-left).
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn in_corners(x: f32, y: f32, w: f32, h: f32, c: [f32; 4]) -> bool {
    let c = c.map(|r| r.min(w / 2.0).min(h / 2.0));
    let corner = if x < c[0] && y < c[0] {
        Some((c[0], c[0], c[0]))
    } else if x > w - c[1] && y < c[1] {
        Some((c[1], w - c[1], c[1]))
    } else if x > w - c[2] && y > h - c[2] {
        Some((c[2], w - c[2], h - c[2]))
    } else if x < c[3] && y > h - c[3] {
        Some((c[3], c[3], h - c[3]))
    } else {
        None
    };
    corner.is_none_or(|(r, cx, cy)| (x - cx).powi(2) + (y - cy).powi(2) <= r * r)
}

/// The shown webview of `window` under window point (x, y): its node and placed rect.
#[cfg(target_os = "linux")]
pub fn at(window: u32, x: f32, y: f32) -> Option<(u32, [f32; 4])> {
    VIEWS.with(|v| {
        v.borrow()
            .iter()
            .find(|(_, view)| view.window == window && view.visible && view.applied.as_ref().is_some_and(|a| shows(&a.0, x, y)))
            .map(|(n, view)| (*n, view.rect))
    })
}

/// Runs `f` on view `n`'s native webview and the device pixels per point of its window's view.
#[cfg(target_os = "linux")]
pub fn with_native<R>(n: u32, f: impl FnOnce(&WebView, f32) -> R) -> Option<R> {
    let window = VIEWS.with(|v| v.borrow().get(&n).map(|x| x.window))?;
    let k = handle_of(window).and_then(|h| h.scale()).unwrap_or(1.0) as f32 * ui_zoom(window);
    VIEWS.with(|v| v.borrow().get(&n).map(|x| f(&x.view, k)))
}

/// What of view `n` at `r` in `window` shows; `None` when nothing does.
fn shape(n: u32, window: u32, r: [f32; 4]) -> Option<Shape> {
    let chain = engine::read(|e| e.tree.clip_of.get(&n).cloned()).unwrap_or_default();
    let (vis, round) = clipped(r, &chain)?;
    let build = build_of(window);
    let mut all: Vec<(Cut, bool)> = OVER.with(|o| {
        o.borrow()
            .values()
            .filter(|x| x.window == window && x.build == build)
            .filter_map(|x| {
                let rect = x.rect?;
                let inside = intersect(rect, vis)?;
                Some((if contains(vis, rect) { (rect, x.corners) } else { (inside, [0.0; 4]) }, x.paints && x.shows))
            })
            .collect()
    });
    all.sort_by(|a, b| b.1.cmp(&a.1).then((b.0.0[2] * b.0.0[3]).total_cmp(&(a.0.0[2] * a.0.0[3]))));
    let (mut cuts, mut hits): (Vec<Cut>, Vec<Cut>) = (Vec::new(), Vec::new());
    for (c, paints) in all {
        if cuts.iter().chain(&hits).any(|k| contains(k.0, c.0)) {
            continue;
        }
        if paints { cuts.push(c) } else { hits.push(c) }
    }
    if cuts.iter().any(|k| contains(k.0, vis)) {
        return None;
    }
    Some(Shape { vis, round, cuts, hits })
}

/// The slot element: an empty box whose drawn rect the WebView follows, showing the page's
/// snapshot while an overlay covers or backs it.
///
/// Its drawn rect is reported once every motion of it and its ancestors rests, including the
/// tail of an opening viewer's fade, most of a second after the fade looks done. So a slot's
/// first WebView starts at the slot's laid-out rect as soon as layout places it, loads hidden,
/// and shows when its page has loaded if the slot is drawn there by then (an opacity fade moves
/// nothing); otherwise the drawn rect shows it where it rests.
pub fn slot(n: u32) -> El {
    let e = match COVERS.with(|c| c.borrow().get(&n).cloned()) {
        Some(pixels) => el().pixels(&pixels),
        None => el(),
    };
    let drawn = DRAWN.with(|d| d.borrow_mut().entry(n).or_insert_with(|| rune::Live::new([0.0; 4])).clone());
    e.drawn_rect_into(&drawn)
        .on_layout_tx(move |s: &mut Win, r: [f32; 4], tx: &mut rune::Tx| {
            tx.live_only();
            laid_out(n, s.node, r);
        })
        .on_drawn_layout_tx(move |s: &mut Win, r: [f32; 4], tx: &mut rune::Tx| {
            tx.live_only();
            EARLY.with(|e| e.borrow_mut().remove(&n));
            place(n, s.node, r);
            reconcile(s.node);
        })
}

/// Node `n` was laid out at `r` in `window`: a webview with no WebView yet starts it there,
/// hidden, unless it shows nowhere yet, and one started early follows its layout. (An element's
/// `layout` handler calls this too, since a webview that reports its layout to the UI has that
/// handler in place of its slot's.)
pub fn laid_out(n: u32, window: u32, r: [f32; 4]) {
    if r[2] < 1.0 || r[3] < 1.0 || WAITING.with(|w| w.borrow().contains_key(&n)) {
        return;
    }
    let early = EARLY.with(|e| e.borrow().contains_key(&n));
    if !early && VIEWS.with(|v| v.borrow().contains_key(&n)) {
        return;
    }
    if !early && (!engine::read(|e| e.tree.get(n).is_some_and(|node| node.kind == crate::props::Kind::Webview)) || unseen(n)) {
        return;
    }
    EARLY.with(|e| e.borrow_mut().insert(n, (window, r)));
    place(n, window, r);
}

/// Node `n`'s page loaded: a WebView started early shows now if its slot is drawn where it was
/// laid out, within the half point Rune's drawn reports tell apart.
fn loaded(n: u32) {
    let Some((window, r)) = EARLY.with(|e| e.borrow().get(&n).copied()) else { return };
    let Some(drawn) = DRAWN.with(|d| d.borrow().get(&n).map(|l| l.get())) else { return };
    if drawn.iter().zip(r).any(|(a, b)| (a - b).abs() > 0.5) {
        return;
    }
    EARLY.with(|e| e.borrow_mut().remove(&n));
    place(n, window, drawn);
    reconcile(window);
}

thread_local! {
    /// Drawn rects of the overlay layers (modal layers, anchored popovers and menus), by node.
    static OVERLAYS: RefCell<HashMap<u32, (u32, [f32; 4])>> = RefCell::new(HashMap::new());
    /// The layers that leave the pages under them live (popovers): elements over the webviews,
    /// whose drawn rects `OVER` holds.
    static BACKERS: RefCell<std::collections::HashSet<u32>> = RefCell::new(std::collections::HashSet::new());
    /// The snapshot each covered or backed webview's slot draws.
    static COVERS: RefCell<HashMap<u32, rune::Pixels>> = RefCell::new(HashMap::new());
}

/// A lifted layer, tracked as an overlay when it is anchored or holds a modal: native webviews
/// draw above every engine layer, so one it overlaps steps aside for it.
pub fn overlay(layer: El, eng: &engine::Engine, n: u32) -> El {
    if !active() {
        return layer;
    }
    if leaves_pages_live(eng, n) {
        BACKERS.with(|b| b.borrow_mut().insert(n));
        return layer;
    }
    if !is_overlay(eng, n) {
        return layer;
    }
    layer.on_drawn_layout_tx(move |s: &mut Win, r: [f32; 4], tx: &mut rune::Tx| {
        tx.live_only();
        OVERLAYS.with(|o| o.borrow_mut().insert(n, (s.node, r)));
        reconcile(s.node);
    })
}

fn leaves_pages_live(eng: &engine::Engine, n: u32) -> bool {
    eng.tree.get(n).and_then(|node| node.props.modal).is_some_and(|m| m.live_pages)
}

pub fn is_overlay(eng: &engine::Engine, n: u32) -> bool {
    if leaves_pages_live(eng, n) {
        return false;
    }
    let Some(node) = eng.tree.get(n) else { return false };
    node.props.anchor.is_some() || node.props.modal.is_some() || node.children.iter().any(|c| eng.tree.get(*c).is_some_and(|c| c.props.modal.is_some()))
}

pub fn forget_overlay(n: u32) {
    if BACKERS.with(|b| b.borrow_mut().remove(&n)) {
        let windows: std::collections::HashSet<u32> = VIEWS.with(|v| v.borrow().values().map(|x| x.window).collect());
        windows.into_iter().for_each(reconcile);
    }
    let window = OVERLAYS.with(|o| o.borrow_mut().remove(&n)).map(|(w, _)| w);
    if let Some(w) = window {
        reconcile(w);
    }
}

fn overlaps(a: [f32; 4], b: [f32; 4]) -> bool {
    a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3] && a[2] > 0.0 && a[3] > 0.0 && b[2] > 0.0 && b[3] > 0.0
}

/// Covers each of `window`'s webviews an overlay overlaps, backs the live ones a layer that
/// leaves pages live overlaps, and uncovers the rest.
fn reconcile(window: u32) {
    let overlays: Vec<[f32; 4]> = OVERLAYS.with(|o| o.borrow().values().filter(|(w, _)| *w == window).map(|(_, r)| *r).collect());
    let build = build_of(window);
    let backers: Vec<[f32; 4]> = BACKERS.with(|b| {
        let b = b.borrow();
        OVER.with(|o| {
            o.borrow()
                .iter()
                .filter(|(n, x)| x.window == window && (b.contains(n) || (x.sees && x.shows && x.build == build)))
                .filter_map(|(_, x)| x.rect)
                .collect()
        })
    });
    let changes: Vec<(u32, bool, bool)> = VIEWS.with(|v| {
        v.borrow()
            .iter()
            .filter(|(_, x)| x.window == window)
            .filter_map(|(n, x)| {
                let covered = overlays.iter().any(|o| overlaps(*o, x.rect));
                let backed = !covered && backers.iter().any(|o| overlaps(*o, x.rect));
                (covered != x.covered || backed != x.backed).then_some((*n, covered, backed))
            })
            .collect()
    });
    for (n, covered, backed) in changes {
        VIEWS.with(|v| {
            if let Some(view) = v.borrow_mut().get_mut(&n) {
                view.covered = covered;
                view.backed = backed;
            }
        });
        if covered {
            cover(n, window);
        } else if backed {
            back(n, window, || {});
        } else {
            COVERS.with(|c| c.borrow_mut().remove(&n));
            let rect = VIEWS.with(|v| v.borrow().get(&n).map(|x| x.rect));
            if let Some(r) = rect {
                place(n, window, r);
            }
            redraw(window);
        }
    }
}

fn cover(n: u32, window: u32) {
    let hide = move || {
        let still = VIEWS.with(|v| v.borrow().get(&n).is_some_and(|x| x.covered));
        if !still {
            return;
        }
        let rect = VIEWS.with(|v| v.borrow().get(&n).map(|x| x.rect));
        if let Some(r) = rect {
            place(n, window, r);
        }
        redraw(window);
    };
    let sent = with_view(n, |view| {
        snap(&view.view, move |image| {
            if let Some(image) = image {
                let pixels = rune::Pixels::new();
                pixels.set(image.width(), image.height(), image.into_raw());
                COVERS.with(|c| c.borrow_mut().insert(n, pixels));
            }
            hide();
        })
    });
    if sent.is_err() {
        hide();
    }
}

fn back(n: u32, window: u32, done: impl FnOnce() + 'static) {
    let done = std::cell::Cell::new(Some(done));
    let sent = with_view(n, |view| {
        let done = done.take();
        snap(&view.view, move |image| {
            let still = VIEWS.with(|v| v.borrow().get(&n).is_some_and(|x| x.backed));
            if let (true, Some(image)) = (still, image) {
                let pixels = rune::Pixels::new();
                pixels.set(image.width(), image.height(), image.into_raw());
                COVERS.with(|c| c.borrow_mut().insert(n, pixels));
                redraw(window);
            }
            if let Some(done) = done {
                done();
            }
        })
    });
    if sent.is_err()
        && let Some(done) = done.take()
    {
        done();
    }
}

thread_local! {
    /// Backed views whose snapshot is being taken again, and whether the page scrolled since.
    static REBACKING: RefCell<HashMap<u32, bool>> = RefCell::new(HashMap::new());
}

/// The page of a backed view loaded or scrolled: its snapshot is taken again, one at a time, so what
/// shows through the elements over it follows the page.
fn reback(n: u32) {
    let Some(window) = VIEWS.with(|v| v.borrow().get(&n).filter(|x| x.backed).map(|x| x.window)) else { return };
    let busy = REBACKING.with(|r| {
        let mut r = r.borrow_mut();
        match r.get_mut(&n) {
            Some(again) => {
                *again = true;
                true
            }
            None => {
                r.insert(n, false);
                false
            }
        }
    });
    if !busy {
        back(n, window, move || {
            if REBACKING.with(|r| r.borrow_mut().remove(&n)) == Some(true) {
                reback(n);
            }
        });
    }
}

fn redraw(window: u32) {
    engine::with(|e| {
        if let Some(slot) = e.windows.get_mut(&window) {
            slot.dirty = true;
        }
    });
    engine::wake(window);
}

/// Records a scroll viewport's or clipping box's drawn rect and re-places the webviews inside it.
pub fn clipper(e: El, id: u32, radius: f32) -> El {
    e.on_drawn_layout_tx(move |s: &mut Win, r: [f32; 4], tx: &mut rune::Tx| {
        tx.live_only();
        CLIPS.with(|c| c.borrow_mut().insert(id, (r, radius)));
        let inside: Vec<(u32, [f32; 4])> = engine::read(|e| e.tree.clip_of.iter().filter(|(_, c)| c.contains(&id)).map(|(w, _)| *w).collect::<Vec<_>>())
            .into_iter()
            .filter_map(|w| VIEWS.with(|v| v.borrow().get(&w).map(|view| (w, view.rect))))
            .collect();
        for (w, rect) in inside {
            place(w, s.node, rect);
        }
    })
}

/// Whether the view lies wholly inside its scroll viewport. Off macOS a native view can't be
/// clipped, so it shows only then.
fn fits(n: u32, r: [f32; 4]) -> bool {
    let chain = engine::read(|e| e.tree.clip_of.get(&n).cloned()).unwrap_or_default();
    clipped(r, &chain).is_some_and(|(vis, _)| contains(vis, r))
}

fn rect(window: u32, r: [f32; 4]) -> Rect {
    let r = r.map(|v| v * ui_zoom(window));
    if cfg!(target_os = "linux") {
        let k = handle_of(window).and_then(|h| h.scale()).unwrap_or(1.0);
        let p = |v: f32| (v as f64 * k).round();
        return Rect { position: PhysicalPosition::new(p(r[0]), p(r[1])).into(), size: PhysicalSize::new(p(r[2]).max(1.0) as u32, p(r[3]).max(1.0) as u32).into() };
    }
    Rect { position: LogicalPosition::new(r[0] as f64, r[1] as f64).into(), size: LogicalSize::new(r[2] as f64, r[3] as f64).into() }
}

fn handle_of(window: u32) -> Option<rune::WindowHandle> {
    engine::read(|e| e.windows.get(&window).and_then(|w| w.handle.clone()))
}

#[cfg(target_os = "windows")]
fn hwnd_of(window: u32) -> windows::Win32::Foundation::HWND {
    use rune::raw_window_handle::RawWindowHandle;
    let raw = handle_of(window).and_then(|h| h.with_raw_handle(|raw| match raw.as_raw() {
        RawWindowHandle::Win32(w) => Some(w.hwnd.get()),
        _ => None,
    }).ok().flatten());
    windows::Win32::Foundation::HWND(raw.unwrap_or_default() as *mut _)
}

/// The window's UI zoom (`<window zoom>`), 1 unzoomed: webview rects and shapes are in the
/// zoomed view's points, `zoom` window points each.
fn ui_zoom(window: u32) -> f32 {
    let z = engine::read(|e| e.tree.get(window).and_then(|n| n.props.zoom)).unwrap_or(1.0);
    if z.is_finite() { z.clamp(0.1, 10.0) } else { 1.0 }
}

#[cfg(target_os = "linux")]
fn ensure_gtk() {
    if !gtk::is_initialized() {
        // NVIDIA + WebKitGTK's DMA-BUF renderer paints black inside a foreign X11 parent.
        if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
            // SAFETY: set once on the UI thread before GTK/WebKit start any threads.
            unsafe { std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1") };
        }
        gtk::glib::set_prgname(Some("electron"));
        let _ = gtk::init();
        atk_bridge::set(false);
        crate::webview_popups::install();
    }
}

/// GTK's AT-SPI bridge registers the process as an accessibility application of its own beside
/// AccessKit's, holding the views' pages. It runs only while a view sits in a shown window:
/// Electron exposes nothing of a hidden window, such as the media page's background one.
#[cfg(target_os = "linux")]
mod atk_bridge {
    use std::cell::Cell;
    use std::ffi::{CStr, c_char, c_int};

    thread_local! {
        static ON: Cell<bool> = const { Cell::new(true) };
    }

    fn symbol(name: &CStr) -> *mut libc::c_void {
        // SAFETY: a lookup in the symbols already loaded (GTK links libatk-bridge).
        unsafe { libc::dlsym(libc::RTLD_DEFAULT, name.as_ptr()) }
    }

    pub fn set(on: bool) {
        if ON.get() == on {
            return;
        }
        if on {
            let init = symbol(c"atk_bridge_adaptor_init");
            if init.is_null() {
                return;
            }
            // SAFETY: at-spi2-atk's `int atk_bridge_adaptor_init(int *argc, char ***argv)`, which
            // takes null arguments, called on GTK's thread.
            let init: unsafe extern "C" fn(*mut c_int, *mut *mut *mut c_char) -> c_int = unsafe { std::mem::transmute(init) };
            unsafe { init(std::ptr::null_mut(), std::ptr::null_mut()) };
        } else {
            let cleanup = symbol(c"atk_bridge_adaptor_cleanup");
            if cleanup.is_null() {
                return;
            }
            // SAFETY: at-spi2-atk's `void atk_bridge_adaptor_cleanup(void)`, on GTK's thread.
            let cleanup: unsafe extern "C" fn() = unsafe { std::mem::transmute(cleanup) };
            unsafe { cleanup() };
        }
        ON.set(on);
    }
}

#[cfg(target_os = "linux")]
fn bridge_views() {
    let windows: Vec<u32> = VIEWS.with(|v| v.borrow().values().map(|view| view.window).collect());
    let shown = engine::read(|e| windows.iter().any(|w| e.tree.get(*w).is_some_and(|n| n.props.kind.as_deref() != Some("background"))));
    atk_bridge::set(shown);
}

/// WebView2 serves a custom scheme only as `https://<scheme>.<host>/…` (wry's mapping, which also
/// gives pages a secure context); everything outside this module sees `<scheme>://<host>/…`.
mod scheme_url {
    #[cfg(target_os = "windows")]
    pub fn to_view(protocols: &[String], url: &str) -> String {
        protocols
            .iter()
            .find_map(|s| url.strip_prefix(&format!("{s}://")).map(|rest| format!("https://{s}.{rest}")))
            .unwrap_or_else(|| url.to_owned())
    }

    #[cfg(target_os = "windows")]
    pub fn from_view(protocols: &[String], url: &str) -> String {
        protocols
            .iter()
            .find_map(|s| url.strip_prefix(&format!("https://{s}.")).map(|rest| format!("{s}://{rest}")))
            .unwrap_or_else(|| url.to_owned())
    }

    #[cfg(not(target_os = "windows"))]
    pub fn to_view(_: &[String], url: &str) -> String {
        url.to_owned()
    }

    #[cfg(not(target_os = "windows"))]
    pub fn from_view(_: &[String], url: &str) -> String {
        url.to_owned()
    }
}

#[cfg(target_os = "linux")]
thread_local! {
    static CONTEXT: RefCell<Option<wry::WebContext>> = const { RefCell::new(None) };
}

/// Linux views share one WebKit context, like Electron's default session: WebKitGTK answers a
/// custom scheme with the first handler registered in the process, so a scheme registered by a
/// view whose own context was freed would go unanswered for every later view.
fn create(n: u32, window: u32, p: &Props, r: [f32; 4]) -> Result<WebView, String> {
    #[cfg(target_os = "linux")]
    {
        ensure_gtk();
        CONTEXT.with(|c| {
            let mut c = c.borrow_mut();
            let context = c.get_or_insert_with(wry::WebContext::default);
            let schemes: Vec<String> = p.protocols.iter().filter(|s| !context.is_custom_protocol_registered(s)).cloned().collect();
            build(n, window, p, r, WebViewBuilder::new_with_web_context(context), &schemes)
        })
    }
    #[cfg(target_os = "windows")]
    {
        use wry::WebViewBuilderExtWindows;
        let b = WebViewBuilder::new();
        let b = match win_env::get() {
            Some(env) => b.with_environment(env),
            None => b,
        };
        build(n, window, p, r, b, &p.protocols)
    }
    #[cfg(target_os = "macos")]
    build(n, window, p, r, WebViewBuilder::new(), &p.protocols)
}

/// Where pages keep their storage, cookies and cache: a folder under Stella's user data the host
/// names before any page opens. Only WebView2 takes one; without it WebView2 keeps its data
/// beside the engine binary, a folder every engine update replaces.
pub fn set_data_dir(dir: &str) {
    #[cfg(target_os = "windows")]
    win_env::set_data_dir(dir);
    #[cfg(not(target_os = "windows"))]
    let _ = dir;
}

/// Starts WebView2 a second after the main window first commits, so the first page anyone opens
/// (the welcome guide, a canvas, an app) doesn't wait seconds for it. The warm controller keeps
/// WebView2's browser and one renderer up until the first view, the memory Electron spends on
/// Chromium from launch; a launch with no page open still shows as soon as without it.
#[cfg(target_os = "windows")]
pub fn prewarm(window: u32, tx: &mut rune::Tx) {
    const AFTER: std::time::Duration = std::time::Duration::from_secs(1);
    thread_local! {
        static SINCE: std::cell::Cell<Option<Option<std::time::Instant>>> = const { std::cell::Cell::new(None) };
    }
    let since = match SINCE.get() {
        Some(None) => return,
        Some(Some(at)) => at,
        None => {
            if !engine::read(|e| e.windows.get(&window).is_some_and(|w| w.committed)) || hwnd_of(window).0.is_null() {
                return;
            }
            let now = std::time::Instant::now();
            SINCE.set(Some(Some(now)));
            now
        }
    };
    match AFTER.checked_sub(since.elapsed()) {
        Some(left) if !left.is_zero() => tx.wake_after(left),
        _ => {
            SINCE.set(Some(None));
            win_env::ready(hwnd_of(window));
        }
    }
}

/// WebView2 takes seconds to start cold: its environment, then the browser and renderer the
/// first controller brings up. wry would do both inside `build_as_child`, blocking the UI thread,
/// so the engine starts the environment asynchronously with the options wry would set, warms it
/// with a hidden controller in the main window (`prewarm`, or the first view's window if that
/// comes sooner), and holds views back until then (they wait like views whose window has no
/// native handle yet). Views share the environment; the warm
/// controller closes once the first view is up. If the environment fails, wry makes its own.
#[cfg(target_os = "windows")]
mod win_env {
    use std::cell::RefCell;
    use std::path::PathBuf;
    use std::time::Instant;

    use webview2_com::Microsoft::Web::WebView2::Win32::{CreateCoreWebView2EnvironmentWithOptions, ICoreWebView2Controller, ICoreWebView2Environment, ICoreWebView2EnvironmentOptions};
    use webview2_com::{CoreWebView2EnvironmentOptions, CreateCoreWebView2ControllerCompletedHandler, CreateCoreWebView2EnvironmentCompletedHandler};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Globalization::{GetUserDefaultUILanguage, LCIDToLocaleName, LOCALE_ALLOW_NEUTRAL_NAMES, MAX_LOCALE_NAME};
    use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx};
    use windows::core::{HSTRING, PCWSTR};

    enum State {
        Idle,
        Starting,
        Ready(ICoreWebView2Environment, Option<ICoreWebView2Controller>),
        Failed,
    }

    thread_local! {
        static ENV: RefCell<State> = const { RefCell::new(State::Idle) };
        static DATA_DIR: RefCell<Option<PathBuf>> = const { RefCell::new(None) };
    }

    pub fn set_data_dir(dir: &str) {
        let dir = (!dir.trim().is_empty()).then(|| PathBuf::from(dir.trim()));
        DATA_DIR.with(|d| *d.borrow_mut() = dir);
    }

    /// The data folder the environment starts with. The first time, it takes over the folder
    /// WebView2 kept beside an earlier engine binary (`<exe>.WebView2` in this or a sibling
    /// `stella-engine-<version>` folder, newest first), so sign-ins and storage survive the move.
    fn data_dir() -> Option<PathBuf> {
        let dir = DATA_DIR.with(|d| d.borrow().clone())?;
        if !dir.exists()
            && let Some(old) = legacy_data_dir()
        {
            if let Some(parent) = dir.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            match std::fs::rename(&old, &dir) {
                Ok(()) => eprintln!("stella-engine: WebView2 data moved from {} to {}", old.display(), dir.display()),
                Err(e) => match copy_legacy(&old, &dir) {
                    Ok(()) => {
                        eprintln!("stella-engine: WebView2 data copied from {} to {} (move failed: {e})", old.display(), dir.display());
                        let _ = std::fs::remove_dir_all(&old);
                    }
                    // `dir` stays missing, so the next start tries again; this one keeps the
                    // sign-ins and storage by running from the old folder in place.
                    Err(copy) => {
                        eprintln!("stella-engine: WebView2 data stays at {} this time (move: {e}; copy: {copy})", old.display());
                        return Some(old);
                    }
                },
            }
        }
        if let Err(e) = std::fs::create_dir_all(&dir) {
            eprintln!("stella-engine: WebView2 data folder {} unavailable ({e}); using WebView2's default", dir.display());
            return None;
        }
        Some(dir)
    }

    /// Copies a legacy data folder to `dir` when it can't be renamed there (another volume, a
    /// file held open): into a sibling `.partial` folder first, renamed into place only once the
    /// whole copy landed, so a failed copy never leaves a `dir` that ends the migration. Caches
    /// WebView2 rebuilds by itself stay behind.
    fn copy_legacy(old: &std::path::Path, dir: &std::path::Path) -> std::io::Result<()> {
        const CACHES: &[&str] = &["Cache", "Code Cache", "GPUCache", "GrShaderCache", "ShaderCache", "DawnCache", "DawnGraphiteCache", "DawnWebGPUCache", "Crashpad"];
        fn copy_tree(from: &std::path::Path, to: &std::path::Path) -> std::io::Result<()> {
            std::fs::create_dir_all(to)?;
            for entry in std::fs::read_dir(from)? {
                let entry = entry?;
                let kind = entry.file_type()?;
                let target = to.join(entry.file_name());
                if kind.is_dir() {
                    if CACHES.iter().any(|c| entry.file_name() == *c) {
                        continue;
                    }
                    copy_tree(&entry.path(), &target)?;
                } else if kind.is_file() {
                    std::fs::copy(entry.path(), &target)?;
                }
            }
            Ok(())
        }
        let mut partial = dir.as_os_str().to_owned();
        partial.push(".partial");
        let partial = PathBuf::from(partial);
        let _ = std::fs::remove_dir_all(&partial);
        let copied = copy_tree(old, &partial).and_then(|()| std::fs::rename(&partial, dir));
        if copied.is_err() {
            let _ = std::fs::remove_dir_all(&partial);
        }
        copied
    }

    fn legacy_data_dir() -> Option<PathBuf> {
        let exe = std::env::current_exe().ok()?;
        let name = format!("{}.WebView2", exe.file_name()?.to_string_lossy());
        let own = exe.parent()?.to_path_buf();
        let mut candidates = vec![own.join(&name)];
        if let Some(runtimes) = own.parent() {
            for entry in std::fs::read_dir(runtimes).into_iter().flatten().flatten() {
                let path = entry.path();
                if path != own && entry.file_name().to_string_lossy().starts_with("stella-engine-") {
                    candidates.push(path.join(&name));
                }
            }
        }
        let modified = |p: &PathBuf| std::fs::metadata(p.join("EBWebView")).or_else(|_| std::fs::metadata(p)).and_then(|m| m.modified()).ok();
        candidates.into_iter().filter(|p| p.is_dir()).max_by_key(|p| modified(p))
    }

    /// Whether views can be built now; on first ask, starts the environment, warmed in `parent`.
    pub fn ready(parent: HWND) -> bool {
        if ENV.with(|e| matches!(*e.borrow(), State::Idle)) {
            start(parent);
        }
        ENV.with(|e| !matches!(*e.borrow(), State::Starting))
    }

    pub fn get() -> Option<ICoreWebView2Environment> {
        ENV.with(|e| match &*e.borrow() {
            State::Ready(env, _) => Some(env.clone()),
            _ => None,
        })
    }

    /// Closes the warm controller once a view keeps the browser up.
    pub fn cool() {
        let warm = ENV.with(|e| match &mut *e.borrow_mut() {
            State::Ready(_, warm) => warm.take(),
            _ => None,
        });
        if let Some(c) = warm {
            // SAFETY: on the UI thread that created it.
            let _ = unsafe { c.Close() };
        }
    }

    fn metric(name: &str, t0: Instant) {
        eprintln!("stella-engine metric {{\"metric\":\"{name}\",\"ms\":{:.1}}}", t0.elapsed().as_secs_f64() * 1000.0);
    }

    fn start(parent: HWND) {
        ENV.with(|e| *e.borrow_mut() = State::Starting);
        let t0 = Instant::now();
        let done = CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |status, env| {
            metric("webview_environment", t0);
            match (status, env) {
                (Ok(()), Some(env)) => warm(env, parent, t0),
                (status, _) => {
                    eprintln!("stella-engine: WebView2 environment failed: {status:?}");
                    ENV.with(|e| *e.borrow_mut() = State::Failed);
                }
            }
            Ok(())
        }));
        // Same arguments and language as wry's `create_environment` (autoplay on), in Stella's own data folder.
        let options = CoreWebView2EnvironmentOptions::default();
        let data = data_dir().map(|d| HSTRING::from(d.as_os_str())).unwrap_or_default();
        // SAFETY: COM calls on the UI thread, an STA like wry's; handlers run from its message loop.
        let started = unsafe {
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            options.set_additional_browser_arguments("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required".to_string());
            let mut lang = [0u16; MAX_LOCALE_NAME as usize];
            let len = LCIDToLocaleName(u32::from(GetUserDefaultUILanguage()), Some(&mut lang), LOCALE_ALLOW_NEUTRAL_NAMES);
            options.set_language(String::from_utf16_lossy(&lang[..(len.max(1) as usize - 1)]));
            CreateCoreWebView2EnvironmentWithOptions(PCWSTR::null(), &data, &ICoreWebView2EnvironmentOptions::from(options), &done)
        };
        if let Err(e) = started {
            eprintln!("stella-engine: WebView2 environment failed: {e}");
            ENV.with(|e| *e.borrow_mut() = State::Failed);
        }
    }

    fn warm(env: ICoreWebView2Environment, parent: HWND, t0: Instant) {
        let shared = env.clone();
        let done = CreateCoreWebView2ControllerCompletedHandler::create(Box::new(move |status, controller| {
            metric("webview_warm", t0);
            let warm = status.ok().and(controller);
            if let Some(c) = &warm {
                // SAFETY: on the UI thread, in the controller's completion.
                let _ = unsafe { c.SetIsVisible(false) };
            }
            ENV.with(|e| *e.borrow_mut() = State::Ready(shared, warm));
            Ok(())
        }));
        // SAFETY: on the UI thread; `parent` is the view's live window.
        if unsafe { env.CreateCoreWebView2Controller(parent, &done) }.is_err() {
            ENV.with(|e| *e.borrow_mut() = State::Ready(env, None));
        }
    }
}

fn build(n: u32, window: u32, p: &Props, r: [f32; 4], b: WebViewBuilder<'_>, schemes: &[String]) -> Result<WebView, String> {
    let id = format!("stella-{n}");
    let protocols: Arc<[String]> = p.protocols.clone().into();
    let load_protocols = protocols.clone();
    let mut b = b
        .with_id(&id)
        .with_bounds(rect(window, r))
        .with_transparent(p.transparent && cfg!(not(target_os = "linux")))
        .with_focused(false)
        .with_devtools(p.devtools || cfg!(debug_assertions))
        .with_initialization_script(PARENT_SHIM)
        .with_initialization_script(SCROLL_SHIM)
        .with_ipc_handler(move |req: Request<String>| {
            let body: serde_json::Value = serde_json::from_str(req.body()).unwrap_or(serde_json::Value::Null);
            if body.get("stellaScroll").is_some() {
                reback(live(n));
                return;
            }
            element_event(live(n), "message", json!({ "data": body.get("data"), "targetOrigin": body.get("targetOrigin") }), None);
        })
        .with_document_title_changed_handler(move |title: String| page_event(n, "title", json!({ "title": title })))
        .with_on_page_load_handler(move |ev: PageLoadEvent, url: String| {
            let phase = match ev {
                PageLoadEvent::Started => "started",
                PageLoadEvent::Finished => "finished",
            };
            page_event(n, "load", json!({ "phase": phase, "url": scheme_url::from_view(&load_protocols, &url) }));
            if matches!(ev, PageLoadEvent::Finished) {
                reback(live(n));
                loaded(live(n));
            }
        });
    #[cfg(target_os = "linux")]
    if let Some([r, g, b_, _]) = backdrop(n) {
        b = b.with_background_color((r, g, b_, 255));
    }
    #[cfg(not(target_os = "linux"))]
    {
        let protocols = protocols.clone();
        b = b.with_navigation_handler(move |url: String| {
            let mut ev = json!({ "url": scheme_url::from_view(&protocols, &url) });
            if let Some(main) = main_frame_only() {
                ev["mainFrame"] = json!(main);
            }
            element_event(live(n), "navigate", ev, None);
            true
        });
    }
    #[cfg(target_os = "windows")]
    {
        use wry::WebViewBuilderExtWindows;
        b = b.with_https_scheme(true);
    }
    #[cfg(not(target_os = "macos"))]
    if p.microphone {
        b = b.with_permission_handler(|kind| match kind {
            wry::PermissionKind::Microphone => wry::PermissionResponse::Allow,
            _ => wry::PermissionResponse::Default,
        });
    }
    if let Some(ua) = &p.user_agent {
        b = b.with_user_agent(ua.clone());
    }
    if let Some(js) = &p.preload {
        b = b.with_initialization_script(js.clone());
    }
    for scheme in schemes {
        let scheme = scheme.clone();
        let name = scheme.clone();
        b = b.with_asynchronous_custom_protocol(name, move |id, req: Request<Vec<u8>>, responder: RequestAsyncResponder| {
            // Linux registers a scheme once for every view, so the asking view picks the node.
            let n = live(id.strip_prefix("stella-").and_then(|v| v.parse().ok()).unwrap_or(n));
            let rid = NEXT_RID.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            PENDING.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).insert(rid, responder);
            let headers: serde_json::Map<String, serde_json::Value> =
                req.headers().iter().map(|(k, v)| (k.to_string(), json!(v.to_str().unwrap_or("")))).collect();
            let body = String::from_utf8(req.body().clone()).ok();
            element_event(
                n,
                "request",
                json!({ "rid": rid, "scheme": scheme, "url": req.uri().to_string(), "method": req.method().as_str(), "headers": headers, "body": body }),
                None,
            );
        });
    }
    #[cfg(not(target_os = "linux"))]
    {
        b = match (&p.url, &p.html) {
            (Some(u), _) => b.with_url(scheme_url::to_view(&protocols, u)),
            (None, Some(h)) => b.with_html(h),
            (None, None) => b.with_url("about:blank"),
        };
    }
    let handle = handle_of(window).ok_or("the webview's window isn't open")?;
    let view = handle.with_raw_handle(|raw| {
        // A Wayland surface can only parent surfaces of its own client, and WebKitGTK draws through
        // GTK's own connection, so wry builds children on X11 only (`main::linux_backend` keeps
        // the engine on XWayland unless STELLA_RUNE_BACKEND=wayland, as Electron Stella runs).
        #[cfg(target_os = "linux")]
        if matches!(raw.as_raw(), rune::raw_window_handle::RawWindowHandle::Wayland(_)) {
            return Err("webviews need the X11 backend (STELLA_RUNE_BACKEND=wayland has none)".to_string());
        }
        b.build_as_child(&raw).map_err(|e| e.to_string())
    })??;
    #[cfg(target_os = "linux")]
    {
        main_frame_navigations(n, &view);
        forward_hover(n, &view);
        enable_webrtc(&view);
        crate::webview_popups::trim_context_menu(&view);
        crate::webview_look::prepare(&view);
        match (&p.url, &p.html) {
            (Some(u), _) => view.load_url(u).map_err(|e| e.to_string())?,
            (None, Some(h)) => view.load_html(h).map_err(|e| e.to_string())?,
            (None, None) => {}
        }
    }
    #[cfg(target_os = "macos")]
    mac::track_main_frame(&view);
    #[cfg(not(target_os = "linux"))]
    crate::webview_look::prepare(&view);
    Ok(view)
}

/// Runs `f` on every open view.
#[cfg(not(target_os = "linux"))]
pub fn each(f: impl Fn(&WebView)) {
    VIEWS.with(|v| v.borrow().values().for_each(|view| f(&view.view)));
}

/// WebView2's NavigationStarting is main-frame only; WKWebView's policy also asks for subframes,
/// so there the flag is the frame of the action being decided.
#[cfg(not(target_os = "linux"))]
fn main_frame_only() -> Option<bool> {
    #[cfg(target_os = "macos")]
    return mac::deciding_main_frame();
    #[cfg(not(target_os = "macos"))]
    Some(true)
}

/// WebKitGTK asks navigation policy for subframes too without saying which frame; the response
/// policy does, so `navigate` comes from a main frame's document response. A main-frame load
/// that gets no response (an unknown scheme, a policy cancel, a network error) reports through
/// `load-failed`, which is main-frame only.
#[cfg(target_os = "linux")]
fn main_frame_navigations(n: u32, view: &WebView) {
    use gtk::prelude::Cast;
    use webkit2gtk::{PolicyDecisionType, ResponsePolicyDecision, ResponsePolicyDecisionExt, URIResponseExt, WebViewExt};
    use wry::WebViewExtUnix;
    let reported = std::rc::Rc::new(std::cell::RefCell::new(String::new()));
    let seen = reported.clone();
    let web = view.webview();
    web.connect_decide_policy(move |_, decision, kind| {
        if kind != PolicyDecisionType::Response {
            return false;
        }
        let Some(r) = decision.downcast_ref::<ResponsePolicyDecision>() else { return false };
        if r.is_main_frame_main_resource() {
            let url = r.response().and_then(|res| res.uri()).map(|u| u.to_string()).unwrap_or_default();
            *seen.borrow_mut() = url.clone();
            element_event(live(n), "navigate", json!({ "url": url, "mainFrame": true }), None);
        }
        false
    });
    web.connect_load_failed(move |_, _, uri, _| {
        if *reported.borrow() != uri {
            *reported.borrow_mut() = uri.to_owned();
            element_event(live(n), "navigate", json!({ "url": uri, "mainFrame": true }), None);
        }
        false
    });
}

/// The pointer over a native view never reaches Rune, so what holds the view would never light
/// its hover, where Chromium's `:hover` holds for an iframe's ancestors: the view tells Rune
/// where the pointer is as it enters, and as it moves (at most every 100 ms). Leaving for Rune's
/// own area or out of the window, Rune hears it from the window itself.
#[cfg(target_os = "linux")]
fn forward_hover(n: u32, view: &WebView) {
    use gtk::prelude::WidgetExt;
    use std::cell::Cell;
    use std::rc::Rc;
    use std::time::{Duration, Instant};
    use wry::WebViewExtUnix;
    let web = view.webview();
    let last: Rc<Cell<Option<Instant>>> = Rc::new(Cell::new(None));
    let tell = move |w: &webkit2gtk::WebView, (x, y): (f64, f64), entered: bool| {
        if !entered && last.get().is_some_and(|t| t.elapsed() < Duration::from_millis(100)) {
            return;
        }
        last.set(Some(Instant::now()));
        let scale = w.scale_factor() as f32;
        let n = live(n);
        let Some((window, rect)) = VIEWS.with(|v| v.borrow().get(&n).map(|x| (x.window, x.rect))) else { return };
        let k = handle_of(window).and_then(|h| h.scale()).unwrap_or(1.0) as f32 * ui_zoom(window);
        let at = [rect[0] + x as f32 * scale / k, rect[1] + y as f32 * scale / k];
        if let Some(h) = handle_of(window) {
            let _ = h.inject_script(json!([{ "type": "move", "x": at[0], "y": at[1] }]));
        }
    };
    let tell = Rc::new(tell);
    let on_enter = tell.clone();
    web.connect_enter_notify_event(move |w, e| {
        on_enter(w, e.position(), true);
        gtk::glib::Propagation::Proceed
    });
    web.connect_motion_notify_event(move |w, e| {
        tell(w, e.position(), false);
        gtk::glib::Propagation::Proceed
    });
}

/// The pointer over WebView2 is the browser's child windows', in another process, so Rune
/// would never light what holds the view, where Chromium's `:hover` holds for an iframe's
/// ancestors. A hook on the system's cursor moves (no work while the pointer rests) tells Rune
/// where the pointer is as it enters a view and as it moves (at most every 50 ms), and moves Rune's
/// pointer off the window when it leaves a view for another app. Leaving for Rune's own area,
/// Rune hears it from its window.
#[cfg(target_os = "windows")]
mod win_hover {
    use std::sync::Mutex;
    use std::sync::Once;
    use std::time::{Duration, Instant};
    use windows::Win32::Foundation::{HWND, POINT};
    use windows::Win32::Graphics::Gdi::ScreenToClient;
    use windows::Win32::UI::Accessibility::{HWINEVENTHOOK, SetWinEventHook};
    use windows::Win32::UI::WindowsAndMessaging::{
        DispatchMessageW, EVENT_OBJECT_LOCATIONCHANGE, GA_ROOT, GetAncestor, GetCursorPos, GetMessageW, GetWindowRect, GetWindowThreadProcessId,
        IsWindowVisible, MSG, OBJID_CURSOR, WINEVENT_OUTOFCONTEXT, WindowFromPoint,
    };
    use windows::Win32::Foundation::RECT;

    #[derive(Clone, Copy)]
    enum Pointer {
        Over { root: isize, x: i32, y: i32 },
        Left { root: isize },
    }

    static LATEST: Mutex<Option<Pointer>> = Mutex::new(None);

    struct Seen {
        over: Option<isize>,
        told: Option<Instant>,
    }
    static SEEN: Mutex<Seen> = Mutex::new(Seen { over: None, told: None });

    /// Click-through windows that still hear the pointer move (Electron's
    /// `setIgnoreMouseEvents(true, { forward: true })`): Windows sends a WS_EX_TRANSPARENT window
    /// no mouse messages, so this hook tells Rune of every move over one. By window node.
    static FORWARD: Mutex<Vec<(u32, isize)>> = Mutex::new(Vec::new());

    pub fn forward(node: u32, root: Option<isize>) {
        let mut f = FORWARD.lock().unwrap_or_else(|e| e.into_inner());
        f.retain(|(n, _)| *n != node);
        if let Some(root) = root {
            f.push((node, root));
            drop(f);
            start();
        }
    }

    fn forwarding_at(at: POINT) -> Option<isize> {
        let f = FORWARD.lock().unwrap_or_else(|e| e.into_inner());
        f.iter().map(|(_, r)| *r).find(|r| {
            let h = HWND(*r as *mut _);
            let mut rc = RECT::default();
            // SAFETY: plain queries of a window this process made; a closed one fails them.
            let live = unsafe { IsWindowVisible(h).as_bool() && GetWindowRect(h, &mut rc).is_ok() };
            live && at.x >= rc.left && at.x < rc.right && at.y >= rc.top && at.y < rc.bottom
        })
    }

    pub fn start() {
        static ONCE: Once = Once::new();
        ONCE.call_once(|| {
            std::thread::spawn(|| {
                // SAFETY: an out-of-context hook delivered to this thread's own message loop.
                unsafe {
                    let hook = SetWinEventHook(EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_LOCATIONCHANGE, None, Some(moved), 0, 0, WINEVENT_OUTOFCONTEXT);
                    if hook.is_invalid() {
                        return;
                    }
                    let mut msg = MSG::default();
                    while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                        DispatchMessageW(&msg);
                    }
                }
            });
        });
    }

    unsafe extern "system" fn moved(_: HWINEVENTHOOK, _: u32, _: HWND, object: i32, _: i32, _: u32, _: u32) {
        if object != OBJID_CURSOR.0 {
            return;
        }
        let mut at = POINT::default();
        // SAFETY: plain queries of the cursor and the window under it.
        let (over, root) = unsafe {
            if GetCursorPos(&mut at).is_err() {
                return;
            }
            let hit = WindowFromPoint(at);
            let root = GetAncestor(hit, GA_ROOT);
            let mut pid = 0;
            GetWindowThreadProcessId(root, Some(&mut pid as *mut u32));
            let ours = !root.is_invalid() && pid == std::process::id();
            (ours && hit != root, ours.then_some(root.0 as isize))
        };
        let forwarded = forwarding_at(at);
        let (over, root) = match forwarded {
            Some(r) => (true, Some(r)),
            None => (over, root),
        };
        let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
        let tell = if over {
            let root = root.unwrap_or_default();
            let entered = seen.over != Some(root);
            if !entered && forwarded.is_none() && seen.told.is_some_and(|t| t.elapsed() < Duration::from_millis(50)) {
                return;
            }
            seen.over = Some(root);
            seen.told = Some(Instant::now());
            Pointer::Over { root, x: at.x, y: at.y }
        } else {
            let Some(was) = seen.over.take() else { return };
            if root == Some(was) {
                return;
            }
            Pointer::Left { root: was }
        };
        drop(seen);
        *LATEST.lock().unwrap_or_else(|e| e.into_inner()) = Some(tell);
        crate::windows::wake_all();
    }

    /// On the UI thread: hands Rune the latest pointer the hook saw over a view.
    pub fn drain() {
        let Some(p) = LATEST.lock().unwrap_or_else(|e| e.into_inner()).take() else { return };
        let root = match p {
            Pointer::Over { root, .. } | Pointer::Left { root } => root,
        };
        let windows: Vec<u32> = crate::engine::read(|e| e.windows.keys().copied().collect());
        let Some(window) = windows.into_iter().find(|w| super::hwnd_of(*w).0 as isize == root) else { return };
        let Some(h) = super::handle_of(window) else { return };
        let at = match p {
            Pointer::Over { x, y, .. } => {
                let mut pt = POINT { x, y };
                // SAFETY: `root` is this window's live handle, on its own thread.
                if !unsafe { ScreenToClient(HWND(root as *mut _), &mut pt) }.as_bool() {
                    return;
                }
                let k = h.scale().unwrap_or(1.0) as f32 * super::ui_zoom(window);
                [pt.x as f32 / k, pt.y as f32 / k]
            }
            Pointer::Left { .. } => [-100_000.0, -100_000.0],
        };
        let _ = h.inject_script(serde_json::json!([{ "type": "move", "x": at[0], "y": at[1] }]));
    }
}

/// WebKitGTK ships WebRTC off (Chromium and WKWebView have it on) and reads the setting when a
/// document is created, so it is set before the view's first load.
#[cfg(target_os = "linux")]
fn enable_webrtc(view: &WebView) {
    use webkit2gtk::{SettingsExt, WebViewExt};
    use wry::WebViewExtUnix;
    if let Some(settings) = WebViewExt::settings(&view.webview()) {
        settings.set_enable_webrtc(true);
    }
}

/// Creates the WebView of node `n` in a hidden window, at `r` until the window shows and draws.
pub fn place_hidden(n: u32, window: u32, r: [f32; 4]) {
    if !VIEWS.with(|v| v.borrow().contains_key(&n)) && !WAITING.with(|w| w.borrow().contains_key(&n)) {
        place(n, window, r);
    }
}

/// Places (creating on first use) the WebView for node `n` at its slot's drawn rect.
pub fn place(n: u32, window: u32, r: [f32; 4]) {
    let exists = VIEWS.with(|v| v.borrow().contains_key(&n));
    if !exists && !handle_of(window).is_some_and(|h| h.with_raw_handle(|_| ()).is_ok()) {
        WAITING.with(|w| w.borrow_mut().insert(n, (window, r)));
        return;
    }
    #[cfg(target_os = "windows")]
    if !exists && !win_env::ready(hwnd_of(window)) {
        WAITING.with(|w| w.borrow_mut().insert(n, (window, r)));
        return;
    }
    let props = if exists { None } else { engine::read(|e| e.tree.get(n).map(|node| (*node.props).clone())) };
    let exists = exists || props.as_ref().is_some_and(|p| claim_parked(n, window, p));
    if !exists {
        let Some(p) = props else { return };
        let t0 = std::time::Instant::now();
        match create(n, window, &p, r) {
            Ok(view) => {
                let _ = view.set_bounds(rect(window, r));
                #[cfg(target_os = "macos")]
                mac::round(&view, corners(&p));
                #[cfg(target_os = "windows")]
                {
                    win_env::cool();
                    win_hover::start();
                }
                eprintln!("stella-engine metric {{\"metric\":\"webview_created\",\"ms\":{:.1},\"node\":{n}}}", t0.elapsed().as_secs_f64() * 1000.0);
                VIEWS.with(|v| {
                    v.borrow_mut().insert(n, View { view, window, born: n, key: p.id.clone(), baked: baked(&p), protocols: p.protocols.clone().into(), url: p.url.clone(), html: p.html.clone(), rect: r, visible: true, corners: corners(&p), covered: false, backed: false, applied: None, zoom: 1.0, zoomed_at: (0.0, 0.0), #[cfg(target_os = "linux")] backdrop: backdrop(n) })
                });
                #[cfg(target_os = "linux")]
                bridge_views();
                element_event(n, "ready", json!({}), None);
            }
            Err(e) => {
                eprintln!("stella-engine: webview failed: {e}");
                element_event(n, "error", json!({ "error": e }), None);
                return;
            }
        }
    }
    let shape = shape(n, window, r);
    let unseen = unseen(n);
    // Closing a pop-up runs GTK handlers that read VIEWS, so it waits for the borrow to end.
    #[cfg_attr(not(target_os = "linux"), allow(unused_variables))]
    let hid = VIEWS.with(|v| {
        let mut v = v.borrow_mut();
        let Some(view) = v.get_mut(&n) else { return false };
        let k = handle_of(window).and_then(|h| h.scale()).unwrap_or(1.0) as f32;
        let z = ui_zoom(window);
        if view.rect != r || view.zoomed_at.1 != z {
            let _ = view.view.set_bounds(rect(window, r));
            view.rect = r;
        }
        let hidden = r[2] < 1.0 || r[3] < 1.0 || shape.is_none() || view.covered || unseen || EARLY.with(|e| e.borrow().contains_key(&n));
        if view.zoomed_at != (k, z) {
            view.zoomed_at = (k, z);
            zoom(view, k, z);
            #[cfg(target_os = "macos")]
            mac::round(&view.view, view.corners.map(|c| c * z));
        }
        #[cfg(target_os = "linux")]
        if let Some(color) = backdrop(n)
            && view.backdrop != Some(color)
        {
            use wry::WebViewExtUnix;
            view.backdrop = Some(color);
            let [r, g, b, a] = color.map(|c| c as f64 / 255.0);
            webkit2gtk::WebViewExt::set_background_color(&view.view.webview(), &gtk::gdk::RGBA::new(r, g, b, a));
            native_shape::background(&view.view, color);
        }
        if !hidden && let Some(s) = shape {
            let key = (s, r, view.corners, k * z);
            if view.applied.as_ref() != Some(&key) {
                #[cfg(target_os = "macos")]
                mac::mask(&view.view, r, Some(&key.0), z);
                #[cfg(any(target_os = "linux", target_os = "windows"))]
                native_shape::apply(&view.view, r, &key.0, view.corners, k * z);
                view.applied = Some(key);
            }
        }
        if view.visible == hidden {
            let _ = view.view.set_visible(!hidden);
            view.visible = !hidden;
            return hidden;
        }
        false
    });
    #[cfg(target_os = "linux")]
    if hid
        && let Some(web) = VIEWS.with(|v| v.borrow().get(&n).map(|x| wry::WebViewExtUnix::webview(&x.view)))
        && crate::webview_popups::dismiss(&web)
    {
        eprintln!("stella-engine: webview {n} hid with a pop-up open; closed it and released its grab");
    }
}

/// Whether `n` or an ancestor is `hidden` or fully transparent (a retained tab in the
/// background), where the engine draws nothing and a page would still show.
fn unseen(n: u32) -> bool {
    engine::read(|e| {
        let mut at = n;
        while let Some(node) = e.tree.get(at) {
            if node.props.hidden || node.props.opacity == Some(0.0) {
                return true;
            }
            if node.parent == at || at == 0 {
                return false;
            }
            at = node.parent;
        }
        false
    })
}

/// What shows of a native view that can't be masked by layers: a region of device-pixel rects,
/// set as the view's window shape so it neither draws nor takes the pointer outside it.
#[cfg(any(target_os = "linux", target_os = "windows"))]
mod native_shape {
    /// Rows of the view's own rounded rect, of what its clips leave, of what is cut out, and of
    /// what only takes the pointer from it.
    type Region<'a> = (&'a [[i32; 4]], &'a [[i32; 4]], &'a [[i32; 4]], &'a [[i32; 4]]);
    /// Device-pixel rows `[x, y, w, h]` covering a rect with corner radii (top-left, top-right,
    /// bottom-right, bottom-left), relative to `origin`; rows with the same span are merged.
    fn rows(r: [f32; 4], c: [f32; 4], k: f32, origin: [i32; 2]) -> Vec<[i32; 4]> {
        let (x0, y0) = ((r[0] * k).round() as i32, (r[1] * k).round() as i32);
        let (x1, y1) = (((r[0] + r[2]) * k).round() as i32, ((r[1] + r[3]) * k).round() as i32);
        let (w, h) = ((x1 - x0) as f32, (y1 - y0) as f32);
        let c = c.map(|v| (v * k).clamp(0.0, w.min(h) / 2.0));
        let inset = |rad: f32, d: f32| if d <= 0.0 || rad <= 0.0 { 0.0 } else { rad - (rad * rad - d * d).max(0.0).sqrt() };
        let mut out: Vec<[i32; 4]> = Vec::new();
        for y in y0..y1 {
            let yc = (y - y0) as f32 + 0.5;
            let left = inset(c[0], c[0] - yc).max(inset(c[3], yc - (h - c[3])));
            let right = inset(c[1], c[1] - yc).max(inset(c[2], yc - (h - c[2])));
            let (a, b) = (x0 + left.round() as i32, x1 - right.round() as i32);
            if b <= a {
                continue;
            }
            let row = [a - origin[0], y - origin[1], b - a, 1];
            match out.last_mut() {
                Some(last) if last[0] == row[0] && last[2] == row[2] && last[1] + last[3] == row[1] => last[3] += 1,
                _ => out.push(row),
            }
        }
        out
    }

    /// The view at `r` shows `shape` (window coordinates), rounded by its own `corners`.
    pub fn apply(view: &wry::WebView, r: [f32; 4], shape: &super::Shape, corners: [f32; 4], k: f32) {
        let origin = [(r[0] * k).round() as i32, (r[1] * k).round() as i32];
        let whole = shape.cuts.is_empty() && shape.hits.is_empty() && super::contains(shape.vis, r) && corners.iter().chain(&shape.round).all(|c| *c <= 0.0);
        if whole {
            platform::set(view, None);
            return;
        }
        let own = rows(r, corners, k, origin);
        let vis = rows(shape.vis, shape.round, k, origin);
        let cuts: Vec<[i32; 4]> = shape.cuts.iter().flat_map(|(c, radii)| rows(*c, *radii, k, origin)).collect();
        let hits: Vec<[i32; 4]> = shape.hits.iter().flat_map(|(c, radii)| rows(*c, *radii, k, origin)).collect();
        platform::set(view, Some((&own, &vis, &cuts, &hits)));
    }

    #[cfg(target_os = "linux")]
    pub use platform::background;

    #[cfg(target_os = "linux")]
    mod platform {
        use gtk::prelude::{Cast, WidgetExt};
        use std::sync::OnceLock;
        use wry::WebViewExtUnix;
        use x11_dl::xfixes;
        use x11_dl::xlib::XRectangle;

        const SHAPE_BOUNDING: i32 = 0;
        const SHAPE_INPUT: i32 = 2;

        fn lib() -> Option<&'static xfixes::Xlib> {
            static LIB: OnceLock<Option<xfixes::Xlib>> = OnceLock::new();
            LIB.get_or_init(|| xfixes::Xlib::open().ok()).as_ref()
        }

        /// wry's X11 container (the foreign window its GTK toplevel wraps) with GDK's display.
        fn container(view: &wry::WebView) -> Option<(*mut x11_dl::xlib::Display, std::os::raw::c_ulong, gtk::gdk::Display)> {
            let top = view.webview().toplevel().and_then(|t| t.downcast::<gtk::Window>().ok())?;
            let xw = top.window()?.downcast::<gdkx11::X11Window>().ok()?;
            let display = gtk::gdk::Display::default()?;
            let xd = display.clone().downcast::<gdkx11::X11Display>().ok()?;
            // SAFETY: GDK's Xlib display, alive as long as GDK is.
            let dpy = unsafe { xd.xdisplay() } as *mut x11_dl::xlib::Display;
            Some((dpy, xw.xid(), display))
        }

        /// What the X server fills the container and the view's own windows with where it exposes
        /// them before WebKit draws.
        pub fn background(view: &wry::WebView, [r, g, b, _]: [u8; 4]) {
            fn paint(window: &gtk::gdk::Window, color: &gtk::cairo::SolidPattern) {
                use gtk::gdk::prelude::WindowExtManual;
                window.set_background_pattern(Some(color));
                window.children().iter().for_each(|child| paint(child, color));
            }
            if let Some(window) = view.webview().window() {
                paint(&window, &gtk::cairo::SolidPattern::from_rgb(f64::from(r) / 255.0, f64::from(g) / 255.0, f64::from(b) / 255.0));
            }
            static XLIB: OnceLock<Option<x11_dl::xlib::Xlib>> = OnceLock::new();
            let Some(x) = XLIB.get_or_init(|| x11_dl::xlib::Xlib::open().ok()).as_ref() else { return };
            let Some((dpy, win, display)) = container(view) else { return };
            let pixel = 0xff00_0000 | std::os::raw::c_ulong::from(r) << 16 | std::os::raw::c_ulong::from(g) << 8 | std::os::raw::c_ulong::from(b);
            gtk::gdk::error_trap_push();
            // SAFETY: `dpy` is GDK's live Xlib display and `win` wry's container.
            unsafe { (x.XSetWindowBackground)(dpy, win, pixel) };
            display.flush();
            gtk::gdk::error_trap_pop_ignored();
        }

        /// Shapes wry's X11 container (the foreign window its GTK toplevel wraps): the X server
        /// clips the page's drawing and pointer hits to the region, and the engine window under
        /// it gets what falls outside.
        pub fn set(view: &wry::WebView, region: Option<super::Region<'_>>) {
            let Some(x) = lib() else { return };
            let Some((dpy, win, display)) = container(view) else { return };
            let make = |rects: &[[i32; 4]]| {
                let mut xr: Vec<XRectangle> = rects.iter().map(|q| XRectangle { x: q[0] as i16, y: q[1] as i16, width: q[2].max(0) as u16, height: q[3].max(0) as u16 }).collect();
                // SAFETY: `dpy` is GDK's live Xlib display; the rects outlive the call.
                unsafe { (x.XFixesCreateRegion)(dpy, xr.as_mut_ptr(), xr.len() as i32) }
            };
            gtk::gdk::error_trap_push();
            match region {
                None => {
                    // SAFETY: as above; region 0 (None) removes the shape.
                    unsafe {
                        (x.XFixesSetWindowShapeRegion)(dpy, win, SHAPE_BOUNDING, 0, 0, 0);
                        (x.XFixesSetWindowShapeRegion)(dpy, win, SHAPE_INPUT, 0, 0, 0);
                    }
                }
                Some((own, vis, cuts, hits)) => {
                    let (a, b, c, d) = (make(own), make(vis), make(cuts), make(hits));
                    // SAFETY: as above; every region is created here and destroyed after use.
                    unsafe {
                        (x.XFixesIntersectRegion)(dpy, a, a, b);
                        (x.XFixesSubtractRegion)(dpy, a, a, c);
                        (x.XFixesSetWindowShapeRegion)(dpy, win, SHAPE_BOUNDING, 0, 0, a);
                        (x.XFixesSubtractRegion)(dpy, a, a, d);
                        (x.XFixesSetWindowShapeRegion)(dpy, win, SHAPE_INPUT, 0, 0, a);
                        for r in [a, b, c, d] {
                            (x.XFixesDestroyRegion)(dpy, r);
                        }
                    }
                }
            }
            display.flush();
            gtk::gdk::error_trap_pop_ignored();
        }
    }

    #[cfg(target_os = "windows")]
    mod platform {
        use windows::Win32::Graphics::Gdi::{CombineRgn, CreateRectRgn, DeleteObject, HRGN, RGN_AND, RGN_DIFF, RGN_OR, SetWindowRgn};
        use wry::WebViewExtWindows;

        fn region(rects: &[[i32; 4]]) -> HRGN {
            // SAFETY: plain GDI region calls on regions made here.
            unsafe {
                let out = CreateRectRgn(0, 0, 0, 0);
                for q in rects {
                    let one = CreateRectRgn(q[0], q[1], q[0] + q[2], q[1] + q[3]);
                    CombineRgn(Some(out), Some(out), Some(one), RGN_OR);
                    let _ = DeleteObject(one.into());
                }
                out
            }
        }

        /// Sets the window region of wry's WebView2 container: Windows clips the container and
        /// its child windows (the browser's) to it, in drawing and hit testing. A window region
        /// can't take the pointer without hiding what it covers, so input-only boxes stay the
        /// page's: its input belongs to the browser's own child windows, in another process.
        pub fn set(view: &wry::WebView, rows: Option<super::Region<'_>>) {
            let hwnd = view.hwnd();
            // SAFETY: `hwnd` is wry's live container; the system owns a region once it is set.
            unsafe {
                match rows {
                    None => {
                        SetWindowRgn(hwnd, None, true);
                    }
                    Some((own, vis, cuts, _)) => {
                        let (a, b, c) = (region(own), region(vis), region(cuts));
                        CombineRgn(Some(a), Some(a), Some(b), RGN_AND);
                        CombineRgn(Some(a), Some(a), Some(c), RGN_DIFF);
                        let _ = DeleteObject(b.into());
                        let _ = DeleteObject(c.into());
                        SetWindowRgn(hwnd, Some(a), true);
                    }
                }
            }
        }
    }
}

/// Applies the view's page zoom at window scale `k` and the window's UI zoom `z`: a CSS pixel is
/// one engine point, which the UI zoom enlarges as Electron's page zoom does its iframes.
/// WebKitGTK lays pages out at GTK's integer scale (GDK_SCALE), not the window's: its zoom
/// makes up the difference.
fn zoom(view: &View, k: f32, z: f32) {
    #[cfg(target_os = "linux")]
    let base = {
        use gtk::prelude::WidgetExt;
        use wry::WebViewExtUnix;
        f64::from(k) / f64::from(view.view.webview().scale_factor().max(1))
    };
    #[cfg(not(target_os = "linux"))]
    let base = {
        let _ = k;
        1.0
    };
    let _ = view.view.zoom(base * f64::from(z) * view.zoom);
}

/// The webview's corner radii (top-left, top-right, bottom-right, bottom-left).
fn corners(p: &Props) -> [f32; 4] {
    p.corners.unwrap_or([p.radius.unwrap_or(0.0); 4])
}

/// A shown webview's pixels at its placed rect, for drawing into a captured frame: only inside
/// `clip` and outside `cuts`, as on screen.
pub struct Shot {
    pub rect: [f32; 4],
    pub corners: [f32; 4],
    pub clip: Option<[f32; 4]>,
    /// The corner radii a rounded clip gives `clip`.
    pub clip_round: [f32; 4],
    pub cuts: Vec<([f32; 4], [f32; 4])>,
    pub image: image::RgbaImage,
}

/// Snapshots still to come, those taken, and who hears them all.
type Gathering = (usize, Vec<Shot>, Option<Box<dyn FnOnce(Vec<Shot>) + Send>>);

/// Takes the page's current pixels, at the view's size in device pixels or larger.
fn snap(view: &WebView, done: impl FnOnce(Option<image::RgbaImage>) + 'static) {
    #[cfg(target_os = "macos")]
    mac::snapshot(view, done);
    #[cfg(target_os = "linux")]
    gtk_snap::snapshot(view, done);
    #[cfg(target_os = "windows")]
    win_snap::snapshot(view, done);
}

/// Snapshots every shown webview of `window` and hands them to `done` once all have answered.
pub fn snapshots(window: u32, done: Box<dyn FnOnce(Vec<Shot>) + Send>) {
    let targets: Vec<(u32, [f32; 4], Option<Shape>)> = VIEWS.with(|v| {
        v.borrow().iter().filter(|(_, x)| x.window == window && x.visible).map(|(n, x)| (*n, x.rect, x.applied.as_ref().map(|a| a.0.clone()))).collect()
    });
    if targets.is_empty() {
        done(Vec::new());
        return;
    }
    let pending = std::rc::Rc::new(RefCell::new((targets.len(), Vec::new(), Some(done))));
    let answer = |pending: &std::rc::Rc<RefCell<Gathering>>, shot: Option<Shot>| {
        let mut p = pending.borrow_mut();
        p.0 -= 1;
        p.1.extend(shot);
        if p.0 == 0
            && let Some(done) = p.2.take()
        {
            done(std::mem::take(&mut p.1));
        }
    };
    // Captured frames are in window points.
    let z = ui_zoom(window);
    let at = |q: [f32; 4]| q.map(|v| v * z);
    for (n, rect, shape) in targets {
        let c = engine::read(|e| e.tree.get(n).map(|node| corners(&node.props)).unwrap_or_default()).map(|v| v * z);
        let (clip, clip_round, cuts) = match shape {
            Some(s) => (Some(at(s.vis)), at(s.round), s.cuts.iter().map(|(q, k)| (at(*q), at(*k))).collect()),
            None => (None, [0.0; 4], Vec::new()),
        };
        let rect = at(rect);
        let pending = pending.clone();
        let sent = with_view(n, |view| {
            let pending = pending.clone();
            snap(&view.view, move |image| answer(&pending, image.map(|image| Shot { rect, corners: c, clip, clip_round, cuts, image })));
        });
        if sent.is_err() {
            answer(&pending, None);
        }
    }
}

/// WebView2's capture of the page as a PNG, decoded on a worker. Its answer, or a capture that
/// couldn't start, reaches `done` from the window's next poll: never inside the caller, which
/// holds the views (`cover` places the view from `done`).
#[cfg(target_os = "windows")]
mod win_snap {
    use std::cell::{Cell, RefCell};
    use std::collections::HashMap;
    use std::rc::Rc;
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicU64, Ordering};
    use webview2_com::CapturePreviewCompletedHandler;
    use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG;
    use windows::Win32::Foundation::HGLOBAL;
    use windows::Win32::System::Com::StructuredStorage::CreateStreamOnHGlobal;
    use windows::Win32::System::Com::{IStream, STREAM_SEEK_SET};
    use wry::WebViewExtWindows;

    type Done = Box<dyn FnOnce(Option<image::RgbaImage>)>;

    thread_local! {
        static WAITING: RefCell<HashMap<u64, Done>> = RefCell::new(HashMap::new());
    }
    static READY: Mutex<Vec<(u64, Option<image::RgbaImage>)>> = Mutex::new(Vec::new());
    static NEXT: AtomicU64 = AtomicU64::new(1);

    fn ready(id: u64, image: Option<image::RgbaImage>) {
        READY.lock().unwrap_or_else(|e| e.into_inner()).push((id, image));
        crate::windows::wake_all();
    }

    pub fn snapshot(view: &wry::WebView, done: impl FnOnce(Option<image::RgbaImage>) + 'static) {
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        WAITING.with(|w| w.borrow_mut().insert(id, Box::new(done)));
        let answered = Rc::new(Cell::new(false));
        let started = {
            let answered = answered.clone();
            // SAFETY: on the UI thread with wry's live controller; the stream is kept by the
            // completion, which reads it back.
            unsafe {
                view.controller().CoreWebView2().and_then(|web| {
                    let stream: IStream = CreateStreamOnHGlobal(HGLOBAL::default(), true)?;
                    let png = stream.clone();
                    let handler = CapturePreviewCompletedHandler::create(Box::new(move |status| {
                        answered.set(true);
                        let bytes = status.ok().and_then(|_| read(&png));
                        let spawned = std::thread::Builder::new()
                            .name("stella-snapshot".into())
                            .spawn(move || ready(id, bytes.and_then(|b| image::load_from_memory_with_format(&b, image::ImageFormat::Png).ok()).map(|i| i.to_rgba8())));
                        if spawned.is_err() {
                            ready(id, None);
                        }
                        Ok(())
                    }));
                    web.CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG, &stream, &handler)
                })
            }
        };
        if started.is_err() && !answered.get() {
            ready(id, None);
        }
    }

    fn read(stream: &IStream) -> Option<Vec<u8>> {
        // SAFETY: reading back the memory stream the capture wrote, on its own thread.
        unsafe {
            stream.Seek(0, STREAM_SEEK_SET, None).ok()?;
            let mut bytes = Vec::new();
            let mut buf = vec![0u8; 1 << 16];
            loop {
                let mut got = 0u32;
                stream.Read(buf.as_mut_ptr().cast(), buf.len() as u32, Some(&mut got as *mut u32)).ok().ok()?;
                if got == 0 {
                    break;
                }
                bytes.extend_from_slice(&buf[..got as usize]);
            }
            Some(bytes)
        }
    }

    /// On the UI thread, from the window's poll.
    pub fn answer() {
        let ready = std::mem::take(&mut *READY.lock().unwrap_or_else(|e| e.into_inner()));
        for (id, image) in ready {
            if let Some(done) = WAITING.with(|w| w.borrow_mut().remove(&id)) {
                done(image);
            }
        }
    }
}

/// A click-through window `node` hears the pointer move over it while `on`.
#[cfg(target_os = "windows")]
pub fn forward_pointer(node: u32, on: bool) {
    let root = on.then(|| hwnd_of(node).0 as isize).filter(|r| *r != 0);
    win_hover::forward(node, root);
}

/// What other threads left for the UI thread: snapshots and the pointer over a view.
#[cfg(target_os = "windows")]
pub fn tick() {
    win_snap::answer();
    win_hover::drain();
}

#[cfg(target_os = "linux")]
mod gtk_snap {
    use webkit2gtk::{SnapshotOptions, SnapshotRegion, WebViewExt};
    use wry::WebViewExtUnix;

    pub fn snapshot(view: &wry::WebView, done: impl FnOnce(Option<image::RgbaImage>) + 'static) {
        view.webview().snapshot(SnapshotRegion::Visible, SnapshotOptions::TRANSPARENT_BACKGROUND, None::<&gtk::gio::Cancellable>, move |res| {
            done(res.ok().and_then(decode));
        });
    }

    /// Cairo's ARGB32 is premultiplied, in native-endian words (BGRA bytes here).
    fn decode(surface: gtk::cairo::Surface) -> Option<image::RgbaImage> {
        let mut img = gtk::cairo::ImageSurface::try_from(surface).ok()?;
        img.flush();
        let (w, h, stride) = (img.width() as usize, img.height() as usize, img.stride() as usize);
        let data = img.data().ok()?;
        let mut px = Vec::with_capacity(w * h * 4);
        for y in 0..h {
            for x in 0..w {
                let i = y * stride + x * 4;
                let (b, g, r, a) = (data[i], data[i + 1], data[i + 2], data[i + 3]);
                let un = |c: u8| if a == 0 { 0 } else { ((u32::from(c) * 255 + u32::from(a) / 2) / u32::from(a)).min(255) as u8 };
                px.extend_from_slice(&[un(r), un(g), un(b), a]);
            }
        }
        image::RgbaImage::from_raw(w as u32, h as u32, px)
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use std::cell::{Cell, RefCell};
    use std::sync::OnceLock;

    use objc2::runtime::{AnyObject, Imp, Sel};
    use objc2::sel;
    use objc2_web_kit::WKNavigationAction;

    use std::collections::HashMap;
    use std::sync::atomic::{AtomicU64, Ordering};

    use block2::RcBlock;
    use dispatch2::DispatchQueue;
    use objc2_app_kit::NSImage;
    use objc2_core_foundation::{CGPoint, CGRect, CGSize};
    use objc2_core_graphics::{CGBitmapContextCreate, CGColorSpace, CGContext, CGImage, CGImageAlphaInfo, CGImageByteOrderInfo, CGMutablePath, kCGColorSpaceSRGB};
    use objc2_foundation::NSError;
    use objc2_quartz_core::{CACornerMask, CAShapeLayer, CATransaction, kCAFillRuleEvenOdd};
    use wry::WebViewExtMacOS;

    thread_local! {
        static DECIDING: Cell<Option<bool>> = const { Cell::new(None) };
    }

    type Decide = unsafe extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject, *mut WKNavigationAction, *mut AnyObject);
    static WRY_DECIDE: OnceLock<Decide> = OnceLock::new();

    /// Whether the navigation whose policy is being decided targets a main frame, while wry's
    /// navigation handler runs inside that decision.
    pub fn deciding_main_frame() -> Option<bool> {
        DECIDING.get()
    }

    unsafe extern "C-unwind" fn decide(this: &AnyObject, sel: Sel, web: *mut AnyObject, action: *mut WKNavigationAction, handler: *mut AnyObject) {
        // SAFETY: WebKit passes a valid action (or null) for the call's duration.
        let main = unsafe { action.as_ref() }.map(|a| unsafe { a.targetFrame() }.is_some_and(|f| unsafe { f.isMainFrame() }));
        let outer = DECIDING.replace(main);
        if let Some(wry_decide) = WRY_DECIDE.get() {
            // SAFETY: the original implementation of this selector, called with its own arguments.
            unsafe { wry_decide(this, sel, web, action, handler) };
        }
        DECIDING.set(outer);
    }

    /// wry's navigation handler is given only the URL, so its delegate's policy method is wrapped
    /// once (all wry views share the delegate class) to expose the action's target frame.
    pub fn track_main_frame(view: &wry::WebView) {
        if WRY_DECIDE.get().is_some() {
            return;
        }
        // SAFETY: called on the main thread with a live WKWebView.
        let Some(delegate) = (unsafe { view.webview().navigationDelegate() }) else { return };
        let object: &AnyObject = delegate.as_ref();
        let Some(method) = object.class().instance_method(sel!(webView:decidePolicyForNavigationAction:decisionHandler:)) else { return };
        // SAFETY: `decide` has the selector's exact signature and forwards to the replaced IMP,
        // which is stored before any decision can run on this (the main) thread.
        unsafe {
            let wrapped: Imp = std::mem::transmute::<Decide, Imp>(decide);
            let original = method.set_implementation(wrapped);
            let _ = WRY_DECIDE.set(std::mem::transmute::<Imp, Decide>(original));
        }
    }

    type Done = Box<dyn FnOnce(Option<image::RgbaImage>)>;

    thread_local! {
        static WAITING: RefCell<HashMap<u64, Done>> = RefCell::new(HashMap::new());
    }
    static NEXT: AtomicU64 = AtomicU64::new(1);

    struct Image(objc2::rc::Retained<CGImage>);
    // SAFETY: a CGImage is immutable, and Quartz allows reading one from any thread.
    unsafe impl Send for Image {}

    /// The page's pixels as `done` gets them on the main thread; the decode runs on a worker, so
    /// a recording's snapshot every frame leaves the main thread to WebKit and the host.
    pub fn snapshot(view: &wry::WebView, done: impl FnOnce(Option<image::RgbaImage>) + 'static) {
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        WAITING.with(|w| w.borrow_mut().insert(id, Box::new(done)));
        let block = RcBlock::new(move |img: *mut NSImage, _err: *mut NSError| {
            // SAFETY: WebKit passes a valid NSImage or null for the call's duration; a null rect
            // asks for the image's own size.
            let cg = unsafe { img.as_ref() }.and_then(|i| unsafe { i.CGImageForProposedRect_context_hints(std::ptr::null_mut(), None, None) }).map(Image);
            let spawned = std::thread::Builder::new().name("stella-snapshot".into()).spawn(move || {
                let decoded = cg.and_then(|c| decode(&c.0));
                DispatchQueue::main().exec_async(move || {
                    if let Some(done) = WAITING.with(|w| w.borrow_mut().remove(&id)) {
                        done(decoded);
                    }
                });
            });
            if spawned.is_err()
                && let Some(done) = WAITING.with(|w| w.borrow_mut().remove(&id))
            {
                done(None);
            }
        });
        // SAFETY: called on the main thread; a nil configuration snapshots the visible bounds.
        unsafe { view.webview().takeSnapshotWithConfiguration_completionHandler(None, &block) };
    }

    fn decode(cg: &CGImage) -> Option<image::RgbaImage> {
        let (w, h) = (CGImage::width(Some(cg)), CGImage::height(Some(cg)));
        if w == 0 || h == 0 {
            return None;
        }
        let mut px = vec![0u8; w * h * 4];
        // SAFETY: a static CoreGraphics constant.
        let space = CGColorSpace::with_name(Some(unsafe { kCGColorSpaceSRGB }))?;
        let info = CGImageAlphaInfo::PremultipliedLast.0 | CGImageByteOrderInfo::Order32Big.0;
        // SAFETY: `px` holds `h` rows of `w * 4` bytes and outlives the context.
        let ctx = unsafe { CGBitmapContextCreate(px.as_mut_ptr().cast(), w, h, 8, w * 4, Some(&space), info) }?;
        CGContext::draw_image(Some(&ctx), CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(w as f64, h as f64)), Some(cg));
        drop(ctx);
        for p in px.as_chunks_mut::<4>().0 {
            let a = u16::from(p[3]);
            if a > 0 && a < 255 {
                for c in &mut p[..3] {
                    *c = ((u16::from(*c) * 255 + a / 2) / a).min(255) as u8;
                }
            }
        }
        image::RgbaImage::from_raw(w as u32, h as u32, px)
    }

    thread_local! {
        /// What each masked WKWebView shows, in its own top-left coordinates, by view pointer.
        static HOLES: RefCell<HashMap<usize, super::Shape>> = RefCell::new(HashMap::new());
    }

    type HitTest = unsafe extern "C-unwind" fn(&AnyObject, Sel, CGPoint) -> *mut AnyObject;
    static SUPER_HIT: OnceLock<HitTest> = OnceLock::new();

    /// The masked parts of a WKWebView pass the pointer to the engine's view under it.
    unsafe extern "C-unwind" fn hit_test(this: &AnyObject, sel: Sel, point: CGPoint) -> *mut AnyObject {
        let key = this as *const AnyObject as usize;
        let shape = HOLES.try_with(|h| h.borrow().get(&key).cloned()).ok().flatten();
        if let Some(shape) = shape {
            // SAFETY: AppKit calls `hitTest:` on the main thread with the receiver alive.
            let local: CGPoint = unsafe {
                let parent: *mut AnyObject = objc2::msg_send![this, superview];
                objc2::msg_send![this, convertPoint: point, fromView: parent]
            };
            // SAFETY: as above.
            let (bounds, flipped): (CGRect, bool) = unsafe { (objc2::msg_send![this, bounds], objc2::msg_send![this, isFlipped]) };
            let x = (local.x - bounds.origin.x) as f32;
            let y = if flipped { local.y - bounds.origin.y } else { bounds.origin.y + bounds.size.height - local.y } as f32;
            if x >= 0.0 && y >= 0.0 && x < bounds.size.width as f32 && y < bounds.size.height as f32 && !super::shows(&shape, x, y) {
                return std::ptr::null_mut();
            }
        }
        match SUPER_HIT.get() {
            // SAFETY: the inherited `hitTest:` implementation, with its own arguments.
            Some(f) => unsafe { f(this, sel, point) },
            None => std::ptr::null_mut(),
        }
    }

    /// wry's WKWebView class inherits `hitTest:`; it gets one that asks the mask first.
    fn install_hit_test(wk: &AnyObject) {
        static DONE: OnceLock<bool> = OnceLock::new();
        DONE.get_or_init(|| {
            let class = wk.class();
            let Some(parent) = class.superclass() else { return false };
            let (Some(own), Some(inherited)) = (class.instance_method(sel!(hitTest:)), parent.instance_method(sel!(hitTest:))) else { return false };
            if !std::ptr::eq(own, inherited) {
                return false;
            }
            // SAFETY: `hit_test` has `hitTest:`'s exact signature; the inherited IMP is stored
            // before the method is added, both on the main thread.
            unsafe {
                let _ = SUPER_HIT.set(std::mem::transmute::<Imp, HitTest>(inherited.implementation()));
                let imp: Imp = std::mem::transmute::<HitTest, Imp>(hit_test);
                objc2::ffi::class_addMethod(class as *const _ as *mut _, sel!(hitTest:), imp, c"@@:{CGPoint=dd}".as_ptr()).as_bool()
            }
        });
    }

    /// Shows only `shape` of the WKWebView placed at `r` (all of it with `None`), and lets the
    /// pointer through where it doesn't show.
    pub fn mask(view: &wry::WebView, r: [f32; 4], shape: Option<&super::Shape>, z: f32) {
        let wk = view.webview();
        let key = objc2::rc::Retained::as_ptr(&wk) as usize;
        let at = |q: [f32; 4]| [(q[0] - r[0]) * z, (q[1] - r[1]) * z, q[2] * z, q[3] * z];
        let local = shape.map(|s| super::Shape {
            vis: at(s.vis),
            round: s.round.map(|c| c * z),
            cuts: s.cuts.iter().map(|(c, k)| (at(*c), k.map(|v| v * z))).collect(),
            hits: s.hits.iter().map(|(c, k)| (at(*c), k.map(|v| v * z))).collect(),
        });
        let whole = local.as_ref().is_none_or(|s| s.cuts.is_empty() && s.hits.is_empty() && s.round.iter().all(|c| *c <= 0.0) && s.vis[0] <= 0.5 && s.vis[1] <= 0.5 && s.vis[2] >= r[2] * z - 0.5 && s.vis[3] >= r[3] * z - 0.5);
        wk.setWantsLayer(true);
        let Some(layer) = wk.layer() else { return };
        CATransaction::begin();
        CATransaction::setDisableActions(true);
        match local.filter(|_| !whole) {
            None => {
                HOLES.with(|h| h.borrow_mut().remove(&key));
                // SAFETY: main thread; clearing the layer's mask.
                unsafe { layer.setMask(None) };
            }
            Some(s) => {
                install_hit_test(wk.as_ref());
                let bounds = layer.bounds();
                let top_down = layer.contentsAreFlipped();
                let h = bounds.size.height;
                let to_layer = |q: [f32; 4]| {
                    let y = if top_down { f64::from(q[1]) } else { h - f64::from(q[1]) - f64::from(q[3]) };
                    CGRect::new(CGPoint::new(bounds.origin.x + f64::from(q[0]), bounds.origin.y + y), CGSize::new(f64::from(q[2]), f64::from(q[3])))
                };
                let path = CGMutablePath::new();
                let flip = |radii: [f32; 4]| if top_down { radii } else { [radii[3], radii[2], radii[1], radii[0]] };
                rounded(&path, to_layer(s.vis), flip(s.round));
                for (c, radii) in &s.cuts {
                    rounded(&path, to_layer(*c), flip(*radii));
                }
                let shaped = layer.mask().and_then(|m| m.downcast::<CAShapeLayer>().ok());
                let m = shaped.unwrap_or_else(|| {
                    let m = CAShapeLayer::new();
                    // SAFETY: a static CoreAnimation constant.
                    m.setFillRule(unsafe { kCAFillRuleEvenOdd });
                    // SAFETY: main thread; `m` is a fresh layer nothing else holds.
                    unsafe { layer.setMask(Some(&m)) };
                    m
                });
                m.setFrame(bounds);
                m.setPath(Some(&path));
                HOLES.with(|h| h.borrow_mut().insert(key, s));
            }
        }
        CATransaction::commit();
    }

    /// Adds a rect with per-corner radii, listed from the corner at its lowest x and y going
    /// round through increasing x.
    fn rounded(path: &CGMutablePath, r: CGRect, radii: [f32; 4]) {
        let (x0, y0) = (r.origin.x, r.origin.y);
        let (x1, y1) = (x0 + r.size.width, y0 + r.size.height);
        let cap = (r.size.width.min(r.size.height) / 2.0).max(0.0);
        let [a, b, c, d] = radii.map(|v| f64::from(v).clamp(0.0, cap));
        // SAFETY: `path` is a live mutable path; no transform.
        unsafe {
            CGMutablePath::move_to_point(Some(path), std::ptr::null(), x0 + a, y0);
            CGMutablePath::add_arc_to_point(Some(path), std::ptr::null(), x1, y0, x1, y0 + b, b);
            CGMutablePath::add_arc_to_point(Some(path), std::ptr::null(), x1, y1, x1 - c, y1, c);
            CGMutablePath::add_arc_to_point(Some(path), std::ptr::null(), x0, y1, x0, y1 - d, d);
            CGMutablePath::add_arc_to_point(Some(path), std::ptr::null(), x0, y0, x0 + a, y0, a);
        }
        CGMutablePath::close_subpath(Some(path));
    }

    /// Forgets a closing view's mask.
    pub fn unmask(view: &wry::WebView) {
        let key = objc2::rc::Retained::as_ptr(&view.webview()) as usize;
        HOLES.with(|h| h.borrow_mut().remove(&key));
    }

    /// Rounds the WKWebView's own layer, which clips the page drawn in its sublayers.
    pub fn round(view: &wry::WebView, c: [f32; 4]) {
        let wk = view.webview();
        let r = c.iter().copied().fold(0.0f32, f32::max);
        if r <= 0.0 && wk.layer().is_none() {
            return;
        }
        wk.setWantsLayer(true);
        let Some(layer) = wk.layer() else { return };
        let (tl, tr, bl, br) = if layer.contentsAreFlipped() {
            (CACornerMask::LayerMinXMinYCorner, CACornerMask::LayerMaxXMinYCorner, CACornerMask::LayerMinXMaxYCorner, CACornerMask::LayerMaxXMaxYCorner)
        } else {
            (CACornerMask::LayerMinXMaxYCorner, CACornerMask::LayerMaxXMaxYCorner, CACornerMask::LayerMinXMinYCorner, CACornerMask::LayerMaxXMinYCorner)
        };
        let mut mask = CACornerMask::empty();
        for (radius, corner) in [(c[0], tl), (c[1], tr), (c[2], br), (c[3], bl)] {
            if radius > 0.0 {
                mask |= corner;
            }
        }
        layer.setCornerRadius(f64::from(r));
        layer.setMaskedCorners(mask);
        layer.setMasksToBounds(r > 0.0);
    }
}

/// A transparent view's page background on Linux: what the engine draws under it (its own and its
/// ancestors' fills down to the first opaque one, over Electron's default white). wry's X11
/// container is an opaque child window, and a WebKitGTK view made transparent redraws only its
/// last damage on a full repaint, leaving the rest black.
#[cfg(target_os = "linux")]
fn backdrop(n: u32) -> Option<[u8; 4]> {
    engine::read(|e| {
        if !e.tree.get(n)?.props.transparent {
            return None;
        }
        let mut layers = Vec::new();
        let mut at = n;
        while let Some(node) = e.tree.get(at) {
            if let Some(c) = node.props.fill.as_ref().map(|c| c.0).filter(|c| c.a > 0.0) {
                layers.push(c);
                if c.a >= 1.0 {
                    break;
                }
            }
            if at == 0 || node.parent == at {
                break;
            }
            at = node.parent;
        }
        let rgb = layers.iter().rev().fold([1.0f32; 3], |under, c| [0, 1, 2].map(|i| [c.r, c.g, c.b][i] * c.a + under[i] * (1.0 - c.a)));
        Some([rgb[0], rgb[1], rgb[2], 1.0].map(|v| (rune::color::srgb_encode(v).clamp(0.0, 1.0) * 255.0).round() as u8))
    })
}

/// Follows prop changes (url, html, corners) of live views.
pub fn sync(n: u32, p: &Props) {
    VIEWS.with(|v| {
        let mut v = v.borrow_mut();
        let Some(view) = v.get_mut(&n) else { return };
        #[cfg(target_os = "macos")]
        if corners(p) != view.corners {
            view.corners = corners(p);
            mac::round(&view.view, view.corners.map(|c| c * ui_zoom(view.window)));
        }
        if p.url.is_some() && p.url != view.url {
            if let Some(u) = &p.url {
                let _ = view.view.load_url(&scheme_url::to_view(&view.protocols, u));
            }
            view.url = p.url.clone();
        } else if p.url.is_none() && p.html.is_some() && p.html != view.html {
            if let Some(h) = &p.html {
                let _ = view.view.load_html(h);
            }
            view.html = p.html.clone();
        }
    });
}

pub fn active() -> bool {
    VIEWS.with(|v| !v.borrow().is_empty())
        || WAITING.with(|w| !w.borrow().is_empty())
        || PARKED.with(|p| !p.borrow().is_empty())
        || TEARDOWN.with(|t| t.get().is_some_and(|until| std::time::Instant::now() < until))
}

/// How soon the loop must tick again without a frame of its own: WebKitGTK's events are pumped
/// from it, a view waiting for its window's native handle retries on it, and parked views expire
/// on it. Slow while every page is hidden (a closed viewer's warm page, which WebKit throttles),
/// so its few messages still get through without an idle poll.
pub fn tick_every() -> Option<std::time::Duration> {
    const SHOWN: std::time::Duration = std::time::Duration::from_millis(8);
    const HIDDEN: std::time::Duration = std::time::Duration::from_secs(1);
    if WAITING.with(|w| !w.borrow().is_empty()) || PARKED.with(|p| !p.borrow().is_empty()) {
        return Some(SHOWN);
    }
    if !cfg!(target_os = "linux") {
        return None;
    }
    let tearing_down = TEARDOWN.with(|t| t.get().is_some_and(|until| std::time::Instant::now() < until));
    if tearing_down || VIEWS.with(|v| v.borrow().values().any(|view| view.visible)) { Some(SHOWN) } else { Some(HIDDEN) }
}

/// Creates the views whose window had no native handle yet when they were first placed (a
/// launch window's handle arrives with its first frame on macOS), and closes parked views that
/// waited too long.
pub fn retry_waiting() {
    expire_parked();
    let waiting: Vec<(u32, (u32, [f32; 4]))> = WAITING.with(|w| w.borrow_mut().drain().collect());
    for (n, (window, r)) in waiting {
        if engine::read(|e| e.tree.get(n).is_some()) {
            place(n, window, r);
        }
    }
}

/// How long a view of a remounted window waits for its `<webview>` to mount again (one that waits
/// on an async source, like a registered canvas URL).
const PARK_FOR: std::time::Duration = std::time::Duration::from_secs(3);
/// WebKitGTK closes a page and lets its web process go over several turns of the GLib loop after
/// the view is dropped; the loop keeps turning this long after the last view goes.
#[cfg(target_os = "linux")]
const TEARDOWN_FOR: std::time::Duration = std::time::Duration::from_secs(3);

thread_local! {
    static TEARDOWN: std::cell::Cell<Option<std::time::Instant>> = const { std::cell::Cell::new(None) };
    /// Views of remounted windows that no remounted `<webview>` has claimed yet, hidden, with when
    /// they were parked.
    static PARKED: RefCell<Vec<(std::time::Instant, View)>> = const { RefCell::new(Vec::new()) };
}

/// Whether the remounted element with props `p` takes over `view`: the same `id` (without ids,
/// the same page) and the same creation-time props.
fn same_page(view: &View, p: &Props) -> bool {
    baked(p) == view.baked
        && match &view.key {
            Some(k) => p.id.as_ref() == Some(k),
            None => p.id.is_none() && p.url == view.url && p.html == view.html,
        }
}

/// A window remounted onto its native window (`windows::windows_changed`) keeps its pages: each
/// view of `old` moves to the remounted `window`'s `<webview>` that is the same page (`same_page`),
/// now or when that element first lays out within `PARK_FOR`; the rest close then.
pub fn take_over(old: u32, window: u32) {
    let mut views: Vec<(u32, View)> = VIEWS.with(|v| {
        let mut v = v.borrow_mut();
        let ids: Vec<u32> = v.iter().filter(|(_, x)| x.window == old).map(|(n, _)| *n).collect();
        ids.into_iter().filter_map(|n| v.remove(&n).map(|x| (n, x))).collect()
    });
    if views.is_empty() {
        return;
    }
    views.sort_by_key(|v| v.0);
    let mut fresh: Vec<(u32, Props)> = engine::read(|e| {
        e.tree
            .nodes
            .iter()
            .filter(|(id, n)| n.kind == crate::props::Kind::Webview && e.tree.window_of(**id) == Some(window))
            .map(|(id, n)| (*id, (*n.props).clone()))
            .collect()
    });
    fresh.retain(|(id, _)| VIEWS.with(|v| !v.borrow().contains_key(id)));
    fresh.sort_by_key(|f| f.0);
    let now = std::time::Instant::now();
    for (n, mut view) in views {
        view.window = window;
        view.applied = None;
        match fresh.iter().position(|(_, p)| same_page(&view, p)) {
            Some(i) => {
                let to = fresh.remove(i).0;
                if let Some(pixels) = COVERS.with(|c| c.borrow_mut().remove(&n)) {
                    COVERS.with(|c| c.borrow_mut().insert(to, pixels));
                }
                #[cfg(target_os = "linux")]
                crate::webview_input::rekey(n, to);
                adopt(to, view);
            }
            None => {
                COVERS.with(|c| c.borrow_mut().remove(&n));
                #[cfg(target_os = "linux")]
                crate::webview_input::forget(n);
                if view.visible {
                    #[cfg(target_os = "linux")]
                    if crate::webview_popups::dismiss(&wry::WebViewExtUnix::webview(&view.view)) {
                        eprintln!("stella-engine: webview {n} parked with a pop-up open; closed it and released its grab");
                    }
                    let _ = view.view.set_visible(false);
                    view.visible = false;
                }
                PARKED.with(|p| p.borrow_mut().push((now, view)));
            }
        }
    }
}

/// Node `to` holds `view` from now on and hears the page's state again (`ready`, its title, a
/// finished load marked `kept`).
fn adopt(to: u32, view: View) {
    let born = view.born;
    VIEWS.with(|v| v.borrow_mut().insert(to, view));
    let (title, loaded) = pages(|p| {
        let page = p.entry(born).or_insert_with(Page::default);
        page.node = to;
        (page.title.clone(), page.loaded.clone())
    });
    element_event(to, "ready", json!({}), None);
    if let Some(title) = title {
        element_event(to, "title", json!({ "title": title }), None);
    }
    if let Some(url) = loaded {
        element_event(to, "load", json!({ "phase": "finished", "url": url, "kept": true }), None);
    }
}

/// A parked view that `n` (in `window`, props `p`) is the same page as, now held by `n`.
fn claim_parked(n: u32, window: u32, p: &Props) -> bool {
    let view = PARKED.with(|parked| {
        let mut parked = parked.borrow_mut();
        let i = parked.iter().position(|(_, v)| v.window == window && same_page(v, p))?;
        Some(parked.remove(i).1)
    });
    view.map(|v| adopt(n, v)).is_some()
}

/// Closes parked views nothing claimed in time.
fn expire_parked() {
    let gone: Vec<View> = PARKED.with(|parked| {
        let mut parked = parked.borrow_mut();
        let (old, keep): (Vec<_>, Vec<_>) = parked.drain(..).partition(|(at, _)| at.elapsed() >= PARK_FOR);
        *parked = keep;
        old.into_iter().map(|(_, v)| v).collect()
    });
    destroy(gone);
}

/// Drops the WebView (and its web process) of a removed node.
pub fn close(n: u32) {
    EARLY.with(|e| e.borrow_mut().remove(&n));
    DRAWN.with(|d| d.borrow_mut().remove(&n));
    let gone = VIEWS.with(|v| v.borrow_mut().remove(&n));
    #[cfg(target_os = "linux")]
    crate::webview_input::forget(n);
    if gone.is_some() {
        destroy(gone.into_iter().collect());
        eprintln!("stella-engine: webview {n} closed");
    }
}

/// Drops every view of a window that is closing, before its native window goes.
pub fn close_window(window: u32) {
    let gone: Vec<View> = VIEWS.with(|v| {
        let mut v = v.borrow_mut();
        let ids: Vec<u32> = v.iter().filter(|(_, view)| view.window == window).map(|(n, _)| *n).collect();
        ids.into_iter().filter_map(|n| v.remove(&n)).collect()
    });
    let parked: Vec<View> = PARKED.with(|p| {
        let mut p = p.borrow_mut();
        let (gone, keep): (Vec<_>, Vec<_>) = p.drain(..).partition(|(_, v)| v.window == window);
        *p = keep;
        gone.into_iter().map(|(_, v)| v).collect()
    });
    destroy(gone.into_iter().chain(parked).collect());
}

/// wry's X11 teardown destroys its container before GTK unmaps it, which GDK would treat as a
/// fatal X error; ignore the errors of the teardown's requests.
fn destroy(views: Vec<View>) {
    if views.is_empty() {
        return;
    }
    pages(|p| views.iter().for_each(|v| drop(p.remove(&v.born))));
    #[cfg(target_os = "linux")]
    {
        for v in &views {
            if crate::webview_popups::dismiss(&wry::WebViewExtUnix::webview(&v.view)) {
                eprintln!("stella-engine: webview {} closed with a pop-up open; closed it and released its grab", v.born);
            }
        }
        gtk::gdk::error_trap_push();
        drop(views);
        pump();
        if let Some(d) = gtk::gdk::Display::default() {
            d.sync();
        }
        gtk::gdk::error_trap_pop_ignored();
        bridge_views();
        TEARDOWN.with(|t| t.set(Some(std::time::Instant::now() + TEARDOWN_FOR)));
    }
    #[cfg(target_os = "macos")]
    for v in &views {
        mac::unmask(&v.view);
    }
    #[cfg(not(target_os = "linux"))]
    drop(views);
}

/// GTK needs its loop turned on Linux; Rune owns the loop, so turn it from poll.
pub fn pump() {
    #[cfg(target_os = "linux")]
    if gtk::is_initialized() {
        while gtk::events_pending() {
            gtk::main_iteration_do(false);
        }
    }
}

fn with_view<R>(n: u32, f: impl FnOnce(&View) -> R) -> Result<R, String> {
    VIEWS.with(|v| v.borrow().get(&n).map(f).ok_or_else(|| "no such webview".to_string()))
}

/// `webview.*` commands from TS.
pub fn command(cmd: &str, n: u32, v: &serde_json::Value, blobs: &HashMap<u32, std::sync::Arc<[u8]>>) -> Result<serde_json::Value, String> {
    let s = |k: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or("").to_owned();
    match cmd {
        "webview.post" => {
            let data = v.get("data").cloned().unwrap_or(serde_json::Value::Null);
            let js = format!("window.__stellaBridge && window.__stellaBridge.receive({}, {});", data, json!(v.get("origin")));
            with_view(n, |w| w.view.evaluate_script(&js).map_err(|e| e.to_string()))??;
        }
        "webview.eval" => with_view(n, |w| w.view.evaluate_script(&s("js")).map_err(|e| e.to_string()))??,
        "webview.load" => with_view(n, |w| w.view.load_url(&scheme_url::to_view(&w.protocols, &s("url"))).map_err(|e| e.to_string()))??,
        "webview.loadHtml" => with_view(n, |w| w.view.load_html(&s("html")).map_err(|e| e.to_string()))??,
        "webview.reload" => with_view(n, |w| w.view.reload().map_err(|e| e.to_string()))??,
        "webview.back" => with_view(n, |w| w.view.evaluate_script("history.back()").map_err(|e| e.to_string()))??,
        "webview.forward" => with_view(n, |w| w.view.evaluate_script("history.forward()").map_err(|e| e.to_string()))??,
        "webview.focus" => with_view(n, |w| w.view.focus().map_err(|e| e.to_string()))??,
        "webview.blur" => with_view(n, |w| w.view.focus_parent().map_err(|e| e.to_string()))??,
        "webview.zoom" => {
            let factor = v.get("factor").and_then(|f| f.as_f64()).unwrap_or(1.0);
            VIEWS.with(|views| {
                let mut views = views.borrow_mut();
                let w = views.get_mut(&n).ok_or("no such webview")?;
                w.zoom = factor;
                zoom(w, w.zoomed_at.0, w.zoomed_at.1);
                Ok::<(), String>(())
            })?;
        }
        "webview.state" => {
            let clip: Vec<serde_json::Value> = engine::read(|e| e.tree.clip_of.get(&n).cloned())
                .unwrap_or_default()
                .into_iter()
                .map(|c| json!({ "node": c, "rect": CLIPS.with(|m| m.borrow().get(&c).map(|x| x.0)), "radius": CLIPS.with(|m| m.borrow().get(&c).map(|x| x.1)) }))
                .collect();
            return with_view(n, |w| {
                let covering: Vec<serde_json::Value> = OVERLAYS.with(|o| {
                    o.borrow().iter().filter(|(_, (win, r))| *win == w.window && overlaps(*r, w.rect)).map(|(k, (_, r))| json!({ "node": k, "rect": r })).collect()
                });
                json!({ "rect": w.rect, "shown": w.visible, "covered": w.covered, "covering": covering, "fits": fits(n, w.rect), "clip": clip, "shape": w.applied.as_ref().map(|a| json!({ "vis": a.0.vis, "round": a.0.round, "cuts": a.0.cuts, "hits": a.0.hits })) })
            });
        }
        "webview.url" => return with_view(n, |w| json!(w.view.url().ok().map(|u| scheme_url::from_view(&w.protocols, &u)))),
        "webview.respond" => {
            let rid = v.get("req").and_then(|r| r.as_u64()).ok_or("webview.respond: needs req")?;
            let responder = PENDING.lock().unwrap_or_else(|e| e.into_inner()).as_mut().and_then(|m| m.remove(&rid)).ok_or("no such request")?;
            let body: Vec<u8> = match v.get("blob").and_then(|b| b.as_u64()) {
                Some(id) => blobs.get(&(id as u32)).map(|b| b.to_vec()).unwrap_or_default(),
                None => s("body").into_bytes(),
            };
            let mut res = Response::builder().status(v.get("status").and_then(|x| x.as_u64()).unwrap_or(200) as u16);
            if let Some(h) = v.get("headers").and_then(|h| h.as_object()) {
                for (k, val) in h {
                    if let Some(val) = val.as_str() {
                        res = res.header(k.as_str(), val);
                    }
                }
            }
            responder.respond(res.body(body).map_err(|e| e.to_string())?);
        }
        other => return Err(format!("unknown command {other}")),
    }
    Ok(serde_json::Value::Null)
}
