//! Standalone PP-OCRv6 Small ONNX Chinese subtitle extraction feasibility worker (zero Python).
//!
//! Features:
//! - Mandatory 64-hex SHA-256 verification of BOTH det and rec ONNX models before loading.
//! - O(1) bounded single-frame memory: streams ROI BGR24 frames from FFmpeg one frame at a time.
//! - 10 FPS ROI change detection (bright-edge signature downsampled to 160x32, MAD threshold).
//! - DBNet probability map connected-component text-box extraction + aspect-preserving height-48
//!   bilinear resize + PP-OCRv6 Small CTC greedy decode with confidence filtering (>= 0.65).
//! - Exact millisecond cue collapsing (Levenshtein similarity >= 0.78), cooperative `--cancel-file`
//!   polling on every frame, and unique staging + no-overwrite JSON publication.

use ort::execution_providers::CPUExecutionProvider;
use ort::session::Session;
use ort::value::Tensor;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::VecDeque;
use std::env;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[derive(Serialize, Clone)]
struct SubtitleCue {
    start_ms: u64,
    end_ms: u64,
    text: String,
    confidence: f32,
}

#[derive(Serialize)]
struct OcrOutput {
    status: String,
    fps: u32,
    change_threshold: f32,
    frames_decoded: usize,
    ocr_calls: usize,
    emitted_cues: usize,
    load_s: f64,
    total_s: f64,
    cues: Vec<SubtitleCue>,
}

#[derive(Serialize)]
struct OcrSampleOutput {
    status: String,
    sample_text: String,
    sample_confidence: Option<f32>,
    frames_decoded: usize,
    ocr_calls: usize,
    load_s: f64,
    total_s: f64,
}

fn is_valid_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let f = File::open(path).map_err(|e| format!("open failed: {e}"))?;
    let mut reader = BufReader::with_capacity(1 << 20, f);
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| format!("read failed: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn load_dict(path: &Path) -> Result<Vec<String>, String> {
    let content = fs::read_to_string(path).map_err(|e| format!("read dict failed: {e}"))?;
    let mut chars = Vec::with_capacity(18720);
    chars.push(String::new()); // index 0 = CTC blank
    for line in content.lines() {
        chars.push(line.to_string());
    }
    chars.push(" ".to_string()); // trailing space token matching RapidOCR/PaddleOCR
    Ok(chars)
}

/// Fast pure-Rust bright-edge 160x32 signature for subtitle change detection.
fn subtitle_signature(bgr: &[u8], w: usize, h: usize) -> Vec<u8> {
    let mut gray = vec![0u8; w * h];
    for i in 0..(w * h) {
        let b = bgr[i * 3] as u32;
        let g = bgr[i * 3 + 1] as u32;
        let r = bgr[i * 3 + 2] as u32;
        gray[i] = ((29 * b + 150 * g + 77 * r) >> 8) as u8;
    }
    let mut edge = vec![0u8; w * h];
    for y in 1..(h - 1) {
        for x in 1..(w - 1) {
            let idx = y * w + x;
            let gx = (gray[idx + 1] as i32 - gray[idx - 1] as i32).abs();
            let gy = (gray[idx + w] as i32 - gray[idx - w] as i32).abs();
            if gx + gy > 40 {
                edge[idx] = 1;
            }
        }
    }
    let mut mask = vec![0u8; w * h];
    for y in 1..(h - 1) {
        for x in 1..(w - 1) {
            let idx = y * w + x;
            if gray[idx] > 195 {
                let mut has_edge = false;
                'nbr: for dy in -1isize..=1 {
                    for dx in -1isize..=1 {
                        if edge[(y as isize + dy) as usize * w + (x as isize + dx) as usize] != 0 {
                            has_edge = true;
                            break 'nbr;
                        }
                    }
                }
                if has_edge {
                    mask[idx] = 255;
                }
            }
        }
    }
    let sw = 160usize;
    let sh = 32usize;
    let mut sig = vec![0u8; sw * sh];
    for sy in 0..sh {
        let y0 = sy * h / sh;
        let y1 = ((sy + 1) * h / sh).max(y0 + 1);
        for sx in 0..sw {
            let x0 = sx * w / sw;
            let x1 = ((sx + 1) * w / sw).max(x0 + 1);
            let mut sum = 0u32;
            let mut cnt = 0u32;
            for y in y0..y1 {
                for x in x0..x1 {
                    sum += mask[y * w + x] as u32;
                    cnt += 1;
                }
            }
            sig[sy * sw + sx] = (sum / cnt.max(1)) as u8;
        }
    }
    sig
}

fn sig_mad(a: &[u8], b: &[u8]) -> f32 {
    let sum: u64 = a
        .iter()
        .zip(b.iter())
        .map(|(&x, &y)| (x as i32 - y as i32).unsigned_abs() as u64)
        .sum();
    (sum as f64 / a.len().max(1) as f64) as f32
}

