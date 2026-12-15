# HTDemucs FP32 ONNX — Standalone Native Rust Worker Feasibility Evidence

Isolated standalone feasibility implementation and verification of Kator's single provisional audio-separation engine (**`HTDemucs FP32 ONNX`**, `319.97 MiB`, MIT) in pure Rust (`rustc 1.100.0`, `rustfft 6.2.0`, `ort 2.0.0-rc.10`, `sha2 0.10.8`, `hound 3.5.1`, ONNX Runtime `1.32.0`) with **zero Python** and **zero PyTorch** at inference time.

> **Architecture boundary (ADR-D01):** This worker (`tools/benchmarks/separation/htdemucs-rs/`) is an **isolated feasibility crate** outside Kator's 4-package Phase 0 TypeScript workspace (`apps/*`, `packages/*`). No production workspace dependencies, Tauri shell scaffolding, or editor UI changes are introduced.

## 1. Root-Cause Reconciliation of M+E Reconstruction Drift (All 7 Fixtures)

Comparing deterministic **PyTorch CPU FP32** (`torch 2.8.0+cu128`, `torch.use_deterministic_algorithms(True)`, `allow_tf32=False`, `CUBLAS_WORKSPACE_CONFIG=:4096:8`, 8 CPU threads) against both historical **PyTorch CUDA** and **ONNX Runtime CUDA** across all 7 controlled fixtures demonstrates **near numerical equivalence** (not literal bit-exactness) between the PyTorch CPU FP32 reference and the exported ONNX graph + external Hann STFT/iSTFT:

| Fixture | PT CPU M+E (dB) | PT CUDA M+E (dB) | ONNX CUDA M+E (dB) | PT CPU vs PT CUDA Max Abs | PT CPU vs ONNX CUDA Max Abs | PT CPU vs ONNX CUDA M+E Diff (dB) | PT CPU vs PT CUDA M+E Diff (dB) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `drama_zh_stereo` | 9.9872 | 9.5624 | 9.9878 | 0.041613 | 0.000344 | 0.00054 | 0.42485 |
| `drama_ko_stereo` | 10.8735 | 9.7710 | 10.8735 | 0.063637 | 0.000283 | 0.00003 | 1.10245 |
| `drama_en_stereo` | 3.0301 | 2.9428 | 3.0298 | 0.044127 | 0.000254 | 0.00026 | 0.08730 |
| `drama_km_angry` | 7.7058 | 7.2406 | 7.7067 | 0.061967 | 0.000292 | 0.00093 | 0.46512 |
| `drama_km_sad` | 9.0222 | 8.8848 | 9.0234 | 0.017430 | 0.000163 | 0.00118 | 0.13740 |
| `drama_km_whisper` | 13.5233 | 13.1160 | 13.5209 | 0.022815 | 0.000158 | 0.00246 | 0.40738 |
| `drama_km_happy` | 7.8856 | 7.6817 | 7.8879 | 0.036465 | 0.000262 | 0.00237 | 0.20387 |

- **Finding:** Historical `0.0873–1.1025 dB` M+E discrepancies were caused by a PyTorch `2.8.0+cu128` CPU-vs-CUDA kernel divergence (`model.cuda()` diverged from `model.cpu()` by up to `0.0636`, degrading M+E SI-SDR). Pinning **PyTorch CPU FP32** as the correctness reference confirms ONNX Runtime CUDA matches within **`0.000158–0.000344` max abs diff** and **`0.00003–0.00246 dB` M+E SI-SDR** across all 7 fixtures.

## 2. Standalone Rust Worker Verification (`kator-htdemucs-worker`, CUDA)

Reproducible source: [Cargo.toml](../../../tools/benchmarks/separation/htdemucs-rs/Cargo.toml), [main.rs](../../../tools/benchmarks/separation/htdemucs-rs/src/main.rs). Every run verified the pinned model SHA-256 (`12919bda2d7e9fa4fddd6c9800188ad0d30ca91e63ebe9dc9ea3beed0c3daab1`) before loading and ran as an isolated OS process:

