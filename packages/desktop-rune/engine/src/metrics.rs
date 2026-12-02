//! Timing truth for measured runs: frame intervals, hot-swap latency, input-to-frame latency.
//! Everything is logged as JSON lines to `$STELLA_RUNE_METRICS` in epoch milliseconds, so TS-side
//! and engine-side stamps line up. Without it (an installed Stella) nothing per commit, event or
//! frame is kept or written, the GPU work counts stay off, and stderr gets only the one-off
//! health lines (first content frame, macOS runtime shader compiles).

use std::collections::HashMap;
use std::io::Write;
use std::sync::{LazyLock, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use rune::{FrameEncoded, FrameOutcome};

static BASE: LazyLock<(Instant, f64)> = LazyLock::new(|| {
    let sys = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs_f64() * 1000.0).unwrap_or(0.0);
    (Instant::now(), sys)
});

pub fn mark_process_start() {
    LazyLock::force(&BASE);
}

pub fn epoch_of(at: Instant) -> f64 {
    let (i, s) = *BASE;
    if at >= i { s + (at - i).as_secs_f64() * 1000.0 } else { s - (i - at).as_secs_f64() * 1000.0 }
}

pub fn epoch_ms() -> f64 {
    epoch_of(Instant::now())
}

pub static METRICS: LazyLock<Mutex<Metrics>> = LazyLock::new(|| Mutex::new(Metrics::new()));

/// A drawn frame: epoch ms, update ms, encode ms.
type FrameRow = (f64, f64, f64);

struct Pending {
    generation: u32,
    ack: u32,
    t0: f64,
    kind: u8,
    received: f64,
    applied: f64,
}

pub struct Metrics {
    file: Option<std::fs::File>,
    pub event_seq: u32,
    /// seq → (input time, sent time, kind)
    pub pending_events: HashMap<u32, (f64, f64, String)>,
    pending: Vec<Pending>,
    pub typing_input: Option<f64>,
    /// Frame seq → (input, frame start, submit, targeted vsync), for the frames that drew a
    /// keystroke, until they present.
    typing_frames: HashMap<u64, [f64; 4]>,
    first_content: bool,
    commits_seen: u32,
    rec: Option<(String, Vec<FrameRow>)>,
    /// The GPU work totals when the recording began (`wgpu::hal::work`), and whether it keeps
    /// the list of passes and copies.
    rec_work: Option<(wgpu::hal::work::Work, bool)>,
    /// How each frame had drawn (part of itself, or why whole) when the recording began.
    rec_drew: Vec<(&'static str, u64)>,
    /// The engine process's CPU time when the recording began (`process_cpu_ms`).
    rec_cpu: f64,
    frames_total: u64,
    unchanged: u64,
    skipped: u64,
}

impl Metrics {
    fn new() -> Self {
        let file = std::env::var("STELLA_RUNE_METRICS").ok().and_then(|p| {
            std::fs::OpenOptions::new().create(true).append(true).open(p).ok()
        });
        // A measured run counts the GPU's work from the start, so `gpuMemory` lists every texture.
        if file.is_some() {
            wgpu::hal::work::enable();
        }
        Metrics {
            file,
            event_seq: 0,
            pending_events: HashMap::new(),
            pending: Vec::new(),
            typing_input: None,
            typing_frames: HashMap::new(),
            first_content: false,
            commits_seen: 0,
            rec: None,
            rec_work: None,
            rec_drew: Vec::new(),
            rec_cpu: 0.0,
            frames_total: 0,
            unchanged: 0,
            skipped: 0,
        }
    }

    pub fn log(&self, v: serde_json::Value) {
        if let Some(mut f) = self.file.as_ref() {
            let _ = writeln!(f, "{v}");
        }
    }

    /// Reports shaders compiled at runtime because precompiled code lacked them, whenever the count
    /// grows: macOS, pipelines Metal compiled (stale `builtin_native.metallib`); Windows, shaders
    /// DX12 compiled with FXC (stale or missing DXBC, Rune's or `src/dxbc`).
    pub fn runtime_compiles(device: &wgpu::Device) {
        static SEEN: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let Some(n) = rune::render::precompiled_misses(device) else { return };
        if n > SEEN.swap(n, std::sync::atomic::Ordering::Relaxed) {
            METRICS.lock().unwrap_or_else(|e| e.into_inner()).say(serde_json::json!({ "metric": if cfg!(windows) { "dx12_runtime_compiles" } else { "metal_runtime_compiles" }, "count": n, "at": epoch_ms() }));
        }
    }

