//! Stella Views: view programs (`packages/views`) running in PsychoScript live runs, each on a
//! thread of its own, with no JavaScript engine and no WebView. The host compiles a view's TSX to
//! a program and renders the node trees it posts; this module only runs programs and carries
//! their messages.
//!
//! - `views.start {id, program, input, sliceMs?, heapBytes?}` compiles and starts a run (replies
//!   once it is running; a syntax error is the reply's error). Starting an id that runs replaces it.
//! - `views.deliver {id, messages}` queues messages (JSON values) for the program's `receive`.
//! - `views.stop {id}`, `views.pause {id}`, `views.resume {id}`.
//! - `views.frame {}` asks for the next display frame: the window draws it (or finds nothing
//!   changed) at the display's pace, and the frame's event is the views' frame clock, so
//!   `useFrame` and `requestAnimationFrame` step with the refresh rather than a timer.
//!
//! Events: `{t:"views", id, kind:"posts", posts}` (one wake-up's posts, in order),
//! `{kind:"warning", message}`, `{kind:"exit", exit:"finished"|"failed"|"stopped", message?}`,
//! and once per asked-for frame `{t:"views", id:"", kind:"frame", at, started?, presentsAt?, hz?}`
//! (epoch milliseconds: when it was encoded, when it began, when it is due on screen).
//!
//! A view's traffic doesn't wait for the UI thread. The bridge and the outbox wait for a window's
//! poll, which runs once a drawn frame, so a frame message and the posts it led to each sat out a
//! display frame and a `useFrame` view stepped every second or third refresh. Instead the bridge
//! thread hands `views.deliver`, `views.frame`, `views.pause`, `views.resume` and `views.stop` over
//! as they arrive (`take_fast`, in their order), and a run's events go to the host from its own
//! thread, held only until `views.start` has replied so none overtakes that reply.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use psychoscript_mobile::{GpuCanvasState, LiveExit, LiveHandler, LiveOptions, LiveRun, Program, PsychoScriptError};
use serde_json::{Value, json};

static RUNS: Mutex<Option<HashMap<String, Run>>> = Mutex::new(None);

struct Run {
    live: Arc<LiveRun>,
    generation: u64,
}

static GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

fn with_runs<R>(f: impl FnOnce(&mut HashMap<String, Run>) -> R) -> R {
    let mut guard = RUNS.lock().unwrap_or_else(|e| e.into_inner());
    f(guard.get_or_insert_with(HashMap::new))
}

/// A run's events before its `views.start` reply has gone out (`Some`), then `None`: they go
/// straight to the host.
type Gate = Arc<Mutex<Option<Vec<Value>>>>;

struct Handler {
    id: String,
    generation: u64,
    gate: Gate,
}

impl Handler {
    fn emit(&self, mut event: Value) {
        event["t"] = "views".into();
        event["id"] = self.id.clone().into();
        event["gen"] = self.generation.into();
        let mut held = self.gate.lock().unwrap_or_else(|e| e.into_inner());
        match held.as_mut() {
            Some(waiting) => waiting.push(event),
            None => send_now(&event),
        }
    }
}

/// Writes one event to the host from any thread, in the order of the calls.
fn send_now(event: &Value) {
    let mut line = event.to_string().into_bytes();
    line.push(b'\n');
    crate::to_host::push(line, None);
}

fn reply_now(rid: Option<u64>, result: Result<Value, String>) {
    match (rid, result) {
        (Some(rid), Ok(value)) => send_now(&json!({ "t": "reply", "rid": rid, "ok": true, "value": value })),
        (Some(rid), Err(error)) => send_now(&json!({ "t": "reply", "rid": rid, "ok": false, "error": error })),
        (None, Err(e)) => eprintln!("stella-engine: command failed: {e}"),
        (None, Ok(_)) => {}
    }
}

