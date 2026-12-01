//! The TS → engine command buffer. One frame = `[u32 LE length][ops…]`; one frame is one React
//! commit, so the engine never sees half a commit.
//!
//! | op | bytes |
//! | --- | --- |
//! | 1 CREATE | id u32, type-len u8, type utf8 |
//! | 2 PROPS | id u32, len u32, JSON |
//! | 4 APPEND | parent u32, child u32 |
//! | 5 INSERT | parent u32, child u32, before u32 |
//! | 6 REMOVE | parent u32, child u32 (frees the child's subtree) |
//! | 9 COMMIT | generation u32, ack u32, t0 f64 (epoch ms), kind u8 |
//! | 10 CMD | len u32, JSON |
//! | 11 BLOB | id u32, len u32, bytes (image bytes, referenced as `blob:<id>`) |
//! | 12 FREE_BLOB | id u32 |

use std::io::Read;
use std::sync::{Arc, Mutex, mpsc};

use rune::Waker;

use crate::metrics::epoch_ms;
use crate::props::{Kind, Props};

pub enum Op {
    Create { id: u32, kind: Kind },
    Props { id: u32, props: Box<Props> },
    Append { parent: u32, child: u32 },
    Insert { parent: u32, child: u32, before: u32 },
    Remove { parent: u32, child: u32 },
    /// Ends a commit. `ack` names the input event this commit answers (0: none); `t0` is when
    /// the TS side started the work (file change seen, event received); `kind` 1 = hot swap.
    Commit { generation: u32, ack: u32, t0: f64, kind: u8 },
    Cmd(serde_json::Value),
    Blob { id: u32, bytes: std::sync::Arc<[u8]> },
    FreeBlob { id: u32 },
}

pub enum Msg {
    /// Ops of one frame, and when the bridge thread finished decoding it (epoch ms).
    Batch(Vec<Op>, f64),
}

struct Cur<'a> {
    b: &'a [u8],
    i: usize,
}

impl Cur<'_> {
    fn u8(&mut self) -> Option<u8> {
        let v = *self.b.get(self.i)?;
        self.i += 1;
        Some(v)
    }
    fn u32(&mut self) -> Option<u32> {
        let s = self.b.get(self.i..self.i + 4)?;
        self.i += 4;
        Some(u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
    }
    fn f64(&mut self) -> Option<f64> {
        let s = self.b.get(self.i..self.i + 8)?;
        self.i += 8;
        let mut a = [0u8; 8];
        a.copy_from_slice(s);
        Some(f64::from_le_bytes(a))
    }
    fn bytes(&mut self, n: usize) -> Option<&[u8]> {
        let s = self.b.get(self.i..self.i + n)?;
        self.i += n;
        Some(s)
    }
}

/// Hashes a props object's JSON with a `<vector>`'s drawing left out (its `"svg"` string, else its
/// `"paths"` array), so two sets that differ only in the drawing hash the same. 0 when it has
/// neither.
fn drawing_rest_hash(j: &[u8]) -> u64 {
    use std::hash::Hasher;
    let find = |key: &[u8]| j.windows(key.len()).position(|w| w == key).map(|at| at + key.len());
    let (start, end) = if let Some(start) = find(b"\"svg\":\"") {
        (start, string_end(j, start))
    } else if let Some(start) = find(b"\"paths\":[") {
        (start, array_end(j, start))
    } else {
        return 0;
    };
    let Some(end) = end else { return 0 };
    let mut h = std::collections::hash_map::DefaultHasher::new();
    h.write(&j[..start]);
    h.write(&j[end..]);
    h.finish().max(1)
}

/// The index of the quote closing the JSON string whose contents start at `i`.
fn string_end(j: &[u8], mut i: usize) -> Option<usize> {
    while i < j.len() {
        match j[i] {
            b'\\' => i += 2,
            b'"' => return Some(i),
            _ => i += 1,
        }
    }
    None
}

/// The index of the bracket closing the JSON array whose contents start at `i`.
fn array_end(j: &[u8], mut i: usize) -> Option<usize> {
    let mut depth = 1u32;
    while i < j.len() {
        match j[i] {
            b'"' => i = string_end(j, i + 1)?,
            b'[' | b'{' => depth += 1,
            b']' | b'}' => {
                depth -= 1;
                if depth == 0 { return Some(i); }
            }
            _ => {}
        }
        i += 1;
    }
    None
}

