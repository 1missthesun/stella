//! The phone's scroll handoff: a drag the scroll views under a finger don't use goes to the
//! element around them that asked for it (`scrollHandoff`, the file viewer's pager), so a PDF,
//! a markdown or a text file pages sideways and closes on a pull down as a picture does, while
//! scrolling it stays the document's.
//!
//! Every touch passes through here before Rune sees it. A finger that lands inside a handoff
//! element is watched until it leaves Rune's slop (`TOUCH_SLOP`), the same move Rune decides
//! on. Then, by the axis it set off along:
//!
//! - sideways, when the innermost scroll view that overflows sideways under it (a zoomed PDF, a
//!   wide table or code block) can't move that way: the element takes it;
//! - sideways, when it can: Rune pans it, and the moment it stands at its edge with the finger
//!   still going that way, the element takes the rest (a zoomed page pans to its edge, then
//!   pages, as a zoomed picture does);
//! - down, while the innermost vertical scroll view under it is at its top: the element takes it;
//! - anything else (scrolling up or down the document, a second finger's pinch) stays Rune's.
//!
//! Text selection stays Rune's too: where Rune has nothing to pan under the finger (a short
//! document) a drag over text selects it, and while a selection shows its markers drag. There,
//! the move that leaves the slop goes to Rune first, and only if it neither starts nor moves a
//! selection does the element take the finger; whitespace still pages and closes.
//!
//! Taking a finger cancels it in Rune (no tap, no scroll, no long press) and sends the element's
//! `drag` handler `start` where it set off from, then `move` and `end` as Rune's own drags do.
//! Fingers that land while one is taken are the element's too and go nowhere.
//!
//! A gesture whose lift never arrives (the app went to the background, the platform dropped it,
//! or Android reused the finger's id for a new first finger) is put away by [`reset`]: the
//! element hears its drag end cancelled, so the page springs home and doesn't turn, and Rune's
//! fingers are cancelled.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering};

use rune::{Pick, Picked, TouchPhase};
use serde_json::json;

use crate::engine::element_event;
use crate::view::{HandoffTarget, OwnDrag, ScrollAt};

/// Rune's `TOUCH_SLOP`: past it the finger has chosen what it moves.
const SLOP: f32 = 8.0;
/// Within this of an end, a scroll view stands at it.
const EDGE: f32 = 0.5;
/// How far below its line a selection's marker reaches.
const MARKER: f32 = 24.0;

/// Where a scroll view under the finger stands: `[x, y, max_x, max_y]`.
#[derive(Clone)]
enum At {
    /// One of the app's scroll views, which reports every move (`view.rs`).
    Live(Arc<[AtomicU32; 4]>),
    /// One inside a Rune Kit element (a wide Markdown table or code block), read off where its
    /// content was drawn on the last frame.
    Drawn([f32; 4]),
}

impl At {
    fn get(&self) -> [f32; 4] {
        match self {
            At::Live(at) => std::array::from_fn(|i| f32::from_bits(at[i].load(Ordering::Relaxed))),
            At::Drawn(at) => *at,
        }
    }
}

/// What the scroll views between the finger and the handoff element can do, read where it
/// landed: the innermost one with room to scroll on each axis, as Rune picks the one a touch pans.
#[derive(Clone)]
struct Scrolls {
    x: Option<At>,
    y: Option<At>,
}

impl Scrolls {
    /// Whether Rune has a scroll view to pan there, whichever way the finger goes.
    fn any(&self) -> bool {
        self.x.is_some() || self.y.is_some()
    }
}

/// Whether scroll position `at` (`[x, y, max_x, max_y]`) has room along `axis` (0 across, 1 down)
/// for a finger moving `by` (content follows the finger: moving left scrolls toward the end).
fn room(at: [f32; 4], axis: usize, by: f32) -> bool {
    let (offset, max) = (at[axis], at[axis + 2]);
    if !offset.is_finite() || !max.is_finite() || max <= EDGE {
        return false;
    }
    if by < 0.0 { offset < max - EDGE } else { offset > EDGE }
}

