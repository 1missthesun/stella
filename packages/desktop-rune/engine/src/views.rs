//! Stella Views: view programs (`packages/views`) running in PsychoScript live runs, each on a
//! thread of its own, with no JavaScript engine and no WebView. The host compiles a view's TSX to
//! a program and renders the node trees it posts; this module only runs programs and carries
//! their messages.
//!
//! - `views.start {id, program, input, sliceMs?, heapBytes?}` compiles and starts a run (replies
//!   once it is running; a syntax error is the reply's error). Starting an id that runs replaces it.
//!   Compiling takes milliseconds of CPU, so it happens on a thread of its own rather than the UI
//!   thread that hands the command over, and a program started before (a view opened again) reuses
//!   what it compiled to (`Compiled`).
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
//!
//! A run's posts are JSON the VM wrote. They go into the event line as they are, checked to be one
//! JSON value each rather than parsed into values and written out again.

use std::collections::HashMap;
use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, mpsc};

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

/// A run's event lines before its `views.start` reply has gone out (`Some`), then `None`: they go
/// straight to the host.
type Gate = Arc<Mutex<Option<Vec<Vec<u8>>>>>;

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
        self.emit_line(line_of(&event));
    }

    fn emit_line(&self, line: Vec<u8>) {
        let mut held = self.gate.lock().unwrap_or_else(|e| e.into_inner());
        match held.as_mut() {
            Some(waiting) => waiting.push(line),
            None => send_line(line),
        }
    }

    /// `{"kind":"posts","posts":[...],"t":"views","id":...,"gen":...}`, each post as the VM wrote it.
    /// A post that isn't one JSON value is left out (as parsing it used to); one with a line break
    /// between its tokens is written out again on one line.
    fn posts_line(&self, posts: &[String]) -> Vec<u8> {
        let size = posts.iter().map(|p| p.len() + 1).sum::<usize>();
        let mut line = Vec::with_capacity(size + self.id.len() + 80);
        line.extend_from_slice(b"{\"kind\":\"posts\",\"posts\":[");
        let mut first = true;
        for post in posts {
            if serde_json::from_str::<serde::de::IgnoredAny>(post).is_err() {
                continue;
            }
            if !first {
                line.push(b',');
            }
            first = false;
            if post.bytes().any(|b| b == b'\n' || b == b'\r') {
                match serde_json::from_str::<Value>(post) {
                    Ok(value) => {
                        let _ = serde_json::to_writer(&mut line, &value);
                    }
                    Err(_) => line.extend_from_slice(b"null"),
                }
            } else {
                line.extend_from_slice(post.as_bytes());
            }
        }
        line.extend_from_slice(b"],\"t\":\"views\",\"id\":");
        let _ = serde_json::to_writer(&mut line, &self.id);
        let _ = writeln!(line, ",\"gen\":{}}}", self.generation);
        line
    }
}

fn line_of(event: &Value) -> Vec<u8> {
    let mut line = event.to_string().into_bytes();
    line.push(b'\n');
    line
}

/// Writes one event line to the host from any thread, in the order of the calls.
fn send_line(line: Vec<u8>) {
    crate::to_host::push(line, None);
}