/// Lets a started run's events through: what it emitted before the reply first, in order.
fn open(gate: &Gate) {
    let mut held = gate.lock().unwrap_or_else(|e| e.into_inner());
    for event in held.take().unwrap_or_default() {
        send_now(&event);
    }
}

/// From the bridge thread, before the batch goes to the UI thread: runs the views commands that
/// need nothing of it and takes them out of `ops`.
pub fn take_fast(ops: &mut Vec<crate::protocol::Op>) {
    ops.retain(|op| {
        let crate::protocol::Op::Cmd(v) = op else { return true };
        let Some(cmd) = v.get("cmd").and_then(|c| c.as_str()) else { return true };
        let rid = v.get("rid").and_then(|r| r.as_u64());
        match cmd {
            "views.frame" => {
                want_frame();
                reply_now(rid, Ok(Value::Null));
                false
            }
            "views.deliver" | "views.stop" | "views.pause" | "views.resume" => {
                reply_now(rid, run_command(cmd, v));
                false
            }
            _ => true,
        }
    });
}

impl LiveHandler for Handler {
    fn on_posts(&self, messages_json: Vec<String>) {
        let posts: Vec<Value> = messages_json.iter().filter_map(|m| serde_json::from_str(m).ok()).collect();
        self.emit(json!({ "kind": "posts", "posts": posts }));
    }
    fn on_posts_bytes(&self, _messages: Vec<Vec<u8>>) {}
    fn on_warning(&self, message: String) {
        self.emit(json!({ "kind": "warning", "message": message }));
    }
    fn on_exit(&self, exit: LiveExit) {
        let event = match exit {
            LiveExit::Finished { .. } => json!({ "kind": "exit", "exit": "finished" }),
            LiveExit::Failed { error } => json!({ "kind": "exit", "exit": "failed", "message": message(&error) }),
            LiveExit::Stopped => json!({ "kind": "exit", "exit": "stopped" }),
        };
        let generation = self.generation;
        with_runs(|runs| {
            if runs.get(&self.id).is_some_and(|r| r.generation == generation) {
                runs.remove(&self.id);
            }
        });
        crate::trim::schedule();
        self.emit(event);
    }
    fn on_gpu_canvas(&self, _key: Option<String>, _state: GpuCanvasState) {}
}

fn message(error: &PsychoScriptError) -> String {
    match error {
        PsychoScriptError::Syntax { reason, .. } | PsychoScriptError::Runtime { reason, .. } => reason.clone(),
        PsychoScriptError::Timeout { timeout_ms, .. } => format!("The view computed for more than {timeout_ms} ms without waiting"),
        PsychoScriptError::SliceBudget { budget_ms, .. } => format!("The view computed for more than {budget_ms} ms without waiting"),
        PsychoScriptError::MemoryLimitExceeded { max_heap_bytes, .. } => {
            format!("The view used more than {} MB of memory", max_heap_bytes / (1024 * 1024))
        }
        other => format!("{other:?}"),
    }
}

fn id_of(v: &Value) -> Result<String, String> {
    v.get("id").and_then(|x| x.as_str()).map(str::to_owned).ok_or_else(|| "views: missing id".to_owned())
}

pub fn command(cmd: &str, rid: Option<u64>, v: &Value) {
    if cmd == "views.start" {
        match start(v) {
            Ok((value, gate)) => {
                reply_now(rid, Ok(value));
                open(&gate);
            }
            Err(error) => reply_now(rid, Err(error)),
        }
        return;
    }
    reply_now(rid, run_command(cmd, v));
}

fn run_command(cmd: &str, v: &Value) -> Result<Value, String> {
    match cmd {
        "views.deliver" => deliver(v),
        "views.stop" => id_of(v).map(|id| {
            if let Some(run) = with_runs(|runs| runs.remove(&id)) {
                run.live.stop();
                crate::trim::schedule();
            }
            Value::Null
        }),
        "views.pause" | "views.resume" => id_of(v).and_then(|id| {
            let live = with_runs(|runs| runs.get(&id).map(|r| r.live.clone()));
            let Some(live) = live else { return Ok(Value::Bool(false)) };
            let r = if cmd == "views.pause" { live.pause() } else { live.resume() };
            r.map(|_| Value::Bool(true)).map_err(|e| message(&e))
        }),
        _ => Err(format!("{cmd}: unknown views command")),
    }
}