enum State {
    Idle,
    /// A finger inside a handoff element, within the slop: Rune has it too.
    Watching { id: u64, origin: (f32, f32), target: u32, within: String, scrolls: Scrolls },
    /// Rune pans a sideways scroll view that had room; at its edge the rest is the element's.
    /// `start` is where it stood when the finger landed (`[x, y, max_x, max_y]`): Rune pans it
    /// with the finger point for point from where it went down (`origin`), so the finger itself
    /// says when it reaches an end, frames before the scroll view reports it.
    Following { id: u64, target: u32, origin: (f32, f32), start: [f32; 4], last: (f32, f32) },
    /// The element has the finger, last at `at`: Rune's was cancelled.
    Taken { id: u64, origin: (f32, f32), target: u32, at: (f32, f32) },
    /// Rune has the finger (and any that join it) until they lift.
    Passing,
}

struct Handoff {
    state: State,
    /// Fingers Rune has, down now, and where each was last.
    down: HashMap<u64, (f32, f32)>,
    /// Fingers that landed while one was taken: they go nowhere until they lift.
    swallowed: HashSet<u64>,
}

thread_local! {
    static HANDOFF: RefCell<Handoff> = RefCell::new(Handoff { state: State::Idle, down: HashMap::new(), swallowed: HashSet::new() });
}

/// Whether the element picked as `outer` is `inner` or holds it (Rune paths are `parent/key`).
fn holds(outer: &str, inner: &str) -> bool {
    inner == outer || (inner.starts_with(outer) && inner.as_bytes().get(outer.len()) == Some(&b'/'))
}

/// The handoff element a finger at (`x`, `y`) lands in and the scroll views between, unless
/// something there takes its own drags.
fn landing<S: 'static>(rt: &rune::Runtime<S>, x: f32, y: f32) -> Option<(u32, String, Scrolls)> {
    // Where a press there lands, from Rune's own hit list (inert slots, modals and invisible
    // layers take none); over a document's bare background, which takes no press, what is drawn
    // on top there.
    let top = rt
        .element_at_with(x, y, Pick::new().interactive(true))
        .filter(|p| p.data::<HandoffTarget>().is_some())
        .or_else(|| rt.element_at(x, y))?;
    top.data::<HandoffTarget>()?;
    // The element drawn on top inside it (a press over a wide table lands on the element around
    // the table's viewport), it and the elements holding it, innermost first.
    let under = rt.elements_at(x, y);
    let inner = under.iter().find(|p| holds(top.path(), p.path()))?;
    let mut chain: Vec<&Picked> = under.iter().filter(|p| holds(p.path(), inner.path())).collect();
    chain.sort_by_key(|p| std::cmp::Reverse(p.path().len()));
    let mut scrolls = Scrolls { x: None, y: None };
    // Which elements scroll, for those Rune Kit builds (looked up only when one overflows).
    let mut infos: Option<Vec<rune::ElementInfo>> = None;
    for p in chain {
        let own = |key: &str| p.key() == Some(key);
        if p.data::<OwnDrag>().is_some_and(|d| own(&d.key)) {
            return None;
        }
        if let Some(s) = p.data::<ScrollAt>().filter(|s| own(&s.key)) {
            let at = s.get();
            if s.x && scrolls.x.is_none() && at[2] > EDGE {
                scrolls.x = Some(At::Live(s.at.clone()));
            }
            if s.y && scrolls.y.is_none() && at[3] > EDGE {
                scrolls.y = Some(At::Live(s.at.clone()));
            }
        } else if let Some(content) = under.iter().find(|c| c.path().rsplit_once('/').is_some_and(|(parent, _)| parent == p.path()))
            && let Some(at) = drawn_scroll(rt, p, content, &mut infos)
        {
            if at[2] > EDGE && scrolls.x.is_none() {
                scrolls.x = Some(At::Drawn(at));
            }
            if at[3] > EDGE && scrolls.y.is_none() {
                scrolls.y = Some(At::Drawn(at));
            }
        }
        if let Some(t) = p.data::<HandoffTarget>().filter(|t| own(&t.key)) {
            return Some((t.node, p.path().to_owned(), scrolls));
        }
    }
    None
}

