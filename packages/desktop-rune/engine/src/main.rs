//! stella-engine: a compiled Rune engine whose whole app is TypeScript in one Bun process.
//!
//! The binary knows nothing about Stella's screens. It spawns the Bun host (`host/main.tsx`),
//! reads length-prefixed binary frames of tree mutations and commands from it, keeps a retained
//! mirror tree, and turns that tree into Rune `El`s per window on each commit. Layout, text,
//! scrolling, hover, springs and painting stay native; only state changes cross the bridge.
//! Events go back to the host as JSON lines. The protocol is in `host/ELEMENTS.md`.

#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod analyze;
mod audio;
mod backdrop;
mod capture;
mod inputhook;
mod commands;
mod control;
#[cfg(target_os = "linux")]
mod desktop_fonts;
mod dictation;
mod display_watch;
mod engine;
mod fx;
mod input;
mod keys;
mod last_frame;
#[cfg(target_os = "macos")]
mod keychain;
mod location;
mod p2p;
mod look_up;
mod markdown;
mod media;
mod metrics;
mod mic;
mod motion;
mod props;
mod protocol;
mod pump;
mod scroll_indicator;
mod services;
mod sleep_block;
mod style;
mod surface;
mod swap_view;
mod swapfx;
mod text;
mod text_services;
mod to_host;
mod trim;
mod tree;
mod view;
mod views;
mod wake;
#[cfg(feature = "webview")]
mod webview;
#[cfg(feature = "webview")]
mod webview_look;
#[cfg(all(target_os = "linux", feature = "webview"))]
mod webview_input;
#[cfg(all(target_os = "linux", feature = "webview"))]
mod webview_popups;
#[cfg(all(target_os = "linux", feature = "webview"))]
mod nest;
#[cfg(all(target_os = "linux", feature = "webview"))]
mod webhost;
mod windows;

use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, mpsc};

use rune::{App, Waker};

use crate::metrics::METRICS;
use crate::windows::Win;

struct Boot {
    rx: mpsc::Receiver<protocol::Msg>,
    to_host: Box<dyn std::io::Write + Send>,
    child: Child,
    waker: Arc<Mutex<Option<Waker>>>,
}

/// On Unix the bridge gets its own pipes (host fd 4 → engine frames, engine → host fd 5) so
/// anything the host or its children print on stdout can't corrupt it; an inherited fd 3 (the
/// launcher's socket) passes through untouched. Windows uses the host's stdio for now.
#[cfg(unix)]
fn spawn_host(cmd: &mut Command) -> std::io::Result<(Child, Box<dyn std::io::Read + Send>, Box<dyn std::io::Write + Send>)> {
    use std::os::fd::{AsFd, AsRawFd};
    use std::os::unix::process::CommandExt;
    let (from_host, host_out) = std::io::pipe().expect("bridge pipe");
    let (host_in, to_host) = std::io::pipe().expect("bridge pipe");
    let (out_fd, in_fd) = (host_out.as_raw_fd(), host_in.as_raw_fd());
    let stderr = std::io::stderr().as_fd().try_clone_to_owned().expect("dup stderr");
    cmd.env("STELLA_RUNE_BRIDGE_OUT_FD", "4").env("STELLA_RUNE_BRIDGE_IN_FD", "5").stdin(Stdio::null()).stdout(Stdio::from(stderr));
    // SAFETY: only async-signal-safe fcntl/dup2 calls between fork and exec. Both ends move
    // above 9 first so neither is clobbered when it already sits on 4 or 5.
    unsafe {
        cmd.pre_exec(move || {
            let hi_out = libc::fcntl(out_fd, libc::F_DUPFD, 10);
            let hi_in = libc::fcntl(in_fd, libc::F_DUPFD, 10);
            if hi_out < 0 || hi_in < 0 || libc::dup2(hi_out, 4) < 0 || libc::dup2(hi_in, 5) < 0 {
                return Err(std::io::Error::last_os_error());
            }
            libc::close(hi_out);
            libc::close(hi_in);
            libc::setpgid(0, 0);
            // A forked child keeps this thread's mask: without this the host never sees the
            // SIGTERM a quit sends it (`end_host`), so main's quit never runs and it is killed.
            let mut quit: libc::sigset_t = std::mem::zeroed();
            libc::sigemptyset(&mut quit);
            for sig in QUIT_SIGNALS {
                libc::sigaddset(&mut quit, sig);
            }
            libc::sigprocmask(libc::SIG_UNBLOCK, &quit, std::ptr::null_mut());
            #[cfg(target_os = "linux")]
            libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM);
            Ok(())
        });
    }
    let child = cmd.spawn()?;
    *host_group() = child.id() as i32;
    end_host_on_signals();
    drop(host_out);
    drop(host_in);
    Ok((child, Box::new(from_host), Box::new(to_host)))
}

#[cfg(not(unix))]
fn spawn_host(cmd: &mut Command) -> std::io::Result<(Child, Box<dyn std::io::Read + Send>, Box<dyn std::io::Write + Send>)> {
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped());
    let mut child = cmd.spawn()?;
    let out = child.stdout.take().expect("piped stdout");
    let inp = child.stdin.take().expect("piped stdin");
    Ok((child, Box::new(out), Box::new(inp)))
}

/// The host's process group (the host and everything it starts: Bun workers, build children), while its leader is
/// this process's unreaped child. Only then is the id surely the host's: a reaped leader frees it for reuse. Signals to
/// the group and the reaping of its leader take this lock in turn, and the reaping clears it.
#[cfg(unix)]
static HOST_GROUP: std::sync::Mutex<i32> = std::sync::Mutex::new(0);

