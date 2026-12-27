//! Isolated standalone native speech feasibility worker (Phase 3 — zero Python).
//!
//! Subcommands:
//! - `sensevoice`:   SenseVoiceSmall INT8 CPU ASR via native `sherpa-onnx-c-api` DLL.
//! - `cohere`:       Cohere Transcribe 2 Nano Q8_0 ASR via native `crispasr` (CPU or Vulkan build).
//! - `diarize`:      Pyannote 3 INT8 + CAM++ CPU speaker diarization via native `sherpa-onnx-c-api` DLL.
//! - `whisper`:     Whisper Large v3 Turbo Q5_0 ASR via native `whisper-cli` (CPU or Vulkan build).
//! - `gpu-devices`: Lists the Vulkan GPU devices, for automatic backend selection.
//!
//! Reuses Kator's standalone hardening contract:
//! - Mandatory 64-hex SHA-256 verification of all model/token artifacts before loading.
//! - Strict CLI validation, finite 16 kHz mono WAV validation, and offline execution.
//! - Cooperative `--cancel-file` polling (exit code 130) with immediate child termination.
//! - Race-safe exclusive no-overwrite JSON publication (`fs::hard_link` + `fs::remove_file`).

mod sherpa_ffi;
mod vulkan_probe;

use hound::{SampleFormat, WavReader};
use libloading::{Library, Symbol};
use serde::Serialize;
use sha2::{Digest, Sha256};
use sherpa_ffi::{
    SherpaOnnxOfflineRecognizerConfig, SherpaOnnxOfflineRecognizerResult,
    SherpaOnnxOfflineSpeakerDiarizationConfig, SherpaOnnxOfflineSpeakerDiarizationSegment,
};
use std::env;
use std::ffi::{c_void, CStr, CString};
use std::fs::{self, File};
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Maximum supported input audio duration for single-buffer CPU speech processing (1 hour = ~220 MiB f32 PCM).
const MAX_INPUT_DURATION_S: usize = 3600;
const MAX_INPUT_SAMPLES_16K: usize = MAX_INPUT_DURATION_S * 16000;

// =========================================================================
// Minimal Standalone Transcript & Project-Local Speaker Draft Contracts (v1)
// =========================================================================

#[derive(Serialize)]
struct TranscriptSegment {
    start_ms: u64,
    end_ms: u64,
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    language: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    emotion: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    marks: Option<Vec<[u64; 2]>>,
}

#[derive(Serialize)]
struct TranscriptDraftContract {
    schema_version: u32,
    contract: String,
    engine: String,
    device: String,
    audio_duration_ms: u64,
    load_s: f64,
    infer_s: f64,
    rtf: f64,
    segments: Vec<TranscriptSegment>,
}

#[derive(Serialize)]
struct SpeakerSegment {
    start_ms: u64,
    end_ms: u64,
    speaker_id: String,
}

#[derive(Serialize)]
struct SpeakerDraftContract {
    schema_version: u32,
    contract: String,
    engine: String,
    device: String,
    speaker_scope: String,
    audio_duration_ms: u64,
    load_s: f64,
    infer_s: f64,
    rtf: f64,
    speaker_count: usize,
    speakers: Vec<String>,
    segments: Vec<SpeakerSegment>,
}

// =========================================================================
// Shared Hardening Helpers
// =========================================================================

fn is_valid_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn is_cancelled(cf: &Option<PathBuf>) -> bool {
    cf.as_ref().map(|p| p.exists()).unwrap_or(false)
}

fn exit_cancelled(subcmd: &str, phase: &str) -> ! {
    println!(
        "{}",
        serde_json::json!({
            "status": "cancelled",
            "subcommand": subcmd,
            "cancelled_phase": phase
        })
    );
    std::process::exit(130);
}

fn verify_sha256_cancellable(
    subcmd: &str,
    label: &str,
    path: &Path,
    expected: &str,
    cancel_file: &Option<PathBuf>,
) {
    if !is_valid_sha256_hex(expected) {
        eprintln!("ERROR: invalid 64-hex SHA-256 for {label}: '{expected}'");
        std::process::exit(3);
    }
    let f = File::open(path).unwrap_or_else(|e| {
        eprintln!("ERROR: open {label} ({:?}) failed: {e}", path);
        std::process::exit(3);
    });
    let mut reader = BufReader::with_capacity(1 << 20, f);
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        if is_cancelled(cancel_file) {
            exit_cancelled(subcmd, "hashing");
        }
        let n = reader.read(&mut buf).unwrap_or_else(|e| {
            eprintln!("ERROR: read {label} failed: {e}");
            std::process::exit(3);
        });
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let got = hex::encode(hasher.finalize());
    if got != expected {
        eprintln!("ERROR: {label} SHA-256 mismatch: expected {expected}, got {got}");
        std::process::exit(3);
    }
}

fn read_mono_16k_wav(path: &Path, cancel_file: &Option<PathBuf>, subcmd: &str) -> (Vec<f32>, u32) {
    let mut reader = WavReader::open(path).unwrap_or_else(|e| {
        eprintln!("ERROR: open input WAV {:?} failed: {e}", path);
        std::process::exit(5);
    });
    let spec = reader.spec();
    if spec.channels != 1 || spec.sample_rate != 16000 {
        eprintln!(
            "ERROR: expected 16000 Hz mono WAV, got {} Hz {} ch",
            spec.sample_rate, spec.channels
        );
        std::process::exit(5);
    }
    let declared_samples = reader.len() as usize;
    if declared_samples > MAX_INPUT_SAMPLES_16K {
        eprintln!(
            "ERROR: input WAV duration exceeds maximum supported bound ({MAX_INPUT_DURATION_S} s / {MAX_INPUT_SAMPLES_16K} samples)"
        );
        std::process::exit(5);
    }
    let mut samples = Vec::with_capacity(declared_samples.min(MAX_INPUT_SAMPLES_16K));
    match (spec.sample_format, spec.bits_per_sample) {
        (SampleFormat::Int, 16) => {
            for (idx, s) in reader.samples::<i16>().enumerate() {
                if idx % 16000 == 0 && is_cancelled(cancel_file) {
                    exit_cancelled(subcmd, "reading_audio");
                }
                let v = s.unwrap_or_else(|e| {
                    eprintln!("ERROR: corrupt PCM16 sample: {e}");
                    std::process::exit(5);
                }) as f32
                    / 32768.0;
                samples.push(v);
            }
        }
        (SampleFormat::Float, 32) => {
            for (idx, s) in reader.samples::<f32>().enumerate() {
                if idx % 16000 == 0 && is_cancelled(cancel_file) {
                    exit_cancelled(subcmd, "reading_audio");
                }
                let v = s.unwrap_or_else(|e| {
                    eprintln!("ERROR: corrupt float32 sample: {e}");
                    std::process::exit(5);
                });
                if !v.is_finite() {
                    eprintln!("ERROR: non-finite sample at index {idx}");
                    std::process::exit(5);
                }
                samples.push(v);
            }
        }
        _ => {
            eprintln!("ERROR: unsupported WAV format: {:?}", spec);
            std::process::exit(5);
        }
    }
    if samples.is_empty() {
        eprintln!("ERROR: input WAV has 0 samples");
        std::process::exit(5);
    }
    (samples, spec.sample_rate)
}

