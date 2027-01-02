//! Native Krama Khmer ASR worker (no Python).
//!
//! Usage:
//!   kator-krama-worker --ort-dylib <onnxruntime> [--threads N]
//!                      <model-root> <audio.wav> <output.json> <cancel-file>
//!
//! Mirrors `tools/benchmarks/khmer-asr/worker.py`: Silero VAD over the 16 kHz PCM picks speech
//! spans, and Krama INT8 (Nukthean/krama-asr-khmer-onnx @ babc41ec) hears the syllables in each
//! one. `spelling.rs` then chooses the likeliest Khmer spelling of them.
//! Inputs are supervised PCM derivatives in the task's private folder, never original media.
//! Exit codes: 0 ok, 1 failure, 2 usage, 130 cancelled.

mod spelling;

use ort::execution_providers::CPUExecutionProvider;
use ort::session::builder::GraphOptimizationLevel;
use ort::session::Session;
use ort::value::Tensor;
use rustfft::{num_complex::Complex, FftPlanner};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

const SAMPLE_RATE: usize = 16_000;
const BLANK_ID: usize = 0;
const FIRST_CLUSTER_ID: usize = 5;
const FRAME_LENGTH: usize = 320;
const HOP_LENGTH: usize = 160;
const FFT_LENGTH: usize = 512;
const N_FREQ: usize = FFT_LENGTH / 2 + 1;
const N_MELS: usize = 128;
const MEL_FLOOR: f32 = 0.001;
const VOCAB_SIZE: usize = 3072;
/// Krama emits a piece of text this long after its sound begins; see
/// docs/research/khmer-asr/krama-preview.md for the measurement.
const EMISSION_DELAY: usize = SAMPLE_RATE * 285 / 1000;
/// Shorter speech is a click or a breath (8 frames of 32 ms).
const MIN_SPEECH_FRAMES: usize = 8;
/// Audio kept before and after detected speech, so that quiet first and last words are heard.
const SPEECH_LEAD: usize = SAMPLE_RATE * 600 / 1000;
const SPEECH_TAIL: usize = SAMPLE_RATE * 500 / 1000;
/// Longer speech is cut at a quiet point, which can fall inside a word.
const MAX_SPAN: usize = SAMPLE_RATE * 25 / 2;
/// Quiet speech is raised to this peak, by at most this much, before it is recognized.
const SPEECH_PEAK: f32 = 0.7;
const MAX_GAIN: f32 = 20.0;
const MAX_SECONDS: usize = 3600;
const MAX_TEXT_CHARS: usize = 2000;
const MAX_SEGMENTS: usize = 20_000;

// Nukthean/krama-asr-khmer-onnx @ babc41ecce6157039fe5e74bb24fac81bbca19d2, plus Silero VAD.
const PINS: &[(&str, &str)] = &[
    (
        "krama/encoder.int8.onnx",
        "f55495028b08e5656eb1500e751a6a201b0f81a0f281b942f4bb6f9c1491dcc0",
    ),
    (
        "krama/logmel_params.npz",
        "1451d9bd2fb54b0d9e09e1c28a1b1f1835c36bc057a595c1acb8022066f0fd95",
    ),
    (
        "krama/config.json",
        "da757cc6a2a0e682f497d51504833cc03e5ce57934b1f920c6b63e484ccb90cb",
    ),
    (
        "krama/vocab.json",
        "daf1d81048ab83c3f7eeb37a8b7015fecd9d1c7f5da908a185f8da80461174ca",
    ),
    (
        "vad.onnx",
        "f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31",
    ),
];

#[derive(Serialize)]
struct Segment {
    start_ms: i64,
    end_ms: i64,
    text: String,
    language: &'static str,
    /// When each piece of text is spoken: [UTF-16 offset into `text`, milliseconds].
    marks: Vec<(usize, i64)>,
}

#[derive(Serialize)]
struct Output {
    contract: &'static str,
    engine: &'static str,
    device: &'static str,
    segments: Vec<Segment>,
}

enum Fail {
    Cancelled,
    Error(String),
}

impl<E: std::fmt::Display> From<E> for Fail {
    fn from(e: E) -> Self {
        Fail::Error(e.to_string())
    }
}

type R<T> = Result<T, Fail>;

fn err<T>(msg: &str) -> R<T> {
    Err(Fail::Error(msg.to_string()))
}

