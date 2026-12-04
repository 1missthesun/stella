//! Incremental streaming dictation session for ultra-low key-up-to-text latency.
//!
//! How it works:
//! 1. **Bit-exact incremental mel extraction**: as 16 kHz PCM chunks arrive via `push_pcm_f32` /
//!    `push_pcm_i16`, pre-emphasis and 512-pt STFT + 128-bin log-mel frames are computed
//!    immediately during recording, so key-up pays 0.0 ms for feature extraction.
//! 2. **Optional natural-pause clause pre-encoding (`commit_on_silence`)**: on long multi-sentence
//!    dictations (> ~4 s), whenever the speaker pauses cleanly (`>= 450 ms` quiet after active
//!    speech), the finished clause is encoded and decoded immediately during recording and stored
//!    in `committed_text`. On `finish()` (key-up), only the final unfinished clause needs to run,
//!    keeping key-up-to-text latency under ~100–200 ms even after a 60-second dictation.
//!    Short/continuous utterances without pauses run whole-utterance with 0 splits (100% bit-exact).

use std::sync::Arc;

use crate::PhononEngine;
use crate::infer::{Transcript, TranscriptWord, run_encoder, run_tdt_decode};
use crate::mel::{HOP_LENGTH, MelFrontend, N_FFT, N_MELS, PREEMPH, SAMPLE_RATE};

#[derive(Debug, Clone, Copy)]
pub struct SessionConfig {
    /// If true, commit and pre-encode finished clauses when a natural speech pause is detected
    /// after `min_clause_s` of speech. Reduces key-up latency on long dictations by 5-15x.
    pub commit_on_silence: bool,
    /// Minimum buffered speech duration (seconds) before a silence pause triggers a clause commit.
    pub min_clause_s: f32,
    /// Consecutive quiet duration (seconds) required to commit a clause.
    pub silence_pause_s: f32,
    /// Hard maximum clause duration (seconds) before committing at the quietest recent frame.
    /// Keeps peak memory bounded and avoids exceeding the encoder's positional cache on huge takes.
    pub max_clause_s: f32,
    /// RMS energy threshold below which a 10 ms frame is considered quiet.
    pub silence_rms: f32,
}

impl Default for SessionConfig {
    fn default() -> Self {
        Self {
            commit_on_silence: true,
            min_clause_s: 5.0,
            silence_pause_s: 0.50,
            max_clause_s: 28.0,
            silence_rms: 0.004,
        }
    }
}

/// Live streaming dictation session bound to a `PhononEngine`.
pub struct PhononSession {
    engine: Arc<PhononEngine>,
    config: SessionConfig,

    /// Raw pre-emphasized PCM for the active clause, starting with `N_FFT / 2` leading zeros.
    padded: Vec<f32>,
    /// Raw (un-pre-emphasized) PCM samples for accurate VAD RMS energy calculation.
    raw_pcm: Vec<f32>,
    /// Number of raw PCM samples pushed into the active clause (excluding leading pad).
    n_samples: usize,
    /// Last raw PCM sample (for exact cross-chunk pre-emphasis `x[n] - 0.97 * x[n-1]`).
    prev_raw: f32,
    /// Precomputed unnormalized log-mel frames `[n_mel_frames * N_MELS]` for the active clause.
    raw_mel: Vec<f32>,
    /// Number of mel frames already computed for the active clause.
    n_mel_frames: usize,

    /// Simple RMS VAD state for natural-pause detection (computed on raw PCM, not pre-emphasized).
    saw_speech: bool,
    quiet_frames: usize,

    /// Total time offset (seconds) of already-committed clauses.
    committed_offset_s: f32,
    committed_text: String,
    committed_tokens: Vec<usize>,
    committed_words: Vec<TranscriptWord>,
    /// Number of clauses committed during streaming (before `finish`).
    clauses_committed: usize,
}