/// Where scroll view `p` stands (`[x, y, max_x, max_y]`, a zero max on an axis it doesn't
/// scroll), when it is one and `content`, its child under the finger (the finger may press the
/// viewport itself, as over a table's text), overflows it:
/// read off where that content was drawn, as Rune Kit's viewports report to no one.
fn drawn_scroll<S: 'static>(rt: &rune::Runtime<S>, p: &Picked, content: &Picked, infos: &mut Option<Vec<rune::ElementInfo>>) -> Option<[f32; 4]> {
    let ([vx, vy, vw, vh], [cx, cy, cw, ch]) = (p.rect(), content.rect());
    if cw <= vw + EDGE && ch <= vh + EDGE {
        return None;
    }
    let axes = infos.get_or_insert_with(|| rt.elements()).iter().find(|e| e.path == p.path())?.scroll_axes;
    let along = |on: bool, v: f32, c: f32, vs: f32, cs: f32| if on { ((v - c).max(0.0), (cs - vs).max(0.0)) } else { (0.0, 0.0) };
    let (ox, mx) = along(axes[0], vx, cx, vw, cw);
    let (oy, my) = along(axes[1], vy, cy, vh, ch);
    (mx > EDGE || my > EDGE).then_some([ox, oy, mx, my])
}

/// Whether (`x`, `y`) is on a text inside element `within` (Rune selects from there; the
/// whitespace around a document's texts is the pager's).
fn on_text<S: 'static>(rt: &rune::Runtime<S>, within: &str, (x, y): (f32, f32)) -> bool {
    let under: Vec<Picked> = rt.elements_at(x, y).into_iter().filter(|p| holds(within, p.path())).collect();
    if under.is_empty() {
        return false;
    }
    rt.elements().iter().any(|e| e.text.is_some() && under.iter().any(|p| p.path() == e.path))
}

/// The text selection as it stands: which text holds it (by address) and its range there.
fn selection<S: 'static>(rt: &rune::Runtime<S>) -> Option<(usize, usize, std::ops::Range<usize>)> {
    rt.text_selection().map(|(text, range)| (text.as_ptr() as usize, text.len(), range))
}

fn drag(target: u32, phase: &str, origin: (f32, f32), x: f32, y: f32) {
    element_event(target, "drag", json!({ "phase": phase, "dx": x - origin.0, "dy": y - origin.1, "x": x, "y": y }), None);
}

/// A touch from the platform: handed on to Rune, or to a handoff element instead.
pub fn touch<S: 'static>(rt: &mut rune::Runtime<S>, id: u64, phase: TouchPhase, x: f32, y: f32, time: f64) {
    let pass = HANDOFF.with_borrow_mut(|h| h.step(rt, id, phase, x, y, time));
    if pass {
        rt.touch(id, phase, x, y, time);
    }
}

/// The platform lost the gesture under way (the app left the screen, the view was replaced, or a
/// new first finger came down while fingers were still marked down): a drag the element has ends
/// cancelled, so it springs home without turning the page, and fingers Rune has are cancelled.
pub fn reset<S: 'static>(rt: &mut rune::Runtime<S>, time: f64) {
    HANDOFF.with_borrow_mut(|h| h.reset(rt, time));
}

