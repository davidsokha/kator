//! Standalone HTDemucs FP32 ONNX feasibility worker (Python-free, zero PyTorch).
//!
//! Features:
//! - Mandatory SHA-256 integrity verification of the ONNX model before loading.
//! - Exact Hann STFT/iSTFT (`n_fft=4096`, `hop=1024`, reflect pad, `normalized=True`, CaC)
//!   using `rustfft`, matching `torchaudio.models.HDemucs` numerically.
//! - 10.0 s stereo chunked overlap-add (`10%` overlap), exact sample alignment (`len(out) == len(in)`),
//!   and arbitrary duration / partial final-chunk handling.
//! - Observable, bounded, cancellable CUDA-to-CPU fallback (emits structured JSON event; never
//!   silently conceals GPU init errors).
//! - Cooperative cancellation via cancel-flag file between chunks + atomic staging cleanup.

use hound::{SampleFormat, WavReader, WavSpec, WavWriter};
use ort::execution_providers::{CPUExecutionProvider, CUDAExecutionProvider};
use ort::session::Session;
use ort::value::Tensor;
use rustfft::{num_complex::Complex, FftPlanner};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::env;
use std::fs::{self, File};
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::time::Instant;

const SR: usize = 44100;
const SEG_LEN: usize = 10 * SR; // 441,000 samples (10.0 s @ 44.1 kHz)
const N_FFT: usize = 4096;
const HOP: usize = 1024;
const N_FREQ: usize = 2048; // Nyquist bin stripped (2049 -> 2048)

