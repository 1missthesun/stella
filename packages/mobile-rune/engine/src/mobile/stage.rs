//! The phone's drawer stage (packages/mobile's DrawerStage and `lib/drawer.ts`), run in the
//! engine on the display link: its progress `v`, 0 shut to 1 open, follows a finger swiping a
//! drawer open from the page (`stageDrag: "open"` on an `edgeDrag` element) or dragging it shut
//! (`stageDrag: "close"` on a `drag` one), and springs to rest on React Native's physical
//! springs, carrying the finger's velocity. Elements with a `stage` prop are rebuilt from `v` on
//! the frame it changes, so nothing waits on TS while it moves: TS hears a swipe start (`swipe`),
//! where a lifted finger sends it (`release`), and where it comes to rest (`rest`), and sends
//! `{cmd:"stage", to, sign, travel}` to open or shut it itself (`reset` shuts it at once, for a reloaded run).

use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use std::time::Instant;

use rune::{Color, El, Live};
use serde_json::{Value, json};

use crate::engine;
use crate::props::{Kind, Props, StageP, track_at};

/// packages/mobile's OPEN spring (Reanimated `withSpring`, physical): stiffness, damping, mass 1.
const OPEN: Spring = Spring { stiffness: 340.0, damping: 31.0, clamp: false };
/// Its CLOSE spring, with overshoot clamping.
const CLOSE: Spring = Spring { stiffness: 420.0, damping: 42.0, clamp: true };
/// RN's activeOffsetX / failOffsetY for the pan that drags an open drawer shut.
const CLOSE_ACTIVE: f32 = 12.0;
const CLOSE_FAIL: f32 = 14.0;
/// How far ahead a lifted finger's velocity carries the progress when deciding open or shut.
const FLICK_AHEAD: f32 = 0.2;
/// The window a lifted finger's velocity is measured over: its last few events, as UIKit's pan
/// velocity (a flick speeds up as it leaves the glass).
const VELOCITY_WINDOW: f64 = 0.05;

#[derive(Clone, Copy)]
struct Spring {
    stiffness: f32,
    damping: f32,
    clamp: bool,
}

struct Drag {
    origin: f32,
    sign: f32,
    /// A close drag only moves the stage once it has gone `CLOSE_ACTIVE` toward shutting.
    active: bool,
    dead: bool,
    samples: VecDeque<(f64, f32)>,
}

/// Live bindings owned by one element riding the drawer stage, updated directly on each finger
/// move and spring tick without rebuilding the view, committing or running layout.
struct Rider {
    stage: StageP,
    base_x: f32,
    base_y: f32,
    base_opacity: f32,
    base_fill: Option<Color>,
    base_blur: f32,
    is_icon: bool,
    has_origin: bool,
    offset: Option<Live<[f32; 2]>>,
    scale: Option<Live<f32>>,
    opacity: Option<Live<f32>>,
    rotate: Option<Live<f32>>,
    icon_rotate: Option<Live<f32>>,
    radius: Option<Live<f32>>,
    blur: Option<Live<f32>>,
    fill: Option<Live<Color>>,
}

impl Rider {
    fn sync(&self, v: f32, sign: f32) {
        let s = if self.stage.signed { sign } else { 1.0 };
        let at = |t: &Option<Vec<[f32; 2]>>| t.as_deref().filter(|t| !t.is_empty()).map(|t| track_at(t, v));
        let hidden_above = self.stage.hide_above.is_some_and(|h| v >= h);
        if let Some(live) = &self.offset {
            let x = at(&self.stage.x).map_or(self.base_x, |x| x * s);
            let y = at(&self.stage.y).unwrap_or(self.base_y);
            live.set([x, y]);
        }
        if let Some(live) = &self.scale {
            if let Some(mut k) = at(&self.stage.scale) {
                if (v <= 1e-5 || (v - 1.0).abs() <= 1e-5) && (k - 1.0).abs() < 1e-4 {
                    k = 1.0;
                }
                live.set(k);
            }
        }
        if let Some(live) = &self.opacity {
            let o = if hidden_above {
                0.0
            } else {
                at(&self.stage.opacity).unwrap_or(self.base_opacity).clamp(0.0, 1.0)
            };
            live.set(o);
        }
        if let Some(r) = at(&self.stage.rotate) {
            let angle = r * s;
            if let Some(live) = &self.icon_rotate {
                live.set(angle);
            } else if let Some(live) = &self.rotate {
                live.set(angle);
            }
        }
        if let Some(live) = &self.radius {
            if let Some(r) = at(&self.stage.radius) {
                live.set(r.max(0.0));
            }
        }
        if let Some(live) = &self.blur {
            let b = if hidden_above {
                0.0
            } else {
                at(&self.stage.blur).unwrap_or(self.base_blur).max(0.0)
            };
            live.set(b);
        }
        if let Some(live) = &self.fill {
            if let Some(mut c) = self.base_fill {
                if let Some(k) = at(&self.stage.tint) {
                    c.a *= k.clamp(0.0, 1.0);
                }
                live.set(c);
            }
        }
    }
}