    fn say(&self, v: serde_json::Value) {
        eprintln!("stella-engine metric {v}");
        self.log(v);
    }

    /// An event the host may acknowledge; entries a commit never claimed are dropped once
    /// `PENDING_EVENTS_KEPT` newer ones arrived.
    pub fn remember_event(&mut self, seq: u32, input: f64, sent: f64, name: &str) {
        if !self.measured() {
            return;
        }
        const PENDING_EVENTS_KEPT: u32 = 1024;
        if self.pending_events.len() >= PENDING_EVENTS_KEPT as usize {
            self.pending_events.retain(|s, _| seq.wrapping_sub(*s) < PENDING_EVENTS_KEPT);
        }
        self.pending_events.insert(seq, (input, sent, name.to_owned()));
    }

    /// Whether this run keeps per-commit and per-event timings: only with `$STELLA_RUNE_METRICS`.
    fn measured(&self) -> bool {
        self.file.is_some()
    }

    pub fn on_commit(&mut self, generation: u32, ack: u32, t0: f64, kind: u8, received: f64, applied: f64) {
        self.commits_seen += 1;
        if !self.measured() {
            return;
        }
        self.pending.push(Pending { generation, ack, t0, kind, received, applied });
    }

    /// Hosts that never report frames (the phone's embedded layer has no `on_frame_encoded`):
    /// drops what waits for one, which otherwise grows with every commit and element event.
    pub fn forget_pending(&mut self) {
        self.pending.clear();
        self.pending_events.clear();
    }

    /// For a host's own frame trace (the phone's `trace`): the commits applied since the last
    /// drawn frame as `(generation, ack, t0, kind, received, applied, acked event)`, the acked
    /// event being `(kind, input time, sent time)`. Events no commit answers within `keep_ms`
    /// are dropped.
    #[allow(dead_code)]
    pub fn take_commits(&mut self, now: f64, keep_ms: f64) -> Vec<(u32, u32, f64, u8, f64, f64, Option<(String, f64, f64)>)> {
        let out = std::mem::take(&mut self.pending)
            .into_iter()
            .map(|p| {
                let ev = (p.ack != 0).then(|| self.pending_events.remove(&p.ack)).flatten().map(|(input, sent, kind)| (kind, input, sent));
                (p.generation, p.ack, p.t0, p.kind, p.received, p.applied, ev)
            })
            .collect();
        self.pending_events.retain(|_, (_, sent, _)| now - *sent < keep_ms);
        out
    }

    pub fn on_frame(&mut self, f: &FrameEncoded) {
        match f.outcome() {
            FrameOutcome::Drawn => {}
            FrameOutcome::Unchanged => { self.unchanged += 1; return; }
            _ => { self.skipped += 1; return; }
        }
        self.frames_total += 1;
        let at = epoch_of(f.at());
        let started = f.started().map(epoch_of);
        if let Some((_, frames)) = self.rec.as_mut() {
            frames.push((at, f.update_ms().unwrap_or(0.0), f.encode_ms().unwrap_or(0.0)));
        }
        if !self.first_content && self.commits_seen > 0 {
            self.first_content = true;
            crate::trim::after_startup();
            let t0 = std::env::var("STELLA_RUNE_T0").ok().and_then(|v| v.parse::<f64>().ok());
            self.say(serde_json::json!({
                "metric": "first_content_frame", "at": at,
                "process_start": BASE.1,
                "since_spawn_ms": t0.map(|t| at - t),
                "since_main_ms": at - BASE.1,
            }));
        }
        for p in std::mem::take(&mut self.pending) {
            let mut v = serde_json::json!({
                "metric": if p.kind == 1 { "hot_swap" } else { "commit" },
                "gen": p.generation, "frame_at": at,
                "t0_to_frame_ms": at - p.t0,
                "bridge_ms": p.received - p.t0,
                "apply_wait_ms": p.applied - p.received,
                "applied_to_frame_ms": at - p.applied,
                "frame_started": started,
            });
            if p.ack != 0
                && let Some((input, sent, kind)) = self.pending_events.remove(&p.ack)
            {
                v["event"] = serde_json::json!(kind);
                v["input_to_frame_ms"] = serde_json::json!(at - input);
                v["ts_roundtrip_ms"] = serde_json::json!(p.received - sent);
            }
            self.log(v);
        }
        if let Some(input) = self.typing_input.take()
            && self.measured()
        {
            self.log(serde_json::json!({ "metric": "typing", "input_at": input, "input_to_frame_ms": at - input, "input_to_start_ms": started.map(|s| s - input) }));
            if self.typing_frames.len() >= 256 {
                self.typing_frames.clear();
            }
            let target = f.presents_at().map_or(f64::NAN, epoch_of);
            self.typing_frames.insert(f.seq(), [input, started.unwrap_or(f64::NAN), at, target]);
        }
    }