fn publish_json_exclusive<T: Serialize>(out_json: &Path, payload: &T) {
    if let Some(parent) = out_json.parent() {
        fs::create_dir_all(parent).unwrap_or_else(|e| {
            eprintln!("ERROR: create output parent dir failed: {e}");
            std::process::exit(6);
        });
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let stage = out_json.with_extension(format!("stage-{}-{nanos}.json", std::process::id()));
    let body = serde_json::to_string_pretty(payload).unwrap();
    fs::write(&stage, &body).unwrap_or_else(|e| {
        eprintln!("ERROR: write staged JSON failed: {e}");
        std::process::exit(6);
    });
    if let Err(e) = fs::hard_link(&stage, out_json) {
        let _ = fs::remove_file(&stage);
        eprintln!("ERROR: exclusive publication to {:?} failed: {e}", out_json);
        std::process::exit(6);
    }
    let _ = fs::remove_file(&stage);
}

fn parse_strict_i32(val: &str, name: &str, min: i32, max: i32) -> i32 {
    let parsed = val.parse::<i32>().unwrap_or_else(|_| {
        eprintln!("ERROR: {name} must be an integer in {min}..={max}, got '{val}'");
        std::process::exit(2);
    });
    if parsed < min || parsed > max {
        eprintln!("ERROR: {name} out of range ({min}..={max}), got {parsed}");
        std::process::exit(2);
    }
    parsed
}

fn parse_strict_f32(val: &str, name: &str, min: f32, max: f32) -> f32 {
    let parsed = val.parse::<f32>().unwrap_or_else(|_| {
        eprintln!("ERROR: {name} must be a finite number in {min}..={max}, got '{val}'");
        std::process::exit(2);
    });
    if !parsed.is_finite() || parsed < min || parsed > max {
        eprintln!("ERROR: {name} out of range ({min}..={max}), got {parsed}");
        std::process::exit(2);
    }
    parsed
}

fn validate_segment_interval(
    start_ms: u64,
    end_ms: u64,
    audio_dur_ms: u64,
    prev_start_ms: u64,
) -> Result<(u64, u64), String> {
    if start_ms > audio_dur_ms || end_ms > audio_dur_ms {
        return Err(format!(
            "segment [{start_ms}, {end_ms}] exceeds audio_duration_ms={audio_dur_ms}"
        ));
    }
    if end_ms <= start_ms {
        return Err(format!(
            "non-positive segment interval [{start_ms}, {end_ms}]"
        ));
    }
    if start_ms < prev_start_ms {
        return Err(format!(
            "out-of-order segment start_ms={start_ms} < previous {prev_start_ms}"
        ));
    }
    Ok((start_ms, end_ms))
}

fn resolve_sherpa_dll(cli_dll: Option<PathBuf>) -> PathBuf {
    if let Some(p) = cli_dll {
        return p;
    }
    if let Ok(v) = env::var("SHERPA_ONNX_DYLIB_PATH") {
        return PathBuf::from(v);
    }
    PathBuf::from("sherpa-onnx-c-api.dll")
}

fn load_sherpa_library(dll_path: &Path) -> (Option<Library>, Library) {
    // Pre-load sibling onnxruntime.dll so Windows binds to sherpa-onnx's own ORT rather than System32's older copy.
    let sibling_ort = dll_path
        .parent()
        .map(|p| p.join("onnxruntime.dll"))
        .filter(|p| p.exists());
    let ort_guard = sibling_ort.and_then(|p| unsafe { Library::new(&p).ok() });
    let lib = unsafe {
        Library::new(dll_path).unwrap_or_else(|e| {
            eprintln!("ERROR: failed to load sherpa-onnx DLL {:?}: {e}", dll_path);
            std::process::exit(4);
        })
    };
    (ort_guard, lib)
}

// =========================================================================
// Subcommand 1: SenseVoiceSmall INT8 CPU via sherpa-onnx-c-api.dll
// =========================================================================

fn run_sensevoice(args: &[String]) {
    let mut model: Option<PathBuf> = None;
    let mut model_sha: Option<String> = None;
    let mut tokens: Option<PathBuf> = None;
    let mut tokens_sha: Option<String> = None;
    let mut input: Option<PathBuf> = None;
    let mut output: Option<PathBuf> = None;
    let mut sherpa_dll: Option<PathBuf> = None;
    let mut language = "auto".to_string();
    let mut threads: i32 = 4;
    let mut cancel_file: Option<PathBuf> = None;

    let mut i = 0;
    while i < args.len() {
        let next = |idx: &mut usize, name: &str| -> String {
            *idx += 1;
            if *idx >= args.len() {
                eprintln!("ERROR: missing value for {name}");
                std::process::exit(2);
            }
            args[*idx].clone()
        };
        match args[i].as_str() {
            "--model" => model = Some(PathBuf::from(next(&mut i, "--model"))),
            "--model-sha256" => model_sha = Some(next(&mut i, "--model-sha256").to_lowercase()),
            "--tokens" => tokens = Some(PathBuf::from(next(&mut i, "--tokens"))),
            "--tokens-sha256" => tokens_sha = Some(next(&mut i, "--tokens-sha256").to_lowercase()),
            "--input" => input = Some(PathBuf::from(next(&mut i, "--input"))),
            "--output" => output = Some(PathBuf::from(next(&mut i, "--output"))),
            "--sherpa-dll" => sherpa_dll = Some(PathBuf::from(next(&mut i, "--sherpa-dll"))),
            "--language" => language = next(&mut i, "--language"),
            "--threads" => {
                threads = parse_strict_i32(&next(&mut i, "--threads"), "--threads", 1, 64)
            }
            "--cancel-file" => cancel_file = Some(PathBuf::from(next(&mut i, "--cancel-file"))),
            other => {
                eprintln!("ERROR: unknown CLI argument: {other}");
                std::process::exit(2);
            }
        }
        i += 1;
    }

    let (Some(model), Some(model_sha), Some(tokens), Some(tokens_sha), Some(input), Some(output)) =
        (model, model_sha, tokens, tokens_sha, input, output)
    else {
        eprintln!("Usage: kator-speech-worker sensevoice --model <onnx> --model-sha256 <hex> --tokens <txt> --tokens-sha256 <hex> --input <wav> --output <json>");
        std::process::exit(2);
    };

    verify_sha256_cancellable("sensevoice", "model", &model, &model_sha, &cancel_file);
    verify_sha256_cancellable("sensevoice", "tokens", &tokens, &tokens_sha, &cancel_file);
    if output.exists() {
        eprintln!(
            "ERROR: output {:?} already exists; refusing to overwrite",
            output
        );
        std::process::exit(6);
    }

    let (samples, sr) = read_mono_16k_wav(&input, &cancel_file, "sensevoice");
    let audio_dur_ms = ((samples.len() as f64 / sr as f64) * 1000.0).round() as u64;
    let dll_path = resolve_sherpa_dll(sherpa_dll);

    let t_ld = Instant::now();
    let (_ort_guard, lib) = load_sherpa_library(&dll_path);

    type CreateFn = unsafe extern "C" fn(*const SherpaOnnxOfflineRecognizerConfig) -> *const c_void;
    type DestroyFn = unsafe extern "C" fn(*const c_void);
    type CreateStreamFn = unsafe extern "C" fn(*const c_void) -> *const c_void;
    type AcceptWavFn = unsafe extern "C" fn(*const c_void, i32, *const f32, i32);
    type DecodeFn = unsafe extern "C" fn(*const c_void, *const c_void);
    type GetResFn = unsafe extern "C" fn(*const c_void) -> *const SherpaOnnxOfflineRecognizerResult;
    type DestroyResFn = unsafe extern "C" fn(*const SherpaOnnxOfflineRecognizerResult);

    let c_model = CString::new(model.to_str().unwrap()).unwrap();
    let c_tokens = CString::new(tokens.to_str().unwrap()).unwrap();
    let c_provider = CString::new("cpu").unwrap();
    let c_lang = CString::new(language.as_str()).unwrap();
    let c_decode = CString::new("greedy_search").unwrap();

    let mut cfg = SherpaOnnxOfflineRecognizerConfig::default();
    cfg.feat_config.sample_rate = 16000;
    cfg.feat_config.feature_dim = 80;
    cfg.model_config.tokens = c_tokens.as_ptr();
    cfg.model_config.num_threads = threads;
    cfg.model_config.debug = 0;
    cfg.model_config.provider = c_provider.as_ptr();
    cfg.model_config.sense_voice.model = c_model.as_ptr();
    cfg.model_config.sense_voice.language = c_lang.as_ptr();
    cfg.model_config.sense_voice.use_itn = 1;
    cfg.decoding_method = c_decode.as_ptr();

    let (segments, load_s, infer_s) = unsafe {
        let create_rec: Symbol<CreateFn> = lib.get(b"SherpaOnnxCreateOfflineRecognizer\0").unwrap();
        let destroy_rec: Symbol<DestroyFn> =
            lib.get(b"SherpaOnnxDestroyOfflineRecognizer\0").unwrap();
        let create_stream: Symbol<CreateStreamFn> =
            lib.get(b"SherpaOnnxCreateOfflineStream\0").unwrap();
        let destroy_stream: Symbol<DestroyFn> =
            lib.get(b"SherpaOnnxDestroyOfflineStream\0").unwrap();
        let accept_wav: Symbol<AcceptWavFn> =
            lib.get(b"SherpaOnnxAcceptWaveformOffline\0").unwrap();
        let decode_stream: Symbol<DecodeFn> = lib.get(b"SherpaOnnxDecodeOfflineStream\0").unwrap();
        let get_res: Symbol<GetResFn> = lib.get(b"SherpaOnnxGetOfflineStreamResult\0").unwrap();
        let destroy_res: Symbol<DestroyResFn> = lib
            .get(b"SherpaOnnxDestroyOfflineRecognizerResult\0")
            .unwrap();

        let rec = create_rec(&cfg);
        if rec.is_null() {
            eprintln!("ERROR: SherpaOnnxCreateOfflineRecognizer returned NULL");
            std::process::exit(4);
        }
        let load_s = t_ld.elapsed().as_secs_f64();
        if is_cancelled(&cancel_file) {
            destroy_rec(rec);
            exit_cancelled("sensevoice", "loading");
        }

        let t_inf = Instant::now();
        // Decode in bounded 10-second windows so long videos produce usable timed subtitle cues,
        // emit live progress, and support cooperative cancellation between chunks.
        const CHUNK_SECONDS: usize = 10;
        let chunk_samples = (sr as usize) * CHUNK_SECONDS;
        let total_chunks = samples.len().div_ceil(chunk_samples).max(1);
        let mut segments: Vec<TranscriptSegment> = Vec::new();

        for (chunk_idx, chunk) in samples.chunks(chunk_samples).enumerate() {
            if is_cancelled(&cancel_file) {
                destroy_rec(rec);
                exit_cancelled("sensevoice", "inference");
            }
            let chunk_start_ms = ((chunk_idx * chunk_samples) as u64 * 1000) / (sr as u64);
            let chunk_dur_ms = ((chunk.len() as u64) * 1000) / (sr as u64);
            let stream = create_stream(rec);
            if stream.is_null() {
                destroy_rec(rec);
                eprintln!("ERROR: SherpaOnnxCreateOfflineStream returned NULL");
                std::process::exit(4);
            }
            accept_wav(stream, sr as i32, chunk.as_ptr(), chunk.len() as i32);
            decode_stream(rec, stream);
            let res_ptr = get_res(stream);
            if res_ptr.is_null() {
                destroy_stream(stream);
                destroy_rec(rec);
                eprintln!("ERROR: SherpaOnnxGetOfflineStreamResult returned NULL");
                std::process::exit(4);
            }

            let res_ref = &*res_ptr;
            let raw_text = if !res_ref.text.is_null() {
                CStr::from_ptr(res_ref.text)
                    .to_string_lossy()
                    .trim()
                    .to_string()
            } else {
                String::new()
            };
            let raw_json = if !res_ref.json.is_null() {
                CStr::from_ptr(res_ref.json).to_string_lossy().to_string()
            } else {
                destroy_res(res_ptr);
                destroy_stream(stream);
                destroy_rec(rec);
                eprintln!("ERROR: SherpaOnnxOfflineRecognizerResult.json was NULL");
                std::process::exit(5);
            };

            destroy_res(res_ptr);
            destroy_stream(stream);

            if !raw_text.is_empty() {
                let parsed: serde_json::Value =
                    serde_json::from_str(&raw_json).unwrap_or_else(|e| {
                        destroy_rec(rec);
                        eprintln!("ERROR: malformed JSON from sherpa-onnx recognizer: {e}");
                        std::process::exit(5);
                    });
                let lang = parsed
                    .get("lang")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_string());
                let emo = parsed
                    .get("emotion")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_string());
                let ts_arr = parsed.get("timestamps").and_then(|v| v.as_array());
                let (mut local_s, mut local_e) = if let Some(arr) = ts_arr {
                    let first = arr
                        .first()
                        .and_then(|v| v.as_f64())
                        .filter(|x| x.is_finite() && *x >= 0.0)
                        .map(|x| (x * 1000.0).round() as u64);
                    let last = arr
                        .last()
                        .and_then(|v| v.as_f64())
                        .filter(|x| x.is_finite() && *x >= 0.0)
                        .map(|x| (x * 1000.0).round() as u64);
                    (
                        first.unwrap_or(0).min(chunk_dur_ms),
                        last.unwrap_or(chunk_dur_ms).min(chunk_dur_ms),
                    )
                } else {
                    (0, chunk_dur_ms)
                };
                if local_e <= local_s {
                    local_s = 0;
                    local_e = chunk_dur_ms.max(1);
                }
                let s_ms = (chunk_start_ms + local_s).min(audio_dur_ms);
                let e_ms = (chunk_start_ms + local_e).min(audio_dur_ms).max(s_ms + 1);
                segments.push(TranscriptSegment {
                    start_ms: s_ms,
                    end_ms: e_ms,
                    text: raw_text,
                    language: lang,
                    emotion: emo,
                    marks: None,
                });
            }

            let progress = 0.35 + 0.55 * (((chunk_idx + 1) as f64) / (total_chunks as f64));
            eprintln!("KATOR_TASK_PROGRESS {:.3}", progress.min(0.9));
        }

        let infer_s = t_inf.elapsed().as_secs_f64();
        destroy_rec(rec);
        (segments, load_s, infer_s)
    };

    if is_cancelled(&cancel_file) {
        exit_cancelled("sensevoice", "publication");
    }

    let dur_s = (audio_dur_ms as f64) / 1000.0;
    let rep = TranscriptDraftContract {
        schema_version: 1,
        contract: "kator-transcript-draft".to_string(),
        engine: "sensevoice-small-int8-cpu".to_string(),
        device: "cpu".to_string(),
        audio_duration_ms: audio_dur_ms,
        load_s: (load_s * 1000.0).round() / 1000.0,
        infer_s: (infer_s * 1000.0).round() / 1000.0,
        rtf: ((infer_s / dur_s.max(1e-6)) * 10000.0).round() / 10000.0,
        segments,
    };
    publish_json_exclusive(&output, &rep);
    println!(
        "{}",
        serde_json::json!({
            "status": "ok",
            "engine": rep.engine,
            "load_s": rep.load_s,
            "infer_s": rep.infer_s,
            "rtf": rep.rtf,
            "segments": rep.segments.len()
        })
    );
}

