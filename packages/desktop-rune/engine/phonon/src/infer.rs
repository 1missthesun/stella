//! End-to-end Phonon-2.5 inference (subsampling -> 24-layer FastConformer -> TDT greedy decode).

use std::time::Instant;

use crate::kernels::{
    QuantActivations, gemm_five_val, gemm_int8, gemv_int8_dual_add_par, gemv_int8_par,
    gemv_int8_tdt_argmax, quantize_row_u8,
};
use crate::mel::{HOP_LENGTH, SAMPLE_RATE};
use crate::model::{
    BLANK_ID, ConformerLayerWeights, DEC_HIDDEN, DURATIONS, HIDDEN_SIZE, INTERMEDIATE_SIZE,
    MAX_SYMBOLS_PER_STEP, PhononModel, SUB_CHANNELS, VOCAB_SIZE,
};
use crate::simd_ops::{
    add_scaled_layernorm_inplace_par, add_scaled_layernorm_quantize_par,
    conv_glu_dw_silu_quant_par, fast_sigmoid_scalar, layernorm_and_quantize_par, quantize_par,
    rel_attention_par, silu_and_quantize_par, sub_conv0_par, sub_dw_quant_par,
};

#[derive(Debug, Clone)]
pub struct TranscriptWord {
    pub word: String,
    pub start_s: f32,
    pub end_s: f32,
}

#[derive(Debug, Clone)]
pub struct Transcript {
    pub text: String,
    pub token_ids: Vec<usize>,
    pub words: Vec<TranscriptWord>,
}

#[derive(Default, Clone, Copy)]
pub struct EncProfile {
    pub sub_ms: f64,
    pub pos_ms: f64,
    pub ln_q_ms: f64,
    pub silu_q_ms: f64,
    pub gemm_ff_ms: f64,
    pub gemm_qkv_ms: f64,
    pub gemm_rel_ms: f64,
    pub attn_ms: f64,
    pub gemm_o_ms: f64,
    pub gemm_pw_ms: f64,
    pub conv_dw_ms: f64,
    pub norm_out_ms: f64,
    pub enc_proj_ms: f64,
}

/// Reusable scratch buffers to eliminate per-utterance allocations.
pub struct Workspace {
    pub x: Vec<f32>,
    pub sub_a: Vec<f32>,
    pub sub_b: Vec<f32>,
    pub sub_dw: Vec<f32>,
    pub buf_h: Vec<f32>,
    pub buf_ff: Vec<f32>,
    pub buf_qkv: Vec<f32>,
    pub buf_rel: Vec<f32>,
    pub buf_kv_slab: Vec<f32>,
    pub buf_ctx: Vec<f32>,
    pub buf_pw1: Vec<f32>,
    pub buf_glu: Vec<f32>,
    pub buf_encp: Vec<f32>,
    pub q_act: QuantActivations,
    pub q_pos: QuantActivations,
    pub q_ff: QuantActivations,
    pub prof: EncProfile,
}

impl Workspace {
    pub fn new() -> Self {
        Self {
            x: Vec::new(),
            sub_a: Vec::new(),
            sub_b: Vec::new(),
            sub_dw: Vec::new(),
            buf_h: Vec::new(),
            buf_ff: Vec::new(),
            buf_qkv: Vec::new(),
            buf_rel: Vec::new(),
            buf_kv_slab: Vec::new(),
            buf_ctx: Vec::new(),
            buf_pw1: Vec::new(),
            buf_glu: Vec::new(),
            buf_encp: Vec::new(),
            q_act: QuantActivations::new(),
            q_pos: QuantActivations::new(),
            q_ff: QuantActivations::new(),
            prof: EncProfile::default(),
        }
    }
}

impl Default for Workspace {
    fn default() -> Self {
        Self::new()
    }
}