/// The supervisor shows audio extraction up to 0.35 and result checks from 0.9; the work here fills
/// the range between them from measured samples: scanning for speech, then transcribing it.
const PROGRESS_START: f64 = 0.35;
const PROGRESS_SCANNED: f64 = 0.40;
const PROGRESS_END: f64 = 0.90;

fn report_progress(from: f64, to: f64, done: usize, total: usize) {
    let share = (done as f64 / total.max(1) as f64).min(1.0);
    eprintln!("KATOR_TASK_PROGRESS {:.3}", from + (to - from) * share);
}

struct Cancel(PathBuf);

impl Cancel {
    fn check(&self) -> R<()> {
        if self.0.exists() {
            Err(Fail::Cancelled)
        } else {
            Ok(())
        }
    }
}

fn sha256_file(path: &Path) -> R<String> {
    let mut f = File::open(path)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(hex::encode(h.finalize()))
}

/// Verifies every pinned file is a regular, non-linked file with the expected digest.
fn verify_pins(root: &Path) -> R<()> {
    for (rel, expected) in PINS {
        let path = root.join(rel);
        let meta = fs::symlink_metadata(&path)?;
        if !meta.file_type().is_file() {
            return err("model file is not a regular file");
        }
        if sha256_file(&path)? != *expected {
            return err("model file digest mismatch");
        }
    }
    Ok(())
}

/// Reads one stored (uncompressed) little-endian float32 C-order array from an .npz archive.
fn npz_f32(bytes: &[u8], name: &str, shape: &[usize]) -> R<Vec<f32>> {
    let mut off = 0usize;
    while off + 30 <= bytes.len() && bytes[off..off + 4] == [0x50, 0x4b, 0x03, 0x04] {
        let u16_at = |i: usize| u16::from_le_bytes([bytes[i], bytes[i + 1]]) as usize;
        let u32_at = |i: usize| {
            u32::from_le_bytes([bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3]]) as usize
        };
        let method = u16_at(off + 8);
        let size = u32_at(off + 18);
        let name_len = u16_at(off + 26);
        let extra_len = u16_at(off + 28);
        let name_start = off + 30;
        let data_start = name_start + name_len + extra_len;
        if data_start + size > bytes.len() {
            return err("truncated npz");
        }
        let entry = std::str::from_utf8(&bytes[name_start..name_start + name_len]).unwrap_or("");
        if entry == name {
            if method != 0 {
                return err("compressed npz entry");
            }
            let npy = &bytes[data_start..data_start + size];
            if npy.len() < 10 || &npy[..6] != b"\x93NUMPY" || npy[6] != 1 {
                return err("bad npy header");
            }
            let hlen = u16::from_le_bytes([npy[8], npy[9]]) as usize;
            let header = std::str::from_utf8(&npy[10..10 + hlen]).unwrap_or("");
            let dims = shape
                .iter()
                .map(|d| d.to_string())
                .collect::<Vec<_>>()
                .join(", ");
            let want_shape = if shape.len() == 1 {
                format!("({dims},)")
            } else {
                format!("({dims})")
            };
            if !header.contains("'descr': '<f4'")
                || !header.contains("'fortran_order': False")
                || !header.contains(&format!("'shape': {want_shape}"))
            {
                return err("unexpected npy layout");
            }
            let data = &npy[10 + hlen..];
            let count: usize = shape.iter().product();
            if data.len() != count * 4 {
                return err("npy size mismatch");
            }
            return Ok(data
                .chunks_exact(4)
                .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
                .collect());
        }
        off = data_start + size;
    }
    err("npz entry missing")
}

fn read_pcm(path: &Path) -> R<Vec<f32>> {
    let mut reader = hound::WavReader::open(path)?;
    let spec = reader.spec();
    if spec.sample_rate as usize != SAMPLE_RATE
        || spec.channels != 1
        || spec.bits_per_sample != 16
        || spec.sample_format != hound::SampleFormat::Int
    {
        return err("expected 16 kHz mono s16 PCM");
    }
    if reader.len() as usize > SAMPLE_RATE * MAX_SECONDS {
        return err("audio too long");
    }
    let mut out = Vec::with_capacity(reader.len() as usize);
    for s in reader.samples::<i16>() {
        out.push(s? as f32 / 32768.0);
    }
    Ok(out)
}