// =========================================================================
// Subcommand 2: Pyannote 3 INT8 + CAM++ CPU Diarization via sherpa-onnx-c-api.dll
// =========================================================================

fn run_diarize(args: &[String]) {
    let mut seg_model: Option<PathBuf> = None;
    let mut seg_sha: Option<String> = None;
    let mut emb_model: Option<PathBuf> = None;
    let mut emb_sha: Option<String> = None;
    let mut input: Option<PathBuf> = None;
    let mut output: Option<PathBuf> = None;
    let mut sherpa_dll: Option<PathBuf> = None;
    let mut threads: i32 = 4;
    let mut threshold: f32 = 0.50;
    let mut cancel_file: Option<PathBuf> = None;

    let mut i = 0;
    while i < args.len() {
        let next = |idx: &mut usize, name: &str| -> String {
            *idx += 1;
            if *idx >= args.len() {
                eprintln!("ERROR: missing value for {name}");
                std::process::exit(2);
            }
            args[*idx].clone()
        };
        match args[i].as_str() {
            "--seg-model" => seg_model = Some(PathBuf::from(next(&mut i, "--seg-model"))),
            "--seg-sha256" => seg_sha = Some(next(&mut i, "--seg-sha256").to_lowercase()),
            "--emb-model" => emb_model = Some(PathBuf::from(next(&mut i, "--emb-model"))),
            "--emb-sha256" => emb_sha = Some(next(&mut i, "--emb-sha256").to_lowercase()),
            "--input" => input = Some(PathBuf::from(next(&mut i, "--input"))),
            "--output" => output = Some(PathBuf::from(next(&mut i, "--output"))),
            "--sherpa-dll" => sherpa_dll = Some(PathBuf::from(next(&mut i, "--sherpa-dll"))),
            "--threads" => {
                threads = parse_strict_i32(&next(&mut i, "--threads"), "--threads", 1, 64)
            }
            "--threshold" => {
                threshold = parse_strict_f32(&next(&mut i, "--threshold"), "--threshold", 0.05, 1.5)
            }
            "--cancel-file" => cancel_file = Some(PathBuf::from(next(&mut i, "--cancel-file"))),
            other => {
                eprintln!("ERROR: unknown CLI argument: {other}");
                std::process::exit(2);
            }
        }
        i += 1;
    }

    let (Some(seg_model), Some(seg_sha), Some(emb_model), Some(emb_sha), Some(input), Some(output)) =
        (seg_model, seg_sha, emb_model, emb_sha, input, output)
    else {
        eprintln!("Usage: kator-speech-worker diarize --seg-model <onnx> --seg-sha256 <hex> --emb-model <onnx> --emb-sha256 <hex> --input <wav> --output <json>");
        std::process::exit(2);
    };

    verify_sha256_cancellable("diarize", "seg-model", &seg_model, &seg_sha, &cancel_file);
    verify_sha256_cancellable("diarize", "emb-model", &emb_model, &emb_sha, &cancel_file);
    if output.exists() {
        eprintln!(
            "ERROR: output {:?} already exists; refusing to overwrite",
            output
        );
        std::process::exit(6);
    }

    let (samples, sr) = read_mono_16k_wav(&input, &cancel_file, "diarize");
    let audio_dur_ms = ((samples.len() as f64 / sr as f64) * 1000.0).round() as u64;
    let dll_path = resolve_sherpa_dll(sherpa_dll);

    let t_ld = Instant::now();
    let (_ort_guard, lib) = load_sherpa_library(&dll_path);

    type CreateDiarFn =
        unsafe extern "C" fn(*const SherpaOnnxOfflineSpeakerDiarizationConfig) -> *const c_void;
    type DestroyDiarFn = unsafe extern "C" fn(*const c_void);
    type ProcessFn = unsafe extern "C" fn(*const c_void, *const f32, i32) -> *const c_void;
    type GetNumSegFn = unsafe extern "C" fn(*const c_void) -> i32;
    type SortSegFn =
        unsafe extern "C" fn(*const c_void) -> *const SherpaOnnxOfflineSpeakerDiarizationSegment;
    type DestroySegFn = unsafe extern "C" fn(*const SherpaOnnxOfflineSpeakerDiarizationSegment);
    type DestroyResFn = unsafe extern "C" fn(*const c_void);

    let c_seg = CString::new(seg_model.to_str().unwrap()).unwrap();
    let c_emb = CString::new(emb_model.to_str().unwrap()).unwrap();
    let c_prov = CString::new("cpu").unwrap();

    let mut cfg = SherpaOnnxOfflineSpeakerDiarizationConfig::default();
    cfg.segmentation.pyannote.model = c_seg.as_ptr();
    cfg.segmentation.pyannote.window_shift_ratio = 0.0;
    cfg.segmentation.num_threads = threads;
    cfg.segmentation.debug = 0;
    cfg.segmentation.provider = c_prov.as_ptr();
    cfg.embedding.model = c_emb.as_ptr();
    cfg.embedding.num_threads = threads;
    cfg.embedding.debug = 0;
    cfg.embedding.provider = c_prov.as_ptr();
    cfg.clustering.num_clusters = -1;
    cfg.clustering.threshold = threshold;
    cfg.min_duration_on = 0.30;
    cfg.min_duration_off = 0.50;

    let (segments, speakers, load_s, infer_s) = unsafe {
        let create_sd: Symbol<CreateDiarFn> = lib
            .get(b"SherpaOnnxCreateOfflineSpeakerDiarization\0")
            .unwrap();
        let destroy_sd: Symbol<DestroyDiarFn> = lib
            .get(b"SherpaOnnxDestroyOfflineSpeakerDiarization\0")
            .unwrap();
        let process: Symbol<ProcessFn> = lib
            .get(b"SherpaOnnxOfflineSpeakerDiarizationProcess\0")
            .unwrap();
        let get_n: Symbol<GetNumSegFn> = lib
            .get(b"SherpaOnnxOfflineSpeakerDiarizationResultGetNumSegments\0")
            .unwrap();
        let sort_seg: Symbol<SortSegFn> = lib
            .get(b"SherpaOnnxOfflineSpeakerDiarizationResultSortByStartTime\0")
            .unwrap();
        let destroy_seg: Symbol<DestroySegFn> = lib
            .get(b"SherpaOnnxOfflineSpeakerDiarizationDestroySegment\0")
            .unwrap();
        let destroy_res: Symbol<DestroyResFn> = lib
            .get(b"SherpaOnnxOfflineSpeakerDiarizationDestroyResult\0")
            .unwrap();

        let sd = create_sd(&cfg);
        if sd.is_null() {
            eprintln!("ERROR: SherpaOnnxCreateOfflineSpeakerDiarization returned NULL");
            std::process::exit(4);
        }
        let load_s = t_ld.elapsed().as_secs_f64();
        if is_cancelled(&cancel_file) {
            destroy_sd(sd);
            exit_cancelled("diarize", "loading");
        }

        let t_inf = Instant::now();
        let res = process(sd, samples.as_ptr(), samples.len() as i32);
        let infer_s = t_inf.elapsed().as_secs_f64();
        if res.is_null() {
            destroy_sd(sd);
            eprintln!("ERROR: SherpaOnnxOfflineSpeakerDiarizationProcess returned NULL");
            std::process::exit(4);
        }

        let n_raw = get_n(res);
        if n_raw < 0 {
            destroy_res(res);
            destroy_sd(sd);
            eprintln!("ERROR: invalid negative diarization segment count: {n_raw}");
            std::process::exit(5);
        }
        let n = n_raw as usize;
        let seg_ptr = if n > 0 {
            sort_seg(res)
        } else {
            std::ptr::null()
        };
        if n > 0 && seg_ptr.is_null() {
            destroy_res(res);
            destroy_sd(sd);
            eprintln!("ERROR: SherpaOnnxOfflineSpeakerDiarizationResultSortByStartTime returned NULL for n={n}");
            std::process::exit(4);
        }

        let mut out_segs = Vec::with_capacity(n);
        let mut spk_set = std::collections::BTreeSet::new();
        for idx in 0..n {
            let s = &*seg_ptr.add(idx);
            if !s.start.is_finite() || !s.end.is_finite() || s.start < 0.0 || s.end <= s.start {
                continue;
            }
            let start_ms = (s.start as f64 * 1000.0).round() as u64;
            let end_ms = ((s.end as f64 * 1000.0).round() as u64).min(audio_dur_ms);
            if end_ms <= start_ms {
                continue;
            }
            let spk_label = format!("SPEAKER_{:02}", s.speaker.max(0));
            spk_set.insert(spk_label.clone());
            out_segs.push(SpeakerSegment {
                start_ms,
                end_ms,
                speaker_id: spk_label,
            });
        }

        if !seg_ptr.is_null() {
            destroy_seg(seg_ptr);
        }
        destroy_res(res);
        destroy_sd(sd);
        (
            out_segs,
            spk_set.into_iter().collect::<Vec<_>>(),
            load_s,
            infer_s,
        )
    };

    if is_cancelled(&cancel_file) {
        exit_cancelled("diarize", "publication");
    }

    let dur_s = (audio_dur_ms as f64) / 1000.0;
    let rep = SpeakerDraftContract {
        schema_version: 1,
        contract: "kator-speaker-draft".to_string(),
        engine: "pyannote3-int8-campplus-cpu".to_string(),
        device: "cpu".to_string(),
        speaker_scope: "anonymous-project-local".to_string(),
        audio_duration_ms: audio_dur_ms,
        load_s: (load_s * 1000.0).round() / 1000.0,
        infer_s: (infer_s * 1000.0).round() / 1000.0,
        rtf: ((infer_s / dur_s.max(1e-6)) * 10000.0).round() / 10000.0,
        speaker_count: speakers.len(),
        speakers,
        segments,
    };
    publish_json_exclusive(&output, &rep);
    println!(
        "{}",
        serde_json::json!({
            "status": "ok",
            "engine": rep.engine,
            "load_s": rep.load_s,
            "infer_s": rep.infer_s,
            "rtf": rep.rtf,
            "speaker_count": rep.speaker_count,
            "segments": rep.segments.len()
        })
    );
}