/// Subsampling Conv2d stack (`[T_mel, 128] -> [T_sub, 1024]`), zero-alloc with fused SIMD convs + M-parallel GEMM!
pub fn run_subsampling(model: &PhononModel, mel: &[f32], t_mel: usize, ws: &mut Workspace) -> usize {
    let sub = &model.subsampling;
    let tier = model.tier;

    // Stage 0: Fused SIMD Conv2d(1 -> 256, k=3, s=2, p=1) + ReLU (register-resident across all 9 taps!)
    let (t1, f1) = sub_conv0_par(tier, &model.pool, mel, t_mel, &sub.conv0_w_kc, &sub.conv0_b, &mut ws.sub_a);

    // Helper: fused SIMD depthwise 3x3 s=2 p=1 + immediate L1 u8 quant -> M-parallel SIMD gemm_int8 pointwise + ReLU!
    let dw_pw = |inp: &[f32],
                 t_in: usize,
                 f_in: usize,
                 dw_w_kc: &[f32],
                 dw_b: &[f32],
                 pw_mat: &crate::kernels::Int8Matrix,
                 q_dw: &mut QuantActivations,
                 out_buf: &mut Vec<f32>|
     -> (usize, usize) {
        let (t_out, f_out) = sub_dw_quant_par(tier, &model.pool, inp, t_in, f_in, dw_w_kc, dw_b, q_dw);
        let n_pix = t_out * f_out;
        out_buf.resize(n_pix * SUB_CHANNELS, 0.0);
        gemm_int8(tier, &model.pool, q_dw, pw_mat, out_buf);
        let out_ptr = out_buf.as_mut_ptr() as usize;
        model.pool.parallel_for_chunks(n_pix, 64, |ps, pe| {
            let slice = unsafe {
                std::slice::from_raw_parts_mut((out_ptr as *mut f32).add(ps * SUB_CHANNELS), (pe - ps) * SUB_CHANNELS)
            };
            for v in slice.iter_mut() {
                if *v < 0.0 {
                    *v = 0.0;
                }
            }
        });
        (t_out, f_out)
    };

    let (t2, f2) = dw_pw(&ws.sub_a, t1, f1, &sub.conv2_w_kc, &sub.conv2_b, &sub.conv3, &mut ws.q_act, &mut ws.sub_b);
    let (t3, f3) = dw_pw(&ws.sub_b, t2, f2, &sub.conv5_w_kc, &sub.conv5_b, &sub.conv6, &mut ws.q_act, &mut ws.sub_a);
    debug_assert_eq!(f3, 16);

    // Parallel reorder [T, F, C] -> [T, C, F] (4096) in ws.sub_b
    let flat_cols = SUB_CHANNELS * f3;
    ws.sub_b.resize(t3 * flat_cols, 0.0);
    let sub_a_ref = ws.sub_a.as_slice();
    let sub_b_ptr = ws.sub_b.as_mut_ptr() as usize;
    model.pool.parallel_for_chunks(t3, 4, |ts, te| {
        for t in ts..te {
            let src = &sub_a_ref[t * flat_cols..(t + 1) * flat_cols];
            let dst = unsafe { std::slice::from_raw_parts_mut((sub_b_ptr as *mut f32).add(t * flat_cols), flat_cols) };
            for c in 0..SUB_CHANNELS {
                for f in 0..f3 {
                    dst[c * f3 + f] = src[f * SUB_CHANNELS + c];
                }
            }
        }
    });

    quantize_par(tier, &model.pool, &ws.sub_b, t3, flat_cols, &mut ws.q_act);
    ws.x.resize(t3 * HIDDEN_SIZE, 0.0);
    gemm_int8(tier, &model.pool, &ws.q_act, &sub.linear, &mut ws.x);
    t3
}

/// Relative sinusoidal positional embeddings `[2*T - 1, 1024]`.
pub fn compute_rel_pos(t_len: usize) -> Vec<f32> {
    let pos_len = 2 * t_len - 1;
    let half = HIDDEN_SIZE / 2;
    let mut inv_freq = [0.0f64; HIDDEN_SIZE / 2];
    for j in 0..half {
        inv_freq[j] = 1.0 / 10000.0_f64.powf((2 * j) as f64 / (HIDDEN_SIZE as f64));
    }
    let mut out = vec![0.0f32; pos_len * HIDDEN_SIZE];
    for p in 0..pos_len {
        let pos_id = (t_len as isize - 1 - p as isize) as f64;
        let row = &mut out[p * HIDDEN_SIZE..(p + 1) * HIDDEN_SIZE];
        for j in 0..half {
            let ang = pos_id * inv_freq[j];
            row[2 * j] = ang.sin() as f32;
            row[2 * j + 1] = ang.cos() as f32;
        }
    }
    out
}