#[cfg(unix)]
fn host_group() -> std::sync::MutexGuard<'static, i32> {
    HOST_GROUP.lock().unwrap_or_else(|e| e.into_inner())
}

/// Signals the host's group while its leader is still this process's child, never after it was reaped.
#[cfg(unix)]
fn signal_host_group(sig: libc::c_int) {
    let g = host_group();
    if *g > 0 {
        // SAFETY: the group's leader is this process's unreaped child (the lock is held), so the id is the host's.
        unsafe { libc::killpg(*g, sig) };
    }
}

#[cfg(unix)]
pub fn end_host_group() {
    signal_host_group(libc::SIGTERM);
}

/// Whether the host's leader has ended, without reaping it (a reaped one counts as ended).
#[cfg(unix)]
fn host_ended(g: i32) -> bool {
    // SAFETY: a non-blocking, non-reaping wait on this process's own child, into a zeroed siginfo.
    let (r, pid) = unsafe {
        let mut info: libc::siginfo_t = std::mem::zeroed();
        let r = libc::waitid(libc::P_PID, g as libc::id_t, &mut info, libc::WEXITED | libc::WNOHANG | libc::WNOWAIT);
        #[cfg(target_os = "linux")]
        let pid = info.si_pid();
        #[cfg(not(target_os = "linux"))]
        let pid = info.si_pid;
        (r, pid)
    };
    r != 0 || pid != 0
}

/// Reaps the host if it has ended. What it left in its group is sent SIGTERM first, while the unreaped leader still
/// holds the group's id; from the reaping on, the group is no longer signalled.
pub fn reap_host(c: &mut std::process::Child) -> std::io::Result<Option<std::process::ExitStatus>> {
    #[cfg(unix)]
    {
        let mut g = host_group();
        if *g > 0 && *g == c.id() as i32 {
            if !host_ended(*g) {
                return Ok(None);
            }
            // SAFETY: as in signal_host_group; the leader has ended but isn't reaped yet.
            unsafe { libc::killpg(*g, libc::SIGTERM) };
            // Cleared before the reaping below: from here on nothing signals the group.
            *g = 0;
        }
    }
    c.try_wait()
}

/// Kills and reaps the host; its group is no longer signalled after.
pub fn kill_host(c: &mut std::process::Child) {
    #[cfg(unix)]
    let mut g = host_group();
    let _ = c.kill();
    let _ = c.wait();
    #[cfg(unix)]
    if *g == c.id() as i32 {
        *g = 0;
    }
}

/// The host's own deadline for main's quit on a signal (`SIGNAL_QUIT_DEADLINE_MS`).
#[cfg(unix)]
const HOST_QUIT_GRACE: std::time::Duration = std::time::Duration::from_secs(HOST_QUIT_GRACE_S);