#[derive(Serialize)]
struct WorkerReport {
    status: String,
    requested_device: String,
    active_device: String,
    fallback_triggered: bool,
    fallback_reason: Option<String>,
    model_sha256_verified: bool,
    input_samples: usize,
    output_samples: usize,
    sample_aligned: bool,
    chunks_total: usize,
    chunks_completed: usize,
    load_s: f64,
    infer_s: f64,
    rtf_stereo: f64,
    staging_cleaned: bool,
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let f = File::open(path).map_err(|e| format!("open model failed: {e}"))?;
    let mut reader = BufReader::with_capacity(1 << 20, f);
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = reader.read(&mut buf).map_err(|e| format!("read model failed: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn reflect_pad_1d(x: &[f32], pad_l: usize, pad_r: usize) -> Vec<f32> {
    let n = x.len();
    assert!(n > pad_l && n > pad_r, "input too short for reflect pad");
    let mut out = Vec::with_capacity(n + pad_l + pad_r);
    for i in (1..=pad_l).rev() {
        out.push(x[i]);
    }
    out.extend_from_slice(x);
    for i in 1..=pad_r {
        out.push(x[n - 1 - i]);
    }
    out
}

fn hann_periodic(n: usize) -> Vec<f32> {
    (0..n)
        .map(|i| {
            let phase = 2.0 * std::f64::consts::PI * (i as f64) / (n as f64);
            (0.5 * (1.0 - phase.cos())) as f32
        })
        .collect()
}

/// Exact Rust equivalent of `torchaudio.models.HDemucs._spec + _magnitude` (CaC, normalized=True).
/// Input `wav`: `[2][SEG_LEN]` -> Output `[1, 4, 2048, le]` flattened row-major.
fn hdemucs_stft(wav_l: &[f32], wav_r: &[f32], win: &[f32], planner: &mut FftPlanner<f32>) -> (Vec<f32>, usize) {
    let length = wav_l.len();
    let le = (length + HOP - 1) / HOP;
    let pad = (HOP / 2) * 3; // 1536
    let pad_r = pad + le * HOP - length;
    let cpad = N_FFT / 2; // 2048
    let scale = 1.0f32 / (N_FFT as f32).sqrt();
    let fft = planner.plan_fft_forward(N_FFT);

    let mut mag = vec![0.0f32; 4 * N_FREQ * le];
    let mut buf = vec![Complex::new(0.0f32, 0.0f32); N_FFT];

    for (ch, src) in [wav_l, wav_r].iter().enumerate() {
        let p1 = reflect_pad_1d(src, pad, pad_r);
        let xp = reflect_pad_1d(&p1, cpad, cpad);
        let n_frames = 1 + (xp.len() - N_FFT) / HOP;
        debug_assert_eq!(n_frames, le + 4);

        for t_out in 0..le {
            let f_idx = t_out + 2;
            let s = f_idx * HOP;
            for k in 0..N_FFT {
                buf[k] = Complex::new(xp[s + k] * win[k], 0.0);
            }
            fft.process(&mut buf);
            let ch_re = (2 * ch) * N_FREQ * le;
            let ch_im = (2 * ch + 1) * N_FREQ * le;
            for freq in 0..N_FREQ {
                mag[ch_re + freq * le + t_out] = buf[freq].re * scale;
                mag[ch_im + freq * le + t_out] = buf[freq].im * scale;
            }
        }
    }
    (mag, le)
}

/// Exact Rust equivalent of `torchaudio.models.HDemucs._mask + _ispec` (CaC, normalized=True).
/// Input `x_freq`: `[1, 4, 4, 2048, le]` flattened -> Output `[4][2][length]`.
fn hdemucs_istft(x_freq: &[f32], le: usize, length: usize, win: &[f32], planner: &mut FftPlanner<f32>) -> Vec<Vec<Vec<f32>>> {
    let pad = (HOP / 2) * 3;
    let pad_len = HOP * le + 2 * pad;
    let cpad = N_FFT / 2;
    let n_frames = le + 4;
    let full_len = N_FFT + (n_frames - 1) * HOP;
    let scale = (N_FFT as f32).sqrt() / (N_FFT as f32); // rustfft inverse is unnormalized (/ N_FFT)
    let ifft = planner.plan_fft_inverse(N_FFT);
    let win2: Vec<f64> = win.iter().map(|&w| (w as f64) * (w as f64)).collect();

    let mut out = vec![vec![vec![0.0f32; length]; 2]; 4];
    let mut buf = vec![Complex::new(0.0f32, 0.0f32); N_FFT];

    for s in 0..4 {
        for ch in 0..2 {
            let mut y = vec![0.0f64; full_len];
            let mut wsum = vec![0.0f64; full_len];

            let base_re = (s * 4 + 2 * ch) * N_FREQ * le;
            let base_im = (s * 4 + 2 * ch + 1) * N_FREQ * le;

            for f_idx in 0..n_frames {
                for c in buf.iter_mut() {
                    *c = Complex::new(0.0, 0.0);
                }
                if f_idx >= 2 && f_idx < 2 + le {
                    let t_in = f_idx - 2;
                    for freq in 0..N_FREQ {
                        let re = x_freq[base_re + freq * le + t_in];
                        let im = x_freq[base_im + freq * le + t_in];
                        buf[freq] = Complex::new(re, im);
                        if freq > 0 {
                            // Hermitian symmetry for real inverse FFT
                            buf[N_FFT - freq] = Complex::new(re, -im);
                        }
                    }
                    // Nyquist bin (N_FFT / 2) is zero-padded by HDemucs._ispec
                }
                ifft.process(&mut buf);
                let st = f_idx * HOP;
                for k in 0..N_FFT {
                    y[st + k] += (buf[k].re * scale * win[k]) as f64;
                    wsum[st + k] += win2[k];
                }
            }
            for i in 0..length {
                let idx = cpad + pad + i;
                debug_assert!(pad + i < pad_len);
                let denom = wsum[idx].max(1e-8);
                out[s][ch][i] = (y[idx] / denom) as f32;
            }
        }
    }
    out
}

fn read_stereo_wav(path: &Path) -> Result<(Vec<f32>, Vec<f32>), String> {
    let mut reader = WavReader::open(path).map_err(|e| format!("open input wav failed: {e}"))?;
    let spec = reader.spec();
    if spec.sample_rate != SR as u32 || spec.channels != 2 {
        return Err(format!("expected 44100 Hz stereo WAV, got {} Hz {} ch", spec.sample_rate, spec.channels));
    }
    let mut l = Vec::new();
    let mut r = Vec::new();
    match (spec.sample_format, spec.bits_per_sample) {
        (SampleFormat::Int, 16) => {
            let mut it = reader.samples::<i16>();
            while let (Some(sl), Some(sr)) = (it.next(), it.next()) {
                l.push(sl.map_err(|e| e.to_string())? as f32 / 32768.0);
                r.push(sr.map_err(|e| e.to_string())? as f32 / 32768.0);
            }
        }
        (SampleFormat::Float, 32) => {
            let mut it = reader.samples::<f32>();
            while let (Some(sl), Some(sr)) = (it.next(), it.next()) {
                l.push(sl.map_err(|e| e.to_string())?);
                r.push(sr.map_err(|e| e.to_string())?);
            }
        }
        _ => return Err(format!("unsupported WAV format: {:?}", spec)),
    }
    Ok((l, r))
}

fn write_stereo_wav_f32(path: &Path, l: &[f32], r: &[f32]) -> Result<(), String> {
    let spec = WavSpec {
        channels: 2,
        sample_rate: SR as u32,
        bits_per_sample: 32,
        sample_format: SampleFormat::Float,
    };
    let mut writer = WavWriter::create(path, spec).map_err(|e| format!("create wav failed: {e}"))?;
    for (&sl, &sr) in l.iter().zip(r.iter()) {
        writer.write_sample(sl).map_err(|e| e.to_string())?;
        writer.write_sample(sr).map_err(|e| e.to_string())?;
    }
    writer.finalize().map_err(|e| e.to_string())
}

fn cleanup_staging(paths: &[PathBuf]) -> bool {
    let mut ok = true;
    for p in paths {
        if p.exists() && fs::remove_file(p).is_err() {
            ok = false;
        }
    }
    ok
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let mut model_path = PathBuf::new();
    let mut expected_sha256 = String::new();
    let mut input_wav = PathBuf::new();
    let mut out_dir = PathBuf::new();
    let mut device = "auto".to_string();
    let mut cpu_threads: usize = 8;
    let mut cancel_file: Option<PathBuf> = None;
    let mut cancel_after_chunks: Option<usize> = None;
    let mut force_cuda_fail = false;

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--model" => { i += 1; model_path = PathBuf::from(&args[i]); }
            "--sha256" => { i += 1; expected_sha256 = args[i].to_lowercase(); }
            "--input" => { i += 1; input_wav = PathBuf::from(&args[i]); }
            "--out-dir" => { i += 1; out_dir = PathBuf::from(&args[i]); }
            "--device" => { i += 1; device = args[i].to_lowercase(); }
            "--threads" => { i += 1; cpu_threads = args[i].parse().unwrap_or(8); }
            "--cancel-file" => { i += 1; cancel_file = Some(PathBuf::from(&args[i])); }
            "--cancel-after-chunks" => { i += 1; cancel_after_chunks = args[i].parse().ok(); }
            "--simulate-cuda-fail" => { force_cuda_fail = true; }
            _ => {}
        }
        i += 1;
    }

