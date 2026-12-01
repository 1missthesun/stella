//! The phone's side of the desktop's bridge pump (`desktop-rune/engine/src/pump.rs`).
//!
//! The desktop drains the bridge from an app update when a shown window gets no frames. The
//! phone's host wakes the display link for every batch it receives, and the app drains the
//! bridge on each wake whether or not it draws, so nothing here needs to keep it moving.

/// A host batch began waiting for a poll; the phone's wake already polls it.
pub fn note_waiting() {}