/// The host runs main's own quit on SIGTERM (before-quit cleanups, the runtime told to quit);
/// it is killed only if that outlasts `HOST_QUIT_GRACE`.
pub fn end_host(mut c: std::process::Child) {
    #[cfg(unix)]
    {
        end_host_group();
        let until = std::time::Instant::now() + HOST_QUIT_GRACE;
        while std::time::Instant::now() < until {
            if !matches!(reap_host(&mut c), Ok(None)) {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
    }
    kill_host(&mut c);
}

#[cfg(unix)]
const QUIT_SIGNALS: [libc::c_int; 3] = [libc::SIGTERM, libc::SIGINT, libc::SIGHUP];

/// How long an exit that has begun may take before it is cut short (`exit_deadline`): the host's grace, then
/// a little for the GPU drain and the exit itself.
pub const EXIT_DEADLINE: std::time::Duration = std::time::Duration::from_secs(HOST_QUIT_GRACE_S + 4);
const HOST_QUIT_GRACE_S: u64 = 8;

/// Ends the process `after` from now, whatever the exit under way waits on: a GPU drain, a lock a stuck thread
/// holds, exit handlers run from a side thread while AppKit owns the main one. A terminated Stella (a test copy
/// whose task was stopped above all) must not stay on screen because its cleanup hung. The host's group goes too.
pub fn exit_deadline(after: std::time::Duration, code: i32) {
    let armed = std::thread::Builder::new().name("stella-exit-deadline".into()).spawn(move || {
        std::thread::sleep(after);
        eprintln!("stella-engine: exiting took longer than {}s; ending now", after.as_secs());
        exit_now(code);
    });
    if armed.is_err() {
        exit_now(code);
    }
}

/// Ends this process at once, without exit handlers, and nothing else: no group is signalled here (this runs in the
/// person's own Stella too, where a group id taken earlier may be anyone's by now). The host ends on its own when the
/// bridge closes (and on Linux by its parent-death signal).
fn exit_now(code: i32) -> ! {
    #[cfg(unix)]
    {
        // SAFETY: leaves without running exit handlers.
        unsafe { libc::_exit(code) }
    }
    #[cfg(windows)]
    {
        use ::windows::Win32::System::Threading::{GetCurrentProcess, TerminateProcess};
        // SAFETY: terminates this process; the pseudo-handle needs no closing.
        let _ = unsafe { TerminateProcess(GetCurrentProcess(), code as u32) };
        std::process::abort()
    }
}

/// Leaves the quit signals to `end_host_on_signals`' thread: called first in `main`, so every
/// thread the process starts blocks them too (the host unblocks them in `spawn_host`).
#[cfg(unix)]
fn block_quit_signals() {
    // SAFETY: plain sigset calls on a local set, then the calling thread's mask.
    unsafe {
        let mut set: libc::sigset_t = std::mem::zeroed();
        libc::sigemptyset(&mut set);
        for sig in QUIT_SIGNALS {
            libc::sigaddset(&mut set, sig);
        }
        libc::pthread_sigmask(libc::SIG_BLOCK, &set, std::ptr::null_mut());
    }
}

/// A launcher's terminate (SIGTERM), Ctrl+C or a closed terminal gives the host's whole group
/// the same grace as a quit (`HOST_QUIT_GRACE`), then kills what is left and exits. The wait runs
/// on its own thread, so the windows keep answering the compositor (no "not responding" prompt)
/// and close as soon as the host has quit. A second signal ends it at once, and nothing it waits
/// on keeps it past `EXIT_DEADLINE`.
#[cfg(unix)]
fn end_host_on_signals() {
    let spawned = std::thread::Builder::new().name("stella-quit-signals".into()).spawn(|| {
        let sig = wait_quit_signal();
        exit_deadline(EXIT_DEADLINE, 128 + sig);
        let _ = std::thread::Builder::new().name("stella-second-signal".into()).spawn(|| {
            let again = wait_quit_signal();
            eprintln!("stella-engine: a second quit signal ({again}); ending now");
            // Supervised: the group only while its leader is still ours (a held lock would mean it's being reaped).
            if let Ok(g) = HOST_GROUP.try_lock()
                && *g > 0
            {
                // SAFETY: the leader is this process's unreaped child while the lock is held.
                unsafe { libc::killpg(*g, libc::SIGKILL) };
            }
            exit_now(128 + again);
        });
        p2p::close();
        let g = *host_group();
        if g > 0 {
            signal_host_group(libc::SIGTERM);
            let until = std::time::Instant::now() + HOST_QUIT_GRACE;
            // The host leads its group (pid = group id). It is never reaped here, so the group id stays the host's
            // while what it left behind is killed below.
            while std::time::Instant::now() < until && !host_ended(g) {
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            signal_host_group(libc::SIGKILL);
        }
        std::process::exit(128 + sig);
    });
    if let Err(e) = spawned {
        eprintln!("stella-engine: no quit-signal thread: {e}");
    }
}

/// The next of `QUIT_SIGNALS` sent to the process (every thread blocks them: `block_quit_signals`).
#[cfg(unix)]
fn wait_quit_signal() -> libc::c_int {
    // SAFETY: sigwait on a local set of the signals every thread blocks.
    unsafe {
        let mut set: libc::sigset_t = std::mem::zeroed();
        libc::sigemptyset(&mut set);
        for sig in QUIT_SIGNALS {
            libc::sigaddset(&mut set, sig);
        }
        let mut sig: libc::c_int = 0;
        libc::sigwait(&set, &mut sig);
        sig
    }
}

/// Stella's pinned Bun version (`bun.version` in packages/desktop/launcher.json).
fn pinned_bun_version(root: &str) -> Option<String> {
    let pins = std::fs::read_to_string(std::path::Path::new(root).join("../desktop/launcher.json")).ok()?;
    let pins: serde_json::Value = serde_json::from_str(&pins).ok()?;
    Some(pins.get("bun")?.get("version")?.as_str()?.to_owned())
}

/// The launchers' folder: `STELLA_LAUNCHER_ROOT`, else where they install Stella.
fn launcher_root() -> Option<std::path::PathBuf> {
    let home = || std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(std::path::PathBuf::from);
    Some(match std::env::var_os("STELLA_LAUNCHER_ROOT").filter(|r| !r.is_empty()) {
        Some(r) => std::path::PathBuf::from(r),
        None if cfg!(windows) => std::env::var_os("LOCALAPPDATA").map(std::path::PathBuf::from).or_else(|| home().map(|h| h.join("AppData/Local")))?.join("Stella"),
        None if cfg!(target_os = "macos") => home()?.join("Library/Application Support/Stella"),
        None => match std::env::var_os("XDG_DATA_HOME").filter(|x| !x.is_empty()) {
            Some(x) => std::path::PathBuf::from(x).join("stella"),
            None => home()?.join(".local/share/stella"),
        },
    })
}

/// Stella's pinned Bun, where the launchers install it: `<launcher root>/runtimes/bun-<version>/bun[.exe]`.
/// Only used when STELLA_RUNE_BUN is unset; the host itself refuses any other version
/// (host/services/stella-bun.ts).
fn pinned_bun(root: &str) -> Option<String> {
    let version = pinned_bun_version(root)?;
    let bin = launcher_root()?.join("runtimes").join(format!("bun-{version}")).join(if cfg!(windows) { "bun.exe" } else { "bun" });
    bin.is_file().then(|| bin.to_string_lossy().into_owned())
}

/// Stella's one executable (packages/runtime/kernel/shared/runtime-aot.ts): the runtime worker and
/// the host as two processes of the same AOT-compiled file, so they share its pages. The host runs
/// from it when `packages/desktop/dist/runtime-aot/current.json` names a build of this checkout, for
/// this OS and CPU, that holds a host (`host.bun`) made by the pinned Bun. `STELLA_RUNE_HOST_EXE=0`
/// keeps the host on Bun, as does `.host-stale-<file>` (the last host to quit found the tree changed
/// since that build). Each start from a build leaves `.host-try-<file>` until the host has rendered
/// its UI (host/services/shared-exe.ts); one still there at the next start means that one never got
/// there, so the build is marked `failed-host-<file>` and the host runs on Bun again.
fn shared_exe(root: &str) -> Option<std::path::PathBuf> {
    if std::env::var_os("STELLA_RUNE_HOST_EXE").is_some_and(|v| v == "0") {
        return None;
    }
    // STELLA_AOT_HOST=0 (build-worker-aot.mjs builds the worker alone) keeps the host on Bun even
    // when the current build still holds a host part from before the opt-out, and only while it is set.
    if std::env::var_os("STELLA_AOT_HOST").is_some_and(|v| v == "0") {
        return None;
    }
    let dir = std::path::Path::new(root).join("../desktop/dist/runtime-aot");
    let record: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(dir.join("current.json")).ok()?).ok()?;
    let file = record.get("file")?.as_str()?;
    let plain = file.strip_suffix(".exe").unwrap_or(file);
    let valid = plain.strip_prefix("worker-").is_some_and(|id| id.len() == 16 && id.bytes().all(|b| b.is_ascii_hexdigit()));
    let platform = if cfg!(windows) { "win32" } else if cfg!(target_os = "macos") { "darwin" } else { "linux" };
    let arch = if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" };
    if !valid
        || record.get("platform")?.as_str()? != platform
        || record.get("arch")?.as_str()? != arch
        || record.get("host")?.get("bun")?.as_str()? != pinned_bun_version(root)?
    {
        return None;
    }
    let same_root = |a: &std::path::Path, b: &std::path::Path| match (a.canonicalize(), b.canonicalize()) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    };
    if !same_root(std::path::Path::new(record.get("appRoot")?.as_str()?), &std::path::Path::new(root).join("../..")) {
        return None;
    }
    let exe = dir.join(file);
    let failed = dir.join(format!("failed-host-{plain}"));
    let tried = dir.join(format!(".host-try-{plain}"));
    // The last host to quit found the tree changed since this build (host/services/shared-exe.ts).
    if !exe.is_file() || failed.exists() || dir.join(format!(".host-stale-{plain}")).exists() {
        return None;
    }
    if let Ok(owner) = std::fs::read_to_string(&tried) {
        // Another engine is starting its host from this file right now (a second launch): that
        // start isn't over, so it is no failure. Its host forwards and quits, or renders.
        if owner.trim().parse::<u32>().is_ok_and(|pid| pid != std::process::id() && process_alive(pid)) {
            return Some(exe);
        }
        let _ = std::fs::rename(&tried, &failed);
        eprintln!("[engine] the host did not start from {file} last time: it runs on Bun");
        return None;
    }
    // Publish the marker with its pid already in it, and never over another engine's: a second
    // launch reading a half-written marker would take a healthy start for a failed one.
    let staged = dir.join(format!(".host-tmp-{plain}-{}", std::process::id()));
    std::fs::write(&staged, std::process::id().to_string()).ok()?;
    let published = std::fs::hard_link(&staged, &tried);
    let _ = std::fs::remove_file(&staged);
    match published {
        Ok(()) => Some(exe),
        // Another engine published first: its start is under way.
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Some(exe),
        // No hard links on this volume: a plain write.
        Err(_) => {
            std::fs::write(&tried, std::process::id().to_string()).ok()?;
            Some(exe)
        }
    }
}

/// Whether process `pid` still runs (the engine that wrote a `.host-try-` marker).
#[cfg(unix)]
fn process_alive(pid: u32) -> bool {
    // SAFETY: signal 0 only checks that the process exists.
    let r = unsafe { libc::kill(pid as libc::pid_t, 0) };
    r == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}
#[cfg(windows)]
fn process_alive(pid: u32) -> bool {
    use ::windows::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
    use ::windows::Win32::System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    // SAFETY: a handle opened here, queried and closed.
    unsafe {
        let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return false };
        let mut code = 0u32;
        let alive = GetExitCodeProcess(handle, &mut code).is_ok() && code == STILL_ACTIVE.0 as u32;
        let _ = CloseHandle(handle);
        alive
    }
}
/// `layer-pages`: a webview in a raised layer (a dialog) shows, over what that layer and the ones
/// below it draw.
/// `mic-prepare`: `mic.prepare` opens the dictation microphone ahead of its `mic.start`, and the
/// capture reports `signal` (mic.rs).
/// `audio-stream`: `audio.play {stream: true}` plays bytes as `audio.feed` hands them over (audio.rs).
/// `local-dictation`: `dictation.*` local Phonon-2.5 speech-to-text engine on Windows and Linux (dictation.rs).
/// `local-dictation-v2`: supports `.sphn` v2 streaming-layer models (<=100 MB RAM, <0.05 s cold load).
/// `wake-word`: `wake.start`/`wake.stop` listen for "Hey Stella" on the default microphone (wake.rs).
/// `open-on-content`: the main window opens hidden until the host shows it, on Linux too (`hidden_until_content`).
/// `warm-gpu-cache`: `stella-engine --warm-gpu-cache` warms the GPU driver's per-executable cache headless on
/// Windows and Linux (the update preparer runs it on a staged engine). Space-separated.
#[cfg(not(target_os = "macos"))]
const ENGINE_FEATURES: &str = "layer-pages mic-prepare webview-sync-safe audio-stream local-dictation local-dictation-v2 wake-word fx-prewarm open-on-content warm-gpu-cache";
#[cfg(target_os = "macos")]
const ENGINE_FEATURES: &str = "layer-pages mic-prepare webview-sync-safe audio-stream wake-word fx-prewarm open-on-content";

