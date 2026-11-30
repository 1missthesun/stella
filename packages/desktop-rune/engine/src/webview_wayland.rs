//! Webviews on Wayland: each WebKitGTK view draws into a GTK window of its own whose surface is
//! a subsurface of the engine window's, on the engine's own Wayland connection.
//!
//! A Wayland surface can only be parented by a surface of its own client, so GDK opens no
//! connection of its own: the exported `wl_display_connect` below hands it winit's display once,
//! as `gtk::init` opens it. winit and Rune read their events on queues of their own, so GDK keeps
//! the default queue; Rune wakes the loop when a read fills it and the engine turns GTK then
//! (`watch_display_queue`). The view's GTK window has no role of its own
//! (`gdk_wayland_window_set_use_custom_surface`): it becomes a desynchronized subsurface placed
//! at the view's rect, shown and hidden by giving the role and taking it back.
//!
//! The pointer, scrolling and cursors reach GDK from the compositor as for any GTK app; drags and
//! the clipboard through Rune's data device, which GDK shares (see "Drags and the clipboard"). Keyboard focus stays on the engine's toplevel, so while a view has focus
//! Rune hands its keys here ([`rune::WindowHandle::redirect_keys`]) and they reach GTK as GDK key
//! events, after a focus change GTK takes as the system's. GTK's own input method client
//! (text-input-v3) follows the view's focus.
//!
//! What of a view shows (its rounded corners, what its clips leave, less the elements painted
//! over it) is drawn as alpha: the window's pixels outside it are cleared after GTK draws, so the
//! engine's surface shows through, and the input region takes the pointer only where it shows.

use std::cell::{Cell, RefCell};
use std::ffi::{CStr, c_char, c_void};
use std::ptr::null_mut;
use std::rc::Rc;
use std::sync::{Mutex, OnceLock};
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicPtr, AtomicU32, AtomicUsize, Ordering};

use gtk::prelude::*;
use gtk::{gdk, glib};
use wayland_client::backend::{Backend, ObjectId};
use wayland_client::globals::{GlobalListContents, registry_queue_init};
use wayland_client::protocol::wl_subcompositor::WlSubcompositor;
use wayland_client::protocol::wl_subsurface::WlSubsurface;
use wayland_client::protocol::{wl_registry, wl_surface::WlSurface};
use wayland_client::{Connection, Dispatch, EventQueue, Proxy, QueueHandle};

unsafe extern "C" {
    fn gdk_wayland_window_set_use_custom_surface(window: *mut gdk::ffi::GdkWindow);
    fn gdk_wayland_window_get_wl_surface(window: *mut gdk::ffi::GdkWindow) -> *mut c_void;
}

// --- GDK on the engine's connection -------------------------------------------------------------

/// The display `wl_display_connect` hands GDK once, armed by [`adopt`].
static ADOPT: AtomicPtr<c_void> = AtomicPtr::new(null_mut());
/// The thread [`adopt`] armed it for (GTK's): another's connect, as it starts, opens its own.
static ADOPT_THREAD: AtomicI32 = AtomicI32::new(0);
/// The engine's display once GDK took it: winit's, which only winit closes.
static ENGINE_DISPLAY: AtomicPtr<c_void> = AtomicPtr::new(null_mut());
/// The listener wayland-rs gives every proxy it manages, learned from the engine's own surface.
static RUST_LISTENER: AtomicUsize = AtomicUsize::new(0);

/// libwayland's own definition of `name`, past the engine's.
fn real(name: &CStr, cache: &OnceLock<usize>) -> usize {
    // SAFETY: a symbol lookup; libwayland-client is loaded with GTK.
    *cache.get_or_init(|| unsafe { libc::dlsym(libc::RTLD_NEXT, name.as_ptr()) } as usize)
}

fn listener_of(proxy: *mut c_void) -> usize {
    static F: OnceLock<usize> = OnceLock::new();
    let f = real(c"wl_proxy_get_listener", &F);
    if f == 0 {
        return 0;
    }
    // SAFETY: libwayland's `wl_proxy_get_listener` on a live proxy.
    unsafe { std::mem::transmute::<usize, unsafe extern "C" fn(*mut c_void) -> *const c_void>(f)(proxy) as usize }
}

/// GDK opens its display with this: the first call after [`adopt`] gets the engine's display.
///
/// # Safety
/// As libwayland's `wl_display_connect`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wl_display_connect(name: *const c_char) -> *mut c_void {
    // SAFETY: `gettid` has no preconditions.
    if ADOPT_THREAD.load(Ordering::Acquire) == unsafe { libc::gettid() } {
        let adopted = ADOPT.swap(null_mut(), Ordering::AcqRel);
        if !adopted.is_null() {
            ADOPT_THREAD.store(0, Ordering::Release);
            ENGINE_DISPLAY.store(adopted, Ordering::Release);
            return adopted;
        }
    }
    static F: OnceLock<usize> = OnceLock::new();
    let f = real(c"wl_display_connect", &F);
    if f == 0 {
        return null_mut();
    }
    // SAFETY: libwayland's own `wl_display_connect`.
    unsafe { std::mem::transmute::<usize, unsafe extern "C" fn(*const c_char) -> *mut c_void>(f)(name) }
}

/// Closes a display, unless it is the engine's (winit's, which GDK holds too): GDK closing its
/// display, or anything else, must not close it under winit and Rune.
///
/// # Safety
/// As libwayland's `wl_display_disconnect`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wl_display_disconnect(display: *mut c_void) {
    if display.is_null() || display == ENGINE_DISPLAY.load(Ordering::Acquire) {
        return;
    }
    static F: OnceLock<usize> = OnceLock::new();
    let f = real(c"wl_display_disconnect", &F);
    if f != 0 {
        // SAFETY: libwayland's own `wl_display_disconnect` on another display.
        unsafe { std::mem::transmute::<usize, unsafe extern "C" fn(*mut c_void)>(f)(display) };
    }
}

/// GDK takes a surface's user data for its `GdkWindow` (`wl_surface_get_user_data`); a surface
/// wayland-rs manages (the engine window's) holds wayland-rs's data instead, so GDK sees none.
/// wayland-rs itself calls libwayland through its own `dlopen` handle, never through this.
///
/// # Safety
/// As libwayland's `wl_proxy_get_user_data`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wl_proxy_get_user_data(proxy: *mut c_void) -> *mut c_void {
    let rust = RUST_LISTENER.load(Ordering::Relaxed);
    if rust != 0 && !proxy.is_null() && listener_of(proxy) == rust {
        return null_mut();
    }
    static F: OnceLock<usize> = OnceLock::new();
    let f = real(c"wl_proxy_get_user_data", &F);
    if f == 0 {
        return null_mut();
    }
    // SAFETY: libwayland's own `wl_proxy_get_user_data`.
    unsafe { std::mem::transmute::<usize, unsafe extern "C" fn(*mut c_void) -> *mut c_void>(f)(proxy) }
}

/// Arms GDK to open the engine's `display`, learning wayland-rs's listener from `surface` (a
/// surface it manages); call right before `gtk::init`.
pub fn adopt(display: *mut c_void, surface: *mut c_void) {
    RUST_LISTENER.store(listener_of(surface), Ordering::Relaxed);
    // SAFETY: `gettid` has no preconditions.
    ADOPT_THREAD.store(unsafe { libc::gettid() }, Ordering::Release);
    ADOPT.store(display, Ordering::Release);
}

