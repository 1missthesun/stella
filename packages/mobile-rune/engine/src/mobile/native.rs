//! What the engine asks of the app's native side, as JSON messages through the app's native
//! callback (`ffi::sme_create`): text fields to place over Rune boxes (`field`, `place`,
//! `hideField`, `fieldGone`, `setText`, `focusField`, `blurField`), web views placed the same
//! way (`web`, `webPlace`, `webHide`, `webGone`), haptics, the clipboard, the share sheet and
//! URLs. All on the main thread, during or right after a frame.

use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::c_void;

use serde_json::{Value, json};

use crate::props::Props;

pub type NativeCb = extern "C" fn(ctx: *mut c_void, json: *const u8, len: usize);

thread_local! {
    static CB: RefCell<Option<(NativeCb, usize)>> = const { RefCell::new(None) };
    /// Each field's look as last sent, so a frame only sends what changed.
    static LOOKS: RefCell<HashMap<u32, String>> = RefCell::new(HashMap::new());
    /// Each field's drawn rect in window points, as last sent.
    static RECTS: RefCell<HashMap<u32, [f32; 4]>> = RefCell::new(HashMap::new());
    /// Each field's text height as its text view last reported it.
    static HEIGHTS: RefCell<HashMap<u32, f32>> = RefCell::new(HashMap::new());
    /// Each field's element key and window, for the cover check.
    static KEYS: RefCell<HashMap<u32, (u32, String)>> = RefCell::new(HashMap::new());
    /// Fields hidden because something Rune draws covers them (a page, a drawer, a dialog).
    static COVERED: RefCell<std::collections::HashSet<u32>> = RefCell::new(Default::default());
    /// Fields whose rect changed since the last cover check: a pick reads the last presented
    /// frame, where a field that just moved wasn't yet, so they wait a frame.
    static MOVED: RefCell<std::collections::HashSet<u32>> = RefCell::new(Default::default());
    /// Each field's top-level layer (the window root's child it's drawn in) as a pick last found
    /// it. Only another layer covers a field (a page, a drawer, a dialog, the launch splash):
    /// within its own layer a pick can land on its parent while it grows or moves.
    static PATHS: RefCell<HashMap<u32, String>> = RefCell::new(HashMap::new());
    /// Consecutive cover checks that found each field covered; it hides at two.
    static VOTES: RefCell<HashMap<u32, u8>> = RefCell::new(HashMap::new());
    /// Frames left to re-check covers after a commit, since a pick reads the last presented frame.
    static RECHECK: std::cell::Cell<u8> = const { std::cell::Cell::new(0) };
    /// The placed views that are web views (`webview.rs`) rather than text fields.
    static WEBS: RefCell<std::collections::HashSet<u32>> = RefCell::new(Default::default());
    /// Web views whose box doesn't show (a hidden ancestor, clipped away): hidden whatever covers them.
    static UNSEEN: RefCell<std::collections::HashSet<u32>> = RefCell::new(Default::default());
    /// Each field's window, element key and drawn rect, which the frame writes as it draws.
    static DRAWN: RefCell<HashMap<u32, (u32, String, rune::Live<[f32; 4]>)>> = RefCell::new(HashMap::new());
    /// The opacity of each field's stand-in: its text (or placeholder) drawn by Rune, shown while
    /// the text view is hidden under something Rune draws (`input::build`).
    static STANDINS: RefCell<HashMap<u32, rune::Live<f32>>> = RefCell::new(HashMap::new());
    /// Hand-offs between a text view and its stand-in, each done at the sync after the frame
    /// numbered with it: the one taking over shows first and the other goes a frame later, so
    /// the text overlaps itself for a frame rather than blinking out.
    static HANDOFFS: RefCell<Vec<(u64, Handoff)>> = const { RefCell::new(Vec::new()) };
    /// Frames synced so far.
    static SYNCS: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
}

enum Handoff {
    /// Hide the text view: its stand-in has been drawn since.
    Hide(u32),
    /// Drop the stand-in: the text view has shown since.
    Standin(u32),
}

/// The opacity of field `n`'s stand-in, which its box draws (`input::build`).
pub fn standin(n: u32) -> rune::Live<f32> {
    STANDINS.with(|m| m.borrow_mut().entry(n).or_insert_with(|| rune::Live::new(0.0)).clone())
}

