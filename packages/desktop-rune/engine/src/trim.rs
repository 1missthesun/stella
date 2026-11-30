//! glibc's allocator keeps what a launch without a driver shader cache leaves behind: the NVIDIA
//! driver compiles every pipeline then, and its large scratch blocks raise the dynamic mmap
//! threshold, so later ones land in the arenas and stay there fragmented (~60 MB until restart).

/// Fixed thresholds: blocks of 1 MB and up are mapped and unmapped on their own, and arenas give
/// back their top past 128 KB.
#[cfg(all(target_os = "linux", target_env = "gnu"))]
pub fn init() {
    unsafe {
        libc::mallopt(libc::M_MMAP_THRESHOLD, 1 << 20);
        libc::mallopt(libc::M_TRIM_THRESHOLD, 128 << 10);
    }
}

/// Returns the free pages inside the arenas once the startup burst (first pipelines, effect warm)
/// is over.
#[cfg(all(target_os = "linux", target_env = "gnu"))]
pub fn after_startup() {
    let _ = std::thread::Builder::new().name("stella-trim".into()).spawn(|| {
        std::thread::sleep(std::time::Duration::from_secs(10));
        trim_now();
    });
}

/// Schedules a coalesced `malloc_trim(0)` after a burst (freeing blobs, closing a window or view,
/// settling a hot-swap transition) so glibc releases freed arena pages without trimming per op.
#[cfg(all(target_os = "linux", target_env = "gnu"))]
pub fn schedule() {
    use std::sync::atomic::Ordering;
    if SCHEDULED.swap(true, Ordering::AcqRel) {
        return;
    }
    let spawned = std::thread::Builder::new().name("stella-trim".into()).spawn(|| {
        const DELAY_MS: u64 = 3_000;
        const COOLDOWN_MS: u64 = 5_000;
        let now = since_epoch_ms();
        let last = LAST_TRIM_MS.load(Ordering::Acquire);
        let since_last = now.saturating_sub(last);
        let wait_ms = if last == 0 || since_last >= COOLDOWN_MS { DELAY_MS } else { DELAY_MS.max(COOLDOWN_MS - since_last) };
        std::thread::sleep(std::time::Duration::from_millis(wait_ms));
        SCHEDULED.store(false, Ordering::Release);
        trim_now();
    });
    if spawned.is_err() {
        SCHEDULED.store(false, Ordering::Release);
    }
}

#[cfg(all(target_os = "linux", target_env = "gnu"))]
static SCHEDULED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[cfg(all(target_os = "linux", target_env = "gnu"))]
static LAST_TRIM_MS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

#[cfg(all(target_os = "linux", target_env = "gnu"))]
static EPOCH: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();

#[cfg(all(target_os = "linux", target_env = "gnu"))]
fn since_epoch_ms() -> u64 {
    EPOCH.get_or_init(std::time::Instant::now).elapsed().as_millis().min(u64::MAX as u128) as u64
}

#[cfg(all(target_os = "linux", target_env = "gnu"))]
fn trim_now() {
    LAST_TRIM_MS.store(since_epoch_ms().max(1), std::sync::atomic::Ordering::Release);
    unsafe { libc::malloc_trim(0) };
}

#[cfg(not(all(target_os = "linux", target_env = "gnu")))]
pub fn init() {}

#[cfg(not(all(target_os = "linux", target_env = "gnu")))]
pub fn after_startup() {}

#[cfg(not(all(target_os = "linux", target_env = "gnu")))]
pub fn schedule() {}