// =========================================================================
// Subcommand 3: Whisper Large v3 Turbo Q5_0 via native whisper-cli (CPU or Vulkan build)
// =========================================================================

fn run_whisper(args: &[String]) {
    let mut model: Option<PathBuf> = None;
    let mut model_sha: Option<String> = None;
    let mut whisper_bin: Option<PathBuf> = None;
    let mut input: Option<PathBuf> = None;
    let mut output: Option<PathBuf> = None;
    let mut language = "auto".to_string();
    let mut threads: i32 = 4;
    let mut cancel_file: Option<PathBuf> = None;
    let mut backend: Option<String> = None;
    let mut vulkan_device: Option<i32> = None;

    let mut i = 0;
    while i < args.len() {
        let next = |idx: &mut usize, name: &str| -> String {
            *idx += 1;
            if *idx >= args.len() {
                eprintln!("ERROR: missing value for {name}");
                std::process::exit(2);
            }
            args[*idx].clone()
        };
        match args[i].as_str() {
            "--model" => model = Some(PathBuf::from(next(&mut i, "--model"))),
            "--model-sha256" => model_sha = Some(next(&mut i, "--model-sha256").to_lowercase()),
            "--backend" => backend = Some(next(&mut i, "--backend")),
            "--vulkan-device" => {
                vulkan_device = Some(parse_strict_i32(
                    &next(&mut i, "--vulkan-device"),
                    "--vulkan-device",
                    0,
                    63,
                ))
            }
            "--whisper-bin" => whisper_bin = Some(PathBuf::from(next(&mut i, "--whisper-bin"))),
            "--input" => input = Some(PathBuf::from(next(&mut i, "--input"))),
            "--output" => output = Some(PathBuf::from(next(&mut i, "--output"))),
            "--language" => language = next(&mut i, "--language"),
            "--threads" => {
                threads = parse_strict_i32(&next(&mut i, "--threads"), "--threads", 1, 64)
            }
            "--cancel-file" => cancel_file = Some(PathBuf::from(next(&mut i, "--cancel-file"))),
            other => {
                eprintln!("ERROR: unknown CLI argument: {other}");
                std::process::exit(2);
            }
        }
        i += 1;
    }

    let (Some(model), Some(model_sha), Some(whisper_bin), Some(input), Some(output)) =
        (model, model_sha, whisper_bin, input, output)
    else {
        eprintln!("Usage: kator-speech-worker whisper --backend <cpu|vulkan> [--vulkan-device N] --model <bin> --model-sha256 <hex> --whisper-bin <exe> --input <wav> --output <json>");
        std::process::exit(2);
    };
    // The backend is the build the caller chose; a Vulkan run names the device it selected.
    let backend = match (backend.as_deref(), vulkan_device) {
        (Some("cpu"), None) => "cpu",
        (Some("vulkan"), Some(_)) => "vulkan",
        _ => {
            eprintln!("ERROR: --backend must be cpu, or vulkan together with --vulkan-device");
            std::process::exit(2);
        }
    };

    verify_sha256_cancellable("whisper", "model", &model, &model_sha, &cancel_file);
    if output.exists() {
        eprintln!(
            "ERROR: output {:?} already exists; refusing to overwrite",
            output
        );
        std::process::exit(6);
    }

    let (samples, sr) = read_mono_16k_wav(&input, &cancel_file, "whisper");
    let audio_dur_ms = ((samples.len() as f64 / sr as f64) * 1000.0).round() as u64;
    drop(samples);

    let parent = output.parent().unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent).expect("create out parent");
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let stage_dir = parent.join(format!(
        ".kator-speech-stage-{}-{nanos}",
        std::process::id()
    ));
    fs::create_dir_all(&stage_dir).expect("create stage dir");
    let out_prefix = stage_dir.join("whisper_out");

    let t0 = Instant::now();
    let mut command = Command::new(&whisper_bin);
    if let Some(device) = vulkan_device {
        // ggml-vulkan initializes only this device (Vulkan enumeration order, as gpu-devices lists).
        command.env("GGML_VK_VISIBLE_DEVICES", device.to_string());
    }
    let child = command
        .args([
            "-m",
            model.to_str().unwrap(),
            "-f",
            input.to_str().unwrap(),
            "-l",
            &language,
            "-t",
            &threads.to_string(),
            "-oj",
            "-of",
            out_prefix.to_str().unwrap(),
        ])
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap_or_else(|e| {
            let _ = fs::remove_dir_all(&stage_dir);
            eprintln!("ERROR: failed to spawn whisper-cli: {e}");
            std::process::exit(4);
        });

    let child_arc: Arc<Mutex<Option<Child>>> = Arc::new(Mutex::new(Some(child)));
    let cancel_flag = Arc::new(AtomicBool::new(false));
    let done_flag = Arc::new(AtomicBool::new(false));
    let watcher = cancel_file.clone().map(|cf| {
        let ch = Arc::clone(&child_arc);
        let cflag = Arc::clone(&cancel_flag);
        let dflag = Arc::clone(&done_flag);
        thread::spawn(move || {
            while !dflag.load(Ordering::Relaxed) {
                if cf.exists() {
                    cflag.store(true, Ordering::SeqCst);
                    if let Ok(mut g) = ch.lock() {
                        if let Some(ref mut proc) = *g {
                            let _ = proc.kill();
                        }
                    }
                    break;
                }
                thread::sleep(Duration::from_millis(20));
            }
        })
    });

    let status = loop {
        thread::sleep(Duration::from_millis(15));
        let mut g = child_arc.lock().unwrap();
        if let Some(ref mut proc) = *g {
            if let Ok(Some(st)) = proc.try_wait() {
                break st;
            }
        }
    };
    done_flag.store(true, Ordering::SeqCst);
    if let Some(th) = watcher {
        let _ = th.join();
    }

    if cancel_flag.load(Ordering::SeqCst) {
        let _ = fs::remove_dir_all(&stage_dir);
        exit_cancelled("whisper", "inference");
    }
    if !status.success() {
        let _ = fs::remove_dir_all(&stage_dir);
        eprintln!("ERROR: whisper-cli exited with status {:?}", status.code());
        std::process::exit(5);
    }

    let elapsed_s = t0.elapsed().as_secs_f64();
    let raw_json_path = stage_dir.join("whisper_out.json");
    let raw_str = fs::read_to_string(&raw_json_path).unwrap_or_else(|e| {
        let _ = fs::remove_dir_all(&stage_dir);
        eprintln!("ERROR: missing whisper JSON output: {e}");
        std::process::exit(5);
    });
    let _ = fs::remove_dir_all(&stage_dir);

    let v: serde_json::Value = serde_json::from_str(&raw_str).unwrap_or_else(|e| {
        eprintln!("ERROR: malformed whisper-cli JSON output: {e}");
        std::process::exit(5);
    });
    let arr = v
        .get("transcription")
        .and_then(|t| t.as_array())
        .unwrap_or_else(|| {
            eprintln!("ERROR: whisper-cli JSON missing required 'transcription' array");
            std::process::exit(5);
        });
    let mut segments = Vec::new();
    let mut prev_start_ms: u64 = 0;
    for item in arr {
        let txt = item
            .get("text")
            .and_then(|s| s.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if txt.is_empty() {
            continue;
        }
        let Some(from_ms) = item
            .get("offsets")
            .and_then(|o| o.get("from"))
            .and_then(|n| n.as_u64())
        else {
            eprintln!("ERROR: whisper-cli segment missing valid offsets.from");
            std::process::exit(5);
        };
        let Some(to_ms_raw) = item
            .get("offsets")
            .and_then(|o| o.get("to"))
            .and_then(|n| n.as_u64())
        else {
            eprintln!("ERROR: whisper-cli segment missing valid offsets.to");
            std::process::exit(5);
        };
        let to_ms = to_ms_raw.min(audio_dur_ms);
        let (s_ms, e_ms) = validate_segment_interval(from_ms, to_ms, audio_dur_ms, prev_start_ms)
            .unwrap_or_else(|e| {
                eprintln!("ERROR: invalid whisper segment interval: {e}");
                std::process::exit(5);
            });
        prev_start_ms = s_ms;
        segments.push(TranscriptSegment {
            start_ms: s_ms,
            end_ms: e_ms,
            text: txt,
            language: Some(language.clone()),
            emotion: None,
            marks: None,
        });
    }

    let dur_s = (audio_dur_ms as f64) / 1000.0;
    let rep = TranscriptDraftContract {
        schema_version: 1,
        contract: "kator-transcript-draft".to_string(),
        engine: format!("whisper-large-v3-turbo-q5_0-{backend}"),
        device: backend.to_string(),
        audio_duration_ms: audio_dur_ms,
        load_s: 0.0,
        infer_s: (elapsed_s * 1000.0).round() / 1000.0,
        rtf: ((elapsed_s / dur_s.max(1e-6)) * 10000.0).round() / 10000.0,
        segments,
    };
    publish_json_exclusive(&output, &rep);
    println!(
        "{}",
        serde_json::json!({
            "status": "ok",
            "engine": rep.engine,
            "infer_s": rep.infer_s,
            "rtf": rep.rtf,
            "segments": rep.segments.len()
        })
    );
}