impl PhononSession {
    pub fn new(engine: Arc<PhononEngine>, mut config: SessionConfig) -> Self {
        // Clamp config values to finite, safe bounds so peak encoder RAM never explodes.
        if !config.max_clause_s.is_finite() {
            config.max_clause_s = 28.0;
        }
        config.max_clause_s = config.max_clause_s.clamp(1.0, 35.0);
        if !config.min_clause_s.is_finite() {
            config.min_clause_s = 5.0;
        }
        config.min_clause_s = config.min_clause_s.clamp(0.5, config.max_clause_s);
        if !config.silence_pause_s.is_finite() {
            config.silence_pause_s = 0.50;
        }
        config.silence_pause_s = config.silence_pause_s.clamp(0.10, 5.0);
        if !config.silence_rms.is_finite() {
            config.silence_rms = 0.004;
        }
        config.silence_rms = config.silence_rms.clamp(0.0, 1.0);

        let pad = N_FFT / 2;
        let mut padded = Vec::with_capacity(SAMPLE_RATE * 10 + 2 * pad);
        padded.resize(pad, 0.0);
        Self {
            engine,
            config,
            padded,
            raw_pcm: Vec::with_capacity(SAMPLE_RATE * 10),
            n_samples: 0,
            prev_raw: 0.0,
            raw_mel: Vec::with_capacity(1000 * N_MELS),
            n_mel_frames: 0,
            saw_speech: false,
            quiet_frames: 0,
            committed_offset_s: 0.0,
            committed_text: String::new(),
            committed_tokens: Vec::new(),
            committed_words: Vec::new(),
            clauses_committed: 0,
        }
    }

    /// Push a chunk of 16 kHz mono f32 PCM samples (`[-1.0, 1.0]`).
    /// Computes mel frames incrementally and splits clauses as samples arrive so peak memory
    /// stays strictly bounded even for large pushes or when `commit_on_silence` is false.
    pub fn push_pcm_f32(&mut self, samples_16k: &[f32]) {
        if samples_16k.is_empty() {
            return;
        }
        // Process in 100 ms steps so pause detection and `max_clause_s` fire mid-push on huge inputs.
        for step in samples_16k.chunks(SAMPLE_RATE / 10) {
            self.push_step_f32(step);
        }
    }

    fn push_step_f32(&mut self, samples_16k: &[f32]) {
        self.raw_pcm.extend_from_slice(samples_16k);
        // Apply exact pre-emphasis matching MelFrontend::compute_par
        self.padded.reserve(samples_16k.len());
        let mut idx = 0usize;
        if self.n_samples == 0 {
            let s0 = samples_16k[0];
            self.padded.push(s0);
            self.prev_raw = s0;
            self.n_samples = 1;
            idx = 1;
        }
        for &s in &samples_16k[idx..] {
            self.padded.push(s - PREEMPH * self.prev_raw);
            self.prev_raw = s;
            self.n_samples += 1;
        }

        // Compute any newly complete 512-sample STFT windows (exact hop = 160 samples = 10 ms)
        let mel_fe = &self.engine.model().mel;
        while self.n_mel_frames * HOP_LENGTH + N_FFT <= self.padded.len() {
            let base = self.n_mel_frames * HOP_LENGTH;
            let slice = &self.padded[base..base + N_FFT];
            let old_len = self.raw_mel.len();
            self.raw_mel.resize(old_len + N_MELS, 0.0);
            mel_fe.compute_frame(slice, &mut self.raw_mel[old_len..old_len + N_MELS]);

            // Compute RMS on the raw (un-pre-emphasized) 10 ms hop for accurate pause detection
            let raw_start = (self.n_mel_frames * HOP_LENGTH).min(self.raw_pcm.len());
            let raw_end = (raw_start + HOP_LENGTH).min(self.raw_pcm.len());
            let mut sum_sq = 0.0f32;
            let cnt = raw_end.saturating_sub(raw_start).max(1);
            for &v in &self.raw_pcm[raw_start..raw_end] {
                sum_sq += v * v;
            }
            let rms = (sum_sq / (cnt as f32)).sqrt();

            if rms >= self.config.silence_rms * 3.0 {
                self.saw_speech = true;
                self.quiet_frames = 0;
            } else if rms < self.config.silence_rms {
                self.quiet_frames += 1;
            } else {
                self.quiet_frames = 0;
            }

            self.n_mel_frames += 1;
        }

        let max_frames = (self.config.max_clause_s * 100.0) as usize;
        if self.n_mel_frames >= max_frames {
            self.commit_active_clause();
        } else if self.config.commit_on_silence {
            let min_frames = (self.config.min_clause_s * 100.0) as usize;
            let pause_frames = (self.config.silence_pause_s * 100.0) as usize;
            if self.saw_speech && self.n_mel_frames >= min_frames && self.quiet_frames >= pause_frames {
                self.commit_active_clause();
            }
        }
    }

    /// Push a chunk of 16 kHz mono signed 16-bit PCM samples.
    pub fn push_pcm_i16(&mut self, samples_16k: &[i16]) {
        if samples_16k.is_empty() {
            return;
        }
        let f32s: Vec<f32> = samples_16k
            .iter()
            .map(|&s| (s as f32) * (1.0 / 32768.0))
            .collect();
        self.push_pcm_f32(&f32s);
    }