fn bilinear_sample(bgr: &[u8], w: usize, h: usize, fx: f32, fy: f32, c: usize) -> f32 {
    let x0 = (fx.floor() as isize).clamp(0, (w - 1) as isize) as usize;
    let y0 = (fy.floor() as isize).clamp(0, (h - 1) as isize) as usize;
    let x1 = (x0 + 1).min(w - 1);
    let y1 = (y0 + 1).min(h - 1);
    let dx = (fx - x0 as f32).clamp(0.0, 1.0);
    let dy = (fy - y0 as f32).clamp(0.0, 1.0);
    let v00 = bgr[(y0 * w + x0) * 3 + c] as f32;
    let v10 = bgr[(y0 * w + x1) * 3 + c] as f32;
    let v01 = bgr[(y1 * w + x0) * 3 + c] as f32;
    let v11 = bgr[(y1 * w + x1) * 3 + c] as f32;
    let top = v00 * (1.0 - dx) + v10 * dx;
    let bot = v01 * (1.0 - dx) + v11 * dx;
    top * (1.0 - dy) + bot * dy
}

fn detect_boxes(
    det_sess: &mut Session,
    bgr: &[u8],
    w: usize,
    h: usize,
) -> Vec<(usize, usize, usize, usize)> {
    // Resize to multiples of 32 (max side <= 960)
    let limit = 960.0f32;
    let max_side = w.max(h) as f32;
    let ratio = if max_side > limit {
        limit / max_side
    } else {
        1.0
    };
    let rw = (((w as f32 * ratio) / 32.0).round() as usize * 32).max(32);
    let rh = (((h as f32 * ratio) / 32.0).round() as usize * 32).max(32);

    let mean = [0.485f32, 0.456, 0.406];
    let std = [0.229f32, 0.224, 0.225];
    let mut input = vec![0.0f32; 3 * rh * rw];
    for y in 0..rh {
        let fy = (y as f32 + 0.5) * (h as f32 / rh as f32) - 0.5;
        for x in 0..rw {
            let fx = (x as f32 + 0.5) * (w as f32 / rw as f32) - 0.5;
            for c in 0..3 {
                // PaddleOCR DBNet uses BGR order with ImageNet mean/std
                let val = bilinear_sample(bgr, w, h, fx, fy, c) / 255.0;
                input[c * rh * rw + y * rw + x] = (val - mean[c]) / std[c];
            }
        }
    }

    let tensor = Tensor::from_array(([1usize, 3, rh, rw], input)).unwrap();
    let outputs = det_sess.run(ort::inputs!["x" => tensor]).unwrap();
    let (_, prob) = outputs["fetch_name_0"].try_extract_tensor::<f32>().unwrap();

    // Connected-component bounding boxes on prob > 0.30
    let mut visited = vec![false; rh * rw];
    let mut boxes: Vec<(usize, usize, usize, usize)> = Vec::new();
    let mut q = VecDeque::new();
    for sy in 0..rh {
        for sx in 0..rw {
            let start_idx = sy * rw + sx;
            if visited[start_idx] || prob[start_idx] <= 0.30 {
                continue;
            }
            visited[start_idx] = true;
            q.push_back((sx, sy));
            let (mut min_x, mut max_x, mut min_y, mut max_y) = (sx, sx, sy, sy);
            let mut sum_p = 0.0f32;
            let mut area = 0usize;
            while let Some((cx, cy)) = q.pop_front() {
                sum_p += prob[cy * rw + cx];
                area += 1;
                min_x = min_x.min(cx);
                max_x = max_x.max(cx);
                min_y = min_y.min(cy);
                max_y = max_y.max(cy);
                for (dx, dy) in [(-1isize, 0), (1, 0), (0, -1), (0, 1)] {
                    let nx = cx as isize + dx;
                    let ny = cy as isize + dy;
                    if nx >= 0 && nx < rw as isize && ny >= 0 && ny < rh as isize {
                        let (ux, uy) = (nx as usize, ny as usize);
                        let nidx = uy * rw + ux;
                        if !visited[nidx] && prob[nidx] > 0.30 {
                            visited[nidx] = true;
                            q.push_back((ux, uy));
                        }
                    }
                }
            }
            let mean_p = sum_p / (area.max(1) as f32);
            if area >= 16 && mean_p >= 0.50 {
                // Unclip (expand box by ~0.35 * box_h vertically and horizontally, matching DBNet unclip ~1.5-1.6)
                let bw = (max_x - min_x + 1) as f32;
                let bh = (max_y - min_y + 1) as f32;
                let pad_y = (bh * 0.35).max(3.0);
                let pad_x = (bh * 0.45).max(4.0);
                let x0 = (((min_x as f32 - pad_x).max(0.0)) * (w as f32 / rw as f32)) as usize;
                let y0 = (((min_y as f32 - pad_y).max(0.0)) * (h as f32 / rh as f32)) as usize;
                let x1 = ((((max_x as f32 + pad_x).min(rw as f32)) * (w as f32 / rw as f32)).ceil()
                    as usize)
                    .min(w);
                let y1 = ((((max_y as f32 + pad_y).min(rh as f32)) * (h as f32 / rh as f32)).ceil()
                    as usize)
                    .min(h);
                if x1 > x0 + 4 && y1 > y0 + 4 && bw > 2.0 {
                    boxes.push((x0, y0, x1, y1));
                }
            }
        }
    }
    // Sort top-to-bottom, left-to-right (reading order)
    boxes.sort_by_key(|&(x0, y0, _, _)| (y0 / 20, x0));
    boxes
}