fn session(path: &Path, threads: usize) -> R<Session> {
    Ok(Session::builder()?
        .with_execution_providers([CPUExecutionProvider::default().build()])?
        .with_optimization_level(GraphOptimizationLevel::Level3)?
        .with_intra_threads(threads)?
        .commit_from_file(path)?)
}

fn std_dev(x: &[f32]) -> f64 {
    if x.is_empty() {
        return 0.0;
    }
    let n = x.len() as f64;
    let mean = x.iter().map(|&v| v as f64).sum::<f64>() / n;
    (x.iter().map(|&v| (v as f64 - mean).powi(2)).sum::<f64>() / n).sqrt()
}

/// Silero VAD spans over the original audio; same thresholds and cuts as worker.py. Speech starts
/// above 0.5 and lasts while the score stays above 0.35. Quiet first and last words score lower than
/// that, so each span is widened, at most halfway to its neighbour.
fn speech_spans(audio: &[f32], vad: &mut Session, cancel: &Cancel) -> R<Vec<(usize, usize)>> {
    let mut padded = vec![0f32; 64];
    padded.extend_from_slice(audio);
    padded.extend(std::iter::repeat(0f32).take(512));
    let mut state = vec![0f32; 2 * 128];
    let mut probs: Vec<f32> = Vec::new();
    let mut groups: Vec<Vec<usize>> = Vec::new();
    let mut offset = 0usize;
    while offset < audio.len() {
        if offset % 16384 == 0 {
            cancel.check()?;
        }
        // Every 32 seconds of audio.
        if offset % (1000 * 512) == 0 {
            report_progress(PROGRESS_START, PROGRESS_SCANNED, offset, audio.len());
        }
        let input = Tensor::from_array(([1usize, 576], padded[offset..offset + 576].to_vec()))?;
        let st = Tensor::from_array(([2usize, 1, 128], state.clone()))?;
        let sr = Tensor::from_array((Vec::<usize>::new(), vec![SAMPLE_RATE as i64]))?;
        let out = vad.run(ort::inputs!["input" => input, "state" => st, "sr" => sr])?;
        let (_, y) = out["output"].try_extract_tensor::<f32>()?;
        let (_, s) = out["stateN"].try_extract_tensor::<f32>()?;
        state.copy_from_slice(&s[..256]);
        let i = probs.len();
        probs.push(y[0]);
        let continues = groups.last().map_or(false, |g| i - g[g.len() - 1] == 1);
        if y[0] > 0.5 || (continues && y[0] > 0.35) {
            if groups.last().map_or(true, |g| i - g[g.len() - 1] > 13) {
                groups.push(Vec::new());
            }
            groups.last_mut().unwrap().push(i);
        }
        offset += 512;
    }
    groups.retain(|g| g.len() >= MIN_SPEECH_FRAMES);
    // First and last sample of each group.
    let edges: Vec<(usize, usize)> = groups
        .iter()
        .map(|g| (g[0] * 512, (g[g.len() - 1] * 512 + 512).min(audio.len())))
        .collect();
    let mut spans = Vec::new();
    for (k, &(first, last)) in edges.iter().enumerate() {
        let floor = if k > 0 {
            (edges[k - 1].1 + first) / 2
        } else {
            0
        };
        let ceiling = edges
            .get(k + 1)
            .map_or(audio.len(), |next| (last + next.0) / 2);
        let mut start = first.saturating_sub(SPEECH_LEAD).max(floor);
        let end = (last + SPEECH_TAIL).min(ceiling);
        while end > start && end - start > MAX_SPAN {
            // Quietest point 5–9 s into the span (first minimum wins, as in Python's min()).
            let mut best = start + 80_000;
            let mut best_score = f64::INFINITY;
            let mut i = start + 80_000;
            while i < start + 144_000 {
                let lo = i.saturating_sub(1024);
                let hi = (i + 1024).min(audio.len());
                let score = probs.get(i / 512).copied().unwrap_or(0.0) as f64
                    + std_dev(&audio[lo.min(hi)..hi]);
                if score < best_score {
                    best_score = score;
                    best = i;
                }
                i += 512;
            }
            spans.push((start, best));
            start = best;
        }
        spans.push((start, end));
    }
    Ok(spans)
}

fn leveled(speech: &[f32]) -> Vec<f32> {
    let peak = speech.iter().fold(1e-4f32, |max, v| max.max(v.abs()));
    let gain = (SPEECH_PEAK / peak).clamp(1.0, MAX_GAIN);
    speech.iter().map(|v| v * gain).collect()
}