| Fixture | Duration (s) | Load (s) | Infer (s) | Stereo RTF | Isolated WS (GiB) | Device VRAM (MiB) | Dial Max Abs | M+E Max Abs | Dial Diff (dB) | M+E Diff (dB) | Stereo Side Corr |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `drama_zh_stereo` | 19.16 | 6.815 | 4.104 | 0.2142 | 1.266 | 2213 | 0.000353 | 0.000198 | 0.00060 | 0.00008 | 0.9923 |
| `drama_ko_stereo` | 18.16 | 1.682 | 2.864 | 0.1577 | 1.265 | 2213 | 0.000249 | 0.000174 | 0.00050 | 0.00046 | 0.9986 |
| `drama_en_stereo` | 16.64 | 1.924 | 2.953 | 0.1775 | 1.259 | 2213 | 0.000237 | 0.000227 | 0.00020 | 0.00037 | 0.9828 |
| `drama_km_angry` | 8.00 | 1.958 | 2.233 | 0.2791 | 1.238 | 2213 | 0.000272 | 0.000308 | 0.00073 | 0.00146 | 0.9977 |
| `drama_km_sad` | 8.80 | 1.980 | 2.092 | 0.2377 | 1.245 | 2213 | 0.000162 | 0.000156 | 0.00095 | 0.00145 | 0.9912 |
| `drama_km_whisper` | 7.04 | 1.865 | 2.171 | 0.3084 | 1.241 | 2213 | 0.000150 | 0.000125 | 0.00343 | 0.00151 | 0.9774 |
| `drama_km_happy` | 8.80 | 2.061 | 2.115 | 0.2404 | 1.245 | 2213 | 0.000204 | 0.000149 | 0.00044 | 0.00057 | 0.9936 |

> Note: Each row is a fresh cold-process invocation (including first-chunk CUDA cuDNN plan initialization inside `Infer (s)`). Isolated worker Host WS was **`1.238–1.266 GiB`** (down from `6.607 GiB` in the Python harness); total device VRAM remained **`2213 MiB`** (`2.16 GiB`).

## 3. Reliability, Fallback, Cancellation & Low-Profile CPU Qualification

- **Arbitrary durations & sample alignment:** `short_3_5s` (`154,350` samples, 1 chunk, `2.158 s`) and `partial_12_3s` (`542,430` samples, 2 chunks, `2.790 s`) both exited `0` with exact sample alignment (`len(out) == len(in)`).
- **SHA-256 tamper rejection:** Passing a mismatched digest exited `rc=3` before loading the ONNX graph.
- **Observable CUDA-to-CPU fallback (`--device auto --simulate-cuda-fail`):** Emitted structured JSON `{"event":"gpu_fallback_to_cpu",...}` on `stderr`, set `fallback_triggered: true`, completed on `cpu` (`1.174 GiB` isolated WS).
- **Cooperative cancellation & staging cleanup (`--cancel-after-chunks 1` on `drama_zh_stereo`):** Stopped cleanly after `1/3` chunks in `1.114 s`, removed owned `*.staging.wav` files (`staging_cleaned: true`), and exited `0` with `status: "cancelled"`.
- **Low-profile CPU-only qualification (`--device cpu --threads 4` on `drama_zh_stereo` `19.16 s`):** Load `0.801 s`, inference `8.910 s` (**`0.4650x` stereo RTF** = `27.9 s/min` on 4 CPU threads), isolated Host WS **`1.309 GiB`**, `0 MiB` VRAM, waveform parity **`6.4e-05` dialogue / `6.5e-05` M+E max abs diff** vs. PyTorch CPU FP32. *(Tested on development workstation constrained to 4 threads; dedicated low-profile hardware qualification remains tracked separately.)*

## Verification

```bash
python tools/benchmarks/separation/verify_rust_worker.py
python -m unittest discover -s tools/benchmarks/separation -v
```
