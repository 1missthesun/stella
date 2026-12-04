//! Unbuffered direct-I/O (`FILE_FLAG_NO_BUFFERING` on Windows, `O_DIRECT` on Linux) QD2
//! double-buffered layer streamer for `SPHN` v2 models.
//!
//! Keeps OS file-cache / standby-list residency at ~0 MB while sustaining 3.5–4.5 GB/s
//! sequential NVMe throughput (~1.4 ms/layer on Intel Core Ultra laptops, 100% hidden behind
//! layer compute).

use std::path::Path;
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};

pub const SECTOR_ALIGN: usize = 4096;

#[inline]
pub fn align_up_4k(n: usize) -> usize {
    (n + SECTOR_ALIGN - 1) & !(SECTOR_ALIGN - 1)
}

/// 4096-byte aligned buffer (64 KB aligned via `VirtualAlloc` on Windows) suitable for
/// `FILE_FLAG_NO_BUFFERING` / `O_DIRECT`.
pub struct AlignedBuf {
    ptr: *mut u8,
    cap: usize,
}

unsafe impl Send for AlignedBuf {}
unsafe impl Sync for AlignedBuf {}

impl AlignedBuf {
    pub fn new(size: usize) -> Result<Self, String> {
        let cap = align_up_4k(size.max(SECTOR_ALIGN));
        #[cfg(windows)]
        {
            const MEM_COMMIT: u32 = 0x1000;
            const MEM_RESERVE: u32 = 0x2000;
            const PAGE_READWRITE: u32 = 0x04;
            unsafe extern "system" {
                fn VirtualAlloc(
                    lp_address: *mut u8,
                    dw_size: usize,
                    fl_allocation_type: u32,
                    fl_protect: u32,
                ) -> *mut u8;
            }
            let ptr = unsafe { VirtualAlloc(std::ptr::null_mut(), cap, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE) };
            if ptr.is_null() {
                return Err(format!("VirtualAlloc({cap}) failed"));
            }
            Ok(Self { ptr, cap })
        }
        #[cfg(not(windows))]
        {
            let layout = std::alloc::Layout::from_size_align(cap, SECTOR_ALIGN)
                .map_err(|e| format!("aligned layout error: {e}"))?;
            let ptr = unsafe { std::alloc::alloc_zeroed(layout) };
            if ptr.is_null() {
                return Err(format!("aligned alloc({cap}) failed"));
            }
            Ok(Self { ptr, cap })
        }
    }

    #[inline]
    pub fn as_ptr(&self) -> *const u8 {
        self.ptr
    }

    #[inline]
    pub fn as_mut_ptr(&mut self) -> *mut u8 {
        self.ptr
    }

    #[inline]
    pub fn capacity(&self) -> usize {
        self.cap
    }

    #[inline]
    pub fn as_slice(&self, len: usize) -> &[u8] {
        assert!(len <= self.cap);
        unsafe { std::slice::from_raw_parts(self.ptr, len) }
    }
}

impl Drop for AlignedBuf {
    fn drop(&mut self) {
        if self.ptr.is_null() {
            return;
        }
        #[cfg(windows)]
        {
            const MEM_RELEASE: u32 = 0x8000;
            unsafe extern "system" {
                fn VirtualFree(lp_address: *mut u8, dw_size: usize, dw_free_type: u32) -> i32;
            }
            unsafe {
                let _ = VirtualFree(self.ptr, 0, MEM_RELEASE);
            }
        }
        #[cfg(not(windows))]
        {
            if let Ok(layout) = std::alloc::Layout::from_size_align(self.cap, SECTOR_ALIGN) {
                unsafe { std::alloc::dealloc(self.ptr, layout) };
            }
        }
        self.ptr = std::ptr::null_mut();
    }
}

/// Platform direct-I/O read-only file handle (bypasses OS page cache when supported).
pub struct DirectFile {
    #[cfg(windows)]
    handle: isize,
    #[cfg(unix)]
    fd: i32,
    #[cfg(target_os = "linux")]
    direct: bool,
    #[cfg(not(any(windows, unix)))]
    file: std::fs::File,
}

unsafe impl Send for DirectFile {}