fn recognize_crop(
    rec_sess: &mut Session,
    dict: &[String],
    bgr: &[u8],
    w: usize,
    h: usize,
    b: (usize, usize, usize, usize),
) -> (String, f32) {
    let (x0, y0, x1, y1) = b;
    let cw = x1 - x0;
    let ch = y1 - y0;
    let rec_h = 48usize;
    let rec_w = (((cw as f32) * (rec_h as f32 / ch as f32)).ceil() as usize).clamp(16, 1280);

    let mut input = vec![0.0f32; 3 * rec_h * rec_w];
    for y in 0..rec_h {
        let fy = y0 as f32 + (y as f32 + 0.5) * (ch as f32 / rec_h as f32) - 0.5;
        for x in 0..rec_w {
            let fx = x0 as f32 + (x as f32 + 0.5) * (cw as f32 / rec_w as f32) - 0.5;
            for c in 0..3 {
                let val = bilinear_sample(bgr, w, h, fx, fy, c) / 255.0;
                input[c * rec_h * rec_w + y * rec_w + x] = (val - 0.5) / 0.5;
            }
        }
    }

    let tensor = Tensor::from_array(([1usize, 3, rec_h, rec_w], input)).unwrap();
    let outputs = rec_sess.run(ort::inputs!["x" => tensor]).unwrap();
    let (shape, logits) = outputs["fetch_name_0"].try_extract_tensor::<f32>().unwrap();
    let t_steps = shape[1] as usize;
    let n_classes = shape[2] as usize;

    let mut text = String::new();
    let mut conf_sum = 0.0f32;
    let mut conf_cnt = 0usize;
    let mut prev_idx = 0usize;

    for t in 0..t_steps {
        let row = &logits[t * n_classes..(t + 1) * n_classes];
        let mut best_i = 0usize;
        let mut best_v = f32::NEG_INFINITY;
        for (i, &v) in row.iter().enumerate() {
            if v > best_v {
                best_v = v;
                best_i = i;
            }
        }
        // Softmax probability of best token if logits are unnormalized; PaddleOCR rec outputs softmax probs
        let prob = if (0.0..=1.0001).contains(&best_v) {
            best_v
        } else {
            let sum_exp: f32 = row.iter().map(|&v| (v - best_v).exp()).sum();
            1.0 / sum_exp.max(1e-8)
        };
        if best_i != 0 && best_i != prev_idx {
            if let Some(ch_str) = dict.get(best_i) {
                text.push_str(ch_str);
                conf_sum += prob;
                conf_cnt += 1;
            }
        }
        prev_idx = best_i;
    }
    let mean_conf = if conf_cnt > 0 {
        conf_sum / conf_cnt as f32
    } else {
        0.0
    };
    (text.trim().to_string(), mean_conf)
}

fn recognize_region(
    det_sess: &mut Session,
    rec_sess: &mut Session,
    dict: &[String],
    bgr: &[u8],
    w: usize,
    h: usize,
) -> (String, f32) {
    let boxes = detect_boxes(det_sess, bgr, w, h);
    let mut parts = Vec::new();
    let mut c_sum = 0.0f32;
    let mut c_cnt = 0usize;
    for b in boxes {
        let (txt, conf) = recognize_crop(rec_sess, dict, bgr, w, h, b);
        if conf >= 0.65 && !txt.is_empty() {
            parts.push(txt);
            c_sum += conf;
            c_cnt += 1;
        }
    }
    let text = parts.join("");
    let conf = if c_cnt > 0 { c_sum / c_cnt as f32 } else { 0.0 };
    (text, conf)
}

fn norm_zh(s: &str) -> String {
    s.chars().filter(|c| !c.is_whitespace()).collect()
}

fn levenshtein_chars(a: &str, b: &str) -> usize {
    let av: Vec<char> = a.chars().collect();
    let bv: Vec<char> = b.chars().collect();
    if av.len() < bv.len() {
        return levenshtein_chars(b, a);
    }
    let mut prev: Vec<usize> = (0..=bv.len()).collect();
    for ca in av {
        let mut curr = vec![prev[0] + 1];
        for (j, &cb) in bv.iter().enumerate() {
            let cost = if ca == cb { 0 } else { 1 };
            curr.push((prev[j + 1] + 1).min(curr[j] + 1).min(prev[j] + cost));
        }
        prev = curr;
    }
    *prev.last().unwrap_or(&0)
}

struct ActiveCue {
    start_ms: u64,
    end_ms: u64,
    best_text: String,
    best_conf: f32,
    last_norm: String,
}

fn parse_showinfo_pts_ms(line: &str) -> Option<u64> {
    let idx = line.find("pts_time:")?;
    let rest = &line[idx + "pts_time:".len()..];
    let tok = rest.split_whitespace().next()?;
    let secs: f64 = tok.parse().ok()?;
    if !secs.is_finite() || secs < 0.0 {
        return None;
    }
    Some((secs * 1000.0).round() as u64)
}