/// Single Conformer layer forward pass (in-place on `ws.x[T, 1024]`).
pub fn run_conformer_layer(
    model: &PhononModel,
    layer: &ConformerLayerWeights,
    t_len: usize,
    ws: &mut Workspace,
) {
    let tier = model.tier;
    let pool = &model.pool;

    // ---- 1. FFN1 (0.5 residual) ----
    let mut t0 = Instant::now();
    layernorm_and_quantize_par(tier, pool, &ws.x, &layer.norm_ff1, t_len, HIDDEN_SIZE, &mut ws.q_act);
    ws.prof.ln_q_ms += t0.elapsed().as_secs_f64() * 1000.0;

    t0 = Instant::now();
    ws.buf_ff.resize(t_len * INTERMEDIATE_SIZE, 0.0);
    gemm_five_val(tier, pool, &ws.q_act, &layer.ff1_lin1, &mut ws.buf_ff);
    ws.prof.gemm_ff_ms += t0.elapsed().as_secs_f64() * 1000.0;

    t0 = Instant::now();
    silu_and_quantize_par(tier, pool, &ws.buf_ff, t_len, INTERMEDIATE_SIZE, &mut ws.q_ff);
    ws.prof.silu_q_ms += t0.elapsed().as_secs_f64() * 1000.0;

    t0 = Instant::now();
    ws.buf_h.resize(t_len * HIDDEN_SIZE, 0.0);
    gemm_five_val(tier, pool, &ws.q_ff, &layer.ff1_lin2, &mut ws.buf_h);
    ws.prof.gemm_ff_ms += t0.elapsed().as_secs_f64() * 1000.0;

    // ---- 2. Fused 0.5 residual + Attention LayerNorm + quantize ----
    t0 = Instant::now();
    add_scaled_layernorm_quantize_par(
        tier, pool, &mut ws.x, &ws.buf_h, 0.5, &layer.norm_attn, t_len, HIDDEN_SIZE, &mut ws.q_act,
    );
    ws.prof.ln_q_ms += t0.elapsed().as_secs_f64() * 1000.0;

    t0 = Instant::now();
    ws.buf_qkv.resize(t_len * 3 * HIDDEN_SIZE, 0.0);
    gemm_five_val(tier, pool, &ws.q_act, &layer.qkv_proj, &mut ws.buf_qkv);
    ws.prof.gemm_qkv_ms += t0.elapsed().as_secs_f64() * 1000.0;

    t0 = Instant::now();
    let pos_len = 2 * t_len - 1;
    ws.buf_rel.resize(pos_len * HIDDEN_SIZE, 0.0);
    gemm_five_val(tier, pool, &ws.q_pos, &layer.rel_k_proj, &mut ws.buf_rel);
    ws.prof.gemm_rel_ms += t0.elapsed().as_secs_f64() * 1000.0;

    t0 = Instant::now();
    ws.buf_ctx.resize(t_len * HIDDEN_SIZE, 0.0);
    rel_attention_par(
        tier,
        pool,
        &ws.buf_qkv,
        &ws.buf_rel,
        &layer.bias_u,
        &layer.bias_v,
        t_len,
        &mut ws.buf_kv_slab,
        &mut ws.buf_ctx,
    );
    ws.prof.attn_ms += t0.elapsed().as_secs_f64() * 1000.0;

    t0 = Instant::now();
    quantize_par(tier, pool, &ws.buf_ctx, t_len, HIDDEN_SIZE, &mut ws.q_act);
    gemm_five_val(tier, pool, &ws.q_act, &layer.o_proj, &mut ws.buf_h);
    ws.prof.gemm_o_ms += t0.elapsed().as_secs_f64() * 1000.0;

    // ---- 3. Fused residual + Conv LayerNorm + quantize ----
    t0 = Instant::now();
    add_scaled_layernorm_quantize_par(
        tier, pool, &mut ws.x, &ws.buf_h, 1.0, &layer.norm_conv, t_len, HIDDEN_SIZE, &mut ws.q_act,
    );
    ws.prof.ln_q_ms += t0.elapsed().as_secs_f64() * 1000.0;

    t0 = Instant::now();
    ws.buf_pw1.resize(t_len * 2 * HIDDEN_SIZE, 0.0);
    gemm_five_val(tier, pool, &ws.q_act, &layer.pw_conv1, &mut ws.buf_pw1);
    ws.prof.gemm_pw_ms += t0.elapsed().as_secs_f64() * 1000.0;

    t0 = Instant::now();
    conv_glu_dw_silu_quant_par(
        tier,
        pool,
        &ws.buf_pw1,
        &layer.dw_conv_w_kc,
        &layer.dw_bn_bias,
        &mut ws.buf_glu,
        t_len,
        &mut ws.q_act,
    );
    ws.prof.conv_dw_ms += t0.elapsed().as_secs_f64() * 1000.0;

    t0 = Instant::now();
    gemm_five_val(tier, pool, &ws.q_act, &layer.pw_conv2, &mut ws.buf_h);
    ws.prof.gemm_pw_ms += t0.elapsed().as_secs_f64() * 1000.0;

    // ---- 4. Fused residual + FFN2 LayerNorm + quantize ----
    t0 = Instant::now();
    add_scaled_layernorm_quantize_par(
        tier, pool, &mut ws.x, &ws.buf_h, 1.0, &layer.norm_ff2, t_len, HIDDEN_SIZE, &mut ws.q_act,
    );
    ws.prof.ln_q_ms += t0.elapsed().as_secs_f64() * 1000.0;

    t0 = Instant::now();
    gemm_five_val(tier, pool, &ws.q_act, &layer.ff2_lin1, &mut ws.buf_ff);
    ws.prof.gemm_ff_ms += t0.elapsed().as_secs_f64() * 1000.0;

    t0 = Instant::now();
    silu_and_quantize_par(tier, pool, &ws.buf_ff, t_len, INTERMEDIATE_SIZE, &mut ws.q_ff);
    ws.prof.silu_q_ms += t0.elapsed().as_secs_f64() * 1000.0;

    t0 = Instant::now();
    gemm_five_val(tier, pool, &ws.q_ff, &layer.ff2_lin2, &mut ws.buf_h);
    ws.prof.gemm_ff_ms += t0.elapsed().as_secs_f64() * 1000.0;

    // ---- 5. Fused 0.5 residual + Output LayerNorm ----
    t0 = Instant::now();
    add_scaled_layernorm_inplace_par(
        tier, pool, &mut ws.x, &ws.buf_h, 0.5, &layer.norm_out, t_len, HIDDEN_SIZE,
    );
    ws.prof.norm_out_ms += t0.elapsed().as_secs_f64() * 1000.0;
}