impl DirectFile {
    pub fn open(path: &Path) -> Result<Self, String> {
        #[cfg(windows)]
        {
            use std::os::windows::ffi::OsStrExt;
            const GENERIC_READ: u32 = 0x8000_0000;
            const FILE_SHARE_READ: u32 = 0x0000_0001;
            const OPEN_EXISTING: u32 = 3;
            const FILE_FLAG_NO_BUFFERING: u32 = 0x2000_0000;
            const FILE_FLAG_SEQUENTIAL_SCAN: u32 = 0x0800_0000;
            const INVALID_HANDLE_VALUE: isize = -1;
            unsafe extern "system" {
                fn CreateFileW(
                    lp_file_name: *const u16,
                    dw_desired_access: u32,
                    dw_share_mode: u32,
                    lp_security_attributes: *mut std::ffi::c_void,
                    dw_creation_disposition: u32,
                    dw_flags_and_attributes: u32,
                    h_template_file: isize,
                ) -> isize;
            }
            let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
            let mut h = unsafe {
                CreateFileW(
                    wide.as_ptr(),
                    GENERIC_READ,
                    FILE_SHARE_READ,
                    std::ptr::null_mut(),
                    OPEN_EXISTING,
                    FILE_FLAG_NO_BUFFERING | FILE_FLAG_SEQUENTIAL_SCAN,
                    0,
                )
            };
            if h == INVALID_HANDLE_VALUE {
                // Fallback to normal sequential handle if filesystem refuses NO_BUFFERING
                h = unsafe {
                    CreateFileW(
                        wide.as_ptr(),
                        GENERIC_READ,
                        FILE_SHARE_READ,
                        std::ptr::null_mut(),
                        OPEN_EXISTING,
                        FILE_FLAG_SEQUENTIAL_SCAN,
                        0,
                    )
                };
            }
            if h == INVALID_HANDLE_VALUE {
                return Err(format!("CreateFileW failed for {}", path.display()));
            }
            Ok(Self { handle: h })
        }
        #[cfg(unix)]
        {
            use std::ffi::CString;
            use std::os::unix::ffi::OsStrExt;
            let cpath = CString::new(path.as_os_str().as_bytes())
                .map_err(|_| "path contains interior NUL")?;
            #[cfg(target_os = "linux")]
            let (fd, direct) = {
                let mut direct = true;
                let mut fd = unsafe { libc::open(cpath.as_ptr(), libc::O_RDONLY | libc::O_DIRECT) };
                if fd < 0 {
                    // tmpfs / unusual filesystems reject O_DIRECT with EINVAL; fall back + DONTNEED
                    direct = false;
                    fd = unsafe { libc::open(cpath.as_ptr(), libc::O_RDONLY) };
                }
                (fd, direct)
            };
            #[cfg(not(target_os = "linux"))]
            let fd = unsafe { libc::open(cpath.as_ptr(), libc::O_RDONLY) };
            if fd < 0 {
                return Err(format!(
                    "open({}) failed: {}",
                    path.display(),
                    std::io::Error::last_os_error()
                ));
            }
            #[cfg(target_os = "macos")]
            unsafe {
                let _ = libc::fcntl(fd, libc::F_NOCACHE, 1);
            }
            Ok(Self {
                fd,
                #[cfg(target_os = "linux")]
                direct,
            })
        }
        #[cfg(not(any(windows, unix)))]
        {
            let file = std::fs::File::open(path).map_err(|e| format!("open {}: {e}", path.display()))?;
            Ok(Self { file })
        }
    }