/// Whether GDK took the display [`adopt`] armed (`gtk::init` ran on it).
pub fn adopted() -> bool { !ENGINE_DISPLAY.load(Ordering::Acquire).is_null() }

/// Ends an adoption `gtk::init` didn't take.
pub fn disarm() {
    ADOPT.store(null_mut(), Ordering::Release);
    ADOPT_THREAD.store(0, Ordering::Release);
}

thread_local! {
    static WATCH: RefCell<Option<rune::DisplayQueueWatch>> = const { RefCell::new(None) };
}

/// Turns GTK whenever a read fills the default queue (GDK's), so pointer, frame and clipboard
/// events reach it in the turn they arrive rather than at the next poll.
pub fn watch(display: *mut c_void) {
    if WATCH.with(|w| w.borrow().is_some()) {
        return;
    }
    static PREPARE: OnceLock<usize> = OnceLock::new();
    static CANCEL: OnceLock<usize> = OnceLock::new();
    let (prepare, cancel) = (real(c"wl_display_prepare_read", &PREPARE), real(c"wl_display_cancel_read", &CANCEL));
    if prepare == 0 || cancel == 0 {
        return;
    }
    let d = display as usize;
    let pending = move || {
        // SAFETY: libwayland's prepare/cancel on the engine's live display, on its UI thread: a
        // prepare that succeeds is cancelled at once; one that fails means the queue holds events.
        unsafe {
            let prepare = std::mem::transmute::<usize, unsafe extern "C" fn(*mut c_void) -> i32>(prepare);
            if prepare(d as *mut c_void) != 0 {
                return true;
            }
            std::mem::transmute::<usize, unsafe extern "C" fn(*mut c_void)>(cancel)(d as *mut c_void);
        }
        false
    };
    let watch = rune::watch_display_queue(pending, crate::webview::pump);
    WATCH.with(|w| *w.borrow_mut() = Some(watch));
}

// --- Drags and the clipboard -------------------------------------------------------------------
//
// Hyprland and KWin send a client's selection and drags to its first data device alone, which is
// Rune's, so a device of GDK's own would hear none of them. GDK gets none: its `get_data_device`
// returns a wrapper of Rune's (`rune::wayland_data`), so what it asks (a drag it starts, a
// selection it sets) goes out on Rune's device, and Rune hands it the selection and the drags
// that enter its surfaces, offers and all, which reach GDK's listeners from here. GDK's requests
// pass the engine's `wl_proxy_marshal_flags` (`native/wl_marshal.c`), which answers those for
// the shared device and the handed offers: one device on the server, on every compositor.
// The primary selection (what a middle-click pastes) is shared the same way: GDK's
// `zwp_primary_selection_device_v1` is a wrapper of Rune's, and Rune tells it every offer and
// which is the selection (`rune::wayland_data::PrimaryTap`). Those offers stay Rune's: GDK reads
// them, and its destroying one is dropped here.

/// Rune's `wl_data_device`, shared with GDK.
static RUNE_DEVICE: AtomicPtr<c_void> = AtomicPtr::new(null_mut());
/// GDK's device: a wrapper of Rune's.
static GDK_DEVICE: AtomicPtr<c_void> = AtomicPtr::new(null_mut());
/// The listener GDK gave its device, and its data.
static GDK_DEVICE_LISTENER: Mutex<(usize, usize)> = Mutex::new((0, 0));
/// The offers Rune handed GDK, each with the listener GDK gave it and its data.
static OFFERS: Mutex<Vec<(usize, usize, usize)>> = Mutex::new(Vec::new());
/// Rune's `zwp_primary_selection_device_v1`, shared with GDK.
static RUNE_PRIMARY: AtomicPtr<c_void> = AtomicPtr::new(null_mut());
/// GDK's primary-selection device: a wrapper of Rune's.
static GDK_PRIMARY: AtomicPtr<c_void> = AtomicPtr::new(null_mut());
/// The listener GDK gave its primary-selection device, and its data.
static GDK_PRIMARY_LISTENER: Mutex<(usize, usize)> = Mutex::new((0, 0));
/// Rune's primary-selection offers GDK listens to, each with its listener and data; the oldest
/// go once there are more than a few (Rune destroys each when the next replaces it).
static PRIMARY_OFFERS: Mutex<Vec<(usize, usize, usize)>> = Mutex::new(Vec::new());
const PRIMARY_OFFERS_KEPT: usize = 16;

const WL_MARSHAL_FLAG_DESTROY: u32 = 1;

#[repr(C)]
struct DeviceListener {
    data_offer: Option<unsafe extern "C" fn(*mut c_void, *mut c_void, *mut c_void)>,
    enter: Option<unsafe extern "C" fn(*mut c_void, *mut c_void, u32, *mut c_void, i32, i32, *mut c_void)>,
    leave: Option<unsafe extern "C" fn(*mut c_void, *mut c_void)>,
    motion: Option<unsafe extern "C" fn(*mut c_void, *mut c_void, u32, i32, i32)>,
    drop: Option<unsafe extern "C" fn(*mut c_void, *mut c_void)>,
    selection: Option<unsafe extern "C" fn(*mut c_void, *mut c_void, *mut c_void)>,
}

#[repr(C)]
struct PrimaryDeviceListener {
    data_offer: Option<unsafe extern "C" fn(*mut c_void, *mut c_void, *mut c_void)>,
    selection: Option<unsafe extern "C" fn(*mut c_void, *mut c_void, *mut c_void)>,
}

#[repr(C)]
struct PrimaryOfferListener {
    offer: Option<unsafe extern "C" fn(*mut c_void, *mut c_void, *const c_char)>,
}

/// GDK's `wl_keyboard` and the listener and data it gave it, which hear the compositor's
/// keyboard events through [`KEYBOARD_FORWARD`].
static GDK_KEYBOARD: AtomicPtr<c_void> = AtomicPtr::new(null_mut());
static GDK_KEYBOARD_LISTENER: Mutex<(usize, usize)> = Mutex::new((0, 0));
/// The surface of the hidden window GDK's seat holds keyboard focus on ([`hold_keyboard_focus`]).
static FOCUS_SURFACE: AtomicPtr<c_void> = AtomicPtr::new(null_mut());
/// Whether GDK's seat holds it now, and the last serial the keyboard brought.
static GDK_FOCUSED: AtomicBool = AtomicBool::new(false);
static KEYBOARD_SERIAL: AtomicU32 = AtomicU32::new(0);

#[repr(C)]
struct KeyboardListener {
    keymap: Option<unsafe extern "C" fn(*mut c_void, *mut c_void, u32, i32, u32)>,
    enter: Option<unsafe extern "C" fn(*mut c_void, *mut c_void, u32, *mut c_void, *mut c_void)>,
    leave: Option<unsafe extern "C" fn(*mut c_void, *mut c_void, u32, *mut c_void)>,
    key: Option<unsafe extern "C" fn(*mut c_void, *mut c_void, u32, u32, u32, u32)>,
    modifiers: Option<unsafe extern "C" fn(*mut c_void, *mut c_void, u32, u32, u32, u32, u32)>,
    repeat_info: Option<unsafe extern "C" fn(*mut c_void, *mut c_void, i32, i32)>,
}

/// A `wl_array`, for the keys of an `enter`.
#[repr(C)]
struct WlArray {
    size: usize,
    alloc: usize,
    data: *mut c_void,
}

