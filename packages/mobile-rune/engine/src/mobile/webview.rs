//! `<webview>` on a phone: a platform web view (`WKWebView` on iOS) the app places over the box
//! Rune lays out, as it places a text field (`input.rs`). Rune keeps the box in layout and paints
//! its fill under the page; the app shows the page (`url`, or `html` inline), scrolls it, opens
//! its links and follows the app's light or dark scheme. It comes and goes with the box, rides
//! the box's springs frame for frame, and hides while Rune covers it (`native::check_covers`).
//!
//! What Rune paints over a page (a button laid on it, a popover opened from one: the elements
//! `view::build_node` marks) is cut out of the native view, so it shows and takes its touches
//! as it would over a page in a browser (`webCuts`, each frame they change).

use std::cell::RefCell;
use std::collections::HashMap;

use rune::{El, el};
use serde_json::json;

use crate::native;
use crate::props::Props;
use crate::view::rune_key;
use crate::windows::Win;

/// An element painted over a page: where the frame drew it and whether it shows.
struct Cut {
    window: u32,
    rect: rune::Live<[f32; 4]>,
    corners: [f32; 4],
    shows: bool,
    /// The window build that last marked it; one an older build marked no longer paints over.
    build: u64,
}

thread_local! {
    static CUTS: RefCell<HashMap<u32, Cut>> = RefCell::new(HashMap::new());
    static BUILDS: RefCell<HashMap<u32, u64>> = RefCell::new(HashMap::new());
    /// Each web view's cut-outs as last sent, in its own points.
    static SENT: RefCell<HashMap<u32, Vec<[f32; 8]>>> = RefCell::new(HashMap::new());
    /// Whether each web view's box showed in the last frame that drew it.
    static SHOWS: RefCell<HashMap<u32, bool>> = RefCell::new(HashMap::new());
}

pub fn slot(s: &Win, n: u32, p: &Props) -> El {
    native::describe_web(n, p);
    let key = rune_key(n, p);
    el().drawn_rect_into(&native::drawn_rect(s.node, n, &key)).on_drawn_shows(move |_s: &mut Win, on: bool, tx: &mut rune::Tx| {
        tx.live_only();
        SHOWS.with(|m| m.borrow_mut().insert(n, on));
    })
}

/// Whether `n` or an ancestor is hidden or fully transparent: a retained surface kept mounted
/// out of sight (the viewer's other items) is never drawn, so it never reports that it stopped
/// showing.
fn unseen(n: u32) -> bool {
    crate::engine::read(|e| {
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

/// Before each frame's placements: hides the pages whose box doesn't show.
pub fn check_seen() {
    for n in native::webs() {
        let shows = SHOWS.with(|m| m.borrow().get(&n).copied()).unwrap_or(true);
        native::set_unseen(n, !shows || unseen(n));
    }
}

/// Starts a build of `window`'s view: the elements over its pages mark themselves again.
pub fn begin_build(window: u32) {
    BUILDS.with(|b| *b.borrow_mut().entry(window).or_default() += 1);
}

fn build_of(window: u32) -> u64 {
    BUILDS.with(|b| b.borrow().get(&window).copied().unwrap_or(0))
}

/// Element `n`, painted over a page in `window`: the page's native view leaves its drawn rect
/// (rounded by `corners`) to Rune while it shows.
pub fn over(e: El, window: u32, n: u32, corners: [f32; 4]) -> El {
    let build = build_of(window);
    let rect = CUTS.with(|c| {
        let mut c = c.borrow_mut();
        let cut = c.entry(n).or_insert_with(|| Cut { window, rect: rune::Live::new([0.0; 4]), corners, shows: false, build });
        cut.window = window;
        cut.corners = corners;
        cut.build = build;
        cut.rect.clone()
    });
    e.drawn_rect_into(&rect).on_drawn_shows(move |_s: &mut Win, on: bool, tx: &mut rune::Tx| {
        tx.live_only();
        CUTS.with(|c| {
            if let Some(cut) = c.borrow_mut().get_mut(&n) {
                cut.shows = on;
            }
        });
    })
}

/// The node left the tree.
pub fn forget(n: u32) {
    CUTS.with(|c| c.borrow_mut().remove(&n));
    SENT.with(|s| s.borrow_mut().remove(&n));
    SHOWS.with(|s| s.borrow_mut().remove(&n));
}

/// After each frame: sends each placed page the parts of it Rune drew over, when they changed.
pub fn sync() {
    let pages = native::web_rects();
    if pages.is_empty() {
        return;
    }
    let cuts: Vec<(u32, [f32; 4], [f32; 4])> = CUTS.with(|c| {
        c.borrow().values().filter(|cut| cut.shows && cut.build == build_of(cut.window)).map(|cut| (cut.window, cut.rect.get(), cut.corners)).collect()
    });
    for (n, window, r) in pages {
        let mine: Vec<[f32; 8]> = cuts
            .iter()
            .filter(|(w, c, _)| *w == window && c[2] > 0.0 && c[3] > 0.0 && c[0] < r[0] + r[2] && c[0] + c[2] > r[0] && c[1] < r[1] + r[3] && c[1] + c[3] > r[1])
            .map(|(_, c, k)| [c[0] - r[0], c[1] - r[1], c[2], c[3], k[0], k[1], k[2], k[3]])
            .collect();
        let changed = SENT.with(|s| {
            let mut s = s.borrow_mut();
            if s.get(&n) == Some(&mine) {
                false
            } else {
                s.insert(n, mine.clone());
                true
            }
        });
        if changed {
            native::send(json!({ "t": "webCuts", "n": n, "cuts": mine }));
        }
    }
}