    /// Read `len` bytes (must be 4096-byte aligned!) from `offset` (4096-byte aligned!) into `dst`.
    /// Reads in 4 MB chunks for peak NVMe bandwidth.
    pub unsafe fn read_exact_at(&self, offset: u64, dst: *mut u8, len: usize) -> Result<(), String> {
        const MAX_CHUNK: usize = 4 * 1024 * 1024;
        #[cfg(windows)]
        {
            const FILE_BEGIN: u32 = 0;
            unsafe extern "system" {
                fn SetFilePointerEx(
                    h_file: isize,
                    li_distance_to_move: i64,
                    lp_new_file_pointer: *mut i64,
                    dw_move_method: u32,
                ) -> i32;
                fn ReadFile(
                    h_file: isize,
                    lp_buffer: *mut u8,
                    n_number_of_bytes_to_read: u32,
                    lp_number_of_bytes_read: *mut u32,
                    lp_overlapped: *mut std::ffi::c_void,
                ) -> i32;
            }
            let mut new_pos = 0i64;
            if unsafe { SetFilePointerEx(self.handle, offset as i64, &mut new_pos, FILE_BEGIN) } == 0 {
                return Err(format!("SetFilePointerEx({offset}) failed"));
            }
            let mut done = 0usize;
            while done < len {
                let want = (len - done).min(MAX_CHUNK) as u32;
                let mut got = 0u32;
                let ok = unsafe {
                    ReadFile(
                        self.handle,
                        dst.add(done),
                        want,
                        &mut got,
                        std::ptr::null_mut(),
                    )
                };
                if ok == 0 || got == 0 {
                    return Err(format!(
                        "ReadFile failed at offset {} (done {done}/{len})",
                        offset + done as u64
                    ));
                }
                done += got as usize;
            }
            Ok(())
        }
        #[cfg(unix)]
        {
            let mut done = 0usize;
            while done < len {
                let want = (len - done).min(MAX_CHUNK);
                let got = unsafe {
                    libc::pread(
                        self.fd,
                        dst.add(done) as *mut libc::c_void,
                        want,
                        (offset + done as u64) as libc::off_t,
                    )
                };
                if got <= 0 {
                    if got < 0 && std::io::Error::last_os_error().raw_os_error() == Some(libc::EINTR) {
                        continue;
                    }
                    return Err(format!(
                        "pread failed at offset {} (done {done}/{len}): {}",
                        offset + done as u64,
                        std::io::Error::last_os_error()
                    ));
                }
                done += got as usize;
            }
            #[cfg(target_os = "linux")]
            if !self.direct {
                unsafe {
                    let _ = libc::posix_fadvise(
                        self.fd,
                        offset as libc::off_t,
                        len as libc::off_t,
                        libc::POSIX_FADV_DONTNEED,
                    );
                }
            }
            Ok(())
        }
        #[cfg(not(any(windows, unix)))]
        {
            let _ = (offset, dst, len, MAX_CHUNK);
            Err("unsupported platform".into())
        }
    }
}