#[repr(C)]
struct OfferListener {
    offer: Option<unsafe extern "C" fn(*mut c_void, *mut c_void, *const c_char)>,
    source_actions: Option<unsafe extern "C" fn(*mut c_void, *mut c_void, u32)>,
    action: Option<unsafe extern "C" fn(*mut c_void, *mut c_void, u32)>,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> { m.lock().unwrap_or_else(|e| e.into_inner()) }

fn class_is(proxy: *mut c_void, name: &CStr) -> bool {
    static F: OnceLock<usize> = OnceLock::new();
    let f = real(c"wl_proxy_get_class", &F);
    if f == 0 || proxy.is_null() {
        return false;
    }
    // SAFETY: libwayland's `wl_proxy_get_class` on a live proxy; it returns its interface's name.
    let class = unsafe { std::mem::transmute::<usize, unsafe extern "C" fn(*mut c_void) -> *const c_char>(f)(proxy) };
    // SAFETY: a NUL-terminated name from the interface's static definition.
    !class.is_null() && unsafe { CStr::from_ptr(class) } == name
}

fn is_rust(proxy: *mut c_void) -> bool {
    let rust = RUST_LISTENER.load(Ordering::Relaxed);
    rust != 0 && !proxy.is_null() && listener_of(proxy) == rust
}

/// Binds Rune's data device on `display` for GDK to share; call right before `gtk::init`.
pub fn share_data_device(display: *mut c_void) {
    if RUNE_DEVICE.load(Ordering::Acquire).is_null() {
        let device = rune::wayland_data::share_data_device(display).unwrap_or(null_mut());
        RUNE_DEVICE.store(device, Ordering::Release);
    }
    if RUNE_PRIMARY.load(Ordering::Acquire).is_null() {
        let device = rune::wayland_data::share_primary_device(display).unwrap_or(null_mut());
        RUNE_PRIMARY.store(device, Ordering::Release);
    }
}

/// A wrapper of `proxy` (`wl_proxy_create_wrapper`), or null.
fn wrapper_of(proxy: *mut c_void) -> *mut c_void {
    static F: OnceLock<usize> = OnceLock::new();
    let f = real(c"wl_proxy_create_wrapper", &F);
    if f == 0 || proxy.is_null() {
        return null_mut();
    }
    // SAFETY: libwayland's `wl_proxy_create_wrapper` on a live proxy of Rune's.
    unsafe { std::mem::transmute::<usize, unsafe extern "C" fn(*mut c_void) -> *mut c_void>(f)(proxy) }
}

fn destroy_wrapper(wrapper: *mut c_void) {
    static F: OnceLock<usize> = OnceLock::new();
    let f = real(c"wl_proxy_wrapper_destroy", &F);
    if f != 0 {
        // SAFETY: a wrapper this made; nothing uses it after.
        unsafe { std::mem::transmute::<usize, unsafe extern "C" fn(*mut c_void)>(f)(wrapper) };
    }
}

/// Offered every request GDK (or any C caller) makes that creates or destroys an object; answers
/// GDK's `get_data_device` with a wrapper of Rune's device, and its destroying that wrapper or an
/// offer Rune handed it (which Rune destroys). Returns nonzero when it answered, with `*out`.
///
/// # Safety
/// Called by `native/wl_marshal.c` with a live proxy and its request's interface (or null).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn stella_wl_request(proxy: *mut c_void, opcode: u32, interface: *const *const c_char, flags: u32, out: *mut *mut c_void) -> i32 {
    if flags & WL_MARSHAL_FLAG_DESTROY != 0 {
        let gdk = GDK_DEVICE.load(Ordering::Acquire);
        if !gdk.is_null() && proxy == gdk {
            GDK_DEVICE.store(null_mut(), Ordering::Release);
            *lock(&GDK_DEVICE_LISTENER) = (0, 0);
            rune::wayland_data::set_data_tap(None);
            destroy_wrapper(proxy);
            // SAFETY: `out` is the shim's own slot.
            unsafe { *out = null_mut() };
            return 1;
        }
        let handed = {
            let mut offers = lock(&OFFERS);
            let at = offers.iter().position(|o| o.0 == proxy as usize);
            at.map(|i| offers.swap_remove(i)).is_some()
        };
        if handed {
            rune::wayland_data::release_tapped_offer(proxy);
            // SAFETY: as above.
            unsafe { *out = null_mut() };
            return 1;
        }
        let primary = GDK_PRIMARY.load(Ordering::Acquire);
        if !primary.is_null() && proxy == primary {
            GDK_PRIMARY.store(null_mut(), Ordering::Release);
            *lock(&GDK_PRIMARY_LISTENER) = (0, 0);
            rune::wayland_data::set_primary_tap(None);
            destroy_wrapper(proxy);
            // SAFETY: as above.
            unsafe { *out = null_mut() };
            return 1;
        }
        // A primary-selection offer is Rune's, which destroys it when the next replaces it.
        if is_rust(proxy) && class_is(proxy, c"zwp_primary_selection_offer_v1") {
            lock(&PRIMARY_OFFERS).retain(|o| o.0 != proxy as usize);
            // SAFETY: as above.
            unsafe { *out = null_mut() };
            return 1;
        }
        return 0;
    }
    // SAFETY: a `wl_interface` begins with its NUL-terminated name.
    let creates_primary = opcode == 1 && !interface.is_null() && unsafe { CStr::from_ptr(*interface) } == c"zwp_primary_selection_device_v1";
    if creates_primary && class_is(proxy, c"zwp_primary_selection_device_manager_v1") && !is_rust(proxy) {
        let device = RUNE_PRIMARY.load(Ordering::Acquire);
        if device.is_null() || !GDK_PRIMARY.load(Ordering::Acquire).is_null() {
            return 0;
        }
        let wrapper = wrapper_of(device);
        if wrapper.is_null() {
            return 0;
        }
        GDK_PRIMARY.store(wrapper, Ordering::Release);
        // SAFETY: as above.
        unsafe { *out = wrapper };
        return 1;
    }
    // SAFETY: a `wl_interface` begins with its NUL-terminated name.
    let creates_device = opcode == 1 && !interface.is_null() && unsafe { CStr::from_ptr(*interface) } == c"wl_data_device";
    if !creates_device || !class_is(proxy, c"wl_data_device_manager") || is_rust(proxy) {
        return 0;
    }
    let device = RUNE_DEVICE.load(Ordering::Acquire);
    if device.is_null() || !GDK_DEVICE.load(Ordering::Acquire).is_null() {
        return 0;
    }
    let wrapper = wrapper_of(device);
    if wrapper.is_null() {
        return 0;
    }
    GDK_DEVICE.store(wrapper, Ordering::Release);
    // SAFETY: as above.
    unsafe { *out = wrapper };
    1
}