fn start(v: &Value) -> Result<(Value, Gate), String> {
    let id = id_of(v)?;
    let program = v.get("program").and_then(|x| x.as_str()).ok_or("views.start: missing program")?;
    let input = v.get("input").cloned().unwrap_or(Value::Null).to_string();
    let compiled = Program::new(program.to_owned(), "__input".to_owned()).map_err(|e| message(&e))?;
    let options = LiveOptions {
        slice_budget_ms: v.get("sliceMs").and_then(|x| x.as_u64()).unwrap_or(100),
        https_hosts: None,
        allow_local_network: false,
        max_heap_bytes: Some(v.get("heapBytes").and_then(|x| x.as_u64()).unwrap_or(64 * 1024 * 1024)),
        ..LiveOptions::default()
    };
    let generation = GENERATION.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let gate: Gate = Arc::new(Mutex::new(Some(Vec::new())));
    let handler = Handler { id: id.clone(), generation, gate: gate.clone() };
    let live = compiled.start_live(input, Box::new(handler), options, None, None).map_err(|e| message(&e))?;
    if let Some(previous) = with_runs(|runs| runs.insert(id, Run { live, generation })) {
        previous.live.stop();
    }
    Ok((json!({ "gen": generation }), gate))
}

fn deliver(v: &Value) -> Result<Value, String> {
    let id = id_of(v)?;
    let live = with_runs(|runs| runs.get(&id).map(|r| r.live.clone())).ok_or_else(|| format!("views.deliver: no run {id}"))?;
    let messages = v.get("messages").and_then(|m| m.as_array()).cloned().unwrap_or_default();
    for message in messages {
        live.deliver(message.to_string()).map_err(|e| message_of(&e))?;
    }
    Ok(Value::Null)
}

fn message_of(error: &PsychoScriptError) -> String {
    message(error)
}

/// Stops every run (the host went away).
#[allow(dead_code)]
pub fn stop_all() {
    let runs: Vec<Run> = with_runs(|runs| runs.drain().map(|(_, r)| r).collect());
    for run in runs {
        run.live.stop();
    }
}

/// A view asked for the next frame and hasn't had it yet.
static FRAME_WANTED: AtomicBool = AtomicBool::new(false);

/// `views.frame`: the next frame of the main window is the views' next frame.
pub fn want_frame() {
    if !FRAME_WANTED.swap(true, Ordering::SeqCst) {
        crate::windows::wake_all();
    }
}

/// From the main window's poll: keeps the window's frame loop going while a view waits on a frame.
pub fn poll(tx: &mut rune::Tx) {
    if FRAME_WANTED.load(Ordering::SeqCst) {
        tx.wake_after(std::time::Duration::ZERO);
    }
}

/// From `on_frame_encoded`: a frame that drew, found nothing to draw, or was skipped answers the
/// views' request with its times.
pub fn on_frame(f: &rune::FrameEncoded) {
    if f.window().is_some_and(|w| w != "main") || !FRAME_WANTED.swap(false, Ordering::SeqCst) {
        return;
    }
    use crate::metrics::epoch_of;
    let mut event = json!({ "t": "views", "id": "", "kind": "frame", "at": epoch_of(f.at()) });
    if let Some(started) = f.started() {
        event["started"] = epoch_of(started).into();
    }
    if let Some(presents) = f.presents_at() {
        event["presentsAt"] = epoch_of(presents).into();
    }
    if let Some(hz) = f.refresh_hz() {
        event["hz"] = hz.into();
    }
    crate::engine::send(event);
}