struct Krama {
    encoder: Session,
    window: Vec<f32>,
    mel: Vec<f32>, // [N_FREQ][N_MELS]
    tokens: Vec<String>,
    planner: FftPlanner<f64>,
    spelling: spelling::Spelling,
}

impl Krama {
    /// Log-mel features matching krama_onnx.compute_logmel: returns (feats [T*128], mask [T]).
    fn logmel(&mut self, wav: &[f32]) -> (Vec<f32>, Vec<bool>, usize) {
        let pad_left = FRAME_LENGTH / 2;
        let mut padded = vec![0f32; pad_left];
        padded.extend_from_slice(wav);
        if padded.len() < FRAME_LENGTH + 1 {
            return (Vec::new(), Vec::new(), 0);
        }
        let frames = (padded.len() - (FRAME_LENGTH + 1)) / HOP_LENGTH + 1;
        let fft = self.planner.plan_fft_forward(FFT_LENGTH);
        let mut feats = vec![0f32; frames * N_MELS];
        let mut mask = vec![false; frames];
        let mut buf = vec![Complex::new(0f64, 0f64); FFT_LENGTH];
        let mut spec = vec![0f32; N_FREQ];
        for t in 0..frames {
            let base = t * HOP_LENGTH;
            for (k, b) in buf.iter_mut().enumerate() {
                *b = if k < FRAME_LENGTH {
                    Complex::new((padded[base + k] * self.window[k]) as f64, 0.0)
                } else {
                    Complex::new(0.0, 0.0)
                };
            }
            fft.process(&mut buf);
            for f in 0..N_FREQ {
                spec[f] = buf[f].norm() as f32;
            }
            let valid = base + FRAME_LENGTH < wav.len() + pad_left;
            mask[t] = valid;
            if !valid {
                continue;
            }
            let mut acc = [0f64; N_MELS];
            for (f, &s) in spec.iter().enumerate() {
                if s == 0.0 {
                    continue;
                }
                let m = &self.mel[f * N_MELS..(f + 1) * N_MELS];
                for j in 0..N_MELS {
                    acc[j] += s as f64 * m[j] as f64;
                }
            }
            let row = &mut feats[t * N_MELS..(t + 1) * N_MELS];
            for (v, a) in row.iter_mut().zip(acc) {
                *v = (a as f32 + MEL_FLOOR).ln();
            }
        }
        (feats, mask, frames)
    }

    /// Text plus, for each emitted piece, its UTF-16 offset and position in `wav` (0 to 1).
    fn transcribe(&mut self, wav: &[f32]) -> R<(String, Vec<(usize, f64)>)> {
        let (feats, mask, frames) = self.logmel(wav);
        if frames == 0 {
            return Ok((String::new(), Vec::new()));
        }
        let feats_t = Tensor::from_array(([1usize, frames, N_MELS], feats))?;
        let mask_t = Tensor::from_array(([1usize, frames], mask))?;
        let out = self
            .encoder
            .run(ort::inputs!["input_features" => feats_t, "feature_mask" => mask_t])?;
        let (lshape, logits) = out["logits"].try_extract_tensor::<f32>()?;
        let (_, enc_mask) = out["encoder_mask"].try_extract_tensor::<bool>()?;
        if lshape.len() != 3 || lshape[2] as usize != VOCAB_SIZE {
            return err("unexpected encoder output");
        }
        let t_len = enc_mask
            .iter()
            .filter(|&&m| m)
            .count()
            .min(lshape[1] as usize);
        let mut text = String::new();
        let mut marks = Vec::new();
        let mut offset = 0usize;
        for (token, t) in spelling::decode(
            &logits[..t_len * VOCAB_SIZE],
            VOCAB_SIZE,
            BLANK_ID,
            FIRST_CLUSTER_ID,
            &self.spelling,
        ) {
            marks.push((offset, t as f64 / t_len as f64));
            offset += self.tokens[token].encode_utf16().count();
            text.push_str(&self.tokens[token]);
        }
        Ok((text, marks))
    }
}