/// GDK listens to its device (Rune's, wrapped) and to the offers Rune hands it here: Rune's
/// device and offers have wayland-rs's dispatcher, so GDK's listeners are kept and called by the
/// tap ([`GdkTap`]).
///
/// # Safety
/// As libwayland's `wl_proxy_add_listener`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wl_proxy_add_listener(proxy: *mut c_void, implementation: *const c_void, data: *mut c_void) -> i32 {
    if !proxy.is_null() {
        if proxy == GDK_DEVICE.load(Ordering::Acquire) {
            *lock(&GDK_DEVICE_LISTENER) = (implementation as usize, data as usize);
            rune::wayland_data::set_data_tap(Some(Box::new(GdkTap::default())));
            return 0;
        }
        if is_rust(proxy) && class_is(proxy, c"wl_data_offer") {
            let mut offers = lock(&OFFERS);
            offers.retain(|o| o.0 != proxy as usize);
            offers.push((proxy as usize, implementation as usize, data as usize));
            return 0;
        }
        if class_is(proxy, c"wl_keyboard") && !is_rust(proxy) && GDK_KEYBOARD.compare_exchange(null_mut(), proxy, Ordering::AcqRel, Ordering::Acquire).is_ok() {
            *lock(&GDK_KEYBOARD_LISTENER) = (implementation as usize, data as usize);
            static F: OnceLock<usize> = OnceLock::new();
            let f = real(c"wl_proxy_add_listener", &F);
            if f == 0 {
                return -1;
            }
            // SAFETY: libwayland's own `wl_proxy_add_listener`, with a listener that lives forever.
            return unsafe {
                std::mem::transmute::<usize, unsafe extern "C" fn(*mut c_void, *const c_void, *mut c_void) -> i32>(f)(proxy, (&raw const KEYBOARD_FORWARD).cast(), data)
            };
        }
        if proxy == GDK_PRIMARY.load(Ordering::Acquire) {
            *lock(&GDK_PRIMARY_LISTENER) = (implementation as usize, data as usize);
            rune::wayland_data::set_primary_tap(Some(Box::new(GdkPrimaryTap)));
            return 0;
        }
        if is_rust(proxy) && class_is(proxy, c"zwp_primary_selection_offer_v1") {
            let mut offers = lock(&PRIMARY_OFFERS);
            offers.retain(|o| o.0 != proxy as usize);
            if offers.len() >= PRIMARY_OFFERS_KEPT {
                offers.remove(0);
            }
            offers.push((proxy as usize, implementation as usize, data as usize));
            return 0;
        }
    }
    static F: OnceLock<usize> = OnceLock::new();
    let f = real(c"wl_proxy_add_listener", &F);
    if f == 0 {
        return -1;
    }
    // SAFETY: libwayland's own `wl_proxy_add_listener`.
    unsafe { std::mem::transmute::<usize, unsafe extern "C" fn(*mut c_void, *const c_void, *mut c_void) -> i32>(f)(proxy, implementation, data) }
}

/// Calls GDK's listeners with what Rune hands it.
#[derive(Default)]
struct GdkTap {
    /// Where GDK thinks the window the drag is over sits ([`Child::set_bounds`] moves it): GTK
    /// takes a drag's surface coordinates for root ones and subtracts it, so they come with it.
    at: (f64, f64),
}

/// The position GDK holds for the window of `surface`, one of its own.
fn gdk_position(surface: *mut c_void) -> (f64, f64) {
    static F: OnceLock<usize> = OnceLock::new();
    let f = real(c"wl_proxy_get_user_data", &F);
    if f == 0 || surface.is_null() {
        return (0.0, 0.0);
    }
    // SAFETY: libwayland's own `wl_proxy_get_user_data` on a live GDK surface: its `GdkWindow`.
    let window = unsafe { std::mem::transmute::<usize, unsafe extern "C" fn(*mut c_void) -> *mut c_void>(f)(surface) };
    // SAFETY: GDK keeps its window as its surfaces' user data; checked before use.
    if window.is_null() || unsafe { glib::gobject_ffi::g_type_check_instance_is_a(window.cast(), gdk::ffi::gdk_window_get_type()) } == 0 {
        return (0.0, 0.0);
    }
    let (mut x, mut y) = (0, 0);
    // SAFETY: a live `GdkWindow`, on the UI thread.
    unsafe { gdk::ffi::gdk_window_get_position(window.cast(), &mut x, &mut y) };
    (f64::from(x), f64::from(y))
}

fn fixed(v: f64) -> i32 { (v * 256.0).round() as i32 }

impl rune::wayland_data::DataTap for GdkTap {
    fn claims(&mut self, surface: *mut c_void) -> bool {
        !surface.is_null() && RUST_LISTENER.load(Ordering::Relaxed) != 0 && !is_rust(surface)
    }

    fn event(&mut self, event: rune::wayland_data::DataTapEvent<'_>) {
        use rune::wayland_data::DataTapEvent as E;
        let (listener, data) = *lock(&GDK_DEVICE_LISTENER);
        let device = GDK_DEVICE.load(Ordering::Acquire);
        if listener == 0 || device.is_null() {
            return;
        }
        let data = data as *mut c_void;
        // SAFETY: GDK's own `wl_data_device_listener`, static in GDK.
        let l = unsafe { &*(listener as *const DeviceListener) };
        let offer_listener = |offer: *mut c_void| {
            lock(&OFFERS).iter().find(|o| o.0 == offer as usize).map(|o| (o.1 as *const OfferListener, o.2 as *mut c_void))
        };
        // SAFETY: GDK's listeners, called as libwayland would with the device it holds and live
        // proxies (the surface and the offers Rune hands it), on the UI thread.
        unsafe {
            match event {
                E::DataOffer(offer) => { if let Some(f) = l.data_offer { f(data, device, offer) } }
                E::Mime(offer, mime) => {
                    if let (Some((ol, od)), Ok(mime)) = (offer_listener(offer), std::ffi::CString::new(mime))
                        && let Some(f) = (*ol).offer
                    {
                        f(od, offer, mime.as_ptr());
                    }
                }
                E::SourceActions(offer, actions) => {
                    if let Some((ol, od)) = offer_listener(offer) && let Some(f) = (*ol).source_actions { f(od, offer, actions) }
                }
                E::Action(offer, action) => {
                    if let Some((ol, od)) = offer_listener(offer) && let Some(f) = (*ol).action { f(od, offer, action) }
                }
                E::Enter { serial, surface, x, y, offer } => {
                    self.at = gdk_position(surface);
                    let (dx, dy) = self.at;
                    if let Some(f) = l.enter { f(data, device, serial, surface, fixed(x + dx), fixed(y + dy), offer) }
                }
                E::Motion { time, x, y } => {
                    let (dx, dy) = self.at;
                    if let Some(f) = l.motion { f(data, device, time, fixed(x + dx), fixed(y + dy)) }
                }
                E::Leave => { if let Some(f) = l.leave { f(data, device) } }
                E::Drop => { if let Some(f) = l.drop { f(data, device) } }
                E::Selection(offer) => {
                    // GDK frees its record of the offer it holds when told it again.
                    static HELD: AtomicUsize = AtomicUsize::new(0);
                    if HELD.swap(offer as usize, Ordering::AcqRel) != offer as usize
                        && let Some(f) = l.selection
                    {
                        f(data, device, offer)
                    }
                }
            }
        }
    }
}

/// Calls GDK's primary-selection listeners with what Rune tells it.
struct GdkPrimaryTap;

impl rune::wayland_data::PrimaryTap for GdkPrimaryTap {
    fn event(&mut self, event: rune::wayland_data::PrimaryTapEvent<'_>) {
        use rune::wayland_data::PrimaryTapEvent as E;
        let (listener, data) = *lock(&GDK_PRIMARY_LISTENER);
        let device = GDK_PRIMARY.load(Ordering::Acquire);
        if listener == 0 || device.is_null() {
            return;
        }
        let data = data as *mut c_void;
        // SAFETY: GDK's own `zwp_primary_selection_device_v1_listener`, static in GDK.
        let l = unsafe { &*(listener as *const PrimaryDeviceListener) };
        // SAFETY: GDK's listeners, called as libwayland would with the device it holds and Rune's
        // live offers, on the UI thread.
        unsafe {
            match event {
                E::DataOffer(offer) => { if let Some(f) = l.data_offer { f(data, device, offer) } }
                E::Mime(offer, mime) => {
                    let found = lock(&PRIMARY_OFFERS).iter().find(|o| o.0 == offer as usize).map(|o| (o.1, o.2));
                    if let (Some((ol, od)), Ok(mime)) = (found, std::ffi::CString::new(mime))
                        && let Some(f) = (*(ol as *const PrimaryOfferListener)).offer
                    {
                        f(od as *mut c_void, offer, mime.as_ptr());
                    }
                }
                E::Selection(offer) => { if let Some(f) = l.selection { f(data, device, offer) } }
            }
        }
    }
}