fn decode(frame: &[u8]) -> Vec<Op> {
    let mut c = Cur { b: frame, i: 0 };
    let mut ops = Vec::new();
    while let Some(code) = c.u8() {
        let op = match code {
            1 => {
                let (Some(id), Some(n)) = (c.u32(), c.u8()) else { break };
                let Some(t) = c.bytes(n as usize) else { break };
                Op::Create { id, kind: Kind::parse(std::str::from_utf8(t).unwrap_or("col")) }
            }
            2 => {
                let (Some(id), Some(n)) = (c.u32(), c.u32()) else { break };
                let Some(j) = c.bytes(n as usize) else { break };
                let props = serde_json::from_slice::<Props>(j).unwrap_or_else(|e| {
                    eprintln!("stella-engine: bad props for node {id}: {e}");
                    Props::default()
                });
                let mut props = Box::new(props);
                if props.svg.is_some() || props.paths.is_some() {
                    props.drawing_rest = drawing_rest_hash(j);
                }
                Op::Props { id, props }
            }
            4 => {
                let (Some(parent), Some(child)) = (c.u32(), c.u32()) else { break };
                Op::Append { parent, child }
            }
            5 => {
                let (Some(parent), Some(child), Some(before)) = (c.u32(), c.u32(), c.u32()) else { break };
                Op::Insert { parent, child, before }
            }
            6 => {
                let (Some(parent), Some(child)) = (c.u32(), c.u32()) else { break };
                Op::Remove { parent, child }
            }
            9 => {
                let (Some(generation), Some(ack), Some(t0), Some(kind)) = (c.u32(), c.u32(), c.f64(), c.u8()) else { break };
                Op::Commit { generation, ack, t0, kind }
            }
            10 => {
                let Some(n) = c.u32() else { break };
                let Some(j) = c.bytes(n as usize) else { break };
                match serde_json::from_slice(j) {
                    Ok(v) => Op::Cmd(v),
                    Err(e) => {
                        eprintln!("stella-engine: bad command: {e}");
                        continue;
                    }
                }
            }
            11 => {
                let (Some(id), Some(n)) = (c.u32(), c.u32()) else { break };
                let Some(b) = c.bytes(n as usize) else { break };
                Op::Blob { id, bytes: b.into() }
            }
            12 => {
                let Some(id) = c.u32() else { break };
                Op::FreeBlob { id }
            }
            other => {
                eprintln!("stella-engine: unknown op {other}; dropping the rest of the frame");
                break;
            }
        };
        ops.push(op);
    }
    ops
}

/// Largest frame the host sends (blobs included); anything bigger is a corrupted stream.
const MAX_FRAME: usize = 256 << 20;

// The phone's engine (mobile-rune ffi.rs) reads with this; the desktop takes the views' commands on the way.
#[allow(dead_code)]
pub fn read_loop(out: impl Read, tx: mpsc::Sender<Msg>, waker: Arc<Mutex<Option<Waker>>>) {
    read_loop_with(out, tx, waker, |_| {});
}

/// `read_loop`, with `take` running on this thread over each batch first: what it removes never
/// waits for the UI thread (a batch it empties isn't sent on).
pub fn read_loop_with(mut out: impl Read, tx: mpsc::Sender<Msg>, waker: Arc<Mutex<Option<Waker>>>, take: impl Fn(&mut Vec<Op>)) {
    let mut len = [0u8; 4];
    let mut buf = Vec::new();
    loop {
        if out.read_exact(&mut len).is_err() {
            break;
        }
        let n = u32::from_le_bytes(len) as usize;
        if n > MAX_FRAME {
            eprintln!("stella-engine: bridge frame of {n} bytes; something other than the host wrote to the bridge. Closing it.");
            break;
        }
        buf.resize(n, 0);
        if out.read_exact(&mut buf).is_err() {
            break;
        }
        let mut ops = decode(&buf);
        if !ops.is_empty() {
            take(&mut ops);
            if ops.is_empty() {
                continue;
            }
        }
        if tx.send(Msg::Batch(ops, epoch_ms())).is_err() {
            break;
        }
        if let Some(w) = waker.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
            w();
        }
        crate::pump::note_waiting();
    }
    // Disconnect wakes the UI so it can notice.
    drop(tx);
    if let Some(w) = waker.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        w();
    }
}
