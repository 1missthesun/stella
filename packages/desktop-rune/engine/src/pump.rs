//! Keeps the bridge moving when no window polls.
//!
//! The host's messages (commits, commands, requests such as `views.start`) and events made off
//! the UI thread (a view's posts, replies) wait for a window's `poll`, which Rune runs when that
//! window draws, or when it knows the window is hidden or covered. A shown window the compositor
//! never gives a frame (Hyprland's hidden special workspaces send no frame callbacks and no
//! suspended state) never polls, so nothing reached the host: Stella Views wouldn't start and
//! requests went unanswered until the window was on screen again.
//!
//! Whatever lands notes when it began waiting. If no poll has taken it `GRACE` later, an app
//! update (which Rune runs on the UI thread on its wake, with or without a frame) drains the
//! bridge and writes the outbox there. A window that draws polls well inside `GRACE`, so this
//! never runs then.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

/// How long work may wait for a window's poll before the pump takes it. Several frames even at a
/// low refresh rate, well under what a person or the `view` tool notices.
const GRACE: Duration = Duration::from_millis(100);

/// Milliseconds (from `START`, plus one) since work has waited for a poll, or 0 for none.
static WAITING: AtomicU64 = AtomicU64::new(0);
static START: OnceLock<Instant> = OnceLock::new();
static SIGNAL: OnceLock<(Mutex<bool>, Condvar)> = OnceLock::new();

fn now_ms() -> u64 {
    START.get_or_init(Instant::now).elapsed().as_millis() as u64 + 1
}

fn signal() -> &'static (Mutex<bool>, Condvar) {
    SIGNAL.get_or_init(|| {
        std::thread::Builder::new().name("stella-pump".into()).spawn(run).expect("pump thread");
        (Mutex::new(false), Condvar::new())
    })
}

/// Something landed for the next poll (a bridge batch, an outbox event): from any thread.
pub fn note_waiting() {
    if WAITING.compare_exchange(0, now_ms(), Ordering::AcqRel, Ordering::Relaxed).is_ok() {
        let (flag, cv) = signal();
        *flag.lock().unwrap_or_else(|e| e.into_inner()) = true;
        cv.notify_one();
    }
}

/// A poll is taking what waits (called on the UI thread right before it drains). Returns whether
/// anything was waiting.
pub fn taken() -> bool {
    WAITING.swap(0, Ordering::AcqRel) != 0
}

fn run() {
    let (flag, cv) = signal();
    loop {
        {
            let mut set = flag.lock().unwrap_or_else(|e| e.into_inner());
            while !*set {
                set = cv.wait(set).unwrap_or_else(|e| e.into_inner());
            }
            *set = false;
        }
        loop {
            let since = WAITING.load(Ordering::Acquire);
            if since == 0 {
                break;
            }
            let due = since + GRACE.as_millis() as u64;
            let now = now_ms();
            if now < due {
                std::thread::sleep(Duration::from_millis(due - now));
                continue;
            }
            // No window polled in time: drain on the UI thread without one.
            let Some(app) = crate::services::APP.get() else {
                std::thread::sleep(GRACE);
                continue;
            };
            app.update_if(|_, _| {
                crate::windows::pump_unpolled();
                false
            });
            // The update runs on the UI thread's next turn; look again a grace later.
            std::thread::sleep(GRACE);
        }
    }
}