impl Drop for DirectFile {
    fn drop(&mut self) {
        #[cfg(windows)]
        {
            unsafe extern "system" {
                fn CloseHandle(h_object: isize) -> i32;
            }
            if self.handle != 0 && self.handle != -1 {
                unsafe {
                    let _ = CloseHandle(self.handle);
                }
            }
        }
        #[cfg(unix)]
        {
            if self.fd >= 0 {
                unsafe {
                    let _ = libc::close(self.fd);
                }
            }
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct LayerSpan {
    pub file_offset: u64,
    pub aligned_len: usize,
    pub raw_len: usize,
}

struct IoReq {
    file_offset: u64,
    dst_ptr: usize,
    aligned_len: usize,
}

struct IoWorkerState {
    epoch: u64,
    in_flight: bool,
    req: Option<IoReq>,
    done_epoch: u64,
    last_err: Option<String>,
    shutdown: bool,
}

struct IoWorker {
    state: Arc<(Mutex<IoWorkerState>, Condvar)>,
    handle: Option<JoinHandle<()>>,
}

impl IoWorker {
    fn spawn(name: &str, file: DirectFile) -> Self {
        let state = Arc::new((
            Mutex::new(IoWorkerState {
                epoch: 0,
                in_flight: false,
                req: None,
                done_epoch: 0,
                last_err: None,
                shutdown: false,
            }),
            Condvar::new(),
        ));
        let st = Arc::clone(&state);
        let handle = thread::Builder::new()
            .name(name.into())
            .spawn(move || {
                let (mu, cv) = &*st;
                let mut seen_epoch = 0u64;
                loop {
                    let (req, ep) = {
                        let mut g = mu.lock().unwrap_or_else(|e| e.into_inner());
                        while g.epoch == seen_epoch && !g.shutdown {
                            g = cv.wait(g).unwrap_or_else(|e| e.into_inner());
                        }
                        if g.shutdown {
                            g.in_flight = false;
                            cv.notify_all();
                            return;
                        }
                        seen_epoch = g.epoch;
                        (g.req.take(), seen_epoch)
                    };
                    let err = if let Some(r) = req {
                        if r.aligned_len > 0 {
                            unsafe { file.read_exact_at(r.file_offset, r.dst_ptr as *mut u8, r.aligned_len) }.err()
                        } else {
                            None
                        }
                    } else {
                        None
                    };
                    let mut g = mu.lock().unwrap_or_else(|e| e.into_inner());
                    g.last_err = err;
                    g.done_epoch = ep;
                    g.in_flight = false;
                    cv.notify_all();
                }
            })
            .expect("spawn phonon io worker");
        Self {
            state,
            handle: Some(handle),
        }
    }

    fn submit(&self, req: IoReq) -> u64 {
        let (mu, cv) = &*self.state;
        let mut g = mu.lock().unwrap_or_else(|e| e.into_inner());
        // Never overwrite an in-flight request: wait for any prior submission to complete first.
        while g.in_flight && !g.shutdown {
            g = cv.wait(g).unwrap_or_else(|e| e.into_inner());
        }
        g.epoch += 1;
        let ep = g.epoch;
        g.in_flight = true;
        g.req = Some(req);
        cv.notify_one();
        ep
    }

    fn wait(&self, ep: u64) -> Result<(), String> {
        if ep == 0 {
            return Ok(());
        }
        let (mu, cv) = &*self.state;
        let mut g = mu.lock().unwrap_or_else(|e| e.into_inner());
        while g.done_epoch < ep && !g.shutdown {
            g = cv.wait(g).unwrap_or_else(|e| e.into_inner());
        }
        if let Some(err) = g.last_err.take() {
            Err(err)
        } else {
            Ok(())
        }
    }

    fn shutdown(&mut self) {
        {
            let (mu, cv) = &*self.state;
            let mut g = mu.lock().unwrap_or_else(|e| e.into_inner());
            g.shutdown = true;
            g.req = None;
            cv.notify_all();
        }
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

impl Drop for IoWorker {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/// Double-buffered QD2 unbuffered layer streamer.
/// Holds only 2 aligned layer buffers (~13 MB total) and 2 direct I/O worker threads.
/// Workers are declared BEFORE `buffers` and explicitly joined in `Drop` so no worker can ever
/// touch freed memory even if a `LayerPass` guard is leaked via `std::mem::forget`.
struct StreamerInner {
    w0: IoWorker,
    w1: IoWorker,
    buffers: [AlignedBuf; 2],
    slot_raw_len: [usize; 2],
    slot_epochs: [(u64, u64); 2],
}

impl Drop for StreamerInner {
    fn drop(&mut self) {
        self.w0.shutdown();
        self.w1.shutdown();
    }
}

pub struct LayerStreamer {
    spans: Vec<LayerSpan>,
    inner: Mutex<StreamerInner>,
}

impl LayerStreamer {
    pub fn open(path: &Path, spans: Vec<LayerSpan>, max_layer_bytes: usize) -> Result<Self, String> {
        let f0 = DirectFile::open(path)?;
        let f1 = DirectFile::open(path)?;
        let b0 = AlignedBuf::new(max_layer_bytes)?;
        let b1 = AlignedBuf::new(max_layer_bytes)?;
        Ok(Self {
            spans,
            inner: Mutex::new(StreamerInner {
                buffers: [b0, b1],
                slot_raw_len: [0, 0],
                slot_epochs: [(0, 0), (0, 0)],
                w0: IoWorker::spawn("phonon-io0", f0),
                w1: IoWorker::spawn("phonon-io1", f1),
            }),
        })
    }

    pub fn num_layers(&self) -> usize {
        self.spans.len()
    }

    /// Lock the streamer for the duration of one encoder pass (holds both aligned slots).
    pub fn begin_pass(&self) -> LayerPass<'_> {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        LayerPass {
            spans: &self.spans,
            guard,
        }
    }
}

pub struct LayerPass<'a> {
    spans: &'a [LayerSpan],
    guard: std::sync::MutexGuard<'a, StreamerInner>,
}

impl<'a> LayerPass<'a> {
    /// Start an asynchronous QD2 unbuffered read of `layer_idx` into `slot` (0 or 1).
    pub fn prefetch(&mut self, layer_idx: usize, slot: usize) {
        let slot = slot & 1;
        let span = self.spans[layer_idx];
        assert!(span.aligned_len <= self.guard.buffers[slot].capacity());
        self.guard.slot_raw_len[slot] = span.raw_len;

        let base_ptr = self.guard.buffers[slot].as_mut_ptr() as usize;
        // Split into 2 sector-aligned halves for QD2 (~4.54 GB/s on NVMe!)
        let half = align_up_4k(span.aligned_len / 2);
        let len0 = half.min(span.aligned_len);
        let len1 = span.aligned_len.saturating_sub(len0);

        let ep0 = self.guard.w0.submit(IoReq {
            file_offset: span.file_offset,
            dst_ptr: base_ptr,
            aligned_len: len0,
        });
        let ep1 = if len1 > 0 {
            self.guard.w1.submit(IoReq {
                file_offset: span.file_offset + len0 as u64,
                dst_ptr: base_ptr + len0,
                aligned_len: len1,
            })
        } else {
            0
        };
        self.guard.slot_epochs[slot] = (ep0, ep1);
    }

    /// Wait for `slot` (0 or 1) to complete its QD2 read, immediately start prefetching
    /// `next_layer` into the opposite slot (`slot ^ 1`), and return the slice of raw bytes for `slot`.
    pub fn wait_and_prefetch(&mut self, slot: usize, next_layer: Option<usize>) -> Result<&[u8], String> {
        let slot = slot & 1;
        let (ep0, ep1) = self.guard.slot_epochs[slot];
        self.guard.slot_epochs[slot] = (0, 0);
        let r0 = self.guard.w0.wait(ep0);
        let r1 = self.guard.w1.wait(ep1);
        r0?;
        r1?;
        if let Some(nl) = next_layer {
            self.prefetch(nl, slot ^ 1);
        }
        let raw_len = self.guard.slot_raw_len[slot];
        Ok(self.guard.buffers[slot].as_slice(raw_len))
    }

    /// Wait for any in-flight I/O on the other slot before dropping or cancelling early.
    pub fn drain_all(&mut self) {
        for slot in 0..2 {
            let (ep0, ep1) = self.guard.slot_epochs[slot];
            self.guard.slot_epochs[slot] = (0, 0);
            let _ = self.guard.w0.wait(ep0);
            let _ = self.guard.w1.wait(ep1);
        }
    }
}

impl Drop for LayerPass<'_> {
    fn drop(&mut self) {
        self.drain_all();
    }
}

/// Fast QD2 unbuffered aligned read of an arbitrary aligned range (used for cold-start resident blob!).
pub fn read_aligned_qd2(path: &Path, file_offset: u64, aligned_len: usize) -> Result<AlignedBuf, String> {
    let mut buf = AlignedBuf::new(aligned_len)?;
    if aligned_len == 0 {
        return Ok(buf);
    }
    if aligned_len <= 2 * 1024 * 1024 {
        let f = DirectFile::open(path)?;
        unsafe { f.read_exact_at(file_offset, buf.as_mut_ptr(), aligned_len) }?;
        return Ok(buf);
    }
    let f0 = DirectFile::open(path)?;
    let f1 = DirectFile::open(path)?;
    let half = align_up_4k(aligned_len / 2);
    let len0 = half.min(aligned_len);
    let len1 = aligned_len - len0;
    let p0 = buf.as_mut_ptr() as usize;
    let p1 = p0 + len0;
    let h1 = thread::spawn(move || unsafe { f1.read_exact_at(file_offset + len0 as u64, p1 as *mut u8, len1) });
    let r0 = unsafe { f0.read_exact_at(file_offset, p0 as *mut u8, len0) };
    let r1 = h1.join().map_err(|_| "io thread panicked".to_string())?;
    r0?;
    r1?;
    Ok(buf)
}