fn probe_stream_bounds_ms(input: &Path, ffprobe_bin: &str) -> Option<(u64, u64)> {
    let out = Command::new(ffprobe_bin)
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=start_time,duration:format=start_time,duration",
            "-of",
            "json",
            input.to_str()?,
        ])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let v: serde_json::Value = serde_json::from_slice(&out.stdout).ok()?;
    let parse_f = |obj: &serde_json::Value, key: &str| -> Option<f64> {
        obj.get(key)?
            .as_str()?
            .parse::<f64>()
            .ok()
            .filter(|x| x.is_finite() && *x >= 0.0)
    };
    let s0 = v.get("streams").and_then(|s| s.get(0));
    let fmt = v.get("format");
    let start = s0
        .and_then(|o| parse_f(o, "start_time"))
        .or_else(|| fmt.and_then(|o| parse_f(o, "start_time")))
        .unwrap_or(0.0);
    let dur = s0
        .and_then(|o| parse_f(o, "duration"))
        .or_else(|| fmt.and_then(|o| parse_f(o, "duration")))?;
    let start_ms = (start * 1000.0).round() as u64;
    let end_ms = ((start + dur) * 1000.0).round() as u64;
    Some((start_ms, end_ms))
}

fn parse_strict_usize(val: &str, name: &str, min: usize, max: usize, require_even: bool) -> usize {
    let parsed = val.parse::<usize>().unwrap_or_else(|_| {
        eprintln!("ERROR: {name} must be an integer in {min}..={max}, got '{val}'");
        std::process::exit(2);
    });
    if parsed < min || parsed > max || (require_even && parsed % 2 != 0) {
        eprintln!(
            "ERROR: {name} out of range ({min}..={max}{}), got {parsed}",
            if require_even { ", even" } else { "" }
        );
        std::process::exit(2);
    }
    parsed
}