/// The Rune app folder (packages/desktop-rune) the host runs from.
pub fn rune_root() -> String {
    std::env::var("STELLA_RUNE_ROOT").unwrap_or_else(|_| {
        let exe = std::env::current_exe().ok();
        exe.and_then(|p| p.ancestors().nth(4).map(|p| p.to_string_lossy().into_owned())).unwrap_or_else(|| ".".into())
    })
}

fn spawn_ts() -> Boot {
    let root = rune_root();
    let bun = std::env::var("STELLA_RUNE_BUN").ok().filter(|b| !b.is_empty()).or_else(|| pinned_bun(&root)).unwrap_or_else(|| "bun".into());
    let host = format!("{root}/host/main.tsx");
    let exe = shared_exe(&root);
    let (child, from_host, to_host) = match exe.as_deref().map(|exe| spawn_host(&mut host_command(&root, &bun, &host, Some(exe)))) {
        Some(Ok(spawned)) => {
            if let Some(exe) = exe.clone() {
                let _ = HOST_EXE.set(exe);
            }
            spawned
        }
        // The file went (a build replaced it between the choice and the start) or won't run:
        // this start runs on Bun, and the marker says so to the next.
        Some(Err(e)) => {
            eprintln!("[engine] could not start the host from {}: {e}; it runs on Bun", exe.as_deref().map(|p| p.display().to_string()).unwrap_or_default());
            if let Some(exe) = exe.as_deref() {
                let plain = exe.file_name().map(|n| n.to_string_lossy().trim_end_matches(".exe").to_owned()).unwrap_or_default();
                if let Some(dir) = exe.parent() {
                    let _ = std::fs::rename(dir.join(format!(".host-try-{plain}")), dir.join(format!("failed-host-{plain}")));
                }
            }
            spawn_host(&mut host_command(&root, &bun, &host, None)).unwrap_or_else(|e| panic!("could not start the TS host: {e}"))
        }
        None => spawn_host(&mut host_command(&root, &bun, &host, None)).unwrap_or_else(|e| panic!("could not start the TS host: {e}")),
    };
    let (tx, rx) = mpsc::channel();
    let waker: Arc<Mutex<Option<Waker>>> = Arc::new(Mutex::new(None));
    let w2 = waker.clone();
    std::thread::Builder::new().name("ts-bridge".into()).spawn(move || protocol::read_loop_with(from_host, tx, w2, |ops: &mut Vec<protocol::Op>| {
        windows::HOST_SPOKE.store(true, std::sync::atomic::Ordering::Release);
        views::take_fast(ops)
    })).expect("bridge thread");
    Boot { rx, to_host, child, waker }
}