struct Stage {
    v: f32,
    vel: f32,
    sign: f32,
    travel: f32,
    spring: Option<(Spring, f32)>,
    drag: Option<Drag>,
    stepped: Option<Instant>,
    /// The end it last reached (true open), for the tap as it arrives there.
    at_open: bool,
    riders: HashMap<u32, Rider>,
}

thread_local! {
    /// The time of the touch being handled (seconds, the platform's clock: UITouch's timestamp).
    static TOUCH_TIME: std::cell::Cell<f64> = const { std::cell::Cell::new(0.0) };
    static STAGE: RefCell<Stage> = RefCell::new(Stage {
        v: 0.0,
        vel: 0.0,
        sign: 1.0,
        travel: 320.0,
        spring: None,
        drag: None,
        stepped: None,
        at_open: false,
        riders: HashMap::new(),
    });
}

/// Notes the time of the touch about to be handled, which a finger's velocity is measured on.
pub fn note_touch_time(t: f64) {
    TOUCH_TIME.with(|c| c.set(t));
}

fn touch_time() -> f64 {
    TOUCH_TIME.with(|c| c.get())
}

/// packages/mobile's rubber band past the open end: `(1 - 1/((over*0.6)/0.09 + 1)) * 0.09`.
fn rubber(raw: f32) -> f32 {
    if raw < 0.0 {
        0.0
    } else if raw > 1.0 {
        let over = raw - 1.0;
        1.0 + (1.0 - 1.0 / ((over * 0.6) / 0.09 + 1.0)) * 0.09
    } else {
        raw
    }
}

/// The stage's progress and its drawer's side (1 start, -1 end) on the frame being built.
pub fn stage_live() -> (f32, f32) {
    STAGE.with(|s| {
        let s = s.borrow();
        (s.v, s.sign)
    })
}

pub fn note_stage_rider(_id: u32) {}

/// Strips static props that [`attach_stage`] drives through `Live<T>` bindings so static values
/// and live bindings never fight or double-multiply.
pub fn strip_stage_props(p: &Props, st: &StageP) -> Props {
    let mut out = p.clone();
    out.stage = None;
    if st.x.is_some() || st.y.is_some() {
        out.x = None;
        out.y = None;
    }
    if st.scale.is_some() {
        out.scale = None;
    }
    if st.opacity.is_some() || st.hide_above.is_some() {
        out.opacity = None;
    }
    if st.rotate.is_some() {
        out.rotate = None;
    }
    if st.radius.is_some() {
        out.radius = None;
    }
    if st.blur.is_some() || (st.hide_above.is_some() && p.backdrop_blur.is_some()) {
        out.backdrop_blur = None;
    }
    out
}