/// Run full encoder (`mel -> subsampling -> 24 Conformer layers -> encoder_projector`), returning `T`.
pub fn run_encoder(model: &PhononModel, mel: &[f32], t_mel: usize, ws: &mut Workspace) -> usize {
    let t0 = Instant::now();
    let t_len = run_subsampling(model, mel, t_mel, ws);
    ws.prof.sub_ms += t0.elapsed().as_secs_f64() * 1000.0;
    if t_len == 0 {
        return 0;
    }
    let t1 = Instant::now();
    let pos_len = 2 * t_len - 1;
    if t_len <= model.pos_max_t {
        let start_p = model.pos_max_t - t_len;
        ws.q_pos.copy_prequantized(
            &model.pos_u8[start_p * HIDDEN_SIZE..(start_p + pos_len) * HIDDEN_SIZE],
            &model.pos_xmin[start_p..start_p + pos_len],
            &model.pos_xscale[start_p..start_p + pos_len],
            pos_len,
            HIDDEN_SIZE,
        );
    } else {
        let pos = compute_rel_pos(t_len);
        quantize_par(model.tier, &model.pool, &pos, pos_len, HIDDEN_SIZE, &mut ws.q_pos);
    }
    ws.prof.pos_ms += t1.elapsed().as_secs_f64() * 1000.0;

    for layer in &model.layers {
        run_conformer_layer(model, layer, t_len, ws);
    }

    let t2 = Instant::now();
    quantize_par(model.tier, &model.pool, &ws.x, t_len, HIDDEN_SIZE, &mut ws.q_act);
    ws.buf_encp.resize(t_len * DEC_HIDDEN, 0.0);
    gemm_int8(model.tier, &model.pool, &ws.q_act, &model.enc_proj, &mut ws.buf_encp);
    ws.prof.enc_proj_ms += t2.elapsed().as_secs_f64() * 1000.0;
    t_len
}