/// Stella's one executable when the host runs from it (`spawn_ts`).
static HOST_EXE: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();

/// After the engine ended the host: its hold on the executable (`.held-<file>-<pid>`, which the
/// host removes itself on a clean exit; host/services/shared-exe.ts) goes too, so a kill leaves none.
pub fn release_shared_exe_hold(pid: u32) {
    if let Some(exe) = HOST_EXE.get() {
        if let (Some(dir), Some(name)) = (exe.parent(), exe.file_name()) {
            let _ = std::fs::remove_file(dir.join(format!(".held-{}-{pid}", name.to_string_lossy())));
        }
    }
}

/// A clean quit before the host rendered (a second launch that handed its request to the running
/// Stella, whose host quits at once and is ended here before its exit handler runs) is no failed
/// start: this engine's start marker (`.host-try-<file>`, holding its pid) goes, so the next start
/// doesn't take the file for one that never starts.
pub fn release_shared_exe_try() {
    if let Some(exe) = HOST_EXE.get() {
        let plain = exe.file_name().map(|n| n.to_string_lossy().trim_end_matches(".exe").to_owned()).unwrap_or_default();
        if let Some(dir) = exe.parent() {
            let marker = dir.join(format!(".host-try-{plain}"));
            if std::fs::read_to_string(&marker).is_ok_and(|pid| pid.trim() == std::process::id().to_string()) {
                let _ = std::fs::remove_file(marker);
            }
        }
    }
}

/// The host's command: on Stella's one executable (`exe`) or on Bun.
fn host_command(root: &str, bun: &str, host: &str, exe: Option<&std::path::Path>) -> Command {
    let mut cmd = match exe {
        Some(exe) => {
            let mut cmd = Command::new(exe);
            // The executable runs the host for this role; what the host starts runs on Bun.
            cmd.env("STELLA_AOT_ROLE", "host").env("STELLA_BUN_PATH", bun);
            cmd
        }
        None => Command::new(bun),
    };
    cmd.arg(host).args(std::env::args_os().skip(1)).current_dir(&root).stderr(Stdio::inherit());
    // What the UI may rely on that an older engine lacks, for source run on an older pinned engine.
    cmd.env("STELLA_RUNE_ENGINE_FEATURES", ENGINE_FEATURES);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    if let Ok(exe) = std::env::current_exe() {
        // TCC prompts name the responsible app: only a bundled engine (Stella.app) may ask.
        if cfg!(target_os = "macos") && std::env::var_os("STELLA_RUNE_MEDIA_PROMPTS").is_none() && exe.to_string_lossy().contains(".app/Contents/MacOS/") {
            cmd.env("STELLA_RUNE_MEDIA_PROMPTS", "1");
        }
        // The Keychain trusts the signed Stella.app, not /usr/bin/security: the host reads
        // safeStorage's key through this executable (`keychain.rs`) so it opens without a prompt.
        if cfg!(target_os = "macos") && exe.to_string_lossy().contains(".app/Contents/MacOS/") {
            cmd.env("STELLA_RUNE_KEYCHAIN_HELPER", &exe);
        }
    }
    cmd
}