    /// A keystroke's frame on screen: from the same input time as `typing` to the moment the
    /// display showed it (macOS Metal's presented time), as Chromium's EventLatency ends.
    pub fn on_presented(&mut self, p: &rune::FramePresented) {
        let Some([input, started, submitted, target]) = self.typing_frames.remove(&p.seq()) else { return };
        let v = match p.presented_at() {
            Some(at) => serde_json::json!({
                "metric": "typing_presented", "input_to_present_ms": epoch_of(at) - input,
                "input_to_start_ms": started - input, "input_to_submit_ms": submitted - input,
                "input_to_target_ms": target - input,
            }),
            None => serde_json::json!({ "metric": "typing_presented", "skipped": true }),
        };
        self.log(v);
    }

    /// `gpu_log` also keeps one line per pass, copy and submission for `rec_stop` to return.
    pub fn rec_start(&mut self, label: &str, gpu_log: bool) {
        self.rec = Some((label.to_owned(), Vec::with_capacity(4096)));
        wgpu::hal::work::enable();
        if gpu_log { wgpu::hal::work::log(true); }
        self.rec_work = Some((wgpu::hal::work::totals(), gpu_log));
        self.rec_drew = wgpu::hal::work::tallies();
        self.rec_cpu = process_cpu_ms();
        self.unchanged = 0;
        self.skipped = 0;
    }