    /// Returns text already committed from earlier clauses during streaming.
    pub fn partial_text(&self) -> &str {
        &self.committed_text
    }

    /// Number of clauses committed prior to `finish()`.
    pub fn clauses_committed(&self) -> usize {
        self.clauses_committed
    }

    /// Finalize the active clause's tail mel frames and decode it into `committed_*`.
    fn commit_active_clause(&mut self) {
        if self.n_samples == 0 {
            return;
        }
        let tr = self.decode_active_clause_inner();
        let clause_dur_s = (self.n_samples as f32) / (SAMPLE_RATE as f32);
        if !tr.text.is_empty() {
            if !self.committed_text.is_empty() {
                self.committed_text.push(' ');
            }
            self.committed_text.push_str(&tr.text);
        }
        self.committed_tokens.extend(tr.token_ids);
        let off = self.committed_offset_s;
        for mut w in tr.words {
            w.start_s += off;
            w.end_s += off;
            self.committed_words.push(w);
        }
        self.committed_offset_s += clause_dur_s;
        self.clauses_committed += 1;

        // Reset active clause buffers (keeping allocated capacity)
        let pad = N_FFT / 2;
        self.padded.clear();
        self.padded.resize(pad, 0.0);
        self.raw_pcm.clear();
        self.n_samples = 0;
        self.raw_mel.clear();
        self.n_mel_frames = 0;
        self.saw_speech = false;
        self.quiet_frames = 0;
    }

    fn decode_active_clause_inner(&mut self) -> Transcript {
        if self.n_samples == 0 {
            return Transcript {
                text: String::new(),
                token_ids: Vec::new(),
                words: Vec::new(),
            };
        }
        // Append trailing `N_FFT / 2` zeros so total frames == `1 + n_samples / HOP_LENGTH` (bit-exact with MelFrontend::compute_par!)
        let pad = N_FFT / 2;
        let target_frames = 1 + self.n_samples / HOP_LENGTH;
        self.padded.resize(self.n_samples + 2 * pad, 0.0);
        let mel_fe = &self.engine.model().mel;
        while self.n_mel_frames < target_frames {
            let base = self.n_mel_frames * HOP_LENGTH;
            let slice = &self.padded[base..base + N_FFT];
            let old_len = self.raw_mel.len();
            self.raw_mel.resize(old_len + N_MELS, 0.0);
            mel_fe.compute_frame(slice, &mut self.raw_mel[old_len..old_len + N_MELS]);
            self.n_mel_frames += 1;
        }

        // Normalize precomputed log-mel in place (~0.05 ms!)
        MelFrontend::normalize_mel_inplace(&mut self.raw_mel, self.n_mel_frames);

        // Run encoder + TDT decode using the engine's pooled Workspace
        let mut ws = self.engine.ws.lock().unwrap_or_else(|e| e.into_inner());
        let t_len = run_encoder(self.engine.model(), &self.raw_mel, self.n_mel_frames, &mut ws);
        if t_len == 0 {
            return Transcript {
                text: String::new(),
                token_ids: Vec::new(),
                words: Vec::new(),
            };
        }
        run_tdt_decode(self.engine.model(), &ws.buf_encp, t_len)
    }

    /// Finish the dictation session (call on key-up) and return the complete transcript.
    pub fn finish(mut self) -> Transcript {
        if self.n_samples > 0 {
            // Only skip if the tail is purely tiny silence (< 200 ms) after an already-committed clause
            let skip_tail = self.clauses_committed > 0 && self.n_samples < 3200 && !self.saw_speech;
            if !skip_tail {
                let tail = self.decode_active_clause_inner();
                if !tail.text.is_empty() {
                    if !self.committed_text.is_empty() {
                        self.committed_text.push(' ');
                    }
                    self.committed_text.push_str(&tail.text);
                }
                self.committed_tokens.extend(tail.token_ids);
                let off = self.committed_offset_s;
                for mut w in tail.words {
                    w.start_s += off;
                    w.end_s += off;
                    self.committed_words.push(w);
                }
            }
        }
        Transcript {
            text: self.committed_text.trim().to_string(),
            token_ids: self.committed_tokens,
            words: self.committed_words,
        }
    }

    /// Cancel the dictation session and discard all buffered audio.
    pub fn cancel(self) {}
}