// --- GDK's keyboard focus ----------------------------------------------------------------------
//
// Keyboard focus is on the engine's toplevel, which isn't GDK's, so GDK's seat never holds it,
// and GDK drops a primary selection that comes while it doesn't: a middle-click paste would read
// nothing. Its seat holds focus on a hidden window of its own instead, whenever and for as long
// as it hears the keyboard: GDK's `wl_keyboard` hears the compositor through the forwarders
// below, which turn an `enter` on the toplevel into one on that window and follow a `leave` with
// a fresh `enter`. GTK drops what GDK then sends that window (focus changes, the keys Rune also
// hands the views), as it has no widget; the keys keep GDK's serial current for the selections
// its views set.

/// Gives GDK's seat keyboard focus on a hidden window; call once GTK has started.
pub fn hold_keyboard_focus() {
    thread_local! {
        static WINDOW: RefCell<Option<gdk::Window>> = const { RefCell::new(None) };
    }
    if !FOCUS_SURFACE.load(Ordering::Acquire).is_null() {
        return;
    }
    let attr = gdk::WindowAttr { window_type: gdk::WindowType::Toplevel, width: 1, height: 1, ..Default::default() };
    let window = gdk::Window::new(None, &attr);
    // SAFETY: a live GDK Wayland window, which has its surface from its creation on.
    let surface = unsafe { gdk_wayland_window_get_wl_surface(window.as_ptr()) };
    if surface.is_null() {
        return;
    }
    WINDOW.with(|w| *w.borrow_mut() = Some(window));
    FOCUS_SURFACE.store(surface, Ordering::Release);
    focus_gdk(KEYBOARD_SERIAL.load(Ordering::Acquire));
}

/// Moves GDK's seat's keyboard focus onto the hidden window, leaving it first if it holds it.
fn focus_gdk(serial: u32) {
    let (listener, data) = *lock(&GDK_KEYBOARD_LISTENER);
    let keyboard = GDK_KEYBOARD.load(Ordering::Acquire);
    let surface = FOCUS_SURFACE.load(Ordering::Acquire);
    if listener == 0 || keyboard.is_null() || surface.is_null() {
        return;
    }
    // SAFETY: GDK's own `wl_keyboard_listener`, static in GDK.
    let l = unsafe { &*(listener as *const KeyboardListener) };
    let data = data as *mut c_void;
    let mut keys = WlArray { size: 0, alloc: 0, data: null_mut() };
    // SAFETY: GDK's listeners, called as libwayland would on the UI thread, with its keyboard and
    // a surface of its own.
    unsafe {
        if GDK_FOCUSED.load(Ordering::Acquire)
            && let Some(f) = l.leave
        {
            f(data, keyboard, serial, surface);
        }
        if let Some(f) = l.enter {
            f(data, keyboard, serial, surface, (&raw mut keys).cast());
        }
    }
    GDK_FOCUSED.store(true, Ordering::Release);
}

fn gdk_keyboard() -> Option<&'static KeyboardListener> {
    let (listener, _) = *lock(&GDK_KEYBOARD_LISTENER);
    // SAFETY: GDK's own `wl_keyboard_listener`, static in GDK.
    (listener != 0).then(|| unsafe { &*(listener as *const KeyboardListener) })
}

unsafe extern "C" fn keyboard_keymap(data: *mut c_void, keyboard: *mut c_void, format: u32, fd: i32, size: u32) {
    match gdk_keyboard().and_then(|l| l.keymap) {
        // SAFETY: as libwayland would call it.
        Some(f) => unsafe { f(data, keyboard, format, fd, size) },
        // SAFETY: the keymap's fd is the listener's to close.
        None => {
            // SAFETY: the keymap's fd, the listener's to close.
            unsafe { libc::close(fd) };
        }
    }
}

unsafe extern "C" fn keyboard_enter(data: *mut c_void, keyboard: *mut c_void, serial: u32, surface: *mut c_void, keys: *mut c_void) {
    KEYBOARD_SERIAL.store(serial, Ordering::Release);
    if !FOCUS_SURFACE.load(Ordering::Acquire).is_null() {
        return focus_gdk(serial);
    }
    if let Some(f) = gdk_keyboard().and_then(|l| l.enter) {
        // SAFETY: as libwayland would call it.
        unsafe { f(data, keyboard, serial, surface, keys) };
    }
}

unsafe extern "C" fn keyboard_leave(data: *mut c_void, keyboard: *mut c_void, serial: u32, surface: *mut c_void) {
    KEYBOARD_SERIAL.store(serial, Ordering::Release);
    if !FOCUS_SURFACE.load(Ordering::Acquire).is_null() {
        // Leaving stops GDK's key repeat; entering again keeps the focus.
        return focus_gdk(serial);
    }
    if let Some(f) = gdk_keyboard().and_then(|l| l.leave) {
        // SAFETY: as libwayland would call it.
        unsafe { f(data, keyboard, serial, surface) };
    }
}

unsafe extern "C" fn keyboard_key(data: *mut c_void, keyboard: *mut c_void, serial: u32, time: u32, key: u32, state: u32) {
    KEYBOARD_SERIAL.store(serial, Ordering::Release);
    if let Some(f) = gdk_keyboard().and_then(|l| l.key) {
        // SAFETY: as libwayland would call it.
        unsafe { f(data, keyboard, serial, time, key, state) };
    }
}

unsafe extern "C" fn keyboard_modifiers(data: *mut c_void, keyboard: *mut c_void, serial: u32, depressed: u32, latched: u32, locked: u32, group: u32) {
    KEYBOARD_SERIAL.store(serial, Ordering::Release);
    if let Some(f) = gdk_keyboard().and_then(|l| l.modifiers) {
        // SAFETY: as libwayland would call it.
        unsafe { f(data, keyboard, serial, depressed, latched, locked, group) };
    }
}

unsafe extern "C" fn keyboard_repeat_info(data: *mut c_void, keyboard: *mut c_void, rate: i32, delay: i32) {
    if let Some(f) = gdk_keyboard().and_then(|l| l.repeat_info) {
        // SAFETY: as libwayland would call it.
        unsafe { f(data, keyboard, rate, delay) };
    }
}

static KEYBOARD_FORWARD: KeyboardListener = KeyboardListener {
    keymap: Some(keyboard_keymap),
    enter: Some(keyboard_enter),
    leave: Some(keyboard_leave),
    key: Some(keyboard_key),
    modifiers: Some(keyboard_modifiers),
    repeat_info: Some(keyboard_repeat_info),
};

// --- Clipboard targets ---------------------------------------------------------------------------

type TargetsReceived = unsafe extern "C" fn(*mut c_void, *mut c_void, i32, *mut c_void);

struct TargetsRequest {
    callback: TargetsReceived,
    data: *mut c_void,
}