    /// The recording's summary; `with_frames` adds each drawn frame as `[at, update_ms, encode_ms]`.
    pub fn rec_stop(&mut self, with_frames: bool) -> serde_json::Value {
        let Some((label, frames)) = self.rec.take() else { return serde_json::Value::Null };
        let listed = with_frames.then(|| serde_json::json!(frames.iter().map(|f| [f.0, f.1, f.2]).collect::<Vec<_>>()));
        let mut gaps: Vec<f64> = frames.windows(2).map(|w| w[1].0 - w[0].0).collect();
        let mut cpu: Vec<f64> = frames.iter().map(|f| f.1 + f.2).collect();
        let dur = match (frames.first(), frames.last()) {
            (Some(a), Some(b)) => b.0 - a.0,
            _ => 0.0,
        };
        let mut update: Vec<f64> = frames.iter().map(|f| f.1).collect();
        let mut encode: Vec<f64> = frames.iter().map(|f| f.2).collect();
        update.sort_by(|a, b| a.total_cmp(b));
        encode.sort_by(|a, b| a.total_cmp(b));
        gaps.sort_by(|a, b| a.total_cmp(b));
        cpu.sort_by(|a, b| a.total_cmp(b));
        let q = |v: &Vec<f64>, p: f64| if v.is_empty() { 0.0 } else { v[((v.len() - 1) as f64 * p).round() as usize] };
        let v = serde_json::json!({
            "metric": "frames", "label": label, "frames": frames.len(), "duration_ms": dur,
            "fps": if dur > 0.0 { (frames.len().saturating_sub(1)) as f64 / dur * 1000.0 } else { 0.0 },
            "interval_p50_ms": q(&gaps, 0.5), "interval_p95_ms": q(&gaps, 0.95), "interval_p99_ms": q(&gaps, 0.99),
            "interval_max_ms": gaps.last().copied().unwrap_or(0.0),
            "over_8_3ms": gaps.iter().filter(|g| **g > 8.34 * 1.5).count(),
            "unchanged": self.unchanged, "skipped": self.skipped,
            "update_p50_ms": q(&update, 0.5), "encode_p50_ms": q(&encode, 0.5),
            "frame_cpu_sum_ms": cpu.iter().sum::<f64>(),
            "frame_cpu_p50_ms": q(&cpu, 0.5), "frame_cpu_p95_ms": q(&cpu, 0.95), "frame_cpu_max_ms": cpu.last().copied().unwrap_or(0.0),
        });
        self.say(v.clone());
        let mut v = v;
        // The CPU time this process spent over the recording, on every thread: the same reading
        // on every system, with no sampler beside it.
        v["process_cpu_ms"] = (process_cpu_ms() - self.rec_cpu).into();
        // What the GPU was asked to do over the recording, in all and per drawn frame: work that
        // reads the same whatever clock the GPU ran at.
        if let Some((before, logged)) = self.rec_work.take() {
            let now = wgpu::hal::work::totals();
            let n = frames.len().max(1) as f64;
            let mpx = |a: u64, b: u64| (a - b) as f64 / 1e6;
            v["gpu"] = serde_json::json!({
                "submits": now.submits - before.submits,
                "command_buffers": now.command_buffers - before.command_buffers,
                "presents": now.presents - before.presents,
                "passes": now.passes - before.passes,
                "compute_passes": now.compute_passes - before.compute_passes,
                "draws": now.draws - before.draws,
                "instances": now.instances - before.instances,
                "pipelines": now.pipelines - before.pipelines,
                "dispatches": now.dispatches - before.dispatches,
                "load_mpx": mpx(now.load_px, before.load_px),
                "clear_mpx": mpx(now.clear_px, before.clear_px),
                "store_mpx": mpx(now.store_px, before.store_px),
                "copy_mpx": mpx(now.copy_px, before.copy_px),
                "upload_mpx": mpx(now.upload_px, before.upload_px),
                "textures_made": now.textures_made - before.textures_made,
                "textures_gone": now.textures_gone - before.textures_gone,
                "buffers_made": now.buffers_made - before.buffers_made,
                "per_frame": {
                    "submits": (now.submits - before.submits) as f64 / n,
                    "command_buffers": (now.command_buffers - before.command_buffers) as f64 / n,
                    "passes": (now.passes - before.passes) as f64 / n,
                    "draws": (now.draws - before.draws) as f64 / n,
                    "instances": (now.instances - before.instances) as f64 / n,
                    "load_mpx": mpx(now.load_px, before.load_px) / n,
                    "clear_mpx": mpx(now.clear_px, before.clear_px) / n,
                    "store_mpx": mpx(now.store_px, before.store_px) / n,
                    "copy_mpx": mpx(now.copy_px, before.copy_px) / n,
                    "upload_mpx": mpx(now.upload_px, before.upload_px) / n,
                },
                "texture_mb": wgpu::hal::work::texture_bytes() as f64 / 1048576.0,
                "buffer_mb": wgpu::hal::work::buffer_bytes() as f64 / 1048576.0,
            });
            // How the frames drew: "partial" redrew only what changed, any other name is why a
            // frame drew whole.
            let before = std::mem::take(&mut self.rec_drew);
            let drew: serde_json::Map<String, serde_json::Value> = wgpu::hal::work::tallies()
                .into_iter()
                .map(|(what, n)| (what, n - before.iter().find(|b| b.0 == what).map_or(0, |b| b.1)))
                .filter(|(_, n)| *n > 0)
                .map(|(what, n)| (what.to_string(), n.into()))
                .collect();
            v["gpu"]["drew"] = drew.into();
            if logged {
                v["gpu_log"] = serde_json::json!(wgpu::hal::work::take_log());
                wgpu::hal::work::log(false);
            }
        }
        if let Some(list) = listed {
            v["frame_list"] = list;
        }
        v
    }
}

/// The CPU time this process has used so far, user and system, over all its threads.
#[cfg(unix)]
fn process_cpu_ms() -> f64 {
    let mut usage = std::mem::MaybeUninit::<libc::rusage>::zeroed();
    // SAFETY: `getrusage` fills the struct it is given.
    let usage = unsafe {
        if libc::getrusage(libc::RUSAGE_SELF, usage.as_mut_ptr()) != 0 {
            return 0.0;
        }
        usage.assume_init()
    };
    let ms = |t: libc::timeval| t.tv_sec as f64 * 1000.0 + t.tv_usec as f64 / 1000.0;
    ms(usage.ru_utime) + ms(usage.ru_stime)
}

/// The CPU time this process has used so far, user and kernel, over all its threads.
#[cfg(windows)]
fn process_cpu_ms() -> f64 {
    use windows::Win32::Foundation::FILETIME;
    use windows::Win32::System::Threading::{GetCurrentProcess, GetProcessTimes};
    let (mut made, mut ended, mut kernel, mut user) = (FILETIME::default(), FILETIME::default(), FILETIME::default(), FILETIME::default());
    // SAFETY: the pseudo handle of this process, and four structs to fill.
    if unsafe { GetProcessTimes(GetCurrentProcess(), &mut made, &mut ended, &mut kernel, &mut user) }.is_err() {
        return 0.0;
    }
    // 100 ns units.
    let ms = |t: FILETIME| (((t.dwHighDateTime as u64) << 32) | t.dwLowDateTime as u64) as f64 / 10_000.0;
    ms(kernel) + ms(user)
}

#[cfg(not(any(unix, windows)))]
fn process_cpu_ms() -> f64 {
    0.0
}