fn is_special(piece: &str) -> bool {
    (piece.starts_with("<|") && piece.ends_with("|>")) || piece == "<unk>" || piece == "<pad>"
}

/// Cached 2-layer LSTM + Joint TDT greedy decoding loop.
pub fn run_tdt_decode(model: &PhononModel, encp: &[f32], t_len: usize) -> Transcript {
    let dec = &model.decoder;
    let tier = model.tier;

    let mut h0 = [0.0f32; DEC_HIDDEN];
    let mut c0 = [0.0f32; DEC_HIDDEN];
    let mut h1 = [0.0f32; DEC_HIDDEN];
    let mut c1 = [0.0f32; DEC_HIDDEN];
    let mut h0_next = [0.0f32; DEC_HIDDEN];
    let mut c0_next = [0.0f32; DEC_HIDDEN];
    let mut h1_next = [0.0f32; DEC_HIDDEN];
    let mut c1_next = [0.0f32; DEC_HIDDEN];

    let mut gates = [0.0f32; 4 * DEC_HIDDEN];
    let mut dec_out = [0.0f32; DEC_HIDDEN];
    let mut joint_in = [0.0f32; DEC_HIDDEN];
    let mut x1_u8 = [0u8; DEC_HIDDEN];
    let mut x2_u8 = [0u8; DEC_HIDDEN];

    let mut lstm_step = |tok: usize,
                         h0_in: &[f32; DEC_HIDDEN],
                         c0_in: &[f32; DEC_HIDDEN],
                         h1_in: &[f32; DEC_HIDDEN],
                         c1_in: &[f32; DEC_HIDDEN],
                         h0_o: &mut [f32; DEC_HIDDEN],
                         c0_o: &mut [f32; DEC_HIDDEN],
                         h1_o: &mut [f32; DEC_HIDDEN],
                         c1_o: &mut [f32; DEC_HIDDEN],
                         proj_out: &mut [f32; DEC_HIDDEN],
                         x1_u8: &mut [u8; DEC_HIDDEN],
                         x2_u8: &mut [u8; DEC_HIDDEN]| {
        let emb = &dec.embedding[tok * DEC_HIDDEN..(tok + 1) * DEC_HIDDEN];
        let (mn1, sc1) = quantize_row_u8(emb, x1_u8);
        let (mn2, sc2) = quantize_row_u8(h0_in, x2_u8);
        gemv_int8_dual_add_par(
            tier, &model.pool,
            x1_u8, mn1, sc1, &dec.lstm_ih_l0,
            x2_u8, mn2, sc2, &dec.lstm_hh_l0,
            &mut gates,
        );
        for j in 0..DEC_HIDDEN {
            let gi = fast_sigmoid_scalar(gates[j]);
            let gf = fast_sigmoid_scalar(gates[DEC_HIDDEN + j]);
            let gg = gates[2 * DEC_HIDDEN + j].tanh();
            let go = fast_sigmoid_scalar(gates[3 * DEC_HIDDEN + j]);
            let cn = gf * c0_in[j] + gi * gg;
            c0_o[j] = cn;
            h0_o[j] = go * cn.tanh();
        }
        let (mn1, sc1) = quantize_row_u8(h0_o, x1_u8);
        let (mn2, sc2) = quantize_row_u8(h1_in, x2_u8);
        gemv_int8_dual_add_par(
            tier, &model.pool,
            x1_u8, mn1, sc1, &dec.lstm_ih_l1,
            x2_u8, mn2, sc2, &dec.lstm_hh_l1,
            &mut gates,
        );
        for j in 0..DEC_HIDDEN {
            let gi = fast_sigmoid_scalar(gates[j]);
            let gf = fast_sigmoid_scalar(gates[DEC_HIDDEN + j]);
            let gg = gates[2 * DEC_HIDDEN + j].tanh();
            let go = fast_sigmoid_scalar(gates[3 * DEC_HIDDEN + j]);
            let cn = gf * c1_in[j] + gi * gg;
            c1_o[j] = cn;
            h1_o[j] = go * cn.tanh();
        }
        let (mn, sc) = quantize_row_u8(h1_o, x1_u8);
        gemv_int8_par(tier, &model.pool, x1_u8, mn, sc, &dec.dec_proj, proj_out);
    };

    let mut t = 0usize;
    let mut last_tok = BLANK_ID;
    let mut dec_dirty = true;
    let mut nsym = 0usize;
    let mut it = 0usize;
    let max_it = MAX_SYMBOLS_PER_STEP * t_len + 16;

    let mut ids: Vec<usize> = Vec::with_capacity(t_len);
    let mut frames: Vec<usize> = Vec::with_capacity(t_len);
    let mut durs: Vec<usize> = Vec::with_capacity(t_len);

    while t < t_len && it < max_it {
        if dec_dirty {
            lstm_step(
                last_tok,
                &h0,
                &c0,
                &h1,
                &c1,
                &mut h0_next,
                &mut c0_next,
                &mut h1_next,
                &mut c1_next,
                &mut dec_out,
                &mut x1_u8,
                &mut x2_u8,
            );
            dec_dirty = false;
        }
        let enc_t = &encp[t * DEC_HIDDEN..(t + 1) * DEC_HIDDEN];
        for j in 0..DEC_HIDDEN {
            joint_in[j] = (enc_t[j] + dec_out[j]).max(0.0);
        }
        let (mn, sc) = quantize_row_u8(&joint_in, &mut x1_u8);
        let (best_tok, best_dur_idx) = gemv_int8_tdt_argmax(
            tier,
            &model.pool,
            &x1_u8,
            mn,
            sc,
            &dec.joint_head,
            VOCAB_SIZE,
            DURATIONS.len(),
        );
        let mut dur = DURATIONS[best_dur_idx];
        it += 1;
        if best_tok == BLANK_ID && dur == 0 {
            dur = 1;
        }
        if best_tok != BLANK_ID {
            ids.push(best_tok);
            frames.push(t);
            durs.push(dur);
            last_tok = best_tok;
            h0 = h0_next;
            c0 = c0_next;
            h1 = h1_next;
            c1 = c1_next;
            dec_dirty = true;
        }
        if dur == 0 {
            nsym += 1;
            if nsym >= MAX_SYMBOLS_PER_STEP {
                dur = 1;
                nsym = 0;
            }
        } else {
            nsym = 0;
        }
        t += dur;
    }

    let frame_sec = (8.0 * HOP_LENGTH as f32) / (SAMPLE_RATE as f32);
    let mut raw = String::new();
    let mut words: Vec<TranscriptWord> = Vec::new();
    let mut pending_word_break = false;
    for ((&tok, &fr), &du) in ids.iter().zip(frames.iter()).zip(durs.iter()) {
        if tok >= model.vocab.len() {
            continue;
        }
        let piece = &model.vocab[tok];
        if is_special(piece) {
            continue;
        }
        let s = (fr as f32) * frame_sec;
        let e = ((fr + du.max(1)) as f32) * frame_sec;
        if let Some(stripped) = piece.strip_prefix('\u{2581}') {
            raw.push(' ');
            raw.push_str(stripped);
            if !stripped.is_empty() {
                words.push(TranscriptWord {
                    word: stripped.to_string(),
                    start_s: s,
                    end_s: e,
                });
                pending_word_break = false;
            } else {
                pending_word_break = true;
            }
        } else {
            raw.push_str(piece);
            if !piece.is_empty() {
                if pending_word_break || words.is_empty() {
                    words.push(TranscriptWord {
                        word: piece.to_string(),
                        start_s: s,
                        end_s: e,
                    });
                    pending_word_break = false;
                } else if let Some(last) = words.last_mut() {
                    last.word.push_str(piece);
                    last.end_s = e;
                }
            }
        }
    }

    Transcript {
        text: raw.trim().to_string(),
        token_ids: ids,
        words,
    }
}