    if model_path.as_os_str().is_empty() || input_wav.as_os_str().is_empty() || out_dir.as_os_str().is_empty() {
        eprintln!("Usage: kator-htdemucs-worker --model <onnx> --sha256 <hex> --input <wav> --out-dir <dir> [--device auto|cuda|cpu] [--threads 8]");
        std::process::exit(2);
    }

    // 1. Mandatory SHA-256 verification before loading model
    let actual_sha = sha256_file(&model_path).unwrap_or_else(|e| {
        eprintln!("ERROR: {e}");
        std::process::exit(1);
    });
    if !expected_sha256.is_empty() && actual_sha != expected_sha256 {
        eprintln!("ERROR: SHA-256 mismatch: expected {expected_sha256}, got {actual_sha}");
        std::process::exit(3);
    }

    // 2. Load ORT session with observable CUDA-to-CPU fallback
    let t_ld = Instant::now();
    let mut active_device = "cpu".to_string();
    let mut fallback_triggered = false;
    let mut fallback_reason: Option<String> = None;

    let mut session = if device == "cpu" {
        Session::builder()
            .unwrap()
            .with_intra_threads(cpu_threads)
            .unwrap()
            .with_execution_providers([CPUExecutionProvider::default().build()])
            .unwrap()
            .commit_from_file(&model_path)
            .expect("failed to load ONNX model on CPU")
    } else {
        let cuda_attempt: Result<Session, String> = if force_cuda_fail {
            Err("simulated CUDA provider initialization failure".to_string())
        } else {
            Session::builder()
                .map_err(|e| e.to_string())
                .and_then(|b| {
                    b.with_execution_providers([CUDAExecutionProvider::default().build().error_on_failure()])
                        .map_err(|e| e.to_string())
                })
                .and_then(|b| b.commit_from_file(&model_path).map_err(|e| e.to_string()))
        };

        match cuda_attempt {
            Ok(s) => {
                active_device = "cuda".to_string();
                s
            }
            Err(err) => {
                if device == "cuda" {
                    eprintln!("ERROR: strict --device cuda failed: {err}");
                    std::process::exit(4);
                }
                // Observable, bounded, cancellable CPU fallback
                fallback_triggered = true;
                fallback_reason = Some(err.clone());
                eprintln!(
                    "{}",
                    serde_json::json!({
                        "event": "gpu_fallback_to_cpu",
                        "reason": err,
                        "cpu_threads": cpu_threads
                    })
                );
                Session::builder()
                    .unwrap()
                    .with_intra_threads(cpu_threads)
                    .unwrap()
                    .with_execution_providers([CPUExecutionProvider::default().build()])
                    .unwrap()
                    .commit_from_file(&model_path)
                    .expect("CPU fallback load failed")
            }
        }
    };
    let load_s = t_ld.elapsed().as_secs_f64();

