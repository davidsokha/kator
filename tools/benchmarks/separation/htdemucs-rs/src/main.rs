//! Hardened standalone HTDemucs FP32 ONNX feasibility worker (Python-free, zero PyTorch).
//!
//! Security & reliability hardening:
//! - Mandatory 64-hex SHA-256 verification before model loading (rejects missing/malformed/mismatched).
//! - Two-pass O(1)-memory streaming (constant ~15 MiB audio buffers for 1-min, 10-min, 30-min, 60-min
//!   episodes) preserving exact global audio normalization (`mean`, `std(ddof=1)`) and waveform parity.
//! - Unique owned staging directory + no-overwrite publication + pair-level `pair_complete.json`.
//! - Strict CLI validation, finite-sample validation, real CUDA-to-CPU observable fallback, and
//!   asynchronous cancel-file polling across model load, inference chunks, and publication.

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
use std::time::{Instant, SystemTime, UNIX_EPOCH};

const SR: usize = 44100;
const SEG_LEN: usize = 10 * SR; // 441,000 samples (10.0 s @ 44.1 kHz)
const OVERLAP_LEN: usize = SEG_LEN / 4; // 110,250 samples (25% = 2.5 s, Demucs default)
const STRIDE: usize = SEG_LEN - OVERLAP_LEN; // 330,750 samples (7.5 s)
const N_FFT: usize = 4096;
const HOP: usize = 1024;
const N_FREQ: usize = 2048;

#[derive(Serialize)]
struct WorkerReport {
    status: String,
    cancelled_phase: Option<String>,
    requested_device: String,
    active_device: String,
    fallback_triggered: bool,
    fallback_reason: Option<String>,
    model_sha256_verified: bool,
    cleaned_stale_staging_dirs: usize,
    input_samples: usize,
    output_samples: usize,
    sample_aligned: bool,
    chunks_total: usize,
    chunks_completed: usize,
    load_s: f64,
    infer_s: f64,
    rtf_stereo: f64,
    pair_complete: bool,
    staging_cleaned: bool,
}

#[derive(Serialize)]
struct PairCompletionManifest {
    pair_complete: bool,
    samples: usize,
    sample_rate_hz: usize,
    channels: usize,
    dialogue_file: String,
    me_bed_file: String,
}

enum OpError {
    Cancelled,
    Message(String),
}

fn is_valid_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn sha256_file_cancellable(path: &Path, cancel_file: &Option<PathBuf>) -> Result<String, OpError> {
    let f = File::open(path).map_err(|e| OpError::Message(format!("open model failed: {e}")))?;
    let mut reader = BufReader::with_capacity(1 << 20, f);
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        if is_cancelled(cancel_file) {
            return Err(OpError::Cancelled);
        }
        let n = reader.read(&mut buf).map_err(|e| OpError::Message(format!("read model failed: {e}")))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

/// Race-safe exclusive no-overwrite publication using atomic hard_link + unlink.
/// Never overwrites an existing destination file and only records ownership after hard_link succeeds.
fn publish_exclusive(src: &Path, dst: &Path, owned: &mut Vec<PathBuf>) -> Result<(), String> {
    fs::hard_link(src, dst).map_err(|e| format!("exclusive publish {:?} -> {:?} failed: {e}", src, dst))?;
    owned.push(dst.to_path_buf());
    fs::remove_file(src).map_err(|e| format!("unlink staging {:?} failed: {e}", src))?;
    Ok(())
}

/// Clean up ONLY files published by this worker plus its own staging directory.
fn rollback_owned(owned: &[PathBuf], stage_dir: &Path) -> bool {
    for p in owned {
        let _ = fs::remove_file(p);
    }
    fs::remove_dir_all(stage_dir).is_ok()
}

#[cfg(windows)]
fn is_pid_alive(pid: u32) -> bool {
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const STILL_ACTIVE: u32 = 259;
    extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut std::ffi::c_void;
        fn GetExitCodeProcess(handle: *mut std::ffi::c_void, exit_code: *mut u32) -> i32;
        fn CloseHandle(handle: *mut std::ffi::c_void) -> i32;
    }
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return false;
        }
        let mut code: u32 = 0;
        let ok = GetExitCodeProcess(h, &mut code);
        CloseHandle(h);
        ok != 0 && code == STILL_ACTIVE
    }
}