/// Attaches `Live<T>` bindings for `st` onto `e` and seeds them at the current stage `(v, sign)`.
/// Subsequent finger moves and spring ticks update the `Live` handles directly without triggering
/// `view()`, `commit()`, or Taffy `layout()`.
pub fn attach_stage(mut e: El, id: u32, kind: Kind, base: &Props, st: &StageP) -> El {
    let is_icon = kind == Kind::Icon;
    let has_origin = base.origin.is_some();
    let base_x = base.x.unwrap_or(0.0);
    let base_y = base.y.unwrap_or(0.0);
    let base_opacity = base.opacity.unwrap_or(1.0);
    let base_fill = base.fill.map(|c| c.0);
    let base_blur = base.backdrop_blur.unwrap_or(0.0);
    let want_offset = st.x.is_some() || st.y.is_some();
    let want_scale = st.scale.is_some();
    let want_opacity = st.opacity.is_some() || st.hide_above.is_some();
    let want_icon_rot = st.rotate.is_some() && is_icon && !has_origin;
    let want_rot = st.rotate.is_some() && !want_icon_rot;
    let want_radius = st.radius.is_some();
    let want_blur = st.blur.is_some() || (st.hide_above.is_some() && base.backdrop_blur.is_some());
    let want_fill = st.tint.is_some() && base_fill.is_some();

    let (offset, scale, opacity, rotate, icon_rotate, radius, blur, fill) = STAGE.with(|s| {
        let mut s = s.borrow_mut();
        let (v, sign) = (s.v, s.sign);
        let r = s.riders.entry(id).or_insert_with(|| Rider {
            stage: st.clone(),
            base_x,
            base_y,
            base_opacity,
            base_fill,
            base_blur,
            is_icon,
            has_origin,
            offset: None,
            scale: None,
            opacity: None,
            rotate: None,
            icon_rotate: None,
            radius: None,
            blur: None,
            fill: None,
        });
        r.stage = st.clone();
        r.base_x = base_x;
        r.base_y = base_y;
        r.base_opacity = base_opacity;
        r.base_fill = base_fill;
        r.base_blur = base_blur;
        r.is_icon = is_icon;
        r.has_origin = has_origin;
        if want_offset && r.offset.is_none() { r.offset = Some(Live::new([base_x, base_y])); } else if !want_offset { r.offset = None; }
        if want_scale && r.scale.is_none() { r.scale = Some(Live::new(1.0)); } else if !want_scale { r.scale = None; }
        if want_opacity && r.opacity.is_none() { r.opacity = Some(Live::new(base_opacity)); } else if !want_opacity { r.opacity = None; }
        if want_rot && r.rotate.is_none() { r.rotate = Some(Live::new(0.0)); } else if !want_rot { r.rotate = None; }
        if want_icon_rot && r.icon_rotate.is_none() { r.icon_rotate = Some(Live::new(0.0)); } else if !want_icon_rot { r.icon_rotate = None; }
        if want_radius && r.radius.is_none() { r.radius = Some(Live::new(0.0)); } else if !want_radius { r.radius = None; }
        if want_blur && r.blur.is_none() { r.blur = Some(Live::new(base_blur)); } else if !want_blur { r.blur = None; }
        if want_fill && r.fill.is_none() { r.fill = Some(Live::new(base_fill.unwrap_or(Color::TRANSPARENT))); } else if !want_fill { r.fill = None; }
        r.sync(v, sign);
        (
            r.offset.clone(),
            r.scale.clone(),
            r.opacity.clone(),
            r.rotate.clone(),
            r.icon_rotate.clone(),
            r.radius.clone(),
            r.blur.clone(),
            r.fill.clone(),
        )
    });

    if let Some(l) = offset { e = e.live_offset(&l); }
    if let Some(l) = scale { e = e.live_scale(&l).scale_in_flight(true); }
    if let Some(l) = opacity { e = e.live_opacity(&l); }
    if let Some(l) = rotate { e = e.live_rotation(&l); }
    if let Some(l) = icon_rotate { e = e.live_icon_rotation(&l); }
    if let Some(l) = radius { e = e.live_radius(&l); }
    if let Some(l) = blur { e = e.live_backdrop_blur(&l); }
    if let Some(l) = fill { e = e.live_fill(&l); }
    e
}

/// Drops a removed node's stage live bindings.
pub fn forget(id: u32) {
    STAGE.with(|s| {
        s.borrow_mut().riders.remove(&id);
    });
}

/// Whether the stage is springing, so the display link keeps ticking.
pub fn moving() -> bool {
    STAGE.with(|s| s.borrow().spring.is_some())
}

/// Whether the stage is actively being dragged or springing (keeps ProMotion at 120 Hz).
pub fn active() -> bool {
    STAGE.with(|s| s.borrow().spring.is_some() || s.borrow().drag.is_some())
}

/// Moves the stage to `v` (and side `sign`), with the tap RN gives as it reaches either end.
fn set_v(v: f32, sign: f32) {
    let (changed, began) = STAGE.with(|s| {
        let mut s = s.borrow_mut();
        let prev_v = s.v;
        let changed = (s.v - v).abs() > 1e-5 || s.sign != sign;
        s.v = v;
        s.sign = sign;
        let tap = if !s.at_open && v >= 0.985 {
            s.at_open = true;
            true
        } else if s.at_open && v <= 0.003 {
            s.at_open = false;
            true
        } else {
            false
        };
        if tap {
            crate::native::send(json!({ "t": "haptic", "kind": "light" }));
        }
        if changed {
            for r in s.riders.values() {
                r.sync(v, sign);
            }
        }
        (changed, prev_v <= 1e-4 && v > 1e-4)
    });
    if began {
        crate::native::on_stage_began();
    }
    let _ = changed;
}