fn hand_off(h: Handoff) {
    // Two syncs on: the sync ending the frame after the one this change can first be drawn in.
    let at = SYNCS.with(|c| c.get()) + 2;
    HANDOFFS.with(|q| q.borrow_mut().push((at, h)));
    RECHECK.with(|c| c.set(c.get().max(3)));
}

fn run_handoffs() {
    let now = SYNCS.with(|c| {
        c.set(c.get() + 1);
        c.get()
    });
    let due: Vec<Handoff> = HANDOFFS.with(|q| {
        let mut q = q.borrow_mut();
        let (due, rest): (Vec<_>, Vec<_>) = q.drain(..).partition(|(at, _)| *at <= now);
        *q = rest;
        due.into_iter().map(|(_, h)| h).collect()
    });
    for h in due {
        match h {
            // Still covered (an uncover since would have dropped it): hide the text view.
            Handoff::Hide(n) => {
                if COVERED.with(|c| c.borrow().contains(&n)) {
                    send(json!({ "t": "hideField", "n": n }));
                }
            }
            Handoff::Standin(n) => {
                if !COVERED.with(|c| c.borrow().contains(&n)) {
                    STANDINS.with(|m| {
                        if let Some(l) = m.borrow().get(&n) {
                            l.set(0.0);
                        }
                    });
                }
            }
        }
    }
}

/// Builds field `n` again, so its stand-in shows the text it has now.
fn rebuild(n: u32) {
    crate::engine::with(|e| e.tree.touch(n));
    crate::engine::with(|e| {
        let d: Vec<u32> = e.tree.dirty.drain().collect();
        for w in d {
            if let Some(slot) = e.windows.get_mut(&w) {
                slot.dirty = true;
            }
        }
    });
}

/// Where the frame draws field `n`: written while it draws (`El::drawn_rect_into`), through the
/// keyboard's ride, its box growing and every spring, so [`sync`] places the text view in the
/// frame that shows the box there rather than a frame or more behind it.
pub fn drawn_rect(window: u32, n: u32, key: &str) -> rune::Live<[f32; 4]> {
    DRAWN.with(|d| {
        let mut d = d.borrow_mut();
        let e = d.entry(n).or_insert_with(|| (window, key.to_owned(), rune::Live::new([0.0; 4])));
        if e.0 != window || e.1 != key {
            e.0 = window;
            e.1 = key.to_owned();
        }
        e.2.clone()
    })
}

/// After each frame: places every field where that frame drew its box. The app applies it in
/// the same Core Animation transaction the frame presents in (its Metal layer presents with
/// the transaction), so the text never comes loose from its box.
pub fn sync() {
    run_handoffs();
    let fields: Vec<(u32, u32, String, [f32; 4])> = DRAWN.with(|d| d.borrow().iter().map(|(n, (w, k, r))| (*n, *w, k.clone(), r.get())).collect());
    for (n, window, key, r) in fields {
        if r[2] > 0.0 || r[3] > 0.0 {
            place(window, n, &key, r);
        }
    }
}

pub fn set_callback(cb: NativeCb, ctx: *mut c_void) {
    CB.with(|c| *c.borrow_mut() = Some((cb, ctx as usize)));
}

pub fn send(v: Value) {
    let line = v.to_string();
    CB.with(|c| {
        if let Some((cb, ctx)) = *c.borrow() {
            cb(ctx as *mut c_void, line.as_ptr(), line.len());
        }
    });
}

/// Padding `[top, right, bottom, left]` as style.rs applies it (pad, then px/py, then sides).
pub fn pads(p: &Props) -> [f32; 4] {
    let mut t = [0.0f32; 4];
    if let Some(v) = p.pad {
        t = [v; 4];
    }
    if let Some(v) = p.px {
        t[1] = v;
        t[3] = v;
    }
    if let Some(v) = p.py {
        t[0] = v;
        t[2] = v;
    }
    if let Some(v) = p.pt {
        t[0] = v;
    }
    if let Some(v) = p.pr {
        t[1] = v;
    }
    if let Some(v) = p.pb {
        t[2] = v;
    }
    if let Some(v) = p.pl {
        t[3] = v;
    }
    t
}

fn hex(c: Option<crate::props::C>) -> Option<String> {
    c.map(|c| c.0.hex())
}