#[cfg(not(windows))]
fn is_pid_alive(pid: u32) -> bool {
    std::path::Path::new(&format!("/proc/{pid}")).exists()
}

/// Remove abandoned `.kator-stage-*` directories ONLY when `.kator-owner.json` confirms
/// exclusive `kator-htdemucs-worker` ownership AND the recorded owning PID is no longer active.
fn cleanup_stale_staging_dirs(out_dir: &Path) -> usize {
    let mut cleaned = 0usize;
    if let Ok(entries) = fs::read_dir(out_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if !name.starts_with(".kator-stage-") {
                continue;
            }
            let owner_path = path.join(".kator-owner.json");
            let Ok(owner_raw) = fs::read_to_string(&owner_path) else {
                continue;
            };
            let Ok(owner_val) = serde_json::from_str::<serde_json::Value>(&owner_raw) else {
                continue;
            };
            let worker_ok = owner_val.get("worker").and_then(|v| v.as_str()) == Some("kator-htdemucs-worker");
            let owner_pid = owner_val.get("pid").and_then(|v| v.as_u64()).and_then(|p| u32::try_from(p).ok());
            if let (true, Some(pid)) = (worker_ok, owner_pid) {
                if !is_pid_alive(pid) && fs::remove_dir_all(&path).is_ok() {
                    cleaned += 1;
                }
            }
        }
    }
    if cleaned > 0 {
        eprintln!(
            "{}",
            serde_json::json!({
                "event": "stale_staging_cleaned",
                "cleaned_staging_dirs": cleaned
            })
        );
    }
    cleaned
}

fn exit_cancelled(
    phase: &str,
    requested_device: String,
    active_device: String,
    fallback_triggered: bool,
    fallback_reason: Option<String>,
    model_sha256_verified: bool,
    cleaned_stale_staging_dirs: usize,
    input_samples: usize,
    chunks_total: usize,
    chunks_completed: usize,
    load_s: f64,
    infer_s: f64,
    staging_cleaned: bool,
) -> ! {
    let rep = WorkerReport {
        status: "cancelled".to_string(),
        cancelled_phase: Some(phase.to_string()),
        requested_device,
        active_device,
        fallback_triggered,
        fallback_reason,
        model_sha256_verified,
        cleaned_stale_staging_dirs,
        input_samples,
        output_samples: 0,
        sample_aligned: false,
        chunks_total,
        chunks_completed,
        load_s: (load_s * 1000.0).round() / 1000.0,
        infer_s: (infer_s * 1000.0).round() / 1000.0,
        rtf_stereo: 0.0,
        pair_complete: false,
        staging_cleaned,
    };
    println!("{}", serde_json::to_string(&rep).unwrap());
    std::process::exit(130);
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

fn hdemucs_stft(wav_l: &[f32], wav_r: &[f32], win: &[f32], planner: &mut FftPlanner<f32>) -> (Vec<f32>, usize) {
    let length = wav_l.len();
    let le = (length + HOP - 1) / HOP;
    let pad = (HOP / 2) * 3;
    let pad_r = pad + le * HOP - length;
    let cpad = N_FFT / 2;
    let scale = 1.0f32 / (N_FFT as f32).sqrt();
    let fft = planner.plan_fft_forward(N_FFT);

    let mut mag = vec![0.0f32; 4 * N_FREQ * le];
    let mut buf = vec![Complex::new(0.0f32, 0.0f32); N_FFT];

    for (ch, src) in [wav_l, wav_r].iter().enumerate() {
        let p1 = reflect_pad_1d(src, pad, pad_r);
        let xp = reflect_pad_1d(&p1, cpad, cpad);
        for t_out in 0..le {
            let s = (t_out + 2) * HOP;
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

fn hdemucs_istft(x_freq: &[f32], le: usize, length: usize, win: &[f32], planner: &mut FftPlanner<f32>) -> Vec<Vec<Vec<f32>>> {
    let pad = (HOP / 2) * 3;
    let cpad = N_FFT / 2;
    let n_frames = le + 4;
    let full_len = N_FFT + (n_frames - 1) * HOP;
    let scale = (N_FFT as f32).sqrt() / (N_FFT as f32);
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
                            buf[N_FFT - freq] = Complex::new(re, -im);
                        }
                    }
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
                out[s][ch][i] = (y[idx] / wsum[idx].max(1e-8)) as f32;
            }
        }
    }
    out
}