fn spring_to(open: bool, vel: f32) {
    STAGE.with(|s| {
        let mut s = s.borrow_mut();
        s.vel = vel;
        s.spring = Some((if open { OPEN } else { CLOSE }, if open { 1.0 } else { 0.0 }));
        s.stepped = Some(Instant::now());
    });
    crate::windows::wake_all();
}

/// Steps the stage's spring to now, before the display link's frame is built.
pub fn step() {
    let Some((v, sign, rest)) = STAGE.with(|s| {
        let mut s = s.borrow_mut();
        let (spring, target) = s.spring?;
        let now = Instant::now();
        let dt = s.stepped.map_or(1.0 / 120.0, |t| now.duration_since(t).as_secs_f32()).clamp(0.0, 1.0 / 30.0);
        s.stepped = Some(now);
        let (mut x, mut vel) = (s.v, s.vel);
        let steps = (dt / 0.002).ceil().max(1.0) as usize;
        let h = dt / steps as f32;
        let mut rest = false;
        for _ in 0..steps {
            let a = -spring.stiffness * (x - target) - spring.damping * vel;
            vel += a * h;
            x += vel * h;
            if spring.clamp && (x - target) * (s.v - target) < 0.0 {
                rest = true;
                break;
            }
        }
        if rest || ((x - target).abs() < 5e-4 && vel.abs() < 5e-3) {
            x = target;
            vel = 0.0;
            rest = true;
        }
        s.vel = vel;
        if rest {
            s.spring = None;
            s.stepped = None;
        }
        Some((x, s.sign, rest.then_some(target)))
    }) else {
        return;
    };
    set_v(v, sign);
    if let Some(target) = rest {
        engine::send(json!({ "t": "stage", "kind": "rest", "v": target }));
    }
}

/// A lifted finger's velocity along the drag, points a second.
fn velocity(d: &Drag, now: f64, dx: f32) -> f32 {
    // The oldest sample within the window, or the newest before it when the window holds none
    // (events further apart than the window), unless the finger rested before lifting.
    let from = d
        .samples
        .iter()
        .find(|(t, _)| (now - *t) <= VELOCITY_WINDOW)
        .or_else(|| d.samples.back().filter(|(t, _)| (now - *t) <= VELOCITY_WINDOW * 2.0));
    match from {
        Some((t, x)) => {
            let dt = (now - *t) as f32;
            if dt > 1e-3 { (dx - x) / dt } else { 0.0 }
        }
        None => 0.0,
    }
}

fn sample(d: &mut Drag, now: f64, dx: f32) {
    d.samples.push_back((now, dx));
    while d.samples.len() > 2 && d.samples.front().is_some_and(|(t, _)| (now - *t) > VELOCITY_WINDOW * 2.0) {
        d.samples.pop_front();
    }
}

/// The finger lifted: open or shut, as RN's `progress + velocity * 0.2 > 0.5`, springing on with
/// the finger's velocity.
fn release(d: &Drag, dx: f32, cancelled: bool) {
    let now = touch_time();
    let travel = STAGE.with(|s| s.borrow().travel).max(1.0);
    let v = STAGE.with(|s| s.borrow().v);
    let vel = if cancelled { 0.0 } else { d.sign * velocity(d, now, dx) / travel };
    let open = !cancelled && v + vel * FLICK_AHEAD > 0.5;
    spring_to(open, vel);
    engine::send(json!({ "t": "stage", "kind": "release", "open": open }));
}

/// A swipe from the page's edge zone (`sign` 1 from the left, opening the start drawer).
pub fn stage_open_drag(phase: rune::Phase, dx: f32, sign: f32, cancelled: bool) {
    let now = touch_time();
    match phase {
        rune::Phase::Down => {
            let (v, cur) = stage_live();
            // A drawer still springing shut on the other side starts this one from shut.
            let origin = if (cur - sign).abs() > 0.5 && v > 0.0 { 0.0 } else { v };
            STAGE.with(|s| {
                let mut s = s.borrow_mut();
                s.spring = None;
                s.stepped = None;
                s.drag = Some(Drag { origin, sign, active: true, dead: false, samples: VecDeque::from([(now, 0.0)]) });
            });
            engine::send(json!({ "t": "stage", "kind": "swipe", "side": if sign > 0.0 { "start" } else { "end" } }));
            let travel = STAGE.with(|s| s.borrow().travel).max(1.0);
            set_v(rubber(origin + sign * dx / travel), sign);
        }
        rune::Phase::Move => {
            let Some((origin, travel)) = STAGE.with(|s| {
                let mut s = s.borrow_mut();
                let travel = s.travel.max(1.0);
                let d = s.drag.as_mut()?;
                sample(d, now, dx);
                Some((d.origin, travel))
            }) else {
                return;
            };
            set_v(rubber(origin + sign * dx / travel), sign);
        }
        rune::Phase::Up => {
            if let Some(d) = STAGE.with(|s| s.borrow_mut().drag.take()) {
                let travel = STAGE.with(|s| s.borrow().travel).max(1.0);
                if !cancelled {
                    set_v(rubber(d.origin + sign * dx / travel), sign);
                }
                release(&d, dx, cancelled);
            }
        }
    }
}