/// The message `field` names for a text field, or its web view twin for a web view.
fn verb(n: u32, field: &'static str) -> &'static str {
    if !WEBS.with(|w| w.borrow().contains(&n)) {
        return field;
    }
    match field {
        "place" => "webPlace",
        "hideField" => "webHide",
        "fieldGone" => "webGone",
        other => other,
    }
}

/// Sends web view `n`'s page and look when they changed: its `url` or inline `html`, the script
/// run before the page's own (`preload`), the fill
/// shown under the page (while it loads, and where a transparent page shows through) and its
/// corner radius.
pub fn describe_web(n: u32, p: &Props) {
    WEBS.with(|w| w.borrow_mut().insert(n));
    let hash = |h: &String| {
        use std::hash::{Hash, Hasher};
        let mut s = std::collections::hash_map::DefaultHasher::new();
        h.hash(&mut s);
        s.finish()
    };
    let look = json!({
        "t": "web",
        "n": n,
        "id": p.id,
        "url": p.url,
        "html": p.html.as_ref().map(hash),
        "preload": p.preload.as_ref().map(hash),
        "fill": hex(p.fill),
        "transparent": p.transparent,
        "radius": p.radius,
        "label": p.label,
    })
    .to_string();
    let changed = LOOKS.with(|l| {
        let mut l = l.borrow_mut();
        if l.get(&n) == Some(&look) {
            false
        } else {
            l.insert(n, look.clone());
            true
        }
    });
    if changed {
        let mut v: Value = serde_json::from_str(&look).unwrap_or(Value::Null);
        v["html"] = json!(p.html);
        v["preload"] = json!(p.preload);
        send(v);
    }
}

/// Sends the field's look when it changed: text style, colours, placeholder, padding, kind.
pub fn describe(n: u32, p: &Props, value: &str) {
    let style = crate::text::style_of(p);
    let look = json!({
        "t": "field",
        "n": n,
        "id": p.id,
        "placeholder": p.placeholder,
        "placeholderColor": hex(p.placeholder_color),
        "color": hex(p.color),
        "caret": hex(p.caret_color),
        "size": style.size,
        "weight": p.weight,
        "family": p.family,
        "lineHeight": style.line_px(),
        "tracking": p.tracking.map(|t| t * crate::text::scale()),
        "pad": pads(p),
        "multiline": p.multiline,
        "secure": p.secure,
        "spellcheck": p.spellcheck,
        "readOnly": p.read_only,
        "autoFocus": p.auto_focus,
        "maxLines": p.max_lines,
        "minLines": p.min_lines,
        "keys": p.keys,
        "submit": p.listens("submit"),
        "align": p.text_align,
        "dir": p.dir,
        "label": p.label,
    })
    .to_string();
    let changed = LOOKS.with(|l| {
        let mut l = l.borrow_mut();
        if l.get(&n) == Some(&look) {
            false
        } else {
            l.insert(n, look.clone());
            true
        }
    });
    if changed {
        let mut v: Value = serde_json::from_str(&look).unwrap_or(Value::Null);
        v["value"] = json!(value);
        send(v);
    }
}

/// Places field `n` (element `key`) at its drawn rect (window points, as scrolled and clipped by nothing).
pub fn place(window: u32, n: u32, key: &str, r: [f32; 4]) {
    KEYS.with(|k| {
        let mut k = k.borrow_mut();
        if k.get(&n).is_none_or(|(w, old)| *w != window || old != key) {
            k.insert(n, (window, key.to_string()));
        }
    });
    let moved = RECTS.with(|m| {
        let mut m = m.borrow_mut();
        let old = m.insert(n, r);
        old.is_none_or(|o| o.iter().zip(r.iter()).any(|(a, b)| (a - b).abs() > 0.01))
    });
    if moved {
        MOVED.with(|m| m.borrow_mut().insert(n));
        if !COVERED.with(|c| c.borrow().contains(&n)) && !UNSEEN.with(|u| u.borrow().contains(&n)) {
            send(json!({ "t": verb(n, "place"), "n": n, "window": window, "rect": r }));
        }
        note_commit();
    }
}

/// Something changed on screen: check the fields' covers over the next few frames.
pub fn note_commit() {
    RECHECK.with(|c| c.set(3));
}

fn picked_is(p: &rune::Picked, key: &str) -> bool {
    if p.key() == Some(key) {
        return true;
    }
    let path = p.path();
    path.match_indices(key).any(|(i, _)| {
        let before = path[..i].chars().next_back();
        let after = path[i + key.len()..].chars().next();
        !before.is_some_and(|c| c.is_alphanumeric() || c == '-' || c == '_') && !after.is_some_and(|c| c.is_alphanumeric() || c == '-' || c == '_')
    })
}

/// A UIKit text view sits above everything Rune draws, so a field Rune covers (a page or a
/// drawer slid over it, a dialog) is hidden until it's uncovered: each frame after a change,
/// the topmost element at the field's centre must be the field.
pub fn check_covers<S: 'static>(tx: &mut rune::Tx) {
    let left = RECHECK.with(|c| c.get());
    if left == 0 {
        return;
    }
    RECHECK.with(|c| c.set(left - 1));
    tx.wake_after(std::time::Duration::from_millis(16));
    let moved: std::collections::HashSet<u32> = MOVED.with(|m| std::mem::take(&mut *m.borrow_mut()));
    if !moved.is_empty() {
        RECHECK.with(|c| c.set(c.get().max(2)));
    }
    let fields: Vec<(u32, u32, String, [f32; 4])> = KEYS.with(|k| {
        let k = k.borrow();
        RECTS.with(|r| r.borrow().iter().filter(|(n, _)| !moved.contains(n)).filter_map(|(n, rect)| k.get(n).map(|(w, key)| (*n, *w, key.clone(), *rect))).collect())
    });
    for (n, window, key, r) in fields {
        tx.element_at(r[0] + r[2] / 2.0, r[1] + r[3] / 2.0, move |_s: &mut S, picked: Option<rune::Picked>, _tx: &mut rune::Tx| {
            // The pick answers after the next layout: a field that moved meanwhile (the composer
            // riding up on the keyboard) was asked about where it no longer is. Ask again.
            if RECTS.with(|m| m.borrow().get(&n).copied()) != Some(r) {
                RECHECK.with(|c| c.set(c.get().max(2)));
                return;
            }
            let own = picked.as_ref().is_some_and(|p| picked_is(p, &key));
            let layer = |p: &rune::Picked| p.path().split('/').nth(1).unwrap_or("").to_owned();
            if let Some(p) = picked.as_ref().filter(|_| own) {
                PATHS.with(|m| m.borrow_mut().insert(n, layer(p)));
            }
            let same_layer = picked.as_ref().is_some_and(|p| PATHS.with(|m| m.borrow().get(&n).is_some_and(|l| *l == layer(p))));
            let hit = !own && !same_layer;
            let votes = VOTES.with(|v| {
                let mut v = v.borrow_mut();
                let e = v.entry(n).or_insert(0);
                *e = if hit { e.saturating_add(1) } else { 0 };
                *e
            });
            let was_covered = COVERED.with(|c| c.borrow().contains(&n));
            if hit && votes < 2 && !was_covered {
                RECHECK.with(|c| c.set(c.get().max(1)));
                return;
            }
            let covered = hit;
            let was = COVERED.with(|c| if covered { !c.borrow_mut().insert(n) } else { c.borrow_mut().remove(&n) });
            if covered == was {
                return;
            }
            if std::env::var_os("STELLA_DEBUG_COVERS").is_some() {
                eprintln!("stella-engine: field {n} ({key}) covered={covered} by {:?}", picked.as_ref().map(|p| (p.key().map(str::to_owned), p.path().to_owned())));
            }
            let web = WEBS.with(|w| w.borrow().contains(&n));
            if covered && !web {
                // The stand-in takes over under whatever covers the field (it slides, blurs and
                // fades with the page), and the text view hides once it's drawn.
                standin(n).set(1.0);
                rebuild(n);
                hand_off(Handoff::Hide(n));
                _tx.wake_after(std::time::Duration::from_millis(16));
            } else if covered {
                send(json!({ "t": verb(n, "hideField"), "n": n }));
            } else if UNSEEN.with(|u| u.borrow().contains(&n)) {
            } else if let Some(rect) = RECTS.with(|m| m.borrow().get(&n).copied()) {
                send(json!({ "t": verb(n, "place"), "n": n, "window": window, "rect": rect }));
                if !web {
                    hand_off(Handoff::Standin(n));
                    _tx.wake_after(std::time::Duration::from_millis(16));
                }
            }
        });
    }
}