/// The main window comes on screen with the host's first content, which shows it
/// (`apply_window_props`), not with the empty frame before it; or a second after launch when
/// the host has sent none. On Windows Rune keeps a shown window cloaked until that frame lands,
/// and a hidden Wayland window has no surface until it shows, so it appears with the host's first
/// content (the live chat on a warm launch) instead of the engine's empty frame. That first show is
/// the launch's open, so it takes the focus as a window opened visible would.
fn hidden_until_content(mut options: rune::WindowOptions, p: &props::Props) -> rune::WindowOptions {
    if p.visible.is_some() {
        return options;
    }
    options.visible = false;
    windows::OPENS_ON_CONTENT.store(true, std::sync::atomic::Ordering::Release);
    std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_secs(1));
        // A host that is up (it has spoken) is building its first content, slowly on a busy
        // machine: give it longer before opening the engine's empty frame, which its own
        // hidden-until-shown window would then hide again.
        if windows::HOST_SPOKE.load(std::sync::atomic::Ordering::Acquire) {
            let until = std::time::Instant::now() + std::time::Duration::from_secs(4);
            while std::time::Instant::now() < until && !windows::MAIN_BOUND.load(std::sync::atomic::Ordering::Acquire) {
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
        }
        if !windows::MAIN_BOUND.load(std::sync::atomic::Ordering::Acquire)
            && windows::OPENS_ON_CONTENT.swap(false, std::sync::atomic::Ordering::AcqRel)
            && let Some(app) = services::APP.get()
        {
            // An update's relaunch of a minimized or hidden Stella shows nothing until the host does.
            match windows::quiet_relaunch() {
                Some("minimized" | "hidden") => {}
                _ if windows::MAIN_OPEN_ASKED.swap(true, std::sync::atomic::Ordering::AcqRel) => {}
                _ if windows::opens_inactive() => app.show(),
                _ => app.open(),
            }
        }
    });
    options
}