unsafe extern "C" fn targets_received(clipboard: *mut c_void, atoms: *mut c_void, count: i32, request: *mut c_void) {
    // SAFETY: the request `gtk_clipboard_request_targets` boxed, which GTK answers once.
    let request = unsafe { Box::from_raw(request.cast::<TargetsRequest>()) };
    let count = if atoms.is_null() { 0 } else { count.max(0) };
    // SAFETY: the caller's callback, with what GTK answered.
    unsafe { (request.callback)(clipboard, atoms, count, request.data) };
}

/// GTK answers a targets request that fails (an empty selection) with no targets and a count of
/// -1, which WebKit's `Clipboard::formats` reads as that many (a crash on a middle-click into a
/// text field with nothing selected anywhere, or a paste with the clipboard empty): it gets a
/// count of 0 from here.
///
/// # Safety
/// As GTK's `gtk_clipboard_request_targets`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gtk_clipboard_request_targets(clipboard: *mut c_void, callback: Option<TargetsReceived>, data: *mut c_void) {
    static F: OnceLock<usize> = OnceLock::new();
    let f = real(c"gtk_clipboard_request_targets", &F);
    if f == 0 {
        return;
    }
    // SAFETY: GTK's own `gtk_clipboard_request_targets`.
    let request_targets = unsafe { std::mem::transmute::<usize, unsafe extern "C" fn(*mut c_void, Option<TargetsReceived>, *mut c_void)>(f) };
    let Some(callback) = callback else {
        // SAFETY: as the caller asked.
        return unsafe { request_targets(clipboard, None, data) };
    };
    let request = Box::into_raw(Box::new(TargetsRequest { callback, data }));
    // SAFETY: GTK calls `targets_received` once with the request.
    unsafe { request_targets(clipboard, Some(targets_received), request.cast()) };
}

// --- Subsurfaces -------------------------------------------------------------------------------

struct State;

impl Dispatch<wl_registry::WlRegistry, GlobalListContents> for State {
    fn event(_: &mut Self, _: &wl_registry::WlRegistry, _: wl_registry::Event, _: &GlobalListContents, _: &Connection, _: &QueueHandle<Self>) {}
}
impl Dispatch<WlSubcompositor, ()> for State {
    fn event(_: &mut Self, _: &WlSubcompositor, _: <WlSubcompositor as Proxy>::Event, _: &(), _: &Connection, _: &QueueHandle<Self>) {}
}
impl Dispatch<WlSubsurface, ()> for State {
    fn event(_: &mut Self, _: &WlSubsurface, _: <WlSubsurface as Proxy>::Event, _: &(), _: &Connection, _: &QueueHandle<Self>) {}
}

/// The subcompositor, on a queue of the engine's own on winit's display.
struct Wl {
    conn: Connection,
    queue: EventQueue<State>,
    subcompositor: WlSubcompositor,
}

thread_local! {
    /// Never dropped: at exit thread-local destructors run after winit has closed the
    /// display, and destroying these proxies then would touch freed memory.
    static WL: std::mem::ManuallyDrop<RefCell<Option<Wl>>> = const { std::mem::ManuallyDrop::new(RefCell::new(None)) };
}

fn with_wl<R>(display: *mut c_void, f: impl FnOnce(&Wl) -> R) -> Option<R> {
    // `try_with`: views still open at exit may drop while thread-locals are torn down.
    WL.try_with(|w| {
        let mut w = w.borrow_mut();
        if w.is_none() {
            if display.is_null() {
                return None;
            }
            // SAFETY: winit's display lives as long as the event loop, and the engine's views
            // (which alone use this) close before it.
            let backend = unsafe { Backend::from_foreign_display(display.cast()) };
            let conn = Connection::from_backend(backend);
            let (globals, queue) = registry_queue_init::<State>(&conn).ok()?;
            let subcompositor = globals.bind::<WlSubcompositor, _, _>(&queue.handle(), 1..=1, ()).ok()?;
            *w = Some(Wl { conn, queue, subcompositor });
        }
        let wl = w.as_mut()?;
        let _ = wl.queue.dispatch_pending(&mut State);
        Some(f(wl))
    })
    .ok()
    .flatten()
}

/// A wl_surface proxy on the engine's connection for a surface another library made.
fn surface(conn: &Connection, ptr: *mut c_void) -> Option<WlSurface> {
    // SAFETY: `ptr` is a live wl_surface proxy on this display.
    let id = unsafe { ObjectId::from_ptr(WlSurface::interface(), ptr.cast()) }.ok()?;
    WlSurface::from_id(conn, id).ok()
}

/// What of a view shows, in its own logical coordinates: its pixels outside are cleared and the
/// pointer passes through outside `input`.
#[derive(Default)]
struct Mask {
    /// Device-pixel rows that show, at `scale` pixels a point; `None` when all of it shows.
    shows: Option<(Vec<[i32; 4]>, f64)>,
}

/// A view's GTK window as a subsurface of the engine window's surface. Before its window has a
/// surface (a hidden window, or a background one, which never has one on Linux) a shown view is
/// mapped without a role: the compositor shows nothing, and WebKit runs the page as visible (GDK
/// places a surface on no output on the nearest monitor).
pub struct Child {
    window: gtk::Window,
    display: Cell<*mut c_void>,
    parent: Cell<*mut c_void>,
    sub: RefCell<Option<WlSubsurface>>,
    at: Cell<(i32, i32)>,
    size: Cell<(i32, i32)>,
    shown: Cell<bool>,
    mask: Rc<RefCell<Mask>>,
    fill: Rc<Cell<Option<[f64; 4]>>>,
}

impl Child {
    /// A GTK window to build a view in, for the engine window `parent` (its wl_surface, or null
    /// while it has none) on `display`, filled with `background` until the page draws.
    pub fn new(display: *mut c_void, parent: *mut c_void, background: Option<[u8; 4]>) -> (Self, gtk::Box) {
        let window = gtk::Window::new(gtk::WindowType::Popup);
        if let Some(visual) = WidgetExt::screen(&window).and_then(|s| s.rgba_visual()) {
            window.set_visual(Some(&visual));
        }
        window.set_app_paintable(true);
        let mask: Rc<RefCell<Mask>> = Rc::default();
        let fill_cell: Rc<Cell<Option<[f64; 4]>>> = Rc::new(Cell::new(background.map(|c| c.map(|v| f64::from(v) / 255.0))));
        let fill = fill_cell.clone();
        // Before the view draws: its page colour, which shows until WebKit's first frame.
        window.connect_draw(move |_, cr| {
            match fill.get() {
                Some([r, g, b, _]) => cr.set_source_rgb(r, g, b),
                None => cr.set_source_rgba(0.0, 0.0, 0.0, 0.0),
            }
            cr.set_operator(gtk::cairo::Operator::Source);
            let _ = cr.paint();
            cr.set_operator(gtk::cairo::Operator::Over);
            glib::Propagation::Proceed
        });
        // After it drew: what doesn't show is cleared.
        let m = mask.clone();
        window.connect_local("draw", true, move |args| {
            if let Some(cr) = args.get(1).and_then(|v| v.get::<gtk::cairo::Context>().ok()) {
                clear_outside(&cr, &m.borrow());
            }
            if let Some(w) = args.first().and_then(|v| v.get::<gtk::Window>().ok()) {
                clear_outside_gl(&w, &m.borrow());
            }
            Some(false.to_value())
        });
        let vbox = gtk::Box::new(gtk::Orientation::Vertical, 0);
        window.add(&vbox);
        window.realize();
        if let Some(gw) = window.window() {
            // SAFETY: the window is realized and not yet shown, as GDK requires.
            unsafe { gdk_wayland_window_set_use_custom_surface(gw.as_ptr()) };
            gw.set_opaque_region(None);
        }
        (Self { window, display: Cell::new(display), parent: Cell::new(parent), fill: fill_cell, sub: RefCell::new(None), at: Cell::new((0, 0)), size: Cell::new((1, 1)), shown: Cell::new(false), mask }, vbox)
    }