pub fn webs() -> Vec<u32> {
    WEBS.with(|w| w.borrow().iter().copied().collect())
}

/// Hides web view `n` while its box doesn't show, and places it again when it does.
pub fn set_unseen(n: u32, unseen: bool) {
    let changed = UNSEEN.with(|u| if unseen { u.borrow_mut().insert(n) } else { u.borrow_mut().remove(&n) });
    if !changed {
        return;
    }
    if unseen {
        send(json!({ "t": "webHide", "n": n }));
    } else if !COVERED.with(|c| c.borrow().contains(&n))
        && let (Some((window, _)), Some(rect)) = (KEYS.with(|k| k.borrow().get(&n).cloned()), RECTS.with(|m| m.borrow().get(&n).copied()))
    {
        send(json!({ "t": "webPlace", "n": n, "window": window, "rect": rect }));
    }
}

/// Each shown web view's window and its rect (window points) as last placed.
pub fn web_rects() -> Vec<(u32, u32, [f32; 4])> {
    webs()
        .into_iter()
        .filter(|n| !COVERED.with(|c| c.borrow().contains(n)) && !UNSEEN.with(|u| u.borrow().contains(n)))
        .filter_map(|n| Some((n, KEYS.with(|k| k.borrow().get(&n).map(|(w, _)| *w))?, RECTS.with(|r| r.borrow().get(&n).copied())?)))
        .collect()
}