fn main() {
    // Headless background pre-warm for staged updates, without a Bun host: on Windows it warms
    // Windows Defender's binary scan and the D3D12 per-exe shader cache DB (a window never shown);
    // on Linux the driver's per-executable shader cache (NVIDIA's), with no window or display.
    #[cfg(any(windows, target_os = "linux"))]
    if std::env::args().nth(1).as_deref() == Some("--warm-gpu-cache") {
        #[cfg(windows)]
        {
            mod dxbc {
                include!("dxbc/wgpu_dxbc_table.rs");
            }
            rune::render::add_precompiled_dxbc(dxbc::SPANS, include_bytes!("dxbc/wgpu_dxbc.bin"));
        }
        let ok = rune::warm_gpu_cache_with(fx::Comp::warm_cache).is_ok();
        std::process::exit(if ok { 0 } else { 1 });
    }
    // The web host: the same binary, run as a child that owns every web frame on Linux, so a page,
    // WebKit or display fault ends that process and never the app (see webhost/mod.rs).
    #[cfg(all(target_os = "linux", feature = "webview"))]
    if std::env::args().nth(1).as_deref() == Some("--web-host") {
        std::process::exit(webhost::host::run());
    }
    #[cfg(target_os = "macos")]
    if let Some(code) = keychain::run_from_args() {
        std::process::exit(code);
    }
    trim::init();
    #[cfg(unix)]
    block_quit_signals();
    // DXBC for the engine's own WGSL pipelines (light blit, swap effects), so DX12 doesn't compile
    // them with FXC on the window thread; Rune's own come with Rune.
    #[cfg(windows)]
    {
        mod dxbc {
            include!("dxbc/wgpu_dxbc_table.rs");
        }
        rune::render::add_precompiled_dxbc(dxbc::SPANS, include_bytes!("dxbc/wgpu_dxbc.bin"));
    }
    metrics::mark_process_start();
    // The main window's last frame, read while everything else starts: the window opens on it
    // (`last_frame`). Not for a launch that opens no window, or one the host sizes up itself.
    let last_frame = (cfg!(any(windows, target_os = "linux"))
        && windows::quiet_relaunch().is_none()
        && std::env::var_os("RUNE_UNSEEN").is_none()
        && std::env::var("STELLA_RUNE_WINDOW").map_or(true, |j| !j.contains("\"visible\"")))
    .then(|| std::thread::spawn(last_frame::load));
    // A measured run counts from the start, before any window's GPU device is made: the device
    // then asks for the timestamps that time each frame on the GPU.
    std::sync::LazyLock::force(&metrics::METRICS);
    #[cfg(target_os = "linux")]
    let desktop_fonts = desktop_fonts::start();
    #[cfg(target_os = "macos")]
    rune::text::set_fallback_base(Some("Lucida Grande"));
    // Electron Stella's Wayland app_id is the root package name, so window rules and docks match both.
    #[cfg(target_os = "linux")]
    {
        rune::set_app_id("stella-v2");
        // Chromium names the AT-SPI application after argv[0], and the launcher runs Electron's own binary.
        rune::set_accessibility_app_name("electron");
        let _ = rune_notify::register(&rune_notify::Identity::new("stella", "Stella"));
    }
    // Electron Stella's AppUserModelID (STELLA_WINDOWS_APP_USER_MODEL_ID), taken before any window
    // opens so the windows group under the launcher's Start-menu shortcut, which also names the toasts.
    #[cfg(windows)]
    if rune_notify::adopt(&rune_notify::Identity::new("com.stella.app", "Stella")).is_ok() {
        // Electron writes its own shortcut for the id with a toast activator class, which then
        // takes the toasts' clicks: serve that class here, as Electron does, so they reach Stella.
        std::thread::spawn(|| {
            for clsid in rune_notify::shortcut_activators() {
                let _ = rune_notify::serve_activations(&clsid);
            }
        });
    }
    // Start the TS host before the window and GPU: Bun boots while Rune prewarms the GPU.
    let boot = spawn_ts();
    // Prewarm the GPU device (DX12 on Windows, Vulkan on Linux), Rune's WarmRenderer and FxRenderer
    // (frosted glass) on a background thread during the ~300 ms idle window while Bun boots, so
    // Host::open() takes them ready instead of compiling pipelines before Frame 1. (macOS prewarms
    // its Metal device in Rune's event loop; `warm_gpu` is a no-op there.)
    {
        rune::render::warm_gpu(wgpu::Features::empty());
        let root = rune_root();
        for rel in ["ui/theme/fonts/manrope.ttf", "ui/theme/fonts/mona-sans.ttf"] {
            if let Ok(bytes) = std::fs::read(format!("{root}/{rel}")) {
                let shared: std::sync::Arc<[u8]> = bytes.into();
                let _ = rune::text::add_font(shared);
            }
        }
    }
    display_watch::start();
    engine::set_out(boot.to_host);
    engine::with(|e| {
        e.rx = Some(boot.rx);
        e.child = Some(boot.child);
        e.main_waker = boot.waker;
    });
    let env_size = |k: &str| std::env::var(k).ok().and_then(|v| v.parse::<f32>().ok());
    let (env_w, env_h) = (env_size("STELLA_RUNE_W"), env_size("STELLA_RUNE_H"));
    let main_props: props::Props = std::env::var("STELLA_RUNE_WINDOW")
        .ok()
        .and_then(|j| serde_json::from_str(&j).map_err(|e| eprintln!("stella-engine: STELLA_RUNE_WINDOW: {e}")).ok())
        .unwrap_or_default();
    let mut p = main_props.clone();
    let given = match (&p.w, &p.h) {
        (Some(props::Size::Pt(w)), Some(props::Size::Pt(h))) => Some((*w, *h)),
        _ => None,
    };
    let min = p.min_size.map_or(windows::MAIN_MIN_SIZE, |[w, h]| (w, h));
    let open = windows::MainOpen {
        size: given.unwrap_or((env_w.unwrap_or(windows::FULL_WINDOW.0), env_h.unwrap_or(windows::FULL_WINDOW.1))),
        fit: given.is_none() && env_w.is_none() && env_h.is_none(),
        min,
    };
    p.w = Some(props::Size::Pt(open.size.0));
    p.h = Some(props::Size::Pt(open.size.1));
    // Windows can say where the primary work area is before any window exists: the main window
    // is made at Electron's place and size, never moved or resized there.
    #[cfg(windows)]
    let made_at = p.position.is_none().then(windows::primary_work_area).flatten().map(|(work, k)| {
        let ([x, y], size) = open.bounds(work);
        p.w = Some(props::Size::Pt(size.0));
        p.h = Some(props::Size::Pt(size.1));
        ((x * k).round() as i32, (y * k).round() as i32)
    });
    #[cfg(not(windows))]
    let made_at: Option<(i32, i32)> = None;
    if p.title.is_none() {
        p.title = Some("Stella".into());
    }
    windows::main_opened(&p, min);
    let mut spec = windows::app_spec(&p);
    spec.min_size = Some(min);
    // Electron's globalShortcut takes a bare key (Show Stella's Escape discard).
    let app = App::new(spec).init(|| Win { node: 0, main: true, inputs: Default::default(), bg: None }).keep_running().allow_unmodified_shortcuts();
    // A window closed (hidden) this long also gives back its GPU device, renderer and surface:
    // ~80 MB of VRAM on NVIDIA, as much RAM on integrated GPUs and unified-memory Macs. Wayland's
    // hidden window has no surface already; on macOS, Windows and X11 the native window stays
    // hidden without one. The next open makes them again before the window shows.
    // `STELLA_RUNE_RELEASE_GPU_AFTER_S=0` keeps them.
    let app = match release_gpu_after() {
        Some(after) => app.release_gpu_after(after),
        None => app,
    };
    let mut options = windows::options(&p);
    if let Some(at) = made_at {
        options.position = Some(at);
        options.logical_position = None;
    }
    let options = hidden_until_content(options, &p);
    // An update's relaunch of a minimized or hidden Stella: the window maps when the host shows it.
    #[cfg(target_os = "linux")]
    let options = {
        let mut options = options;
        if matches!(windows::quiet_relaunch(), Some("minimized" | "hidden")) {
            options.visible = false;
        }
        options
    };
    let app = windows::decorate_main(app, &p).window_options(options);
    // Wayland: the main window held for its first content is made at launch anyway, unmapped, once
    // the GPU warmed above is ready, so the host's first show only draws. A quiet relaunch that
    // stays hidden waits for its show instead of holding a surface it may not need for hours.
    #[cfg(target_os = "linux")]
    let app = if windows::quiet_relaunch() == Some("hidden") { app } else { app.prepare_hidden_window() };
    #[cfg(target_os = "linux")]
    let app = {
        let desktop = desktop_fonts::wait(&desktop_fonts, std::time::Duration::from_millis(250));
        rune::text::set_fallback_base(desktop.ui_family.as_deref());
        // At scale 1 until a window knows its output's (`windows::smoothing_at_scale`).
        let (mode, why) = desktop_fonts::smoothing(&desktop, 1.0);
        eprintln!("stella-engine: text {mode:?} ({why}, system-ui {:?})", desktop.ui_family);
        app.font_smoothing(mode)
    };
    #[cfg(target_os = "macos")]
    let app = app.font_smoothing(windows::font_smoothing(None));
    let schemes = std::env::var("STELLA_RUNE_URL_SCHEMES").unwrap_or_else(|_| "stella".into());
    rune::url_schemes(schemes.split(',').map(str::trim).filter(|s| !s.is_empty()));
    let app = app.on_open_url(|_s: &mut Win, url: &str, _tx| engine::send(serde_json::json!({ "t": "open-url", "url": url })));
    // A reopen (macOS: the Dock icon, or opening Stella again while it runs) goes to the host,
    // which owns the primary window: after ⌘W main destroyed its window object, so Rune's default
    // (unhide the native window hidden last) would bring back a window with nothing bound to it,
    // and a visible viewer would stop it from bringing back anything. Without a host, the default.
    let app = app.on_reopen(|s: &mut Win, visible, _tx| {
        if !s.main || engine::read(|e| e.child.is_none()) {
            return false;
        }
        engine::send(serde_json::json!({ "t": "reopen", "visible": visible }));
        true
    });
    #[cfg(not(windows))]
    let app = app.on_displays(display_watch::changed);
    let _ = services::APP.set(app.handle());
    if let Some(kept) = last_frame.and_then(|t| t.join().ok()).flatten() {
        if let Some(fonts) = kept.fonts {
            // Loaded as the host's own fonts command loads them, and kept for the next frame.
            last_frame::note_fonts(&fonts);
            let _ = commands::fonts(&fonts);
        }
        windows::preload(kept.ops);
        if let Some(app) = services::APP.get() {
            app.update_if(|_, _| {
                windows::drain_now();
                false
            });
        }
    }
    // Electron opens the full window centred in the primary work area (full-window.js) when no
    // place is given; the system's default would cascade it. Windows made it there already.
    let place = std::cell::Cell::new((p.position.is_none() && made_at.is_none()).then_some(open));
    app.on_window(move |h| {
        if let Some(open) = place.take() {
            windows::place_main(h, open);
        }
        let h = h.clone();
        engine::with(|e| {
            e.main_handle = Some(h.clone());
            if let Some(n) = e.main_node
                && let Some(slot) = e.windows.get_mut(&n)
            {
                // A main window whose native window came after its props (a Wayland window held for
                // its first content) applies them now: visibility, a parked minimize, size limits.
                if slot.handle.is_none() {
                    slot.dirty = true;
                }
                slot.handle = Some(h);
            }
        });
        if let Some(n) = engine::read(|e| e.main_node) {
            engine::wake(n);
        }
        services::apply_pending_badge();
    })
    .on_frame_encoded(|f| {
        METRICS.lock().unwrap_or_else(|e| e.into_inner()).on_frame(f);
        crate::views::on_frame(f);
    })
    .on_frame_presented(|p| METRICS.lock().unwrap_or_else(|e| e.into_inner()).on_presented(p))
    .on_power(|_s: &mut Win, event, _| {
        // As Electron's powerMonitor names them; `user` is false for a dark wake.
        let (kind, user) = match event {
            rune::PowerEvent::WillSleep => ("suspend", None),
            rune::PowerEvent::DidWake { user } => ("resume", Some(user)),
            rune::PowerEvent::ScreenLocked => ("lock-screen", None),
            rune::PowerEvent::ScreenUnlocked => ("unlock-screen", None),
            _ => return,
        };
        let mut msg = serde_json::json!({ "t": "power", "kind": kind });
        if let Some(user) = user {
            msg["user"] = user.into();
        }
        engine::send(msg);
    })
    .on_quit(|_s: &mut Win, _| {
        last_frame::write_now(true);
        p2p::close();
        to_host::flush(std::time::Duration::from_millis(200));
        if let Some(c) = engine::with(|e| e.child.take()) {
            end_host(c);
        }
    })
    .run();
}

/// How long the main window stays closed before its GPU device goes (`App::release_gpu_after`):
/// five minutes, or `STELLA_RUNE_RELEASE_GPU_AFTER_S` seconds (0: never; an invalid value: the default).
fn release_gpu_after() -> Option<std::time::Duration> {
    const DEFAULT: std::time::Duration = std::time::Duration::from_secs(5 * 60);
    match std::env::var("STELLA_RUNE_RELEASE_GPU_AFTER_S").ok().and_then(|s| s.trim().parse::<f64>().ok()) {
        Some(secs) if secs == 0.0 => None,
        // Negative, NaN or too long to represent: the default.
        Some(secs) => Some(std::time::Duration::try_from_secs_f64(secs).unwrap_or(DEFAULT)),
        None => Some(DEFAULT),
    }
}