/// Pass 1: O(1)-memory streaming scan to compute exact global mean, std(ddof=1), sample count,
/// reject non-finite or malformed WAV inputs, and poll cancellation every 1 s of audio.
fn scan_global_stats(path: &Path, cancel_file: &Option<PathBuf>) -> Result<(usize, f32, f32), OpError> {
    let mut reader = WavReader::open(path).map_err(|e| OpError::Message(format!("open input wav failed: {e}")))?;
    let spec = reader.spec();
    if spec.sample_rate != SR as u32 || spec.channels != 2 {
        return Err(OpError::Message(format!(
            "expected 44100 Hz stereo WAV, got {} Hz {} ch",
            spec.sample_rate, spec.channels
        )));
    }

    let mut count: usize = 0;
    let mut mean: f64 = 0.0;
    let mut m2: f64 = 0.0;

    let mut update = |sl: f32, sr: f32| -> Result<(), OpError> {
        if count % SR == 0 && is_cancelled(cancel_file) {
            return Err(OpError::Cancelled);
        }
        if !sl.is_finite() || !sr.is_finite() {
            return Err(OpError::Message(format!("non-finite audio sample detected at frame {count}")));
        }
        let m = 0.5 * (sl as f64 + sr as f64);
        count += 1;
        let delta = m - mean;
        mean += delta / (count as f64);
        let delta2 = m - mean;
        m2 += delta * delta2;
        Ok(())
    };

    match (spec.sample_format, spec.bits_per_sample) {
        (SampleFormat::Int, 16) => {
            let mut it = reader.samples::<i16>();
            while let Some(sl_res) = it.next() {
                let sl = sl_res.map_err(|e| OpError::Message(e.to_string()))? as f32 / 32768.0;
                let sr = it
                    .next()
                    .ok_or_else(|| OpError::Message("truncated stereo frame".to_string()))?
                    .map_err(|e| OpError::Message(e.to_string()))? as f32
                    / 32768.0;
                update(sl, sr)?;
            }
        }
        (SampleFormat::Float, 32) => {
            let mut it = reader.samples::<f32>();
            while let Some(sl_res) = it.next() {
                let sl = sl_res.map_err(|e| OpError::Message(e.to_string()))?;
                let sr = it
                    .next()
                    .ok_or_else(|| OpError::Message("truncated stereo frame".to_string()))?
                    .map_err(|e| OpError::Message(e.to_string()))?;
                update(sl, sr)?;
            }
        }
        _ => return Err(OpError::Message(format!("unsupported WAV format: {:?}", spec))),
    }

    if count < 2 {
        return Err(OpError::Message("input WAV must contain at least 2 stereo frames".to_string()));
    }
    let std = ((m2 / ((count - 1) as f64)).sqrt() as f32) + 1e-8;
    Ok((count, mean as f32, std))
}

struct StreamingWavReader {
    reader: WavReader<BufReader<File>>,
    is_float: bool,
}

impl StreamingWavReader {
    fn open(path: &Path) -> Result<Self, String> {
        let reader = WavReader::open(path).map_err(|e| e.to_string())?;
        let is_float = reader.spec().sample_format == SampleFormat::Float;
        Ok(Self { reader, is_float })
    }

