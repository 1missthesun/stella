//! WebKitGTK's own pop-ups on Linux: its context menu, `<select>` lists and tooltips are GTK
//! override-redirect windows, which only their client may place. Some compositors move and size
//! them anyway (Omarchy's floating workspaces open every new XWayland window at 1100×760 in the
//! middle of the screen), and GTK takes the size it is given: a menu becomes a screen-sized grey
//! box away from the pointer. A pop-up goes back where GTK showed it.
//!
//! The context menu keeps what a page offers in Electron's: editing, copying a link or image,
//! spelling and, with devtools, Inspect Element. Navigation (Back, Forward, Stop, Reload, opening
//! a link here or in a new window), downloads and WebKit's own extras (Copy Link with Highlight)
//! are not the page's.

use std::cell::Cell;
use std::rc::Rc;
use std::time::{Duration, Instant};

use gtk::glib::translate::{FromGlibPtrNone, IntoGlib};
use gtk::glib::{self, gobject_ffi};
use gtk::prelude::*;
use webkit2gtk::{ContextMenuAction, ContextMenuExt, ContextMenuItemExt, WebViewExt};
use wry::{WebView, WebViewExtUnix};

/// How long after a pop-up shows a move or resize it didn't ask for is the compositor placing it
/// as a new window, rather than GTK changing it.
const SETTLE: Duration = Duration::from_millis(400);

/// The geometry GTK showed a pop-up at (GDK units) and when.
type Placed = Rc<Cell<Option<([i32; 4], Instant)>>>;

const PLACED: &str = "stella-popup-placed";

/// Once, after GTK starts: every pop-up window GTK maps from then on keeps its own geometry.
pub fn install() {
    // SAFETY: on the UI thread after `gtk::init`; the hook holds no data and lives as long as the
    // process.
    unsafe {
        let map = gobject_ffi::g_signal_lookup(c"map".as_ptr(), gtk::Widget::static_type().into_glib());
        gobject_ffi::g_signal_add_emission_hook(map, 0, Some(on_map), std::ptr::null_mut(), None);
    }
}

unsafe extern "C" fn on_map(
    _: *mut gobject_ffi::GSignalInvocationHint,
    n: u32,
    params: *const gobject_ffi::GValue,
    _: glib::ffi::gpointer,
) -> glib::ffi::gboolean {
    if n > 0 {
        // SAFETY: a `map` emission's first parameter is the widget being mapped.
        let widget: glib::Object = unsafe { glib::Object::from_glib_none(gobject_ffi::g_value_get_object(params)) };
        if let Some(window) = widget.downcast_ref::<gtk::Window>().filter(|w| w.window_type() == gtk::WindowType::Popup) {
            hold(window);
        }
    }
    glib::ffi::GTRUE
}

/// The window is about to show where GTK placed it: a move or resize it didn't make in the next
/// moments goes back.
fn hold(window: &gtk::Window) {
    let Some(gdk) = window.window() else { return };
    let (x, y) = gdk.position();
    let own = [x, y, gdk.width(), gdk.height()];
    // SAFETY: only this module sets PLACED, always to a `Placed`.
    let placed = match unsafe { window.data::<Placed>(PLACED) } {
        Some(p) => unsafe { p.as_ref() }.clone(),
        None => {
            let p: Placed = Rc::new(Cell::new(None));
            let held = p.clone();
            window.connect_configure_event(move |w, ev| {
                let Some((own, since)) = held.get() else { return false };
                if since.elapsed() > SETTLE {
                    held.set(None);
                    return false;
                }
                let ((x, y), (width, height)) = (ev.position(), ev.size());
                if [x, y, width as i32, height as i32] == own {
                    return false;
                }
                if let Some(gdk) = w.window() {
                    gdk.move_resize(own[0], own[1], own[2], own[3]);
                }
                true
            });
            // SAFETY: as above.
            unsafe { window.set_data(PLACED, p.clone()) };
            p
        }
    };
    placed.set(Some((own, Instant::now())));
}

/// The page's context menu holds only what acts on the page: none when that leaves nothing.
pub fn trim_context_menu(view: &WebView) {
    view.webview().connect_context_menu(|_, menu, _, _| {
        let mut items = menu.items();
        items.retain(|item| {
            let keep = item.is_separator() || page_action(item.stock_action());
            if !keep {
                menu.remove(item);
            }
            keep
        });
        // No separator first, last, or after another.
        let mut last_kept_separator = true;
        for (i, item) in items.iter().enumerate() {
            let separator = item.is_separator();
            let trailing = items[i + 1..].iter().all(|rest| rest.is_separator());
            if separator && (last_kept_separator || trailing) {
                menu.remove(item);
            } else {
                last_kept_separator = separator;
            }
        }
        menu.n_items() == 0
    });
}

fn page_action(action: ContextMenuAction) -> bool {
    use ContextMenuAction as A;
    matches!(
        action,
        A::Copy
            | A::Cut
            | A::Paste
            | A::PasteAsPlainText
            | A::SelectAll
            | A::CopyLinkToClipboard
            | A::CopyImageToClipboard
            | A::CopyImageUrlToClipboard
            | A::CopyVideoLinkToClipboard
            | A::CopyAudioLinkToClipboard
            | A::SpellingGuess
            | A::NoGuessesFound
            | A::IgnoreSpelling
            | A::LearnSpelling
            | A::IgnoreGrammar
            | A::InspectElement
    )
}