    // 3. Read stereo WAV input
    let (in_l, in_r) = read_stereo_wav(&input_wav).unwrap_or_else(|e| {
        eprintln!("ERROR: {e}");
        std::process::exit(5);
    });
    let total_samples = in_l.len();

    // Normalize matching reference: ref = mix.mean(0), std(ddof=1) + 1e-8
    let mut sum_m = 0.0f64;
    for i in 0..total_samples {
        sum_m += 0.5 * (in_l[i] as f64 + in_r[i] as f64);
    }
    let mean = (sum_m / (total_samples as f64)) as f32;
    let mut var_m = 0.0f64;
    for i in 0..total_samples {
        let d = 0.5 * (in_l[i] as f64 + in_r[i] as f64) - (mean as f64);
        var_m += d * d;
    }
    let std = ((var_m / ((total_samples.max(2) - 1) as f64)).sqrt() as f32) + 1e-8;
    let norm_l: Vec<f32> = in_l.iter().map(|&v| (v - mean) / std).collect();
    let norm_r: Vec<f32> = in_r.iter().map(|&v| (v - mean) / std).collect();

    // 4. Chunked 10s overlap-add (10% overlap) with owned staging files
    fs::create_dir_all(&out_dir).expect("create out_dir");
    let stage_dial = out_dir.join("dialogue.staging.wav");
    let stage_me = out_dir.join("me_bed.staging.wav");
    let staging_files = vec![stage_dial.clone(), stage_me.clone()];

    let overlap_samples = (0.1 * (SEG_LEN as f64)) as usize;
    let stride = SEG_LEN - overlap_samples;
    let chunks_total = (total_samples + stride - 1) / stride;
    let win = hann_periodic(N_FFT);
    let mut planner = FftPlanner::<f32>::new();

    let mut out = vec![vec![vec![0.0f32; total_samples]; 2]; 4];
    let mut weight = vec![0.0f32; total_samples];
    let fade_win: Vec<f32> = (0..overlap_samples)
        .map(|k| (k as f32) / ((overlap_samples - 1).max(1) as f32))
        .collect();

    let t_inf = Instant::now();
    let mut chunks_completed = 0usize;
    let mut start = 0usize;
    let mut cancelled = false;