// =========================================================================
// Subcommand 4: Cohere Transcribe 2 Nano Q8_0 via native crispasr (CPU or Vulkan build)
// =========================================================================

fn extract_word_marks(
    text: &str,
    item: &serde_json::Value,
    audio_dur_ms: u64,
) -> Option<Vec<[u64; 2]>> {
    let words = item.get("words")?.as_array()?;
    let mut marks: Vec<[u64; 2]> = Vec::new();
    let mut byte_cursor: usize = 0;
    let mut utf16_cursor: u64 = 0;
    for word in words {
        let piece = word.get("text").and_then(|t| t.as_str()).unwrap_or("").trim();
        if piece.is_empty() {
            continue;
        }
        let Some(from_ms) = word
            .get("offsets")
            .and_then(|o| o.get("from"))
            .and_then(|n| n.as_u64())
        else {
            continue;
        };
        let clamped_ms = from_ms.min(audio_dur_ms);
        if let Some(rel) = text[byte_cursor..].find(piece) {
            let prefix = &text[byte_cursor..byte_cursor + rel];
            utf16_cursor += prefix.encode_utf16().count() as u64;
            marks.push([utf16_cursor, clamped_ms]);
            byte_cursor += rel + piece.len();
            utf16_cursor += piece.encode_utf16().count() as u64;
        }
    }
    if marks.is_empty() {
        None
    } else {
        Some(marks)
    }
}

