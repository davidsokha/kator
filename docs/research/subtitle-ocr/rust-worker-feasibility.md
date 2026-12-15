# PP-OCRv6 Small — Standalone Native Rust Worker Feasibility Evidence

Isolated standalone feasibility implementation and verification of Kator's Chinese hard-subbed subtitle extraction engine (**`PP-OCRv6 Small`**, Apache-2.0) in pure Rust (`rustc 1.100.0`, `ort 2.0.0-rc.10`, `sha2 0.10.8`, ONNX Runtime `1.32.0` CPU) with **zero Python**, **zero OpenCV**, and **zero GPU VRAM**.

> **Architecture boundary (ADR-D01):** This worker (`tools/benchmarks/ocr/ppocrv6-rs/`) is an **isolated feasibility crate** outside Kator's 4-package Phase 0 TypeScript workspace (`apps/*`, `packages/*`). No production workspace dependencies, Tauri shell scaffolding, or editor UI changes are introduced.

## 1. Controlled-Corpus Parity & Performance (CPU-Only, 4 Threads)

Reproducible pinned source: [rust-toolchain.toml](../../../tools/benchmarks/ocr/ppocrv6-rs/rust-toolchain.toml), [Cargo.toml](../../../tools/benchmarks/ocr/ppocrv6-rs/Cargo.toml), [Cargo.lock](../../../tools/benchmarks/ocr/ppocrv6-rs/Cargo.lock), [main.rs](../../../tools/benchmarks/ocr/ppocrv6-rs/src/main.rs). Every run verifies mandatory 64-hex SHA-256 digests for `v6_small_det/inference.onnx` (`d73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e`), `v6_small_rec/inference.onnx` (`5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634`), and `v6_small_rec/dict.txt` (`769e7fa79bb297b5f18d8dbd149e364a45bc61f2b3f574e5ea836f0b261c23a6`) before loading, streams ROI BGR24 frames one frame at a time with **O(1) incremental cue collapsing** (no per-frame text array accumulated), and extracts exact source PTS via FFmpeg `-copyts` + `showinfo`:

| Video | Duration (s) | Load (s) | Infer (s) | Wall (s) | Frames | OCR Calls | Isolated WS (MiB) | GT Cues | Emitted | TP | CER (%) | Exact Lines |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `vid01_portrait_drama` | 18.0 | 0.244 | 1.352 | 1.750 | 180 | 7 | 110.0 | 7 | 7 | 7 | 0.00 | 7/7 |
| `vid02_landscape_trad` | 14.0 | 0.247 | 0.750 | 1.145 | 140 | 4 | 94.6 | 4 | 4 | 4 | 0.00 | 4/4 |
| `vid03_lowres_compressed` | 12.0 | 0.263 | 0.617 | 1.023 | 120 | 5 | 86.9 | 5 | 5 | 5 | 0.00 | 5/5 |

- **Aggregate corpus result (44.0 s total):**
  - **Accuracy:** **`16 / 16` cues** (`1.0000` precision, `1.0000` recall, `0` missed, `0` false positives, `0` duplicates), **`0.00%` CER** (`0 / 222` edits, `16 / 16` exact lines).
  - **Timestamp precision:** **`6.2 ms`** mean start error, **`6.2 ms`** mean end error.
  - **Throughput:** **`3.71 s/min`** inference (`2.719 s` across `44.0 s`) and **`5.34 s/min`** total cold-process wall time (`3.918 s`), beating the **`<= 20.0 s/min`** CPU target with only **`16` OCR calls** (1 call per subtitle cue).
  - **Memory:** Peak isolated Host Working Set **`110.0 MiB`**, **`0 MiB` GPU VRAM** (`CPUExecutionProvider`, 4 threads). *(Note: decoded frame buffering and active-cue state are O(1) per frame, while the finalized output `cues` list grows linearly with emitted subtitle cue count.)*

## 2. Hardening, Stalled-Decoder Cancellation & PTS Media Edge Cases

- **Negative security, decoder & CLI tests (`8/8 PASS`):**
  1. Missing `--det-sha256` rejected (`rc=2`) before model load.
  2. Malformed `--rec-sha256` (non-64-hex) rejected (`rc=3`) before model load.
  3. Tampered `--det-sha256` mismatch rejected (`rc=3`) before model load.
  4. Missing `--dict-sha256` rejected (`rc=2`) before dictionary load.
  5. Tampered `--dict-sha256` mismatch rejected (`rc=3`) before dictionary load.
  6. Invalid numeric CLI argument (`--fps 0`) rejected (`rc=2`; no silent fallback to defaults).
  7. Corrupt input / nonzero FFmpeg exit fails closed (`rc=5`; zero output JSON written; truncated frames and pipe I/O errors also fail closed).
  8. Existing `--output` JSON refused without overwrite (`rc=6`; race-safe publication uses `fs::hard_link` + `fs::remove_file`).
- **Stalled-decoder bounded cancellation (`--cancel-file`):** Dedicated watcher thread kills a completely stalled decoder child process in **`0.028 s`** (`rc=130`, honestly passing `< 1.0 s`), unblocking `stdout.read()` immediately with zero partial output and zero leftover staging files.
- **PTS & media edge-case validation (4/4 PASS):**
  - Source PTS messages pass through a bounded `sync_channel(64)` with cancellation-aware `50 ms` `recv_timeout` polling; missing PTS metadata fails closed (`rc=5`) rather than silently falling back to frame-index timing.
  - **Nonzero start offset (MPEG-TS `start_time = 11400 ms`):** Cue 1 emitted at **`12600 ms`** (`expected 12600 ms`, `4/4` cues).
  - **Final partial cue boundary (`2.55 s` trim inside cue 1):** Clamped cleanly at **`2560 ms`** using `ffprobe` stream end.
  - **Display rotation (`90°` display matrix):** FFmpeg autorotate + OCR matched **`4/4` cues, `0` edits**.
  - **Variable frame rate (VFR via `mpdecimate -vsync vfr`):** Matched **`4/4` cues, `0` edits**.
- **Real-world caveat:** Controlled corpus and synthesized edge-case clips only; real-world wild Chinese drama videos with stylized fonts, animated karaoke effects, or moving watermarks remain to be evaluated separately.

## 3. Reproducible Native Build & Verification

```bash
# Build pinned standalone worker (Rust 1.100.0 + Cargo.lock)
cargo build --release --locked --manifest-path tools/benchmarks/ocr/ppocrv6-rs/Cargo.toml

# Run offline evidence verifier and unit/negative tests
python tools/benchmarks/ocr/verify_rust_ocr.py
python -m unittest discover -s tools/benchmarks/ocr -v
```