/// Maximum audio chunk passed to a single encoder forward pass (~35 s = 560k samples).
/// Keeps peak scratch memory strictly bounded even on multi-minute one-shot audio.
const MAX_ONESHOT_CHUNK_SAMPLES: usize = 35 * SAMPLE_RATE;
const MIN_SPLIT_SEARCH_SAMPLES: usize = 25 * SAMPLE_RATE;

/// Find the quietest 20 ms window in `[MIN_SPLIT_SEARCH_SAMPLES..MAX_ONESHOT_CHUNK_SAMPLES]`
/// so long one-shot audio splits cleanly at natural pauses rather than mid-word.
fn find_quiet_split(wave: &[f32]) -> usize {
    let win = SAMPLE_RATE / 50; // 20 ms = 320 samples
    let lo = MIN_SPLIT_SEARCH_SAMPLES.min(wave.len());
    let hi = MAX_ONESHOT_CHUNK_SAMPLES.min(wave.len());
    if hi <= lo + win {
        return hi;
    }
    let mut best_pos = hi;
    let mut best_energy = f32::INFINITY;
    let mut pos = lo;
    while pos + win <= hi {
        let mut e = 0.0f32;
        for &s in &wave[pos..pos + win] {
            e += s * s;
        }
        if e < best_energy {
            best_energy = e;
            best_pos = pos + win / 2;
        }
        pos += win;
    }
    best_pos
}

