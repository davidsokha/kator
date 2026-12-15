//! Isolated standalone native speech feasibility worker (Phase 3 — zero Python).
//!
//! Subcommands:
//! - `sensevoice`:   SenseVoiceSmall INT8 CPU ASR via native `sherpa-onnx-c-api` DLL.
//! - `diarize`:      Pyannote 3 INT8 + CAM++ CPU speaker diarization via native `sherpa-onnx-c-api` DLL.
//! - `whisper-cuda`: Whisper Large v3 Turbo Q5_0 CUDA ASR via native `whisper-cli`.
//!
//! Reuses Kator's standalone hardening contract:
//! - Mandatory 64-hex SHA-256 verification of all model/token artifacts before loading.
//! - Strict CLI validation, finite 16 kHz mono WAV validation, and offline execution.
//! - Cooperative `--cancel-file` polling (exit code 130) with immediate child termination.
//! - Race-safe exclusive no-overwrite JSON publication (`fs::hard_link` + `fs::remove_file`).

use hound::{SampleFormat, WavReader};
use libloading::{Library, Symbol};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::env;
use std::ffi::{c_char, c_void, CStr, CString};
use std::fs::{self, File};
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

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
    let mut samples = Vec::new();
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
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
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

fn write_u32_at(buf: &mut [u8], off: usize, v: u32) {
    buf[off..off + 4].copy_from_slice(&v.to_ne_bytes());
}

fn write_i32_at(buf: &mut [u8], off: usize, v: i32) {
    buf[off..off + 4].copy_from_slice(&v.to_ne_bytes());
}

fn write_f32_at(buf: &mut [u8], off: usize, v: f32) {
    buf[off..off + 4].copy_from_slice(&v.to_ne_bytes());
}

