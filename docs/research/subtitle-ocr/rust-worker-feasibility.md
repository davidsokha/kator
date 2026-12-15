# PP-OCRv6 Small — Standalone Native Rust Worker Feasibility Evidence

Isolated standalone feasibility implementation and verification of Kator's Chinese hard-subbed subtitle extraction engine (**`PP-OCRv6 Small`**, Apache-2.0) in pure Rust (`rustc 1.100.0`, `ort 2.0.0-rc.10`, `sha2 0.10.8`, ONNX Runtime `1.32.0` CPU) with **zero Python**, **zero OpenCV**, and **zero GPU VRAM**.

> **Architecture boundary (ADR-D01):** This worker (`tools/benchmarks/ocr/ppocrv6-rs/`) is an **isolated feasibility crate** outside Kator's 4-package Phase 0 TypeScript workspace (`apps/*`, `packages/*`). No production workspace dependencies, Tauri shell scaffolding, or editor UI changes are introduced.

## 1. Controlled-Corpus Parity & Performance (CPU-Only, 4 Threads)

Reproducible pinned source: [rust-toolchain.toml](../../../tools/benchmarks/ocr/ppocrv6-rs/rust-toolchain.toml), [Cargo.toml](../../../tools/benchmarks/ocr/ppocrv6-rs/Cargo.toml), [Cargo.lock](../../../tools/benchmarks/ocr/ppocrv6-rs/Cargo.lock), [main.rs](../../../tools/benchmarks/ocr/ppocrv6-rs/src/main.rs). Every run verifies the mandatory 64-hex SHA-256 digests of both `v6_small_det/inference.onnx` (`d73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e`) and `v6_small_rec/inference.onnx` (`5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634`) before loading, streams ROI BGR24 frames one frame at a time from FFmpeg (**O(1) single-frame memory**), and scores outputs with strict 1-to-1 cue matching against the 44-second controlled Chinese subtitle corpus:

| Video | Duration (s) | Load (s) | Infer (s) | Wall (s) | Frames | OCR Calls | Isolated WS (MiB) | GT Cues | Emitted | TP | CER (%) | Exact Lines |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `vid01_portrait_drama` | 18.0 | 0.232 | 1.409 | 1.787 | 180 | 7 | 107.7 | 7 | 7 | 7 | 0.00 | 7/7 |
| `vid02_landscape_trad` | 14.0 | 0.342 | 0.755 | 1.179 | 140 | 4 | 92.2 | 4 | 4 | 4 | 0.00 | 4/4 |
| `vid03_lowres_compressed` | 12.0 | 0.246 | 0.652 | 0.977 | 120 | 5 | 95.7 | 5 | 5 | 5 | 0.00 | 5/5 |

- **Aggregate corpus result (44.0 s total):**
  - **Accuracy:** **`16 / 16` cues** (`1.0000` precision, `1.0000` recall, `0` missed, `0` false positives, `0` duplicates), **`0.00%` CER** (`0 / 222` edits, `16 / 16` exact lines).
  - **Timestamp precision:** **`6.2 ms`** mean start error, **`6.2 ms`** mean end error (exact millisecond cue collapsing via Levenshtein similarity `>= 0.78`).
  - **Throughput:** **`3.84 s/min`** inference (`2.816 s` across `44.0 s`) and **`5.38 s/min`** total cold-process wall time (`3.943 s`), comfortably beating the **`<= 20.0 s/min`** CPU target with only **`16` OCR calls** (1 call per subtitle cue).
  - **Memory:** Peak isolated Host Working Set **`107.7 MiB`**, **`0 MiB` GPU VRAM** (`CPUExecutionProvider`, 4 threads).

## 2. Hardening, Security & Mid-Run Cancellation

- **Negative security & publication tests (`4/4 PASS`):**
  1. Missing `--det-sha256` rejected (`rc=2`) before model load.
  2. Malformed `--rec-sha256` (non-64-hex) rejected (`rc=3`) before model load.
  3. Tampered `--det-sha256` mismatch rejected (`rc=3`) before model load.
  4. Existing `--output` JSON refused without overwrite (`rc=6`).
- **Real mid-run asynchronous cancellation (`--cancel-file`):** Creating the external cancel file mid-run stopped the worker and terminated the FFmpeg pipe in **`0.066 s`** (honestly passing `< 1.0 s`, exit code `130`), emitted `{"status":"cancelled",...}`, wrote zero partial output (`no_partial_output: true`), and left zero staging files (`staging_cleaned: true`).
- **Real-world caveat:** These measurements cover the 44-second controlled synthetic subtitle corpus (matching the PR #86 baseline). Real-world wild Chinese drama videos with stylized fonts, animated karaoke effects, or moving watermarks remain to be evaluated separately.

## 3. Reproducible Native Build & Verification

```bash
# Build pinned standalone worker (Rust 1.100.0 + Cargo.lock)
cargo build --release --locked --manifest-path tools/benchmarks/ocr/ppocrv6-rs/Cargo.toml

# Run offline evidence verifier and unit/negative tests
python tools/benchmarks/ocr/verify_rust_ocr.py
python -m unittest discover -s tools/benchmarks/ocr -v
```