/// Writes one event to the host from any thread, in the order of the calls.
fn send_now(event: &Value) {
    send_line(line_of(event));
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
    for line in held.take().unwrap_or_default() {
        send_line(line);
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
        self.emit_line(self.posts_line(&messages_json));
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
        match start_request(v) {
            Ok(request) => starter(Start { rid, ..request }),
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
            forget_start(&id);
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

/// A `views.start` on its way: its generation is taken when it comes in, so a later start of the
/// same id (or a stop) wins over it however long it compiles.
struct Start {
    rid: Option<u64>,
    id: String,
    program: String,
    input: String,
    options: LiveOptions,
    generation: u64,
}

/// The newest `views.start` by id that hasn't started yet; `views.stop` takes it out.
static STARTING: Mutex<Option<HashMap<String, u64>>> = Mutex::new(None);

fn with_starting<R>(f: impl FnOnce(&mut HashMap<String, u64>) -> R) -> R {
    let mut guard = STARTING.lock().unwrap_or_else(|e| e.into_inner());
    f(guard.get_or_insert_with(HashMap::new))
}

fn forget_start(id: &str) {
    with_starting(|starting| starting.remove(id));
}

fn start_request(v: &Value) -> Result<Start, String> {
    let id = id_of(v)?;
    let program = v.get("program").and_then(|x| x.as_str()).ok_or("views.start: missing program")?.to_owned();
    let input = v.get("input").cloned().unwrap_or(Value::Null).to_string();
    let options = LiveOptions {
        slice_budget_ms: v.get("sliceMs").and_then(|x| x.as_u64()).unwrap_or(100),
        https_hosts: None,
        allow_local_network: false,
        max_heap_bytes: Some(v.get("heapBytes").and_then(|x| x.as_u64()).unwrap_or(64 * 1024 * 1024)),
        ..LiveOptions::default()
    };
    let generation = GENERATION.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    with_starting(|starting| starting.insert(id.clone(), generation));
    Ok(Start { rid: None, id, program, input, options, generation })
}

/// Hands a start to the views' compile thread, which starts runs in the order they were asked for.
fn starter(start: Start) {
    static QUEUE: Mutex<Option<mpsc::Sender<Start>>> = Mutex::new(None);
    let mut queue = QUEUE.lock().unwrap_or_else(|e| e.into_inner());
    let start = match queue.as_ref() {
        Some(tx) => match tx.send(start) {
            Ok(()) => return,
            Err(mpsc::SendError(start)) => start,
        },
        None => start,
    };
    let (tx, rx) = mpsc::channel::<Start>();
    let spawned = std::thread::Builder::new().name("views-start".into()).spawn(move || {
        for start in rx {
            finish_start(start);
        }
    });
    match spawned {
        Ok(_) => {
            let _ = tx.send(start);
            *queue = Some(tx);
        }
        // No thread to be had: start it here, as before.
        Err(_) => {
            drop(queue);
            finish_start(start);
        }
    }
}

fn finish_start(start: Start) {
    let Start { rid, id, program, input, options, generation } = start;
    let result = compiled(program).and_then(|compiled| {
        let gate: Gate = Arc::new(Mutex::new(Some(Vec::new())));
        let handler = Handler { id: id.clone(), generation, gate: gate.clone() };
        let live = compiled.start_live(input, Box::new(handler), options, None, None).map_err(|e| message(&e))?;
        // Still the newest start of this id, and not stopped while it compiled: it runs. Checked
        // and put in under the runs' lock, so a `views.stop` comes wholly before or after.
        let live_too = live.clone();
        let (current, previous) = with_runs(|runs| {
            let current = with_starting(|starting| {
                let newest = starting.get(&id) == Some(&generation);
                if newest {
                    starting.remove(&id);
                }
                newest
            });
            (current, if current { runs.insert(id.clone(), Run { live, generation }) } else { None })
        });
        if let Some(previous) = previous {
            previous.live.stop();
        }
        if !current {
            // Replaced or stopped before it ran: it stops at once, as it would have right after starting.
            live_too.stop();
        }
        Ok((json!({ "gen": generation }), gate))
    });
    match result {
        Ok((value, gate)) => {
            reply_now(rid, Ok(value));
            open(&gate);
        }
        Err(error) => {
            with_starting(|starting| {
                if starting.get(&id) == Some(&generation) {
                    starting.remove(&id);
                }
            });
            reply_now(rid, Err(error));
        }
    }
}

/// Programs compiled lately, newest last: opening a view again starts from what its program
/// compiled to. Keyed by the program's whole text; only what compiled is kept.
static COMPILED: Mutex<Vec<(String, Arc<Program>)>> = Mutex::new(Vec::new());
const COMPILED_KEPT: usize = 4;
const COMPILED_KEPT_BYTES: usize = 6 * 1024 * 1024;

fn compiled(program: String) -> Result<Arc<Program>, String> {
    {
        let mut kept = COMPILED.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(at) = kept.iter().position(|(text, _)| *text == program) {
            let hit = kept.remove(at);
            let compiled = hit.1.clone();
            kept.push(hit);
            return Ok(compiled);
        }
    }
    let compiled = Arc::new(Program::new(program.clone(), "__input".to_owned()).map_err(|e| message(&e))?);
    let mut kept = COMPILED.lock().unwrap_or_else(|e| e.into_inner());
    if !kept.iter().any(|(text, _)| *text == program) {
        kept.push((program, compiled.clone()));
        let mut bytes: usize = kept.iter().map(|(text, _)| text.len()).sum();
        while kept.len() > COMPILED_KEPT || (bytes > COMPILED_KEPT_BYTES && kept.len() > 1) {
            bytes -= kept.remove(0).0.len();
        }
    }
    Ok(compiled)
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
    with_starting(|starting| starting.clear());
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