    fn read_frames(&mut self, max_frames: usize, out_l: &mut Vec<f32>, out_r: &mut Vec<f32>) -> Result<usize, String> {
        let mut read = 0;
        if self.is_float {
            let mut it = self.reader.samples::<f32>();
            while read < max_frames {
                let Some(sl_res) = it.next() else { break };
                let sl = sl_res.map_err(|e| e.to_string())?;
                let sr = it.next().ok_or("truncated stereo frame")?.map_err(|e| e.to_string())?;
                out_l.push(sl);
                out_r.push(sr);
                read += 1;
            }
        } else {
            let mut it = self.reader.samples::<i16>();
            while read < max_frames {
                let Some(sl_res) = it.next() else { break };
                let sl = sl_res.map_err(|e| e.to_string())? as f32 / 32768.0;
                let sr = it.next().ok_or("truncated stereo frame")?.map_err(|e| e.to_string())? as f32 / 32768.0;
                out_l.push(sl);
                out_r.push(sr);
                read += 1;
            }
        }
        Ok(read)
    }
}

fn is_cancelled(cancel_file: &Option<PathBuf>) -> bool {
    cancel_file.as_ref().map(|p| p.exists()).unwrap_or(false)
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let mut model_path: Option<PathBuf> = None;
    let mut expected_sha256: Option<String> = None;
    let mut input_wav: Option<PathBuf> = None;
    let mut out_dir: Option<PathBuf> = None;
    let mut device = "auto".to_string();
    let mut cpu_threads: usize = 8;
    let mut cancel_file: Option<PathBuf> = None;
    let mut cleanup_stale_staging = false;
    let mut fail_after_publish_step: Option<u8> = None;

    let mut i = 1;
    while i < args.len() {
        let flag = args[i].as_str();
        let next_val = |idx: &mut usize, name: &str| -> String {
            *idx += 1;
            if *idx >= args.len() {
                eprintln!("ERROR: missing value for {name}");
                std::process::exit(2);
            }
            args[*idx].clone()
        };
        match flag {
            "--model" => model_path = Some(PathBuf::from(next_val(&mut i, "--model"))),
            "--sha256" => expected_sha256 = Some(next_val(&mut i, "--sha256").to_lowercase()),
            "--input" => input_wav = Some(PathBuf::from(next_val(&mut i, "--input"))),
            "--out-dir" => out_dir = Some(PathBuf::from(next_val(&mut i, "--out-dir"))),
            "--device" => device = next_val(&mut i, "--device").to_lowercase(),
            "--threads" => {
                let v = next_val(&mut i, "--threads");
                cpu_threads = v.parse::<usize>().unwrap_or(0);
                if cpu_threads == 0 || cpu_threads > 64 {
                    eprintln!("ERROR: --threads must be 1..=64, got {v}");
                    std::process::exit(2);
                }
            }
            "--cancel-file" => cancel_file = Some(PathBuf::from(next_val(&mut i, "--cancel-file"))),
            "--cleanup-stale-staging" => cleanup_stale_staging = true,
            "--fail-after-publish-step" => {
                let v = next_val(&mut i, "--fail-after-publish-step");
                let step = v.parse::<u8>().unwrap_or(0);
                if step != 1 && step != 2 {
                    eprintln!("ERROR: --fail-after-publish-step must be 1 or 2, got {v}");
                    std::process::exit(2);
                }
                fail_after_publish_step = Some(step);
            }
            other => {
                eprintln!("ERROR: unknown CLI argument: {other}");
                std::process::exit(2);
            }
        }
        i += 1;
    }

    if !matches!(device.as_str(), "auto" | "cuda" | "cpu") {
        eprintln!("ERROR: --device must be auto|cuda|cpu, got {device}");
        std::process::exit(2);
    }

    let (Some(model_path), Some(input_wav), Some(out_dir)) = (model_path, input_wav, out_dir) else {
        eprintln!("Usage: kator-htdemucs-worker --model <onnx> --sha256 <64-hex> --input <wav> --out-dir <dir> [--device auto|cuda|cpu] [--threads 8] [--cancel-file <path>] [--cleanup-stale-staging]");
        std::process::exit(2);
    };

    // P0: Mandatory 64-hex SHA-256 verification before loading model (with cancellation polling)
    let Some(expected_sha256) = expected_sha256 else {
        eprintln!("ERROR: --sha256 is mandatory and cannot be omitted");
        std::process::exit(3);
    };
    if !is_valid_sha256_hex(&expected_sha256) {
        eprintln!("ERROR: --sha256 must be a 64-character hex digest, got '{expected_sha256}'");
        std::process::exit(3);
    }
    let actual_sha = match sha256_file_cancellable(&model_path, &cancel_file) {
        Ok(h) => h,
        Err(OpError::Cancelled) => {
            exit_cancelled("hashing", device, "none".to_string(), false, None, false, 0, 0, 0, 0, 0.0, 0.0, true);
        }
        Err(OpError::Message(e)) => {
            eprintln!("ERROR: {e}");
            std::process::exit(3);
        }
    };
    if actual_sha != expected_sha256 {
        eprintln!("ERROR: SHA-256 mismatch: expected {expected_sha256}, got {actual_sha}");
        std::process::exit(3);
    }

    // P0: Create output dir, optionally clean stale staging dirs, and enforce no-overwrite before work
    fs::create_dir_all(&out_dir).unwrap_or_else(|e| {
        eprintln!("ERROR: create out-dir failed: {e}");
        std::process::exit(6);
    });
    let cleaned_stale_staging_dirs = if cleanup_stale_staging {
        cleanup_stale_staging_dirs(&out_dir)
    } else {
        0
    };
    let final_dial = out_dir.join("dialogue.wav");
    let final_me = out_dir.join("me_bed.wav");
    let final_manifest = out_dir.join("pair_complete.json");
    if final_dial.exists() || final_me.exists() || final_manifest.exists() {
        eprintln!("ERROR: target output files already exist in {:?}; refusing to overwrite", out_dir);
        std::process::exit(6);
    }

    // Pass 1: O(1)-memory global normalization stats + finite check (with cancellation polling)
    let (total_samples, mean, std) = match scan_global_stats(&input_wav, &cancel_file) {
        Ok(v) => v,
        Err(OpError::Cancelled) => {
            exit_cancelled(
                "scanning",
                device,
                "none".to_string(),
                false,
                None,
                true,
                cleaned_stale_staging_dirs,
                0,
                0,
                0,
                0.0,
                0.0,
                true,
            );
        }
        Err(OpError::Message(e)) => {
            eprintln!("ERROR: {e}");
            std::process::exit(5);
        }
    };
    let chunks_total = (total_samples + STRIDE - 1) / STRIDE;

    if is_cancelled(&cancel_file) {
        exit_cancelled(
            "preflight",
            device,
            "none".to_string(),
            false,
            None,
            true,
            cleaned_stale_staging_dirs,
            total_samples,
            chunks_total,
            0,
            0.0,
            0.0,
            true,
        );
    }

    // Load ORT session with real observable CUDA-to-CPU fallback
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
        let cuda_attempt: Result<Session, String> = Session::builder()
            .map_err(|e| e.to_string())
            .and_then(|b| {
                b.with_execution_providers([CUDAExecutionProvider::default().build().error_on_failure()])
                    .map_err(|e| e.to_string())
            })
            .and_then(|b| b.commit_from_file(&model_path).map_err(|e| e.to_string()));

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

    if is_cancelled(&cancel_file) {
        exit_cancelled(
            "loading",
            device,
            active_device,
            fallback_triggered,
            fallback_reason,
            true,
            cleaned_stale_staging_dirs,
            total_samples,
            chunks_total,
            0,
            load_s,
            0.0,
            true,
        );
    }

    // Create unique owned staging directory with explicit ownership metadata
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    let stage_dir = out_dir.join(format!(".kator-stage-{}-{nanos}", std::process::id()));
    fs::create_dir_all(&stage_dir).expect("create staging dir");
    let owner_meta = serde_json::json!({
        "worker": "kator-htdemucs-worker",
        "pid": std::process::id(),
        "created_nanos": nanos
    });
    fs::write(stage_dir.join(".kator-owner.json"), serde_json::to_string(&owner_meta).unwrap())
        .expect("write staging owner metadata");
    let stage_dial = stage_dir.join("dialogue.wav");
    let stage_me = stage_dir.join("me_bed.wav");

    let wav_spec = WavSpec {
        channels: 2,
        sample_rate: SR as u32,
        bits_per_sample: 32,
        sample_format: SampleFormat::Float,
    };
    let mut dial_writer = WavWriter::create(&stage_dial, wav_spec).expect("create staged dialogue");
    let mut me_writer = WavWriter::create(&stage_me, wav_spec).expect("create staged me_bed");

    let is_waveform_mix = session.inputs.iter().any(|i| i.name == "mix");
    let is_roformer_sources = session.outputs.iter().any(|o| o.name == "sources");
    let seg_len: usize = if !is_waveform_mix {
        SEG_LEN
    } else if is_roformer_sources {
        352_800 // 8.0 s @ 44.1 kHz (Mel-Band RoFormer)
    } else {
        343_980 // 7.8 s @ 44.1 kHz (HTDemucs FT Vocals)
    };
    let overlap_len: usize = seg_len / 4;
    let stride: usize = seg_len - overlap_len;
    let chunks_total = if total_samples <= seg_len {
        1
    } else {
        1 + (total_samples - seg_len + stride - 1) / stride
    };

    // Pass 2: O(1)-memory streaming overlap-add
    let mut stream = StreamingWavReader::open(&input_wav).expect("reopen wav");
    let mut ring_l: Vec<f32> = Vec::with_capacity(seg_len);
    let mut ring_r: Vec<f32> = Vec::with_capacity(seg_len);
    stream.read_frames(seg_len, &mut ring_l, &mut ring_r).expect("initial read");

    // Carry-over overlap tail (at most overlap_len samples = < 2 MiB)
    let mut tail_d_l = vec![0.0f32; overlap_len];
    let mut tail_d_r = vec![0.0f32; overlap_len];
    let mut tail_m_l = vec![0.0f32; overlap_len];
    let mut tail_m_r = vec![0.0f32; overlap_len];
    let mut tail_w = vec![0.0f32; overlap_len];
    let mut has_tail = false;

    let win = hann_periodic(N_FFT);
    let mut planner = FftPlanner::<f32>::new();
    let fade_win: Vec<f32> = (0..overlap_len)
        .map(|k| {
            let t = (k as f64) / ((overlap_len - 1).max(1) as f64);
            (0.5 * (1.0 - (std::f64::consts::PI * t).cos())) as f32
        })
        .collect();

    let t_inf = Instant::now();
    let mut chunks_completed = 0usize;
    let mut start = 0usize;
    let mut samples_written = 0usize;
    let mut cancelled = false;

    while start < total_samples {
        if is_cancelled(&cancel_file) {
            cancelled = true;
            break;
        }

        let end = (start + seg_len).min(total_samples);
        let len = end - start;
        let mut ch_l = vec![0.0f32; seg_len];
        let mut ch_r = vec![0.0f32; seg_len];
        if is_waveform_mix {
            for i in 0..len {
                ch_l[i] = ring_l[i];
                ch_r[i] = ring_r[i];
            }
        } else {
            for i in 0..len {
                ch_l[i] = (ring_l[i] - mean) / std;
                ch_r[i] = (ring_r[i] - mean) / std;
            }
        }

        let mut raw_d_l = vec![0.0f32; seg_len];
        let mut raw_d_r = vec![0.0f32; seg_len];
        let mut raw_m_l = vec![0.0f32; seg_len];
        let mut raw_m_r = vec![0.0f32; seg_len];

        if is_waveform_mix {
            let mut mix_flat = Vec::with_capacity(2 * seg_len);
            mix_flat.extend_from_slice(&ch_l);
            mix_flat.extend_from_slice(&ch_r);
            let mix_tensor = Tensor::from_array(([1usize, 2, seg_len], mix_flat)).unwrap();
            let outputs = session.run(ort::inputs!["mix" => mix_tensor]).unwrap();
            if is_roformer_sources {
                let (_, src_slice) = outputs["sources"].try_extract_tensor::<f32>().unwrap();
                for i in 0..len {
                    raw_d_l[i] = src_slice[i];
                    raw_d_r[i] = src_slice[seg_len + i];
                    raw_m_l[i] = src_slice[2 * seg_len + i];
                    raw_m_r[i] = src_slice[3 * seg_len + i];
                }
            } else {
                let (_, stems_slice) = outputs["stems"].try_extract_tensor::<f32>().unwrap();
                for i in 0..len {
                    let vl = stems_slice[(3 * 2) * seg_len + i];
                    let vr = stems_slice[(3 * 2 + 1) * seg_len + i];
                    raw_d_l[i] = vl;
                    raw_d_r[i] = vr;
                    raw_m_l[i] = ch_l[i] - vl;
                    raw_m_r[i] = ch_r[i] - vr;
                }
            }
        } else {
            let (mag, le) = hdemucs_stft(&ch_l, &ch_r, &win, &mut planner);
            let mut xt_flat = Vec::with_capacity(2 * seg_len);
            xt_flat.extend_from_slice(&ch_l);
            xt_flat.extend_from_slice(&ch_r);

            let xt_tensor = Tensor::from_array(([1usize, 2, seg_len], xt_flat)).unwrap();
            let mag_tensor = Tensor::from_array(([1usize, 4, N_FREQ, le], mag)).unwrap();

            let outputs = session.run(ort::inputs!["xt_in" => xt_tensor, "mag_in" => mag_tensor]).unwrap();
            let (_, x_freq_slice) = outputs["x_freq"].try_extract_tensor::<f32>().unwrap();
            let (_, xt_out_slice) = outputs["xt_out"].try_extract_tensor::<f32>().unwrap();
            let x_time = hdemucs_istft(x_freq_slice, le, seg_len, &win, &mut planner);
            for i in 0..len {
                raw_d_l[i] = x_time[3][0][i] + xt_out_slice[(3 * 2) * seg_len + i];
                raw_d_r[i] = x_time[3][1][i] + xt_out_slice[(3 * 2 + 1) * seg_len + i];
                raw_m_l[i] = (x_time[0][0][i] + xt_out_slice[i])
                    + (x_time[1][0][i] + xt_out_slice[2 * seg_len + i])
                    + (x_time[2][0][i] + xt_out_slice[4 * seg_len + i]);
                raw_m_r[i] = (x_time[0][1][i] + xt_out_slice[seg_len + i])
                    + (x_time[1][1][i] + xt_out_slice[3 * seg_len + i])
                    + (x_time[2][1][i] + xt_out_slice[5 * seg_len + i]);
            }
        }

        let ov = overlap_len.min(len / 2);
        let is_last = end >= total_samples;
        let emit_len = if is_last { len } else { stride };

        for i in 0..emit_len {
            let mut w = 1.0f32;
            if start > 0 && i < ov {
                w = fade_win[i];
            } else if !is_last && i >= len - ov {
                w = 1.0 - fade_win[i - (len - ov)];
            }

            let d_l = raw_d_l[i] * w;
            let d_r = raw_d_r[i] * w;
            let m_l = raw_m_l[i] * w;
            let m_r = raw_m_r[i] * w;

            let (acc_dl, acc_dr, acc_ml, acc_mr, acc_w) = if has_tail && i < overlap_len {
                (tail_d_l[i] + d_l, tail_d_r[i] + d_r, tail_m_l[i] + m_l, tail_m_r[i] + m_r, tail_w[i] + w)
            } else {
                (d_l, d_r, m_l, m_r, w)
            };

            let inv_w = 1.0 / acc_w.max(1e-8);
            if is_waveform_mix {
                dial_writer.write_sample(acc_dl * inv_w).unwrap();
                dial_writer.write_sample(acc_dr * inv_w).unwrap();
                me_writer.write_sample(acc_ml * inv_w).unwrap();
                me_writer.write_sample(acc_mr * inv_w).unwrap();
            } else {
                dial_writer.write_sample(acc_dl * inv_w * std).unwrap();
                dial_writer.write_sample(acc_dr * inv_w * std).unwrap();
                me_writer.write_sample(acc_ml * inv_w * std + mean).unwrap();
                me_writer.write_sample(acc_mr * inv_w * std + mean).unwrap();
            }
            samples_written += 1;
        }

        if !is_last {
            // Save [stride .. len] (= overlap_len) into tail buffer for next chunk
            for k in 0..overlap_len {
                let i = stride + k;
                let mut w = 1.0f32;
                if i >= len - ov {
                    w = 1.0 - fade_win[i - (len - ov)];
                }
                tail_d_l[k] = raw_d_l[i] * w;
                tail_d_r[k] = raw_d_r[i] * w;
                tail_m_l[k] = raw_m_l[i] * w;
                tail_m_r[k] = raw_m_r[i] * w;
                tail_w[k] = w;
            }
            has_tail = true;

            // Advance input ring by stride (keep last overlap_len, read next stride from disk)
            ring_l.drain(0..stride);
            ring_r.drain(0..stride);
            stream.read_frames(stride, &mut ring_l, &mut ring_r).expect("stream next chunk");
        }

        chunks_completed += 1;
        eprintln!("KATOR_SEPARATION_PROGRESS {chunks_completed}/{chunks_total}");
        if is_last {
            break;
        }
        start += stride;
    }

    let infer_s = t_inf.elapsed().as_secs_f64();
    let dur_s = (total_samples as f64) / (SR as f64);

    if cancelled || is_cancelled(&cancel_file) {
        drop(dial_writer);
        drop(me_writer);
        let cleaned = fs::remove_dir_all(&stage_dir).is_ok();
        exit_cancelled(
            "inference",
            device,
            active_device,
            fallback_triggered,
            fallback_reason,
            true,
            cleaned_stale_staging_dirs,
            total_samples,
            chunks_total,
            chunks_completed,
            load_s,
            infer_s,
            cleaned,
        );
    }

    dial_writer.finalize().expect("finalize dialogue");
    me_writer.finalize().expect("finalize me_bed");

    let manifest = PairCompletionManifest {
        pair_complete: true,
        samples: samples_written,
        sample_rate_hz: SR,
        channels: 2,
        dialogue_file: "dialogue.wav".to_string(),
        me_bed_file: "me_bed.wav".to_string(),
    };
    let stage_manifest = stage_dir.join("pair_complete.json");
    fs::write(&stage_manifest, serde_json::to_string_pretty(&manifest).unwrap()).expect("write manifest");

    // Race-safe exclusive no-overwrite publication with owned-artifact-only rollback
    let mut owned_published: Vec<PathBuf> = Vec::new();
    let publish_steps: [(&Path, &Path, u8); 3] = [
        (&stage_dial, &final_dial, 1),
        (&stage_me, &final_me, 2),
        (&stage_manifest, &final_manifest, 3),
    ];

    for (src, dst, step_num) in publish_steps {
        if is_cancelled(&cancel_file) {
            let cleaned = rollback_owned(&owned_published, &stage_dir);
            exit_cancelled(
                "publication",
                device,
                active_device,
                fallback_triggered,
                fallback_reason,
                true,
                cleaned_stale_staging_dirs,
                total_samples,
                chunks_total,
                chunks_completed,
                load_s,
                infer_s,
                cleaned,
            );
        }
        if let Err(e) = publish_exclusive(src, dst, &mut owned_published) {
            rollback_owned(&owned_published, &stage_dir);
            eprintln!("ERROR: {e}");
            std::process::exit(6);
        }
        if fail_after_publish_step == Some(step_num) {
            rollback_owned(&owned_published, &stage_dir);
            eprintln!("ERROR: injected publication interruption after step {step_num}; rolled back owned artifacts");
            std::process::exit(7);
        }
    }

    let staging_cleaned = fs::remove_dir_all(&stage_dir).is_ok();

    let rep = WorkerReport {
        status: "ok".to_string(),
        cancelled_phase: None,
        requested_device: device,
        active_device,
        fallback_triggered,
        fallback_reason,
        model_sha256_verified: true,
        cleaned_stale_staging_dirs,
        input_samples: total_samples,
        output_samples: samples_written,
        sample_aligned: samples_written == total_samples,
        chunks_total,
        chunks_completed,
        load_s: (load_s * 1000.0).round() / 1000.0,
        infer_s: (infer_s * 1000.0).round() / 1000.0,
        rtf_stereo: ((infer_s / dur_s) * 10000.0).round() / 10000.0,
        pair_complete: final_manifest.exists(),
        staging_cleaned,
    };
    println!("{}", serde_json::to_string(&rep).unwrap());
}