fn write_ptr_at(buf: &mut [u8], off: usize, ptr: *const c_char) {
    let addr = ptr as usize;
    buf[off..off + std::mem::size_of::<usize>()].copy_from_slice(&addr.to_ne_bytes());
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
    let sibling_ort = dll_path.parent().map(|p| p.join("onnxruntime.dll")).filter(|p| p.exists());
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
            "--threads" => threads = parse_strict_i32(&next(&mut i, "--threads"), "--threads", 1, 64),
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
        eprintln!("ERROR: output {:?} already exists; refusing to overwrite", output);
        std::process::exit(6);
    }

    let (samples, sr) = read_mono_16k_wav(&input, &cancel_file, "sensevoice");
    let audio_dur_ms = ((samples.len() as f64 / sr as f64) * 1000.0).round() as u64;
    let dll_path = resolve_sherpa_dll(sherpa_dll);

    let t_ld = Instant::now();
    let (_ort_guard, lib) = load_sherpa_library(&dll_path);

    type CreateFn = unsafe extern "C" fn(*const c_void) -> *const c_void;
    type DestroyFn = unsafe extern "C" fn(*const c_void);
    type CreateStreamFn = unsafe extern "C" fn(*const c_void) -> *const c_void;
    type AcceptWavFn = unsafe extern "C" fn(*const c_void, i32, *const f32, i32);
    type DecodeFn = unsafe extern "C" fn(*const c_void, *const c_void);
    type GetResFn = unsafe extern "C" fn(*const c_void) -> *const u8;
    type DestroyResFn = unsafe extern "C" fn(*const u8);

    let c_model = CString::new(model.to_str().unwrap()).unwrap();
    let c_tokens = CString::new(tokens.to_str().unwrap()).unwrap();
    let c_provider = CString::new("cpu").unwrap();
    let c_lang = CString::new(language.as_str()).unwrap();
    let c_decode = CString::new("greedy_search").unwrap();

    // Exact ABI layout verified against sherpa-onnx 2.0.4 c-api.h (RECOG_SIZE = 640)
    #[repr(C, align(8))]
    struct AlignedRecogCfg([u8; 640]);
    let mut cfg = AlignedRecogCfg([0u8; 640]);
    write_i32_at(&mut cfg.0, 0, 16000); // feat_config.sample_rate
    write_i32_at(&mut cfg.0, 4, 80);    // feat_config.feature_dim
    write_ptr_at(&mut cfg.0, 104, c_tokens.as_ptr());
    write_i32_at(&mut cfg.0, 112, threads);
    write_i32_at(&mut cfg.0, 116, 0);   // debug = 0
    write_ptr_at(&mut cfg.0, 120, c_provider.as_ptr());
    write_ptr_at(&mut cfg.0, 160, c_model.as_ptr());
    write_ptr_at(&mut cfg.0, 168, c_lang.as_ptr());
    write_i32_at(&mut cfg.0, 176, 1);   // use_itn = 1
    write_ptr_at(&mut cfg.0, 544, c_decode.as_ptr());

    let (text_str, lang_opt, emo_opt, start_ms, end_ms, load_s, infer_s) = unsafe {
        let create_rec: Symbol<CreateFn> = lib.get(b"SherpaOnnxCreateOfflineRecognizer\0").unwrap();
        let destroy_rec: Symbol<DestroyFn> = lib.get(b"SherpaOnnxDestroyOfflineRecognizer\0").unwrap();
        let create_stream: Symbol<CreateStreamFn> = lib.get(b"SherpaOnnxCreateOfflineStream\0").unwrap();
        let destroy_stream: Symbol<DestroyFn> = lib.get(b"SherpaOnnxDestroyOfflineStream\0").unwrap();
        let accept_wav: Symbol<AcceptWavFn> = lib.get(b"SherpaOnnxAcceptWaveformOffline\0").unwrap();
        let decode_stream: Symbol<DecodeFn> = lib.get(b"SherpaOnnxDecodeOfflineStream\0").unwrap();
        let get_res: Symbol<GetResFn> = lib.get(b"SherpaOnnxGetOfflineStreamResult\0").unwrap();
        let destroy_res: Symbol<DestroyResFn> = lib.get(b"SherpaOnnxDestroyOfflineRecognizerResult\0").unwrap();

        let rec = create_rec(cfg.0.as_ptr() as *const c_void);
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
        let stream = create_stream(rec);
        accept_wav(stream, sr as i32, samples.as_ptr(), samples.len() as i32);
        decode_stream(rec, stream);
        let res_ptr = get_res(stream);
        let infer_s = t_inf.elapsed().as_secs_f64();

        // Read res.json (offset 40) and res.text (offset 0)
        let json_ptr = *(res_ptr.add(40) as *const *const c_char);
        let text_ptr = *(res_ptr.add(0) as *const *const c_char);
        let raw_text = if !text_ptr.is_null() {
            CStr::from_ptr(text_ptr).to_string_lossy().trim().to_string()
        } else {
            String::new()
        };
        let raw_json = if !json_ptr.is_null() {
            CStr::from_ptr(json_ptr).to_string_lossy().to_string()
        } else {
            "{}".to_string()
        };

        destroy_res(res_ptr);
        destroy_stream(stream);
        destroy_rec(rec);

        let parsed: serde_json::Value = serde_json::from_str(&raw_json).unwrap_or_default();
        let lang = parsed.get("lang").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(|s| s.to_string());
        let emo = parsed.get("emotion").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(|s| s.to_string());
        let ts_arr = parsed.get("timestamps").and_then(|v| v.as_array());
        let (s_ms, e_ms) = if let Some(arr) = ts_arr {
            let first = arr.first().and_then(|v| v.as_f64()).map(|x| (x * 1000.0).round() as u64);
            let last = arr.last().and_then(|v| v.as_f64()).map(|x| (x * 1000.0).round() as u64);
            (first.unwrap_or(0), last.map(|x| x.max(first.unwrap_or(0))).unwrap_or(audio_dur_ms).min(audio_dur_ms))
        } else {
            (0, audio_dur_ms)
        };
        (raw_text, lang, emo, s_ms, e_ms, load_s, infer_s)
    };

    if is_cancelled(&cancel_file) {
        exit_cancelled("sensevoice", "publication");
    }

    let dur_s = (audio_dur_ms as f64) / 1000.0;
    let segments = if text_str.is_empty() {
        vec![]
    } else {
        vec![TranscriptSegment {
            start_ms,
            end_ms,
            text: text_str,
            language: lang_opt,
            emotion: emo_opt,
        }]
    };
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

