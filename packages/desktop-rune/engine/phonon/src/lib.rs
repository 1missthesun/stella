//! `stella-phonon` — Custom from-scratch CPU inference engine for Phonon-2.5 (Parakeet TDT 0.6B v3 five-value).
//!
//! Zero C/C++ dependencies, zero Python, zero ONNX Runtime, zero PyTorch.
//! Compiles cleanly on Linux (x86_64, aarch64) and Windows (x86_64, aarch64).

pub mod fp16;
pub mod infer;
pub mod kernels;
pub mod mel;
pub mod model;
pub mod pool;
pub mod simd_ops;
pub mod sphn;
pub mod stream;

pub use infer::{Transcript, TranscriptWord, Workspace};
pub use kernels::CpuTier;
pub use model::PhononModel;
pub use stream::{PhononSession, SessionConfig};

use std::path::Path;
use std::sync::{Arc, Mutex};

/// High-level thread-safe engine wrapper with a pooled reusable `Workspace`.
pub struct PhononEngine {
    model: PhononModel,
    pub(crate) ws: Mutex<Workspace>,
}

impl PhononEngine {
    /// Load a Phonon-2.5 model from either:
    /// - a single compact `.sphn` file (`stella-phonon-v1`, recommended), or
    /// - an unpacked Fermion directory containing `model.fermion` + `config.json`.
    pub fn load(path: &Path, threads: Option<usize>) -> Result<Self, String> {
        let model = if path.is_file() {
            sphn::load_sphn_file(path, threads)?
        } else {
            PhononModel::load_fermion_dir(path, threads)?
        };
        Ok(Self {
            model,
            ws: Mutex::new(Workspace::new()),
        })
    }

    /// Load from a single `.sphn` file.
    pub fn load_sphn(path: &Path, threads: Option<usize>) -> Result<Self, String> {
        let model = sphn::load_sphn_file(path, threads)?;
        Ok(Self {
            model,
            ws: Mutex::new(Workspace::new()),
        })
    }

    /// Load a Phonon-2.5 model from an unpacked Fermion directory (`model.fermion` + `config.json`).
    pub fn load_fermion_dir(dir: &Path, threads: Option<usize>) -> Result<Self, String> {
        let model = PhononModel::load_fermion_dir(dir, threads)?;
        Ok(Self {
            model,
            ws: Mutex::new(Workspace::new()),
        })
    }

    pub fn tier(&self) -> CpuTier {
        self.model.tier
    }

    pub fn num_threads(&self) -> usize {
        self.model.pool.num_threads()
    }

    /// Transcribe 16 kHz mono f32 PCM samples (`[-1.0, 1.0]`).
    pub fn transcribe_f32(&self, samples_16k: &[f32]) -> Transcript {
        let mut ws = self.ws.lock().unwrap();
        self.model.transcribe_f32(samples_16k, &mut ws)
    }

    /// Transcribe 16 kHz mono signed 16-bit PCM samples.
    pub fn transcribe_i16(&self, samples_16k: &[i16]) -> Transcript {
        let f32s: Vec<f32> = samples_16k.iter().map(|&s| (s as f32) * (1.0 / 32768.0)).collect();
        self.transcribe_f32(&f32s)
    }

    /// Start a streaming dictation session with default config (incremental mel + natural-pause pre-encoding).
    pub fn start_session(self: &Arc<Self>) -> PhononSession {
        PhononSession::new(Arc::clone(self), SessionConfig::default())
    }

    /// Start a streaming dictation session with custom `SessionConfig`.
    pub fn start_session_with(self: &Arc<Self>, config: SessionConfig) -> PhononSession {
        PhononSession::new(Arc::clone(self), config)
    }

    /// Access underlying model (for diagnostics/oracle inspection).
    pub fn model(&self) -> &PhononModel {
        &self.model
    }
}
