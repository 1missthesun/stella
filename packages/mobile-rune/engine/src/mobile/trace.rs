//! Frame trace for measurements: where each drawn frame's main-thread time went and how long
//! each React commit and input took to reach the screen. Off unless the app starts a recording
//! (`sme_trace_start`); when off, a frame costs one relaxed atomic load.

use std::cell::Cell;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

use serde_json::json;

static ON: AtomicBool = AtomicBool::new(false);

#[inline]
pub fn on() -> bool {
    ON.load(Ordering::Relaxed)
}

thread_local! {
    static POLL_US: Cell<u32> = const { Cell::new(0) };
    static DRAIN_US: Cell<u32> = const { Cell::new(0) };
    static VIEW_US: Cell<u32> = const { Cell::new(0) };
    static OPS: Cell<u32> = const { Cell::new(0) };
}

fn us(t: Instant) -> u32 {
    t.elapsed().as_micros().min(u32::MAX as u128) as u32
}

/// Starts a span when tracing, for `poll_done` / `drain_done` / `view_done`.
#[inline]
pub fn begin() -> Option<Instant> {
    on().then(Instant::now)
}

pub fn poll_done(t: Option<Instant>) {
    if let Some(t) = t {
        POLL_US.with(|c| c.set(c.get().saturating_add(us(t))));
    }
}

pub fn drain_done(t: Option<Instant>, ops: usize) {
    if let Some(t) = t {
        DRAIN_US.with(|c| c.set(c.get().saturating_add(us(t))));
        OPS.with(|c| c.set(c.get().saturating_add(ops as u32)));
    }
}

pub fn view_done(t: Option<Instant>) {
    if let Some(t) = t {
        VIEW_US.with(|c| c.set(c.get().saturating_add(us(t))));
    }
}

/// `cont`: the tick before asked for this one (it was animating), so the gap between them is the
/// display's; a tick after a rest follows a wake, and its gap is idle time, not a missed frame.
const COLUMNS: [&str; 15] = ["at", "total", "stage", "acquire", "update", "poll", "drain", "view", "prepare", "encode", "submit", "sync", "ops", "drew", "cont"];

#[derive(Default)]
struct Rec {
    frames: Vec<[f64; 15]>,
    commits: Vec<serde_json::Value>,
}

static REC: Mutex<Option<Rec>> = Mutex::new(None);

pub fn start() {
    *REC.lock().unwrap_or_else(|e| e.into_inner()) = Some(Rec { frames: Vec::with_capacity(4096), commits: Vec::with_capacity(1024) });
    ASKED.store(false, Ordering::Relaxed);
    ON.store(true, Ordering::Relaxed);
}

/// Ends the recording and returns it as JSON.
pub fn stop() -> String {
    ON.store(false, Ordering::Relaxed);
    let rec = REC.lock().unwrap_or_else(|e| e.into_inner()).take().unwrap_or_default();
    json!({ "columns": COLUMNS, "frames": rec.frames, "commits": rec.commits }).to_string()
}

/// Times in microseconds of one display-link tick (`sme_frame`).
pub struct Tick {
    pub total: u32,
    pub stage: u32,
    pub sync: u32,
    pub drew: bool,
    /// It asked for the next tick right away.
    pub animating: bool,
    pub phases: rune::embed::FramePhases,
}

static ASKED: AtomicBool = AtomicBool::new(false);

pub fn frame(t: Tick) {
    let at = crate::metrics::epoch_ms();
    let (poll, drain, view, ops) = (POLL_US.with(|c| c.replace(0)), DRAIN_US.with(|c| c.replace(0)), VIEW_US.with(|c| c.replace(0)), OPS.with(|c| c.replace(0)));
    let commits = if t.drew { crate::metrics::METRICS.lock().unwrap_or_else(|e| e.into_inner()).take_commits(at, 3000.0) } else { Vec::new() };
    let mut guard = REC.lock().unwrap_or_else(|e| e.into_inner());
    let cont = ASKED.swap(t.animating, Ordering::Relaxed);
    let Some(rec) = guard.as_mut() else { return };
    let p = t.phases;
    rec.frames.push([
        at,
        t.total as f64,
        t.stage as f64,
        p.acquire_us as f64,
        p.update_us as f64,
        poll as f64,
        drain as f64,
        view as f64,
        p.prepare_us as f64,
        p.encode_us as f64,
        p.submit_us as f64,
        t.sync as f64,
        ops as f64,
        if t.drew { 1.0 } else { 0.0 },
        if cont { 1.0 } else { 0.0 },
    ]);
    for (generation, ack, t0, kind, received, applied, ev) in commits {
        let mut v = json!({
            "gen": generation, "kind": kind, "frame_at": at,
            "t0_to_frame_ms": at - t0, "bridge_ms": received - t0,
            "apply_wait_ms": applied - received, "applied_to_frame_ms": at - applied,
        });
        if let Some((name, input, sent)) = ev {
            v["event"] = json!(name);
            v["ack"] = json!(ack);
            v["input_to_frame_ms"] = json!(at - input);
            v["ts_roundtrip_ms"] = json!(received - sent);
        }
        rec.commits.push(v);
    }
}