fn run(args: &Args) -> R<()> {
    let cancel = Cancel(args.cancel.clone());
    let root = fs::canonicalize(&args.root)?;
    verify_pins(&root)?;
    cancel.check()?;
    ort::init_from(args.ort_dylib.to_string_lossy().to_string())
        .with_name("Kator")
        .commit()?;

    let npz = fs::read(root.join("krama/logmel_params.npz"))?;
    let window = npz_f32(&npz, "window.npy", &[FRAME_LENGTH])?;
    let mel = npz_f32(&npz, "mel_filters.npy", &[N_FREQ, N_MELS])?;
    let vocab: serde_json::Value =
        serde_json::from_slice(&fs::read(root.join("krama/vocab.json"))?)?;
    let tokens: Vec<String> = vocab["tokens"]
        .as_array()
        .ok_or_else(|| Fail::Error("vocab tokens".into()))?
        .iter()
        .map(|v| v.as_str().unwrap_or("").to_string())
        .collect();
    if tokens.len() != VOCAB_SIZE {
        return err("unexpected vocabulary size");
    }

    let mut vad = session(&root.join("vad.onnx"), 1)?;
    let mut krama = Krama {
        encoder: session(&root.join("krama/encoder.int8.onnx"), args.threads)?,
        window,
        mel,
        tokens,
        planner: FftPlanner::new(),
        spelling: spelling::Spelling::load().ok_or_else(|| Fail::Error("spelling model".into()))?,
    };

    let audio = read_pcm(&args.audio)?;
    let mut segments = Vec::new();
    let spans = speech_spans(&audio, &mut vad, &cancel)?;
    let speech: usize = spans.iter().map(|(start, end)| end - start).sum();
    let mut transcribed = 0usize;
    for (start, end) in spans {
        cancel.check()?;
        report_progress(PROGRESS_SCANNED, PROGRESS_END, transcribed, speech);
        let (text, marks) = krama.transcribe(&leveled(&audio[start..end]))?;
        transcribed += end - start;
        if text.chars().count() > MAX_TEXT_CHARS || segments.len() >= MAX_SEGMENTS {
            return err("output limit");
        }
        if !text.trim().is_empty() {
            segments.push(Segment {
                start_ms: (start as f64 / 16.0).round() as i64,
                end_ms: (end as f64 / 16.0).round() as i64,
                text,
                language: "km",
                marks: marks
                    .into_iter()
                    .map(|(offset, share)| {
                        let emitted = start as f64 + share * (end - start) as f64;
                        let sample = (emitted - EMISSION_DELAY as f64).max(start as f64);
                        (offset, (sample / 16.0).round() as i64)
                    })
                    .collect(),
            });
        }
    }
    cancel.check()?;
    let json = serde_json::to_vec(&Output {
        contract: "kator-transcript-draft",
        engine: "krama-worker",
        device: "cpu",
        segments,
    })?;
    // Exclusive create: never overwrite an existing file.
    let mut f = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&args.output)?;
    f.write_all(&json)?;
    Ok(())
}

struct Args {
    ort_dylib: PathBuf,
    threads: usize,
    root: PathBuf,
    audio: PathBuf,
    output: PathBuf,
    cancel: PathBuf,
}

fn parse_args() -> Option<Args> {
    let mut it = std::env::args().skip(1);
    let mut ort_dylib = None;
    let mut threads = 4usize;
    let mut positional = Vec::new();
    while let Some(a) = it.next() {
        match a.as_str() {
            "--ort-dylib" => ort_dylib = Some(PathBuf::from(it.next()?)),
            "--threads" => {
                threads = it.next()?.parse().ok().filter(|n| (1..=64).contains(n))?;
            }
            _ if a.starts_with("--") => return None,
            _ => positional.push(PathBuf::from(a)),
        }
    }
    let [root, audio, output, cancel]: [PathBuf; 4] = positional.try_into().ok()?;
    Some(Args {
        ort_dylib: ort_dylib?,
        threads,
        root,
        audio,
        output,
        cancel,
    })
}

fn main() {
    let Some(args) = parse_args() else {
        eprintln!("usage: kator-krama-worker --ort-dylib <path> [--threads N] <root> <audio.wav> <output.json> <cancel-file>");
        std::process::exit(2);
    };
    match run(&args) {
        Ok(()) => {}
        Err(Fail::Cancelled) => std::process::exit(130),
        Err(Fail::Error(msg)) => {
            // Fixed category only; no paths, audio or transcript text.
            let category = msg.split(':').next().unwrap_or("error");
            eprintln!("ERROR: {}", category.chars().take(80).collect::<String>());
            std::process::exit(1);
        }
    }
}