#[repr(C)]
struct SherpaDiarSegment {
    start: f32,
    end: f32,
    speaker: i32,
    confidence: f32,
}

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
            "--threads" => threads = parse_strict_i32(&next(&mut i, "--threads"), "--threads", 1, 64),
            "--threshold" => threshold = parse_strict_f32(&next(&mut i, "--threshold"), "--threshold", 0.05, 1.5),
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
        eprintln!("ERROR: output {:?} already exists; refusing to overwrite", output);
        std::process::exit(6);
    }

    let (samples, sr) = read_mono_16k_wav(&input, &cancel_file, "diarize");
    let audio_dur_ms = ((samples.len() as f64 / sr as f64) * 1000.0).round() as u64;
    let dll_path = resolve_sherpa_dll(sherpa_dll);

    let t_ld = Instant::now();
    let (_ort_guard, lib) = load_sherpa_library(&dll_path);

    type CreateDiarFn = unsafe extern "C" fn(*const c_void) -> *const c_void;
    type DestroyDiarFn = unsafe extern "C" fn(*const c_void);
    type ProcessFn = unsafe extern "C" fn(*const c_void, *const f32, i32) -> *const c_void;
    type GetNumSegFn = unsafe extern "C" fn(*const c_void) -> i32;
    type SortSegFn = unsafe extern "C" fn(*const c_void) -> *const SherpaDiarSegment;
    type DestroySegFn = unsafe extern "C" fn(*const SherpaDiarSegment);
    type DestroyResFn = unsafe extern "C" fn(*const c_void);

    let c_seg = CString::new(seg_model.to_str().unwrap()).unwrap();
    let c_emb = CString::new(emb_model.to_str().unwrap()).unwrap();
    let c_prov = CString::new("cpu").unwrap();

    // Exact ABI layout verified against sherpa-onnx 2.0.4 c-api.h (DIAR_SIZE = 80)
    #[repr(C, align(8))]
    struct AlignedDiarCfg([u8; 80]);
    let mut cfg = AlignedDiarCfg([0u8; 80]);
    write_ptr_at(&mut cfg.0, 0, c_seg.as_ptr());
    write_f32_at(&mut cfg.0, 8, 0.0);     // default window_shift_ratio (0.1)
    write_i32_at(&mut cfg.0, 16, threads);
    write_i32_at(&mut cfg.0, 20, 0);      // debug = 0
    write_ptr_at(&mut cfg.0, 24, c_prov.as_ptr());
    write_ptr_at(&mut cfg.0, 32, c_emb.as_ptr());
    write_i32_at(&mut cfg.0, 40, threads);
    write_i32_at(&mut cfg.0, 44, 0);      // debug = 0
    write_ptr_at(&mut cfg.0, 48, c_prov.as_ptr());
    write_i32_at(&mut cfg.0, 56, -1);     // num_clusters = -1 (auto)
    write_f32_at(&mut cfg.0, 60, threshold);
    write_f32_at(&mut cfg.0, 68, 0.30);   // min_duration_on
    write_f32_at(&mut cfg.0, 72, 0.50);   // min_duration_off

    let (segments, speakers, load_s, infer_s) = unsafe {
        let create_sd: Symbol<CreateDiarFn> = lib.get(b"SherpaOnnxCreateOfflineSpeakerDiarization\0").unwrap();
        let destroy_sd: Symbol<DestroyDiarFn> = lib.get(b"SherpaOnnxDestroyOfflineSpeakerDiarization\0").unwrap();
        let process: Symbol<ProcessFn> = lib.get(b"SherpaOnnxOfflineSpeakerDiarizationProcess\0").unwrap();
        let get_n: Symbol<GetNumSegFn> = lib.get(b"SherpaOnnxOfflineSpeakerDiarizationResultGetNumSegments\0").unwrap();
        let sort_seg: Symbol<SortSegFn> = lib.get(b"SherpaOnnxOfflineSpeakerDiarizationResultSortByStartTime\0").unwrap();
        let destroy_seg: Symbol<DestroySegFn> = lib.get(b"SherpaOnnxOfflineSpeakerDiarizationDestroySegment\0").unwrap();
        let destroy_res: Symbol<DestroyResFn> = lib.get(b"SherpaOnnxOfflineSpeakerDiarizationDestroyResult\0").unwrap();

        let sd = create_sd(cfg.0.as_ptr() as *const c_void);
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

        let n = get_n(res).max(0) as usize;
        let seg_ptr = sort_seg(res);
        let mut out_segs = Vec::with_capacity(n);
        let mut spk_set = std::collections::BTreeSet::new();
        for idx in 0..n {
            let s = &*seg_ptr.add(idx);
            let spk_label = format!("SPEAKER_{:02}", s.speaker.max(0));
            spk_set.insert(spk_label.clone());
            out_segs.push(SpeakerSegment {
                start_ms: (s.start.max(0.0) as f64 * 1000.0).round() as u64,
                end_ms: ((s.end.max(0.0) as f64 * 1000.0).round() as u64).min(audio_dur_ms),
                speaker_id: spk_label,
            });
        }

        destroy_seg(seg_ptr);
        destroy_res(res);
        destroy_sd(sd);
        (out_segs, spk_set.into_iter().collect::<Vec<_>>(), load_s, infer_s)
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
// Subcommand 3: Whisper Large v3 Turbo Q5_0 CUDA via native whisper-cli
// =========================================================================

fn run_whisper_cuda(args: &[String]) {
    let mut model: Option<PathBuf> = None;
    let mut model_sha: Option<String> = None;
    let mut whisper_bin: Option<PathBuf> = None;
    let mut input: Option<PathBuf> = None;
    let mut output: Option<PathBuf> = None;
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
            "--whisper-bin" => whisper_bin = Some(PathBuf::from(next(&mut i, "--whisper-bin"))),
            "--input" => input = Some(PathBuf::from(next(&mut i, "--input"))),
            "--output" => output = Some(PathBuf::from(next(&mut i, "--output"))),
            "--language" => language = next(&mut i, "--language"),
            "--threads" => threads = parse_strict_i32(&next(&mut i, "--threads"), "--threads", 1, 64),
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
        eprintln!("Usage: kator-speech-worker whisper-cuda --model <bin> --model-sha256 <hex> --whisper-bin <exe> --input <wav> --output <json>");
        std::process::exit(2);
    };

    verify_sha256_cancellable("whisper-cuda", "model", &model, &model_sha, &cancel_file);
    if output.exists() {
        eprintln!("ERROR: output {:?} already exists; refusing to overwrite", output);
        std::process::exit(6);
    }

    let (samples, sr) = read_mono_16k_wav(&input, &cancel_file, "whisper-cuda");
    let audio_dur_ms = ((samples.len() as f64 / sr as f64) * 1000.0).round() as u64;
    drop(samples);

    let parent = output.parent().unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent).expect("create out parent");
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    let stage_dir = parent.join(format!(".kator-speech-stage-{}-{nanos}", std::process::id()));
    fs::create_dir_all(&stage_dir).expect("create stage dir");
    let out_prefix = stage_dir.join("whisper_out");

    let t0 = Instant::now();
    let child = Command::new(&whisper_bin)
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
        exit_cancelled("whisper-cuda", "inference");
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

    let v: serde_json::Value = serde_json::from_str(&raw_str).unwrap_or_default();
    let mut segments = Vec::new();
    if let Some(arr) = v.get("transcription").and_then(|t| t.as_array()) {
        for item in arr {
            let txt = item.get("text").and_then(|s| s.as_str()).unwrap_or("").trim().to_string();
            if txt.is_empty() {
                continue;
            }
            let from_ms = item.get("offsets").and_then(|o| o.get("from")).and_then(|n| n.as_u64()).unwrap_or(0);
            let to_ms = item.get("offsets").and_then(|o| o.get("to")).and_then(|n| n.as_u64()).unwrap_or(from_ms);
            segments.push(TranscriptSegment {
                start_ms: from_ms,
                end_ms: to_ms.min(audio_dur_ms),
                text: txt,
                language: Some(language.clone()),
                emotion: None,
            });
        }
    }

    let dur_s = (audio_dur_ms as f64) / 1000.0;
    let rep = TranscriptDraftContract {
        schema_version: 1,
        contract: "kator-transcript-draft".to_string(),
        engine: "whisper-large-v3-turbo-q5_0-cuda".to_string(),
        device: "cuda".to_string(),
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
        eprintln!("Usage: kator-speech-worker <sensevoice|diarize|whisper-cuda> [options]");
        std::process::exit(2);
    }
    // Unused helper guard
    let _ = write_u32_at;
    match args[1].as_str() {
        "sensevoice" => run_sensevoice(&args[2..]),
        "diarize" => run_diarize(&args[2..]),
        "whisper-cuda" => run_whisper_cuda(&args[2..]),
        other => {
            eprintln!("ERROR: unknown subcommand '{other}' (expected sensevoice|diarize|whisper-cuda)");
            std::process::exit(2);
        }
    }
}