impl PhononModel {
    fn transcribe_single_chunk(&self, wave_16k: &[f32], ws: &mut Workspace) -> Transcript {
        let (mel, t_mel) = self.mel.compute_par(&self.pool, wave_16k);
        let t_len = run_encoder(self, &mel, t_mel, ws);
        if t_len == 0 {
            return Transcript {
                text: String::new(),
                token_ids: Vec::new(),
                words: Vec::new(),
            };
        }
        run_tdt_decode(self, &ws.buf_encp, t_len)
    }

    pub fn transcribe_f32(&self, wave_16k: &[f32], ws: &mut Workspace) -> Transcript {
        if wave_16k.is_empty() {
            return Transcript {
                text: String::new(),
                token_ids: Vec::new(),
                words: Vec::new(),
            };
        }
        if wave_16k.len() <= MAX_ONESHOT_CHUNK_SAMPLES {
            return self.transcribe_single_chunk(wave_16k, ws);
        }
        let mut text = String::new();
        let mut token_ids = Vec::new();
        let mut words = Vec::new();
        let mut offset = 0usize;
        while offset < wave_16k.len() {
            let rem = &wave_16k[offset..];
            let take = if rem.len() <= MAX_ONESHOT_CHUNK_SAMPLES {
                rem.len()
            } else {
                find_quiet_split(rem)
            };
            let tr = self.transcribe_single_chunk(&rem[..take], ws);
            if !tr.text.is_empty() {
                if !text.is_empty() {
                    text.push(' ');
                }
                text.push_str(&tr.text);
            }
            token_ids.extend(tr.token_ids);
            let off_s = (offset as f32) / (SAMPLE_RATE as f32);
            for mut w in tr.words {
                w.start_s += off_s;
                w.end_s += off_s;
                words.push(w);
            }
            offset += take;
        }
        Transcript {
            text,
            token_ids,
            words,
        }
    }
}
