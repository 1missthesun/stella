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
//!   wide table) can't move that way: the element takes it;
//! - sideways, when it can: Rune pans it, and the moment it stands at its edge with the finger
//!   still going that way, the element takes the rest (a zoomed page pans to its edge, then
//!   pages, as a zoomed picture does);
//! - down, while the innermost vertical scroll view under it is at its top: the element takes it;
//! - anything else (scrolling up or down the document, a second finger's pinch) stays Rune's.
//!
//! Taking a finger cancels it in Rune (no tap, no scroll, no long press) and sends the element's
//! `drag` handler `start` where it set off from, then `move` and `end` as Rune's own drags do.
//! Fingers that land while one is taken are the element's too and go nowhere.

use std::cell::RefCell;
use std::collections::HashSet;

use rune::TouchPhase;
use serde_json::json;

use crate::engine::element_event;
use crate::view::{HandoffTarget, OwnDrag, ScrollAt};

/// Rune's `TOUCH_SLOP`: past it the finger has chosen what it moves.
const SLOP: f32 = 8.0;
/// Within this of an end, a scroll view stands at it.
const EDGE: f32 = 0.5;

/// What the scroll views between the finger and the handoff element can do, read where it landed.
#[derive(Clone)]
struct Scrolls {
    /// The innermost one that scrolls sideways.
    x: Option<std::sync::Arc<[std::sync::atomic::AtomicU32; 4]>>,
    /// The innermost one that scrolls up and down.
    y: Option<std::sync::Arc<[std::sync::atomic::AtomicU32; 4]>>,
}

fn read(at: &std::sync::Arc<[std::sync::atomic::AtomicU32; 4]>) -> [f32; 4] {
    std::array::from_fn(|i| f32::from_bits(at[i].load(std::sync::atomic::Ordering::Relaxed)))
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
    Watching { id: u64, origin: (f32, f32), target: u32, scrolls: Scrolls },
    /// Rune pans a sideways scroll view that had room; at its edge the rest is the element's.
    /// `start` is where it stood when the finger landed (`[x, y, max_x, max_y]`): Rune pans it
    /// with the finger point for point from where it went down (`origin`), so the finger itself
    /// says when it reaches an end, frames before the scroll view reports it.
    Following { id: u64, target: u32, origin: (f32, f32), start: [f32; 4], last: (f32, f32) },
    /// The element has the finger: Rune's was cancelled.
    Taken { id: u64, origin: (f32, f32), target: u32 },
    /// Rune has the finger (and any that join it) until they lift.
    Passing,
}

struct Handoff {
    state: State,
    /// Fingers Rune has, down now.
    down: HashSet<u64>,
    /// Fingers that landed while one was taken: they go nowhere until they lift.
    swallowed: HashSet<u64>,
}

thread_local! {
    static HANDOFF: RefCell<Handoff> = RefCell::new(Handoff { state: State::Idle, down: HashSet::new(), swallowed: HashSet::new() });
}

/// Whether the element picked as `outer` is `inner` or holds it (Rune paths are `parent/key`).
fn holds(outer: &str, inner: &str) -> bool {
    inner == outer || (inner.starts_with(outer) && inner.as_bytes().get(outer.len()) == Some(&b'/'))
}

/// The handoff element a finger at (`x`, `y`) lands in and the scroll views between, unless
/// something there takes its own drags.
fn landing<S: 'static>(rt: &rune::Runtime<S>, x: f32, y: f32) -> Option<(u32, Scrolls)> {
    let top = rt.element_at(x, y)?;
    top.data::<HandoffTarget>()?;
    let mut scrolls = Scrolls { x: None, y: None };
    // Topmost first, so the elements holding the one on top come innermost first.
    for p in rt.elements_at(x, y) {
        if !holds(p.path(), top.path()) {
            continue;
        }
        let own = |key: &str| p.key() == Some(key);
        if p.data::<OwnDrag>().is_some_and(|d| own(&d.key)) {
            return None;
        }
        if let Some(s) = p.data::<ScrollAt>().filter(|s| own(&s.key)) {
            if s.x && scrolls.x.is_none() && s.get()[2] > EDGE {
                scrolls.x = Some(s.at.clone());
            }
            if s.y && scrolls.y.is_none() {
                scrolls.y = Some(s.at.clone());
            }
        }
        if let Some(t) = p.data::<HandoffTarget>().filter(|t| own(&t.key)) {
            return Some((t.node, scrolls));
        }
    }
    None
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

impl Handoff {
    /// Handles one touch; `true` hands it on to Rune unchanged.
    fn step<S: 'static>(&mut self, rt: &mut rune::Runtime<S>, id: u64, phase: TouchPhase, x: f32, y: f32, time: f64) -> bool {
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
                self.down.insert(id);
                self.state = match self.state {
                    State::Idle if self.down.len() == 1 => match landing(rt, x, y) {
                        Some((target, scrolls)) => State::Watching { id, origin: (x, y), target, scrolls },
                        None => State::Passing,
                    },
                    // A second finger (a pinch): Rune's.
                    _ => State::Passing,
                };
                true
            }
            TouchPhase::Moved => match &mut self.state {
                State::Taken { id: held, origin, target } if *held == id => {
                    drag(*target, "move", *origin, x, y);
                    false
                }
                State::Watching { id: held, origin, target, scrolls } if *held == id => {
                    let (dx, dy) = (x - origin.0, y - origin.1);
                    if dx.hypot(dy) <= SLOP {
                        return true;
                    }
                    let (origin, target) = (*origin, *target);
                    if dx.abs() > dy.abs() {
                        match scrolls.x.clone() {
                            Some(at) if room(read(&at), 0, dx) => {
                                self.state = State::Following { id, target, origin, start: read(&at), last: (x, y) };
                                true
                            }
                            _ => self.take(rt, id, origin, target, x, y, time),
                        }
                    } else if dy > 0.0 && !scrolls.y.as_ref().is_some_and(|at| room(read(at), 1, dy)) {
                        self.take(rt, id, origin, target, x, y, time)
                    } else {
                        self.state = State::Passing;
                        true
                    }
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
            },
            TouchPhase::Ended | TouchPhase::Cancelled => {
                if let State::Taken { id: held, origin, target } = self.state
                    && held == id
                {
                    drag(target, "end", origin, x, y);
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
        self.state = State::Taken { id, origin, target };
        false
    }
}