fn parse_strict_u32(val: &str, name: &str, min: u32, max: u32) -> u32 {
    let parsed = val.parse::<u32>().unwrap_or_else(|_| {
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

fn parse_strict_u64(val: &str, name: &str, max: u64) -> u64 {
    let parsed = val.parse::<u64>().unwrap_or_else(|_| {
        eprintln!("ERROR: {name} must be an integer in 0..={max}, got '{val}'");
        std::process::exit(2);
    });
    if parsed > max {
        eprintln!("ERROR: {name} out of range (0..={max}), got {parsed}");
        std::process::exit(2);
    }
    parsed
}

fn parse_roi(val: &str, width: usize, height: usize) -> (usize, usize, usize, usize) {
    let parts: Vec<&str> = val.split(',').collect();
    if parts.len() != 4 {
        eprintln!("ERROR: --roi must be x,y,w,h, got '{val}'");
        std::process::exit(2);
    }
    let parse = |raw: &str, name: &str| -> usize {
        raw.parse::<usize>().unwrap_or_else(|_| {
            eprintln!("ERROR: --roi {name} must be a non-negative integer, got '{raw}'");
            std::process::exit(2);
        })
    };
    let x = parse(parts[0], "x");
    let y = parse(parts[1], "y");
    let w = parse(parts[2], "w");
    let h = parse(parts[3], "h");
    if w < 2 || h < 2 || x + w > width || y + h > height {
        eprintln!(
            "ERROR: --roi {x},{y},{w},{h} must fit inside {width}x{height} with at least 2x2 pixels"
        );
        std::process::exit(2);
    }
    (x, y, w, h)
}

fn decode_sample_frame(
    ffmpeg_bin: &str,
    input: &Path,
    sample_ms: u64,
    roi: (usize, usize, usize, usize),
) -> Result<Vec<u8>, String> {
    let (x, y, w, h) = roi;
    let frame_bytes = w
        .checked_mul(h)
        .and_then(|px| px.checked_mul(3))
        .ok_or_else(|| "sample frame size overflow".to_string())?;
    let seconds = format!("{:.3}", sample_ms as f64 / 1000.0);
    let input_text = input
        .to_str()
        .ok_or_else(|| "input path is not valid UTF-8".to_string())?;
    let crop = format!("crop={w}:{h}:{x}:{y}");
    let mut child = Command::new(ffmpeg_bin)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostdin",
            "-ss",
            &seconds,
            "-i",
            input_text,
            "-frames:v",
            "1",
            "-vf",
            &crop,
            "-f",
            "rawvideo",
            "-pix_fmt",
            "bgr24",
            "-",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("failed to spawn sample decoder '{ffmpeg_bin}': {e}"))?;
    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| "sample stdout missing".to_string())?;
    let mut frame = vec![0u8; frame_bytes];
    let mut filled = 0usize;
    while filled < frame_bytes {
        match stdout.read(&mut frame[filled..]) {
            Ok(0) => break,
            Ok(n) => filled += n,
            Err(e) => return Err(format!("sample decoder read failed: {e}")),
        }
    }
    drop(stdout);
    let status = child
        .wait()
        .map_err(|e| format!("failed waiting for sample decoder: {e}"))?;
    if !status.success() {
        return Err(format!(
            "sample decoder exited with status {:?}",
            status.code()
        ));
    }
    if filled < frame_bytes {
        return Err("sample decoder produced no complete frame".to_string());
    }
    Ok(frame)
}

fn publish_exclusive<T: Serialize>(out_json: &Path, value: &T) {
    if let Some(parent) = out_json.parent() {
        fs::create_dir_all(parent).expect("create parent dir");
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let stage = out_json.with_extension(format!("stage-{}-{nanos}.json", std::process::id()));
    let body = serde_json::to_string_pretty(value).unwrap();
    fs::write(&stage, &body).expect("write staging json");
    if let Err(e) = fs::hard_link(&stage, out_json) {
        let _ = fs::remove_file(&stage);
        eprintln!("ERROR: exclusive publication to {:?} failed: {e}", out_json);
        std::process::exit(6);
    }
    let _ = fs::remove_file(&stage);
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let mut det_path: Option<PathBuf> = None;
    let mut det_sha: Option<String> = None;
    let mut rec_path: Option<PathBuf> = None;
    let mut rec_sha: Option<String> = None;
    let mut dict_path: Option<PathBuf> = None;
    let mut dict_sha: Option<String> = None;
    let mut input_mp4: Option<PathBuf> = None;
    let mut out_json: Option<PathBuf> = None;
    let mut ffmpeg_bin = "ffmpeg".to_string();
    let mut ffprobe_bin = "ffprobe".to_string();
    let mut width: usize = 1280;
    let mut height: usize = 720;
    let mut fps: u32 = 10;
    let mut threshold: f32 = 2.0;
    let mut threads: usize = 8;
    let mut cancel_file: Option<PathBuf> = None;
    let mut check_runtime = false;
    let mut roi_arg: Option<String> = None;
    let mut sample_ms: Option<u64> = None;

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
            "--det" => det_path = Some(PathBuf::from(next_val(&mut i, "--det"))),
            "--det-sha256" => det_sha = Some(next_val(&mut i, "--det-sha256").to_lowercase()),
            "--rec" => rec_path = Some(PathBuf::from(next_val(&mut i, "--rec"))),
            "--rec-sha256" => rec_sha = Some(next_val(&mut i, "--rec-sha256").to_lowercase()),
            "--dict" => dict_path = Some(PathBuf::from(next_val(&mut i, "--dict"))),
            "--dict-sha256" => dict_sha = Some(next_val(&mut i, "--dict-sha256").to_lowercase()),
            "--input" => input_mp4 = Some(PathBuf::from(next_val(&mut i, "--input"))),
            "--output" => out_json = Some(PathBuf::from(next_val(&mut i, "--output"))),
            "--ffmpeg-bin" => ffmpeg_bin = next_val(&mut i, "--ffmpeg-bin"),
            "--ffprobe-bin" => ffprobe_bin = next_val(&mut i, "--ffprobe-bin"),
            "--width" => {
                width = parse_strict_usize(&next_val(&mut i, "--width"), "--width", 16, 8192, true)
            }
            "--height" => {
                height =
                    parse_strict_usize(&next_val(&mut i, "--height"), "--height", 16, 8192, true)
            }
            "--fps" => fps = parse_strict_u32(&next_val(&mut i, "--fps"), "--fps", 1, 60),
            "--threshold" => {
                threshold =
                    parse_strict_f32(&next_val(&mut i, "--threshold"), "--threshold", 0.0, 255.0)
            }
            "--threads" => {
                threads =
                    parse_strict_usize(&next_val(&mut i, "--threads"), "--threads", 1, 64, false)
            }
            "--cancel-file" => cancel_file = Some(PathBuf::from(next_val(&mut i, "--cancel-file"))),
            "--check-runtime" => check_runtime = true,
            "--roi" => roi_arg = Some(next_val(&mut i, "--roi")),
            "--sample-ms" => {
                sample_ms = Some(parse_strict_u64(
                    &next_val(&mut i, "--sample-ms"),
                    "--sample-ms",
                    7 * 24 * 60 * 60 * 1000,
                ))
            }
            other => {
                eprintln!("ERROR: unknown CLI argument: {other}");
                std::process::exit(2);
            }
        }
        i += 1;
    }

    if check_runtime {
        match ort::init().with_name("Kator").commit() {
            Ok(_) => {
                println!("kator-ppocrv6-worker runtime ok");
                return;
            }
            Err(error) => {
                eprintln!("ERROR: ONNX Runtime runtime check failed: {error}");
                std::process::exit(4);
            }
        }
    }

    let (
        Some(det_path),
        Some(det_sha),
        Some(rec_path),
        Some(rec_sha),
        Some(dict_path),
        Some(dict_sha),
        Some(input_mp4),
        Some(out_json),
    ) = (
        det_path, det_sha, rec_path, rec_sha, dict_path, dict_sha, input_mp4, out_json,
    )
    else {
        eprintln!("Usage: kator-ppocrv6-worker --det <onnx> --det-sha256 <hex> --rec <onnx> --rec-sha256 <hex> --dict <txt> --dict-sha256 <hex> --input <mp4> --output <json> [--ffmpeg-bin <ffmpeg>] [--ffprobe-bin <ffprobe>] [--roi <x,y,w,h>] [--sample-ms <ms>] [--check-runtime]");
        std::process::exit(2);
    };

    // Mandatory 64-hex SHA-256 verification for det, rec, AND dictionary before loading
    for (label, p, exp) in [
        ("det", &det_path, &det_sha),
        ("rec", &rec_path, &rec_sha),
        ("dict", &dict_path, &dict_sha),
    ] {
        if !is_valid_sha256_hex(exp) {
            eprintln!("ERROR: invalid 64-hex SHA-256 for {label}");
            std::process::exit(3);
        }
        let got = sha256_file(p).unwrap_or_else(|e| {
            eprintln!("ERROR: {label} hash failed: {e}");
            std::process::exit(3);
        });
        if &got != exp {
            eprintln!("ERROR: {label} SHA-256 mismatch: expected {exp}, got {got}");
            std::process::exit(3);
        }
    }

    if out_json.exists() {
        eprintln!(
            "ERROR: output file already exists: {:?}; refusing to overwrite",
            out_json
        );
        std::process::exit(6);
    }

    let dict = load_dict(&dict_path).unwrap_or_else(|e| {
        eprintln!("ERROR: {e}");
        std::process::exit(4);
    });

    let t_ld = Instant::now();
    let mut det_sess = Session::builder()
        .unwrap()
        .with_intra_threads(threads)
        .unwrap()
        .with_execution_providers([CPUExecutionProvider::default().build()])
        .unwrap()
        .commit_from_file(&det_path)
        .expect("load det onnx");
    let mut rec_sess = Session::builder()
        .unwrap()
        .with_intra_threads(threads)
        .unwrap()
        .with_execution_providers([CPUExecutionProvider::default().build()])
        .unwrap()
        .commit_from_file(&rec_path)
        .expect("load rec onnx");
    let load_s = t_ld.elapsed().as_secs_f64();

    let roi = match roi_arg {
        Some(spec) => parse_roi(&spec, width, height),
        None => {
            let y0 = ((height as f32 * 0.72) as usize) & !1;
            let ch = ((height as f32 * 0.24) as usize) & !1;
            if ch < 2 {
                eprintln!("ERROR: default subtitle band is empty for height {height}");
                std::process::exit(2);
            }
            (0, y0, width, ch)
        }
    };
    let (roi_x, roi_y, roi_w, roi_h) = roi;
    let step_ms = (1000.0 / fps as f64).round() as u64;

    if let Some(sample_ms) = sample_ms {
        let t_run = Instant::now();
        let frame =
            decode_sample_frame(&ffmpeg_bin, &input_mp4, sample_ms, roi).unwrap_or_else(|e| {
                eprintln!("ERROR: {e}");
                std::process::exit(5);
            });
        let (raw_text, raw_conf) =
            recognize_region(&mut det_sess, &mut rec_sess, &dict, &frame, roi_w, roi_h);
        let text = raw_text.trim().to_string();
        let has_text = !text.is_empty();
        let rep = OcrSampleOutput {
            status: "ok".to_string(),
            sample_text: text,
            sample_confidence: if has_text {
                Some((raw_conf * 10000.0).round() / 10000.0)
            } else {
                None
            },
            frames_decoded: 1,
            ocr_calls: if has_text { 1 } else { 0 },
            load_s: (load_s * 1000.0).round() / 1000.0,
            total_s: (t_run.elapsed().as_secs_f64() * 1000.0).round() / 1000.0,
        };
        publish_exclusive(&out_json, &rep);
        println!(
            "{}",
            serde_json::json!({
                "status": rep.status,
                "frames_decoded": rep.frames_decoded,
                "ocr_calls": rep.ocr_calls,
                "sample_text": rep.sample_text,
                "sample_confidence": rep.sample_confidence,
                "load_s": rep.load_s,
                "total_s": rep.total_s
            })
        );
        return;
    }

    // Stream ROI frames from FFmpeg (O(1) single-frame buffer + O(1) incremental cue collapser)
    let frame_bytes = roi_w * roi_h * 3;
    let stream_bounds_ms = probe_stream_bounds_ms(&input_mp4, &ffprobe_bin);
    let stream_end_ms = stream_bounds_ms.map(|(_, end)| end);

    let t_run = Instant::now();
    let mut child = Command::new(&ffmpeg_bin)
        .args([
            "-hide_banner",
            "-loglevel",
            "info",
            "-copyts",
            "-i",
            input_mp4.to_str().unwrap(),
            "-vf",
            &format!("fps={fps},crop={roi_w}:{roi_h}:{roi_x}:{roi_y},showinfo"),
            "-f",
            "rawvideo",
            "-pix_fmt",
            "bgr24",
            "-",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap_or_else(|e| {
            eprintln!("ERROR: failed to spawn decoder '{ffmpeg_bin}': {e}");
            std::process::exit(5);
        });

    let mut stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();

    // Background stderr reader extracts exact source PTS (pts_time) from showinfo into a bounded channel
    let (pts_tx, pts_rx) = mpsc::sync_channel::<u64>(64);
    let stderr_tail = Arc::new(Mutex::new(Vec::<String>::new()));
    let stderr_tail_bg = Arc::clone(&stderr_tail);
    let stderr_thread = thread::spawn(move || {
        let reader = BufReader::new(stderr);
        for line in reader.lines().map_while(Result::ok) {
            if let Some(pts_ms) = parse_showinfo_pts_ms(&line) {
                if pts_tx.send(pts_ms).is_err() {
                    break;
                }
            } else if !line.trim().is_empty() {
                if let Ok(mut tail) = stderr_tail_bg.lock() {
                    if tail.len() >= 12 {
                        tail.remove(0);
                    }
                    tail.push(line);
                }
            }
        }
    });

    // Dedicated cancel watcher thread kills FFmpeg immediately even if stdout.read() is blocked/stalled
    let child_arc: Arc<Mutex<Option<Child>>> = Arc::new(Mutex::new(Some(child)));
    let cancel_flag = Arc::new(AtomicBool::new(false));
    let done_flag = Arc::new(AtomicBool::new(false));
    let cancel_thread = cancel_file.clone().map(|cf| {
        let child_bg = Arc::clone(&child_arc);
        let cflag = Arc::clone(&cancel_flag);
        let dflag = Arc::clone(&done_flag);
        thread::spawn(move || {
            while !dflag.load(Ordering::Relaxed) {
                if cf.exists() {
                    cflag.store(true, Ordering::SeqCst);
                    if let Ok(mut guard) = child_bg.lock() {
                        if let Some(ref mut ch_proc) = *guard {
                            let _ = ch_proc.kill();
                        }
                    }
                    break;
                }
                thread::sleep(Duration::from_millis(20));
            }
        })
    });

    let mut frame_buf = vec![0u8; frame_bytes];
    let mut prev_sig: Option<Vec<u8>> = None;
    let mut last_txt = String::new();
    let mut last_conf = 0.0f32;
    let mut cues: Vec<SubtitleCue> = Vec::new();
    let mut active_cue: Option<ActiveCue> = None;
    let mut frames_decoded = 0usize;
    let mut ocr_calls = 0usize;
    let mut io_err: Option<String> = None;
    let mut truncated_frame = false;
    let mut pts_missing = false;
    let mut last_progress_percent: i32 = -1;

    loop {
        if cancel_flag.load(Ordering::SeqCst) {
            break;
        }
        let mut filled = 0usize;
        while filled < frame_bytes {
            match stdout.read(&mut frame_buf[filled..]) {
                Ok(0) => break,
                Ok(n) => filled += n,
                Err(e) => {
                    if !cancel_flag.load(Ordering::SeqCst) {
                        io_err = Some(format!("decoder pipe read error: {e}"));
                    }
                    break;
                }
            }
        }
        if io_err.is_some() || cancel_flag.load(Ordering::SeqCst) {
            break;
        }
        if filled == 0 {
            break;
        }
        if filled < frame_bytes {
            truncated_frame = true;
            break;
        }

        // Cancellation-aware bounded wait for exact source PTS; fail closed if PTS stream disconnects
        let t_ms = loop {
            if cancel_flag.load(Ordering::SeqCst) {
                break 0;
            }
            match pts_rx.recv_timeout(Duration::from_millis(50)) {
                Ok(pts) => break pts,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    pts_missing = true;
                    break 0;
                }
            }
        };
        if cancel_flag.load(Ordering::SeqCst) || pts_missing {
            break;
        }
        frames_decoded += 1;

        if let Some((start_ms, end_ms)) = stream_bounds_ms {
            if end_ms > start_ms {
                let fraction =
                    (t_ms.saturating_sub(start_ms) as f64) / ((end_ms - start_ms) as f64);
                let percent = (fraction.clamp(0.0, 1.0) * 100.0).floor() as i32;
                if percent != last_progress_percent && percent < 100 {
                    last_progress_percent = percent;
                    println!("KATOR_TASK_PROGRESS {:.3}", percent as f64 / 100.0);
                }
            }
        }

        let sig = subtitle_signature(&frame_buf, roi_w, roi_h);
        let active_cells = sig.iter().filter(|&&v| v > 25).count();
        let (cur_txt, cur_conf) = if active_cells < 12 {
            prev_sig = None;
            last_txt.clear();
            last_conf = 0.0;
            (String::new(), 0.0f32)
        } else {
            let run_ocr = match prev_sig {
                None => true,
                Some(ref ps) => sig_mad(ps, &sig) >= threshold,
            };
            if run_ocr {
                let (txt, conf) = recognize_region(
                    &mut det_sess,
                    &mut rec_sess,
                    &dict,
                    &frame_buf,
                    roi_w,
                    roi_h,
                );
                last_txt = txt;
                last_conf = conf;
                ocr_calls += 1;
                prev_sig = Some(sig);
            }
            (last_txt.clone(), last_conf)
        };

        // O(1) incremental cue collapsing (no frame_texts array retained!)
        let nt = norm_zh(&cur_txt);
        if nt.is_empty() {
            if let Some(ac) = active_cue.take() {
                if t_ms > ac.start_ms {
                    cues.push(SubtitleCue {
                        start_ms: ac.start_ms,
                        end_ms: t_ms,
                        text: ac.best_text,
                        confidence: ac.best_conf,
                    });
                }
            }
        } else if let Some(ref mut ac) = active_cue {
            let max_l = ac.last_norm.chars().count().max(nt.chars().count()).max(1);
            let sim = 1.0 - (levenshtein_chars(&ac.last_norm, &nt) as f64) / (max_l as f64);
            if sim >= 0.78 {
                ac.end_ms = t_ms + step_ms;
                ac.last_norm = nt;
                if cur_conf > ac.best_conf {
                    ac.best_text = cur_txt;
                    ac.best_conf = cur_conf;
                }
            } else {
                let finished = active_cue.take().unwrap();
                cues.push(SubtitleCue {
                    start_ms: finished.start_ms,
                    end_ms: t_ms,
                    text: finished.best_text,
                    confidence: finished.best_conf,
                });
                active_cue = Some(ActiveCue {
                    start_ms: t_ms,
                    end_ms: t_ms + step_ms,
                    best_text: cur_txt,
                    best_conf: cur_conf,
                    last_norm: nt,
                });
            }
        } else {
            active_cue = Some(ActiveCue {
                start_ms: t_ms,
                end_ms: t_ms + step_ms,
                best_text: cur_txt,
                best_conf: cur_conf,
                last_norm: nt,
            });
        }
    }

    drop(stdout);
    done_flag.store(true, Ordering::SeqCst);
    let child_status = child_arc.lock().unwrap().take().map(|mut c| c.wait());
    let _ = stderr_thread.join();
    if let Some(th) = cancel_thread {
        let _ = th.join();
    }

    if cancel_flag.load(Ordering::SeqCst) {
        let rep = OcrOutput {
            status: "cancelled".to_string(),
            fps,
            change_threshold: threshold,
            frames_decoded,
            ocr_calls,
            emitted_cues: 0,
            load_s: (load_s * 1000.0).round() / 1000.0,
            total_s: (t_run.elapsed().as_secs_f64() * 1000.0).round() / 1000.0,
            cues: vec![],
        };
        println!("{}", serde_json::to_string(&rep).unwrap());
        std::process::exit(130);
    }

    // P0: Fail closed on pipe I/O error, truncated frame, nonzero FFmpeg exit, or 0 decoded frames
    if let Some(err_msg) = io_err {
        eprintln!("ERROR: {err_msg}");
        std::process::exit(5);
    }
    if truncated_frame {
        eprintln!("ERROR: truncated video frame read from decoder pipe");
        std::process::exit(5);
    }
    if pts_missing {
        eprintln!("ERROR: missing source PTS metadata from decoder showinfo stream (fail closed)");
        std::process::exit(5);
    }
    match child_status {
        Some(Ok(st)) if !st.success() => {
            let tail = stderr_tail
                .lock()
                .map(|v| v.join(" | "))
                .unwrap_or_default();
            eprintln!(
                "ERROR: decoder exited with status {:?}: {}",
                st.code(),
                tail
            );
            std::process::exit(5);
        }
        Some(Err(e)) => {
            eprintln!("ERROR: failed waiting for decoder: {e}");
            std::process::exit(5);
        }
        _ => {}
    }
    if frames_decoded == 0 {
        eprintln!("ERROR: decoder produced 0 frames");
        std::process::exit(5);
    }

    if let Some(ac) = active_cue.take() {
        let final_end = match stream_end_ms {
            Some(se) if se > ac.start_ms => ac.end_ms.min(se),
            _ => ac.end_ms,
        };
        cues.push(SubtitleCue {
            start_ms: ac.start_ms,
            end_ms: final_end,
            text: ac.best_text,
            confidence: ac.best_conf,
        });
    }

    let total_s = t_run.elapsed().as_secs_f64();
    let rep = OcrOutput {
        status: "ok".to_string(),
        fps,
        change_threshold: threshold,
        frames_decoded,
        ocr_calls,
        emitted_cues: cues.len(),
        load_s: (load_s * 1000.0).round() / 1000.0,
        total_s: (total_s * 1000.0).round() / 1000.0,
        cues,
    };

    // P0: Race-safe exclusive no-overwrite publication via hard_link + unlink
    if let Some(parent) = out_json.parent() {
        fs::create_dir_all(parent).expect("create parent dir");
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let stage = out_json.with_extension(format!("stage-{}-{nanos}.json", std::process::id()));
    let body = serde_json::to_string_pretty(&rep).unwrap();
    fs::write(&stage, &body).expect("write staging json");
    if let Err(e) = fs::hard_link(&stage, &out_json) {
        let _ = fs::remove_file(&stage);
        eprintln!("ERROR: exclusive publication to {:?} failed: {e}", out_json);
        std::process::exit(6);
    }
    let _ = fs::remove_file(&stage);
    println!(
        "{}",
        serde_json::json!({
            "status": rep.status,
            "frames_decoded": rep.frames_decoded,
            "ocr_calls": rep.ocr_calls,
            "emitted_cues": rep.emitted_cues,
            "load_s": rep.load_s,
            "total_s": rep.total_s
        })
    );
}