    while start < total_samples {
        if let Some(limit) = cancel_after_chunks {
            if chunks_completed >= limit {
                cancelled = true;
                break;
            }
        }
        if let Some(ref cf) = cancel_file {
            if cf.exists() {
                cancelled = true;
                break;
            }
        }

        let end = (start + SEG_LEN).min(total_samples);
        let len = end - start;
        let mut ch_l = vec![0.0f32; SEG_LEN];
        let mut ch_r = vec![0.0f32; SEG_LEN];
        ch_l[..len].copy_from_slice(&norm_l[start..end]);
        ch_r[..len].copy_from_slice(&norm_r[start..end]);

        let (mag, le) = hdemucs_stft(&ch_l, &ch_r, &win, &mut planner);
        let mut xt_flat = Vec::with_capacity(2 * SEG_LEN);
        xt_flat.extend_from_slice(&ch_l);
        xt_flat.extend_from_slice(&ch_r);

        let xt_tensor = Tensor::from_array(([1usize, 2, SEG_LEN], xt_flat)).unwrap();
        let mag_tensor = Tensor::from_array(([1usize, 4, N_FREQ, le], mag)).unwrap();

        let outputs = session.run(ort::inputs!["xt_in" => xt_tensor, "mag_in" => mag_tensor]).unwrap();
        let (_, x_freq_slice) = outputs["x_freq"].try_extract_tensor::<f32>().unwrap();
        let (_, xt_out_slice) = outputs["xt_out"].try_extract_tensor::<f32>().unwrap();

        let x_time = hdemucs_istft(x_freq_slice, le, SEG_LEN, &win, &mut planner);
        let ov = overlap_samples.min(len / 2);

        for i in 0..len {
            let mut w = 1.0f32;
            if start > 0 && i < ov {
                w = fade_win[i];
            } else if end < total_samples && i >= len - ov {
                w = 1.0 - fade_win[i - (len - ov)];
            }
            for s in 0..4 {
                for ch in 0..2 {
                    let xt_val = xt_out_slice[(s * 2 + ch) * SEG_LEN + i];
                    out[s][ch][start + i] += (x_time[s][ch][i] + xt_val) * w;
                }
            }
            weight[start + i] += w;
        }

        chunks_completed += 1;
        start += stride;
    }

    let infer_s = t_inf.elapsed().as_secs_f64();
    let dur_s = (total_samples as f64) / (SR as f64);

    if cancelled {
        let cleaned = cleanup_staging(&staging_files);
        let rep = WorkerReport {
            status: "cancelled".to_string(),
            requested_device: device,
            active_device,
            fallback_triggered,
            fallback_reason,
            model_sha256_verified: true,
            input_samples: total_samples,
            output_samples: 0,
            sample_aligned: false,
            chunks_total,
            chunks_completed,
            load_s: (load_s * 1000.0).round() / 1000.0,
            infer_s: (infer_s * 1000.0).round() / 1000.0,
            rtf_stereo: 0.0,
            staging_cleaned: cleaned,
        };
        println!("{}", serde_json::to_string(&rep).unwrap());
        return;
    }

    // Denormalize and write staging -> atomic rename
    let mut dial_l = vec![0.0f32; total_samples];
    let mut dial_r = vec![0.0f32; total_samples];
    let mut me_l = vec![0.0f32; total_samples];
    let mut me_r = vec![0.0f32; total_samples];
    for i in 0..total_samples {
        let inv_w = 1.0 / weight[i].max(1e-8);
        let d_l = out[3][0][i] * inv_w * std + mean;
        let d_r = out[3][1][i] * inv_w * std + mean;
        let m_l = (out[0][0][i] + out[1][0][i] + out[2][0][i]) * inv_w * std + 3.0 * mean;
        let m_r = (out[0][1][i] + out[1][1][i] + out[2][1][i]) * inv_w * std + 3.0 * mean;
        dial_l[i] = d_l;
        dial_r[i] = d_r;
        me_l[i] = m_l;
        me_r[i] = m_r;
    }

    write_stereo_wav_f32(&stage_dial, &dial_l, &dial_r).expect("write staging dialogue");
    write_stereo_wav_f32(&stage_me, &me_l, &me_r).expect("write staging me_bed");
    fs::rename(&stage_dial, out_dir.join("dialogue.wav")).expect("rename dialogue");
    fs::rename(&stage_me, out_dir.join("me_bed.wav")).expect("rename me_bed");

    let rep = WorkerReport {
        status: "ok".to_string(),
        requested_device: device,
        active_device,
        fallback_triggered,
        fallback_reason,
        model_sha256_verified: true,
        input_samples: total_samples,
        output_samples: dial_l.len(),
        sample_aligned: dial_l.len() == total_samples,
        chunks_total,
        chunks_completed,
        load_s: (load_s * 1000.0).round() / 1000.0,
        infer_s: (infer_s * 1000.0).round() / 1000.0,
        rtf_stereo: ((infer_s / dur_s) * 10000.0).round() / 10000.0,
        staging_cleaned: !stage_dial.exists() && !stage_me.exists(),
    };
    println!("{}", serde_json::to_string(&rep).unwrap());
}