/// A drag on the open drawer or the page beside it, pulling the drawer shut (RN's close pan:
/// it takes the finger once it has gone 12 pt toward shutting, unless it went 14 pt up or down
/// first).
pub fn stage_close_drag(phase: rune::Phase, dx: f32, dy: f32, cancelled: bool) {
    let now = touch_time();
    match phase {
        rune::Phase::Down => {
            let (v, sign) = stage_live();
            if v <= 0.0 {
                return;
            }
            STAGE.with(|s| {
                s.borrow_mut().drag = Some(Drag { origin: v, sign, active: false, dead: false, samples: VecDeque::from([(now, dx)]) });
            });
        }
        rune::Phase::Move => {
            let Some((v, sign)) = STAGE.with(|s| {
                let mut s = s.borrow_mut();
                let travel = s.travel.max(1.0);
                let d = s.drag.as_mut()?;
                if d.dead {
                    return None;
                }
                if !d.active {
                    if dy.abs() >= CLOSE_FAIL {
                        d.dead = true;
                        return None;
                    }
                    if d.sign * dx > -CLOSE_ACTIVE {
                        return None;
                    }
                    d.active = true;
                    d.samples.clear();
                    // The stage stops where it is (still springing open) and follows the finger.
                    s.spring = None;
                    s.stepped = None;
                }
                let d = s.drag.as_mut()?;
                sample(d, now, dx);
                Some((rubber(d.origin + d.sign * dx / travel), d.sign))
            }) else {
                return;
            };
            set_v(v, sign);
        }
        rune::Phase::Up => {
            let Some(d) = STAGE.with(|s| s.borrow_mut().drag.take()) else { return };
            if d.active && !d.dead {
                let travel = STAGE.with(|s| s.borrow().travel).max(1.0);
                if !cancelled {
                    set_v(rubber(d.origin + d.sign * dx / travel), d.sign);
                }
                release(&d, dx, cancelled);
            }
        }
    }
}

/// `{cmd:"stage", travel?, sign?, to?, reset?}`: the drawer's travel (points), its side, and a
/// spring open (`to: 1`) or shut (`to: 0`) from wherever the stage is. `reset` puts it shut at
/// once, at rest, as a JS run that starts again in the same engine (`app.reload`) expects to find it.
pub fn command(v: &Value) {
    if v.get("reset").and_then(|x| x.as_bool()) == Some(true) {
        STAGE.with(|s| {
            let mut s = s.borrow_mut();
            s.vel = 0.0;
            s.spring = None;
            s.drag = None;
            s.stepped = None;
            s.at_open = false;
        });
        set_v(0.0, 1.0);
    }
    if let Some(t) = v.get("travel").and_then(|x| x.as_f64()) {
        STAGE.with(|s| s.borrow_mut().travel = t as f32);
    }
    let sign = v.get("sign").and_then(|x| x.as_f64()).map(|x| if x < 0.0 { -1.0 } else { 1.0 });
    if let Some(sign) = sign {
        let (cur_v, cur) = stage_live();
        if cur != sign {
            set_v(if cur_v > 0.0 && v.get("to").and_then(|x| x.as_f64()) == Some(1.0) { 0.0 } else { cur_v }, sign);
        }
    }
    if let Some(to) = v.get("to").and_then(|x| x.as_f64()) {
        let open = to >= 0.5;
        let vel = STAGE.with(|s| {
            let mut s = s.borrow_mut();
            s.drag = None;
            s.vel
        });
        let (cur, _) = stage_live();
        if (cur - to as f32).abs() < 1e-4 && !moving() {
            engine::send(json!({ "t": "stage", "kind": "rest", "v": to }));
            return;
        }
        spring_to(open, vel);
    }
}