    pub fn window(&self) -> &gtk::Window { &self.window }

    /// The colour under the page, until it draws.
    pub fn set_background(&self, color: Option<[u8; 4]>) {
        self.fill.set(color.map(|c| c.map(|v| f64::from(v) / 255.0)));
        self.window.queue_draw();
    }

    /// The engine window surface the view belongs to (a remounted window, or its window's first
    /// surface): it takes its place there when it next shows.
    /// Whether it changed: the view is hidden until it shows again.
    pub fn set_parent(&self, display: *mut c_void, parent: *mut c_void) -> bool {
        if self.parent.get() == parent {
            return false;
        }
        self.set_visible(false);
        self.display.set(display);
        self.parent.set(parent);
        true
    }

    /// Places the view at `(x, y)` in the engine window's logical coordinates, `w`×`h`; whether
    /// its subsurface moved, which the engine surface's next commit applies.
    pub fn set_bounds(&self, x: i32, y: i32, w: i32, h: i32) -> bool {
        let (w, h) = (w.max(1), h.max(1));
        if self.size.get() != (w, h) {
            self.size.set((w, h));
            self.window.resize(w, h);
            if let Some(gw) = self.window.window() {
                gw.resize(w, h);
            }
            self.window.size_allocate(&gtk::Allocation::new(0, 0, w, h));
        }
        if self.at.get() != (x, y) {
            self.at.set((x, y));
            // GDK's notion of where the window is: GTK's input method places its candidates
            // from it, relative to the surface that has keyboard focus (the engine's).
            self.window.move_(x, y);
            if let Some(sub) = self.sub.borrow().as_ref() {
                sub.set_position(x, y);
                self.flush();
                return true;
            }
        }
        false
    }

    /// Moves the view to `(x, y)` in the engine window's logical coordinates, which the engine
    /// surface's next commit applies.
    pub fn move_to(&self, x: i32, y: i32) {
        if self.at.get() == (x, y) {
            return;
        }
        self.at.set((x, y));
        self.window.move_(x, y);
        if let Some(sub) = self.sub.borrow().as_ref() {
            sub.set_position(x, y);
        }
    }

    /// Shows or hides the view: its surface takes the subsurface role, or gives it back, which
    /// unmaps it at once. A shown view appears with the engine surface's next commit.
    pub fn set_visible(&self, visible: bool) {
        if self.shown.get() == visible {
            return;
        }
        self.shown.set(visible);
        if visible {
            if !self.window.is_visible() {
                self.window.show_all();
            }
            if self.parent.get().is_null() {
                return;
            }
            let Some(gw) = self.window.window() else { return };
            // SAFETY: a realized custom-surface window; its wl_surface lives while it is realized.
            let ptr = unsafe { gdk_wayland_window_get_wl_surface(gw.as_ptr()) };
            if ptr.is_null() {
                return;
            }
            let (x, y) = self.at.get();
            let sub = with_wl(self.display.get(), |wl| {
                let child = surface(&wl.conn, ptr)?;
                let parent = surface(&wl.conn, self.parent.get())?;
                let sub = wl.subcompositor.get_subsurface(&child, &parent, &wl.queue.handle(), ());
                sub.set_desync();
                sub.set_position(x, y);
                Some(sub)
            })
            .flatten();
            *self.sub.borrow_mut() = sub;
            self.window.queue_draw();
        } else if let Some(sub) = self.sub.borrow_mut().take() {
            sub.destroy();
        }
        self.flush();
    }

    fn flush(&self) {
        with_wl(self.display.get(), |wl| {
            let _ = wl.conn.flush();
        });
    }

    /// What of the view shows: device-pixel rows at `scale` pixels a point, relative to the
    /// view, or `None` for all of it; the pointer passes through elsewhere and over `pass`.
    pub fn set_mask(&self, shows: Option<(Vec<[i32; 4]>, f64)>, input: Option<Vec<[i32; 4]>>) {
        self.mask.borrow_mut().shows = shows;
        if let Some(gw) = self.window.window() {
            match input {
                None => gw.input_shape_combine_region(&gtk::cairo::Region::create_rectangle(&gtk::cairo::RectangleInt::new(0, 0, i32::MAX / 2, i32::MAX / 2)), 0, 0),
                Some(rows) => {
                    let region = gtk::cairo::Region::create();
                    for r in rows {
                        let _ = region.union_rectangle(&gtk::cairo::RectangleInt::new(r[0], r[1], r[2], r[3]));
                    }
                    gw.input_shape_combine_region(&region, 0, 0);
                }
            }
        }
        self.window.queue_draw();
    }
}

impl Drop for Child {
    fn drop(&mut self) {
        if let Some(sub) = self.sub.borrow_mut().take() {
            sub.destroy();
            self.flush();
        }
        // SAFETY: the window is ours; GTK frees it and its surface.
        unsafe { self.window.destroy() };
    }
}

/// Clears the window's pixels outside what shows, so the engine's surface shows through there.
fn clear_outside(cr: &gtk::cairo::Context, mask: &Mask) {
    let Some((rows, scale)) = &mask.shows else { return };
    let _ = cr.save();
    cr.set_operator(gtk::cairo::Operator::Clear);
    cr.set_fill_rule(gtk::cairo::FillRule::EvenOdd);
    let (x0, y0, x1, y1) = cr.clip_extents().unwrap_or((0.0, 0.0, 1e6, 1e6));
    cr.rectangle(x0, y0, x1 - x0, y1 - y0);
    for r in rows {
        cr.rectangle(f64::from(r[0]) / scale, f64::from(r[1]) / scale, f64::from(r[2]) / scale, f64::from(r[3]) / scale);
    }
    let _ = cr.fill();
    let _ = cr.restore();
}

/// The same in GL: the page WebKit drew with GL (`gdk_cairo_draw_from_gl`) is already in the
/// window's framebuffer, where GDK never composites cairo drawing over it, so what doesn't show is
/// cleared there too, on GDK's own context for this window's paint.
fn clear_outside_gl(window: &gtk::Window, mask: &Mask) {
    use gtk::prelude::WidgetExt;
    let Some((rows, _)) = &mask.shows else { return };
    let Some(gw) = window.window() else { return };
    let Some(ctx) = gdk::GLContext::current() else { return };
    if ctx.window().as_ref() != Some(&gw) {
        return;
    }
    let Some(gl) = Gl::get() else { return };
    let k = gw.scale_factor();
    let (w, h) = (gw.width() * k, gw.height() * k);
    let holes = gtk::cairo::Region::create_rectangle(&gtk::cairo::RectangleInt::new(0, 0, w, h));
    for r in rows {
        let _ = holes.subtract_rectangle(&gtk::cairo::RectangleInt::new(r[0], r[1], r[2], r[3]));
    }
    if holes.is_empty() {
        return;
    }
    // SAFETY: GL calls on the current context, GDK's paint context for this window, inside its
    // paint; the state touched is put back.
    unsafe {
        let mut clear = [0f32; 4];
        (gl.get_floatv)(GL_COLOR_CLEAR_VALUE, clear.as_mut_ptr());
        let scissor = (gl.is_enabled)(GL_SCISSOR_TEST) != 0;
        let mut fbo = 0i32;
        (gl.get_integerv)(GL_FRAMEBUFFER_BINDING, &mut fbo);
        (gl.bind_framebuffer)(GL_FRAMEBUFFER, 0);
        (gl.enable)(GL_SCISSOR_TEST);
        (gl.clear_color)(0.0, 0.0, 0.0, 0.0);
        for i in 0..holes.num_rectangles() {
            let q = holes.rectangle(i);
            (gl.scissor)(q.x(), h - q.y() - q.height(), q.width(), q.height());
            (gl.clear)(GL_COLOR_BUFFER_BIT);
        }
        (gl.clear_color)(clear[0], clear[1], clear[2], clear[3]);
        if !scissor {
            (gl.disable)(GL_SCISSOR_TEST);
        }
        (gl.bind_framebuffer)(GL_FRAMEBUFFER, fbo as u32);
    }
}