impl Handoff {
    fn reset<S: 'static>(&mut self, rt: &mut rune::Runtime<S>, time: f64) {
        if let State::Taken { origin, target, at, .. } = self.state {
            element_event(target, "drag", json!({ "phase": "end", "dx": at.0 - origin.0, "dy": at.1 - origin.1, "x": at.0, "y": at.1, "cancelled": true }), None);
        }
        for (id, (x, y)) in self.down.drain() {
            rt.touch(id, TouchPhase::Cancelled, x, y, time);
        }
        self.swallowed.clear();
        self.state = State::Idle;
    }

    /// Handles one touch; `true` hands it on to Rune unchanged.
    fn step<S: 'static>(&mut self, rt: &mut rune::Runtime<S>, id: u64, phase: TouchPhase, x: f32, y: f32, time: f64) -> bool {
        if phase == TouchPhase::Started {
            // A finger landing that is already down here: its lift never came (Android numbers a
            // new first finger 0 again), so whatever it was doing is over.
            let stale = self.down.contains_key(&id) || self.swallowed.contains(&id) || matches!(self.state, State::Taken { id: held, .. } if held == id);
            if stale {
                self.reset(rt, time);
            }
        }
        if self.swallowed.contains(&id) {
            if matches!(phase, TouchPhase::Ended | TouchPhase::Cancelled) {
                self.swallowed.remove(&id);
            }
            return false;
        }
        match phase {
            TouchPhase::Started => {
                if let State::Taken { .. } = self.state {
                    self.swallowed.insert(id);
                    return false;
                }
                self.down.insert(id, (x, y));
                self.state = match self.state {
                    State::Idle if self.down.len() == 1 => match landing(rt, x, y) {
                        Some((target, within, scrolls)) => State::Watching { id, origin: (x, y), target, within, scrolls },
                        None => State::Passing,
                    },
                    // A second finger (a pinch): Rune's.
                    _ => State::Passing,
                };
                true
            }
            TouchPhase::Moved => {
                if let Some(at) = self.down.get_mut(&id) {
                    *at = (x, y);
                }
                match &mut self.state {
                    State::Taken { id: held, origin, target, at } if *held == id => {
                        *at = (x, y);
                        drag(*target, "move", *origin, x, y);
                        false
                    }
                    State::Watching { id: held, origin, target, within, scrolls } if *held == id => {
                        let (dx, dy) = (x - origin.0, y - origin.1);
                        if dx.hypot(dy) <= SLOP {
                            return true;
                        }
                        let (origin, target) = (*origin, *target);
                        let pans = scrolls.any();
                        if dx.abs() > dy.abs() {
                            if let Some(at) = scrolls.x.as_ref().map(At::get).filter(|&at| room(at, 0, dx)) {
                                self.state = State::Following { id, target, origin, start: at, last: (x, y) };
                                return true;
                            }
                        } else if dy <= 0.0 || scrolls.y.as_ref().is_some_and(|at| room(at.get(), 1, dy)) {
                            self.state = State::Passing;
                            return true;
                        }
                        // The element would take it. Where Rune has nothing to pan, a drag set off on
                        // text selects it; while a selection shows, a drag on its text (or just under a
                        // line, where its markers hang) moves it: Rune decides first. Whitespace pages.
                        let shown = rt.text_selection().is_some_and(|(_, r)| !r.is_empty());
                        let probe = if shown {
                            on_text(rt, within, origin) || on_text(rt, within, (origin.0, origin.1 - MARKER))
                        } else {
                            !pans && on_text(rt, within, origin)
                        };
                        if probe {
                            let before = selection(rt);
                            rt.touch(id, TouchPhase::Moved, x, y, time);
                            if selection(rt) != before {
                                self.state = State::Passing;
                                return false;
                            }
                        }
                        self.take(rt, id, origin, target, x, y, time)
                    }
                    State::Following { id: held, target, origin, start, last } if *held == id => {
                        let (mx, my) = (x - last.0, y - last.1);
                        // Where the pan has the scroll view now, and the finger's x where it reaches the end it heads for.
                        let at = start[0] - (x - origin.0);
                        let edge = if mx > 0.0 { origin.0 + start[0] } else { origin.0 - (start[2] - start[0]) };
                        let past = if mx > 0.0 { at <= EDGE } else { at >= start[2] - EDGE };
                        if mx != 0.0 && mx.abs() > my.abs() && past {
                            // The page takes the finger from the point the scroll view stopped at its end.
                            let (from, target) = ((edge, last.1), *target);
                            return self.take(rt, id, from, target, x, y, time);
                        }
                        *last = (x, y);
                        true
                    }
                    _ => true,
                }
            }
            TouchPhase::Ended | TouchPhase::Cancelled => {
                if let State::Taken { id: held, origin, target, .. } = self.state
                    && held == id
                {
                    if phase == TouchPhase::Cancelled {
                        element_event(target, "drag", json!({ "phase": "end", "dx": x - origin.0, "dy": y - origin.1, "x": x, "y": y, "cancelled": true }), None);
                    } else {
                        drag(target, "end", origin, x, y);
                    }
                    self.state = State::Idle;
                    return false;
                }
                self.down.remove(&id);
                if self.down.is_empty() {
                    self.state = State::Idle;
                }
                true
            }
        }
    }

    /// The element takes finger `id` at (`x`, `y`), set off from `origin`: Rune lets it go.
    #[allow(clippy::too_many_arguments)]
    fn take<S: 'static>(&mut self, rt: &mut rune::Runtime<S>, id: u64, origin: (f32, f32), target: u32, x: f32, y: f32, time: f64) -> bool {
        rt.touch(id, TouchPhase::Cancelled, x, y, time);
        self.down.remove(&id);
        // Any other finger Rune still has (none: a second one makes it Rune's) goes on there.
        drag(target, "start", origin, origin.0, origin.1);
        drag(target, "move", origin, x, y);
        self.state = State::Taken { id, origin, target, at: (x, y) };
        false
    }
}