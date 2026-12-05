//! "Hey Stella" wake word: a two-stage cascade with no dependencies.
//!
//! Stage 1 (`STWKCF01`, a 1.7 MB INT8 streaming Conformer) scores every 80 ms of 16 kHz mono
//! audio. When its probability reaches `gate`, stage 2 (`STWKVF01`, a 20 MB INT8 sliced Whisper-base
//! encoder) looks at the 3 s that end 320 ms after that step, and a wake is when its probability
//! reaches `threshold`. Stage 2 runs a few dozen times an hour of speech, so the cascade costs
//! about what stage 1 does (~0.3 ms of CPU per second of audio on one core).
//!
//! The defaults are the operating point from the 118.75 h held-out evaluation
//! (`results/eval_final_118h.json`, `cascade_v3_base`, gate 2.75): no false wake in all 118.75 h
//! of TV, podcasts, meetings, phone calls and music, 96.3% of "Hey Stella"s caught.

mod conformer;
mod fft;
mod resample;
mod simd;
mod verifier;

pub use resample::Resampler;

use conformer::{ConformerEngine, PerfConfig, CF_STEP_SAMPLES};
use verifier::{VerifierEngine, VF_WIN_SAMPLES};

/// Samples per second the detector takes.
pub const SAMPLE_RATE: u32 = 16_000;
/// Samples per stage-1 step (80 ms).
pub const STEP_SAMPLES: usize = CF_STEP_SAMPLES;

#[derive(Clone, Copy, Debug)]
pub struct DetectorConfig {
    /// Stage-1 probability at which stage 2 is asked. The model's output is calibrated
    /// (`sigmoid((raw - 4.5968) / 2)`), so 0.2843 is the evaluation's raw logit gate of 2.75.
    pub gate: f32,
    /// Stage-2 probability (`sigmoid(logit / 2)`, as it was calibrated) that is a wake.
    pub threshold: f32,
}

impl Default for DetectorConfig {
    fn default() -> Self {
        DetectorConfig { gate: 0.2843, threshold: 0.885_632 }
    }
}

/// Steps between two stage-2 calls while stage 1 stays over its gate (0.4 s).
const CANDIDATE_SPACING: u64 = 5;
/// Steps after a stage-1 candidate before stage 2 runs: its window ends 320 ms after it.
const VERIFY_DELAY: u64 = 4;
/// Steps after a wake in which no other fires: until stage 2's window has moved past the
/// utterance that woke it (3.04 s), so one "Hey Stella" is one wake.
const REFRACTORY: u64 = 38;

#[derive(Clone, Copy, Debug)]
pub struct Wake {
    /// Stage-2 probability.
    pub score: f32,
    /// Stage-1 probability of the step that asked stage 2.
    pub gate_score: f32,
    /// The step (80 ms each, from the start or the last reset) whose audio ended the window.
    pub step: u64,
}

pub struct Detector {
    stage1: ConformerEngine,
    stage2: VerifierEngine,
    config: DetectorConfig,
    /// The last `VF_WIN_SAMPLES` samples, oldest first once full.
    history: Vec<f32>,
    /// Where the next sample goes in `history`.
    history_at: usize,
    pending: Vec<f32>,
    step: u64,
    last_candidate: Option<u64>,
    /// Steps at which stage 2 runs, with the stage-1 probability that asked for it.
    verify_at: Vec<(u64, f32)>,
    quiet_until: u64,
    /// Stage-2 calls since the start.
    pub verifications: u64,
}

impl Detector {
    pub fn new(stage1: &[u8], stage2: &[u8], config: DetectorConfig) -> Result<Self, String> {
        // Both shortcuts are exact: stage 1's head skips every other step only while its score
        // is far below any gate, and re-runs the skipped one when it rises; the quiet gate only
        // freezes it on near digital silence.
        let perf = PerfConfig { adaptive_stride2_head: true, quiet_gate: true, ..PerfConfig::default() };
        let stage1 = ConformerEngine::from_bytes_with_config(stage1, perf).map_err(|e| format!("stage 1: {e}"))?;
        let stage2 = VerifierEngine::from_bytes(stage2).map_err(|e| format!("stage 2: {e}"))?;
        Ok(Detector {
            stage1,
            stage2,
            config,
            history: vec![0.0; VF_WIN_SAMPLES],
            history_at: 0,
            pending: Vec::with_capacity(STEP_SAMPLES * 2),
            step: 0,
            last_candidate: None,
            verify_at: Vec::new(),
            quiet_until: 0,
            verifications: 0,
        })
    }

    /// The instruction set the kernels picked (`avx512vnni+fma`, `neon+dotprod`, ...).
    pub fn isa(&self) -> &'static str {
        self.stage1.isa_name()
    }

    /// Forgets all audio, as if just made.
    pub fn reset(&mut self) {
        self.stage1.reset();
        self.history.fill(0.0);
        self.history_at = 0;
        self.pending.clear();
        self.step = 0;
        self.last_candidate = None;
        self.verify_at.clear();
        self.quiet_until = 0;
    }

    /// Takes 16 kHz mono samples in [-1, 1], any amount; returns the first wake they complete.
    pub fn push(&mut self, samples: &[f32]) -> Option<Wake> {
        self.pending.extend_from_slice(samples);
        let mut wake = None;
        let mut used = 0;
        while self.pending.len() - used >= STEP_SAMPLES {
            let mut chunk = [0.0f32; STEP_SAMPLES];
            chunk.copy_from_slice(&self.pending[used..used + STEP_SAMPLES]);
            used += STEP_SAMPLES;
            if let Some(found) = self.step(&chunk) {
                wake.get_or_insert(found);
            }
        }
        self.pending.drain(..used);
        wake
    }

    fn step(&mut self, chunk: &[f32; STEP_SAMPLES]) -> Option<Wake> {
        let step = self.step;
        self.step += 1;
        for &s in chunk {
            self.history[self.history_at] = s;
            self.history_at = (self.history_at + 1) % VF_WIN_SAMPLES;
        }
        let score = self.stage1.step_1280(chunk);
        if score >= self.config.gate && self.last_candidate.is_none_or(|last| step - last >= CANDIDATE_SPACING) {
            self.last_candidate = Some(step);
            self.verify_at.push((step + VERIFY_DELAY, score));
        }
        let Some(index) = self.verify_at.iter().position(|(at, _)| *at == step) else { return None };
        let (_, gate_score) = self.verify_at.remove(index);
        if step < self.quiet_until {
            return None;
        }
        let mut window = Vec::with_capacity(VF_WIN_SAMPLES);
        window.extend_from_slice(&self.history[self.history_at..]);
        window.extend_from_slice(&self.history[..self.history_at]);
        self.verifications += 1;
        let score = 1.0 / (1.0 + (-(self.stage2.verify_logit(&window) / 2.0)).exp());
        if score < self.config.threshold {
            return None;
        }
        self.quiet_until = step + REFRACTORY;
        self.verify_at.clear();
        Some(Wake { score, gate_score, step })
    }
}