const GL_SCISSOR_TEST: u32 = 0x0C11;
const GL_COLOR_CLEAR_VALUE: u32 = 0x0C22;
const GL_COLOR_BUFFER_BIT: u32 = 0x4000;
const GL_FRAMEBUFFER: u32 = 0x8D40;
const GL_FRAMEBUFFER_BINDING: u32 = 0x8CA6;

/// The GL calls `clear_outside_gl` makes, through libepoxy (GTK's GL loader, already loaded).
struct Gl {
    get_floatv: unsafe extern "C" fn(u32, *mut f32),
    get_integerv: unsafe extern "C" fn(u32, *mut i32),
    is_enabled: unsafe extern "C" fn(u32) -> u8,
    enable: unsafe extern "C" fn(u32),
    disable: unsafe extern "C" fn(u32),
    bind_framebuffer: unsafe extern "C" fn(u32, u32),
    clear_color: unsafe extern "C" fn(f32, f32, f32, f32),
    scissor: unsafe extern "C" fn(i32, i32, i32, i32),
    clear: unsafe extern "C" fn(u32),
}

impl Gl {
    fn get() -> Option<&'static Gl> {
        static GL: std::sync::OnceLock<Option<Gl>> = std::sync::OnceLock::new();
        GL.get_or_init(|| {
            // libepoxy exports each GL function as a pointer variable (`epoxy_glClear`), which
            // resolves the context's real function on first call.
            fn f<T: Copy>(name: &str) -> Option<T> {
                let c = std::ffi::CString::new(format!("epoxy_{name}")).ok()?;
                // SAFETY: looking up a symbol; a found one is libepoxy's pointer variable.
                let var = unsafe { libc::dlsym(libc::RTLD_DEFAULT, c.as_ptr()) };
                if var.is_null() {
                    return None;
                }
                // SAFETY: the variable holds a function pointer of `T`'s signature.
                Some(unsafe { std::mem::transmute_copy::<*const c_void, T>(&*(var as *const *const c_void)) })
            }
            Some(Gl {
                get_floatv: f("glGetFloatv")?,
                get_integerv: f("glGetIntegerv")?,
                is_enabled: f("glIsEnabled")?,
                enable: f("glEnable")?,
                disable: f("glDisable")?,
                bind_framebuffer: f("glBindFramebuffer")?,
                clear_color: f("glClearColor")?,
                scissor: f("glScissor")?,
                clear: f("glClear")?,
            })
        })
        .as_ref()
    }
}

// --- Keys and focus ----------------------------------------------------------------------------

fn time() -> u32 { (glib::monotonic_time() / 1000) as u32 }

/// Keeps a GTK pop-up `window` (a menu WebKit builds and opens itself) off the screen: a window
/// GDK can't place beside a subsurface would otherwise open as a toplevel of its own. Its surface
/// gets no role, so nothing shows it.
pub fn never_shown(window: &gtk::Window) {
    use gtk::prelude::WidgetExt;
    if window.is_visible() {
        return;
    }
    window.realize();
    if let Some(gw) = window.window() {
        // SAFETY: the window is realized and not yet shown, as GDK requires.
        unsafe { gdk_wayland_window_set_use_custom_surface(gw.as_ptr()) };
    }
}

/// A focus change on the view's GTK window, as the system would send one.
pub fn focus_change(window: &gtk::Window, focused: bool) {
    let Some(gw) = window.window() else { return };
    if window.is_active() == focused {
        return;
    }
    // SAFETY: an event made here on the window's own GdkWindow (referenced for the event, which
    // unrefs it when freed), dispatched synchronously on GTK's thread and freed after.
    unsafe {
        use glib::translate::ToGlibPtr;
        let e = gdk::ffi::gdk_event_new(gdk::ffi::GDK_FOCUS_CHANGE);
        let f = &mut (*e).focus_change;
        f.window = gw.to_glib_full();
        f.in_ = i16::from(focused);
        if let Some(kb) = gw.display().default_seat().and_then(|s| s.keyboard()) {
            gdk::ffi::gdk_event_set_device(e, kb.to_glib_none().0);
        }
        gtk::ffi::gtk_main_do_event(e);
        gdk::ffi::gdk_event_free(e);
    }
}

/// A key of the engine window, handed to the view's GTK window as GDK would deliver it.
pub fn key(window: &gtk::Window, k: &rune::RawKey) {
    let Some(code) = k.scancode else { return };
    let Some(gw) = window.window() else { return };
    let display = gw.display();
    let Some(keymap) = gdk::Keymap::for_display(&display) else { return };
    let hw = code + 8;
    // The held modifiers as the engine saw them, in order with this key; the lock states (Caps,
    // Num) from GDK's keyboard state, which only they can't race.
    use gdk::ModifierType as M;
    let locks = M::from_bits_truncate(keymap.modifier_state()) & (M::LOCK_MASK | M::MOD2_MASK);
    let mut state = locks;
    for (on, bit) in [(k.shift, M::SHIFT_MASK), (k.ctrl, M::CONTROL_MASK), (k.alt, M::MOD1_MASK), (k.logo, M::SUPER_MASK | M::MOD4_MASK)] {
        if on {
            state |= bit;
        }
    }
    let Some((keyval, group, _, _)) = keymap.translate_keyboard_state(hw, state, 0) else { return };
    // Shift_L … Hyper_R and the ISO level and group keys.
    let modifier = matches!(keyval, 0xffe1..=0xffee | 0xfe01..=0xfe0f);
    // SAFETY: as in `focus_change`; the event owns its string and window reference.
    unsafe {
        use glib::translate::ToGlibPtr;
        let e = gdk::ffi::gdk_event_new(if k.pressed { gdk::ffi::GDK_KEY_PRESS } else { gdk::ffi::GDK_KEY_RELEASE });
        let m = &mut (*e).key;
        m.window = gw.to_glib_full();
        m.time = time();
        m.state = state.bits();
        m.keyval = keyval;
        m.hardware_keycode = hw as u16;
        m.group = group as u8;
        m.is_modifier = u32::from(modifier);
        let text = if k.pressed { k.text.clone().filter(|t| t.chars().all(|c| !c.is_control())).unwrap_or_default() } else { String::new() };
        m.length = text.len() as i32;
        m.string = glib::ffi::g_strndup(text.as_ptr().cast(), text.len());
        if let Some(kb) = display.default_seat().and_then(|s| s.keyboard()) {
            gdk::ffi::gdk_event_set_device(e, kb.to_glib_none().0);
            gdk::ffi::gdk_event_set_source_device(e, kb.to_glib_none().0);
        }
        gtk::ffi::gtk_main_do_event(e);
        gdk::ffi::gdk_event_free(e);
    }
}