fn run_cohere(args: &[String]) {
    let mut model: Option<PathBuf> = None;
    let mut model_sha: Option<String> = None;
    let mut crispasr_bin: Option<PathBuf> = None;
    let mut input: Option<PathBuf> = None;
    let mut output: Option<PathBuf> = None;
    let mut language = "auto".to_string();
    let mut threads: i32 = 4;
    let mut cancel_file: Option<PathBuf> = None;
    let mut backend: Option<String> = None;
    let mut vulkan_device: Option<i32> = None;

    let mut i = 0;
    while i < args.len() {
        let next = |idx: &mut usize, name: &str| -> String {
            *idx += 1;
            if *idx >= args.len() {
                eprintln!("ERROR: missing value for {name}");
                std::process::exit(2);
            }
            args[*idx].clone()
        };
        match args[i].as_str() {
            "--model" => model = Some(PathBuf::from(next(&mut i, "--model"))),
            "--model-sha256" => model_sha = Some(next(&mut i, "--model-sha256").to_lowercase()),
            "--backend" => backend = Some(next(&mut i, "--backend")),
            "--vulkan-device" => {
                vulkan_device = Some(parse_strict_i32(
                    &next(&mut i, "--vulkan-device"),
                    "--vulkan-device",
                    0,
                    63,
                ))
            }
            "--crispasr-bin" => crispasr_bin = Some(PathBuf::from(next(&mut i, "--crispasr-bin"))),
            "--input" => input = Some(PathBuf::from(next(&mut i, "--input"))),
            "--output" => output = Some(PathBuf::from(next(&mut i, "--output"))),
            "--language" => language = next(&mut i, "--language"),
            "--threads" => {
                threads = parse_strict_i32(&next(&mut i, "--threads"), "--threads", 1, 64)
            }
            "--cancel-file" => cancel_file = Some(PathBuf::from(next(&mut i, "--cancel-file"))),
            other => {
                eprintln!("ERROR: unknown CLI argument: {other}");
                std::process::exit(2);
            }
        }
        i += 1;
    }

    let (Some(model), Some(model_sha), Some(crispasr_bin), Some(input), Some(output)) =
        (model, model_sha, crispasr_bin, input, output)
    else {
        eprintln!("Usage: kator-speech-worker cohere --backend <cpu|vulkan> [--vulkan-device N] --model <gguf> --model-sha256 <hex> --crispasr-bin <exe> --input <wav> --output <json>");
        std::process::exit(2);
    };
    let backend = match (backend.as_deref(), vulkan_device) {
        (Some("cpu"), None) => "cpu",
        (Some("vulkan"), Some(_)) => "vulkan",
        _ => {
            eprintln!("ERROR: --backend must be cpu, or vulkan together with --vulkan-device");
            std::process::exit(2);
        }
    };

    verify_sha256_cancellable("cohere", "model", &model, &model_sha, &cancel_file);
    if output.exists() {
        eprintln!(
            "ERROR: output {:?} already exists; refusing to overwrite",
            output
        );
        std::process::exit(6);
    }

    let (samples, sr) = read_mono_16k_wav(&input, &cancel_file, "cohere");
    let audio_dur_ms = ((samples.len() as f64 / sr as f64) * 1000.0).round() as u64;
    drop(samples);

    let parent = output.parent().unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent).expect("create out parent");
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let stage_dir = parent.join(format!(
        ".kator-speech-stage-{}-{nanos}",
        std::process::id()
    ));
    fs::create_dir_all(&stage_dir).expect("create stage dir");
    let out_prefix = stage_dir.join("cohere_out");

    let t0 = Instant::now();
    let mut command = Command::new(&crispasr_bin);
    if let Some(device) = vulkan_device {
        command.env("GGML_VK_VISIBLE_DEVICES", device.to_string());
    }
    let child = command
        .args([
            "-m",
            model.to_str().unwrap(),
            "-f",
            input.to_str().unwrap(),
            "-l",
            &language,
            "-t",
            &threads.to_string(),
            "-ojf",
            "-of",
            out_prefix.to_str().unwrap(),
        ])
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap_or_else(|e| {
            let _ = fs::remove_dir_all(&stage_dir);
            eprintln!("ERROR: failed to spawn crispasr: {e}");
            std::process::exit(4);
        });

    let child_arc: Arc<Mutex<Option<Child>>> = Arc::new(Mutex::new(Some(child)));
    let cancel_flag = Arc::new(AtomicBool::new(false));
    let done_flag = Arc::new(AtomicBool::new(false));
    let watcher = cancel_file.clone().map(|cf| {
        let ch = Arc::clone(&child_arc);
        let cflag = Arc::clone(&cancel_flag);
        let dflag = Arc::clone(&done_flag);
        thread::spawn(move || {
            while !dflag.load(Ordering::Relaxed) {
                if cf.exists() {
                    cflag.store(true, Ordering::SeqCst);
                    if let Ok(mut g) = ch.lock() {
                        if let Some(ref mut proc) = *g {
                            let _ = proc.kill();
                        }
                    }
                    break;
                }
                thread::sleep(Duration::from_millis(20));
            }
        })
    });

    let status = loop {
        thread::sleep(Duration::from_millis(15));
        let mut g = child_arc.lock().unwrap();
        if let Some(ref mut proc) = *g {
            if let Ok(Some(st)) = proc.try_wait() {
                break st;
            }
        }
    };
    done_flag.store(true, Ordering::SeqCst);
    if let Some(th) = watcher {
        let _ = th.join();
    }

    if cancel_flag.load(Ordering::SeqCst) {
        let _ = fs::remove_dir_all(&stage_dir);
        exit_cancelled("cohere", "inference");
    }
    if !status.success() {
        let _ = fs::remove_dir_all(&stage_dir);
        eprintln!("ERROR: crispasr exited with status {:?}", status.code());
        std::process::exit(5);
    }

    let elapsed_s = t0.elapsed().as_secs_f64();
    let raw_json_path = stage_dir.join("cohere_out.json");
    let raw_str = fs::read_to_string(&raw_json_path).unwrap_or_else(|e| {
        let _ = fs::remove_dir_all(&stage_dir);
        eprintln!("ERROR: missing crispasr JSON output: {e}");
        std::process::exit(5);
    });
    let _ = fs::remove_dir_all(&stage_dir);

    let v: serde_json::Value = serde_json::from_str(&raw_str).unwrap_or_else(|e| {
        eprintln!("ERROR: malformed crispasr JSON output: {e}");
        std::process::exit(5);
    });
    let arr = v
        .get("transcription")
        .and_then(|t| t.as_array())
        .unwrap_or_else(|| {
            eprintln!("ERROR: crispasr JSON missing required 'transcription' array");
            std::process::exit(5);
        });
    let mut segments = Vec::new();
    let mut prev_start_ms: u64 = 0;
    for item in arr {
        let txt = item
            .get("text")
            .and_then(|s| s.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if txt.is_empty() {
            continue;
        }
        let Some(from_ms) = item
            .get("offsets")
            .and_then(|o| o.get("from"))
            .and_then(|n| n.as_u64())
        else {
            eprintln!("ERROR: crispasr segment missing valid offsets.from");
            std::process::exit(5);
        };
        let Some(to_ms_raw) = item
            .get("offsets")
            .and_then(|o| o.get("to"))
            .and_then(|n| n.as_u64())
        else {
            eprintln!("ERROR: crispasr segment missing valid offsets.to");
            std::process::exit(5);
        };
        let to_ms = to_ms_raw.min(audio_dur_ms);
        let (s_ms, e_ms) = validate_segment_interval(from_ms, to_ms, audio_dur_ms, prev_start_ms)
            .unwrap_or_else(|e| {
                eprintln!("ERROR: invalid crispasr segment interval: {e}");
                std::process::exit(5);
            });
        prev_start_ms = s_ms;
        let marks = extract_word_marks(&txt, item, audio_dur_ms);
        segments.push(TranscriptSegment {
            start_ms: s_ms,
            end_ms: e_ms,
            text: txt,
            language: Some(language.clone()),
            emotion: None,
            marks,
        });
    }

    let dur_s = (audio_dur_ms as f64) / 1000.0;
    let rep = TranscriptDraftContract {
        schema_version: 1,
        contract: "kator-transcript-draft".to_string(),
        engine: format!("cohere-transcribe-2-nano-q8_0-{backend}"),
        device: backend.to_string(),
        audio_duration_ms: audio_dur_ms,
        load_s: 0.0,
        infer_s: (elapsed_s * 1000.0).round() / 1000.0,
        rtf: ((elapsed_s / dur_s.max(1e-6)) * 10000.0).round() / 10000.0,
        segments,
    };
    publish_json_exclusive(&output, &rep);
    println!(
        "{}",
        serde_json::json!({
            "status": "ok",
            "engine": rep.engine,
            "infer_s": rep.infer_s,
            "rtf": rep.rtf,
            "segments": rep.segments.len()
        })
    );
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() < 2 {
        eprintln!("Usage: kator-speech-worker <sensevoice|cohere|diarize|whisper|gpu-devices|--check-runtime> [options]");
        std::process::exit(2);
    }
    match args[1].as_str() {
        "--check-runtime" => {
            if args.len() != 2 {
                eprintln!("ERROR: --check-runtime takes no additional arguments");
                std::process::exit(2);
            }
            println!("kator-speech-worker runtime ok");
        }
        "sensevoice" => run_sensevoice(&args[2..]),
        "cohere" => run_cohere(&args[2..]),
        "diarize" => run_diarize(&args[2..]),
        "whisper" => run_whisper(&args[2..]),
        "gpu-devices" => {
            if args.len() != 2 {
                eprintln!("ERROR: gpu-devices takes no additional arguments");
                std::process::exit(2);
            }
            println!(
                "{}",
                serde_json::to_string(&vulkan_probe::probe()).expect("serialize gpu devices")
            );
        }
        other => {
            eprintln!("ERROR: unknown subcommand '{other}' (expected sensevoice|cohere|diarize|whisper|gpu-devices|--check-runtime)");
            std::process::exit(2);
        }
    }
}