/// Whether web view `n`'s page is what the last frame showed at `picked` (the topmost element
/// at a touch): not where Rune draws something over the page (a button laid on it), whose
/// touches are Rune's.
pub fn web_hit(picked: Option<&rune::Picked>, n: u32) -> bool {
    let Some(key) = KEYS.with(|k| k.borrow().get(&n).map(|(_, key)| key.clone())) else { return true };
    picked.is_some_and(|p| picked_is(p, &key))
}

/// The field's node left the tree.
pub fn forget(n: u32) {
    let had = LOOKS.with(|l| l.borrow_mut().remove(&n)).is_some();
    RECTS.with(|m| m.borrow_mut().remove(&n));
    HEIGHTS.with(|h| h.borrow_mut().remove(&n));
    KEYS.with(|k| k.borrow_mut().remove(&n));
    COVERED.with(|c| c.borrow_mut().remove(&n));
    UNSEEN.with(|u| u.borrow_mut().remove(&n));
    VOTES.with(|v| v.borrow_mut().remove(&n));
    PATHS.with(|m| m.borrow_mut().remove(&n));
    MOVED.with(|m| m.borrow_mut().remove(&n));
    DRAWN.with(|d| d.borrow_mut().remove(&n));
    STANDINS.with(|m| m.borrow_mut().remove(&n));
    if had {
        send(json!({ "t": verb(n, "fieldGone"), "n": n }));
    }
    WEBS.with(|w| w.borrow_mut().remove(&n));
}

pub fn height_of(n: u32) -> Option<f32> {
    HEIGHTS.with(|h| h.borrow().get(&n).copied())
}

/// The text view's content height changed; true when the box must lay out again.
pub fn set_height(n: u32, h: f32) -> bool {
    HEIGHTS.with(|m| {
        let mut m = m.borrow_mut();
        let old = m.insert(n, h);
        old.is_none_or(|o| (o - h).abs() > 0.25)
    })
}

/// TS (or a hot swap) set the field's text.
pub fn set_text(n: u32, v: &str) {
    if n != 0 {
        send(json!({ "t": "setText", "n": n, "value": v }));
    }
}

/// The native view (a text field or a web view) placed over the element keyed `key`, for the
/// screen reader's list (`a11y`): its number, whether it is a web view, and whether it shows now
/// (something Rune draws may cover it, or its box may be out of sight).
pub fn native_for_key(key: &str) -> Option<(u32, bool, bool)> {
    let n = KEYS.with(|k| k.borrow().iter().find(|(_, (_, k))| k == key).map(|(n, _)| *n))
        .or_else(|| DRAWN.with(|d| d.borrow().iter().find(|(_, (_, k, _))| k == key).map(|(n, _)| *n)))?;
    let web = WEBS.with(|w| w.borrow().contains(&n));
    let shows = !COVERED.with(|c| c.borrow().contains(&n)) && !UNSEEN.with(|u| u.borrow().contains(&n));
    Some((n, web, shows))
}
