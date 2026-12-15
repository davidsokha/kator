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

## 2. Hardened Streaming Rust Worker Verification (`kator-htdemucs-worker`, CUDA)

Reproducible pinned source: [rust-toolchain.toml](../../../tools/benchmarks/separation/htdemucs-rs/rust-toolchain.toml), [Cargo.toml](../../../tools/benchmarks/separation/htdemucs-rs/Cargo.toml), [Cargo.lock](../../../tools/benchmarks/separation/htdemucs-rs/Cargo.lock), [main.rs](../../../tools/benchmarks/separation/htdemucs-rs/src/main.rs). Every run enforces mandatory 64-hex SHA-256 verification (`12919bda2d7e9fa4fddd6c9800188ad0d30ca91e63ebe9dc9ea3beed0c3daab1`) before model load, performs two-pass O(1)-memory streaming overlap-add, and publishes outputs from a unique `.kator-stage-<pid>-<nanos>/` directory with no-overwrite checks and `pair_complete.json` pair-level completion semantics:

| Fixture | Duration (s) | Load (s) | Infer (s) | Stereo RTF | Isolated WS (GiB) | Device VRAM (MiB) | Dial Max Abs | M+E Max Abs | Dial Diff (dB) | M+E Diff (dB) | Stereo Side Corr |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `drama_zh_stereo` | 19.16 | 1.139 | 1.849 | 0.0965 | 1.229 | 2213 | 0.000325 | 0.000231 | 0.00075 | 0.00039 | 0.9923 |
| `drama_ko_stereo` | 18.16 | 1.045 | 1.517 | 0.0835 | 1.230 | 2213 | 0.000936 | 0.004635 | 0.00072 | 0.00064 | 0.9986 |
| `drama_en_stereo` | 16.64 | 1.134 | 1.473 | 0.0885 | 1.232 | 2213 | 0.000251 | 0.000207 | 0.00014 | 0.00001 | 0.9828 |
| `drama_km_angry` | 8.00 | 1.096 | 1.152 | 0.1440 | 1.228 | 2213 | 0.000288 | 0.000196 | 0.00029 | 0.00000 | 0.9977 |
| `drama_km_sad` | 8.80 | 1.237 | 1.449 | 0.1647 | 1.225 | 2213 | 0.000237 | 0.000286 | 0.00046 | 0.00012 | 0.9912 |
| `drama_km_whisper` | 7.04 | 1.211 | 1.151 | 0.1635 | 1.224 | 2213 | 0.000151 | 0.000116 | 0.00445 | 0.00272 | 0.9774 |
| `drama_km_happy` | 8.80 | 1.153 | 1.079 | 0.1226 | 1.225 | 2213 | 0.000178 | 0.000149 | 0.00032 | 0.00058 | 0.9936 |

> Note: All 7 fixtures achieve **`0.00000–0.00445 dB`** SI-SDR parity (`<< 0.05 dB` threshold) with exact sample alignment (`len(out) == len(in)`). Isolated worker Host WS was **`1.224–1.232 GiB`** (down from `6.607 GiB` in the Python harness); total device VRAM remained **`2213 MiB`** (`2.16 GiB`).

## 3. Long-Duration O(1) Streaming Memory Scaling (1, 10, and 30 Minutes Stereo)

Two-pass Welford global normalization + bounded 10 s chunk streaming eliminates O(N) full-file RAM growth across 30× audio duration on CUDA:

| Duration (min) | Duration (s) | Stereo Samples | Chunks | Load (s) | Infer (s) | Stereo RTF | s / min | Isolated WS (GiB) | Device VRAM (MiB) | Sample Aligned | Pair Complete |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| 1 | 60 | 2,646,000 | 7 | 1.056 | 4.060 | 0.0677 | 4.06 | 1.232 | 2213 | `true` | `true` |
| 10 | 600 | 26,460,000 | 67 | 1.201 | 24.571 | 0.0410 | 2.46 | 1.232 | 2213 | `true` | `true` |
| 30 | 1800 | 79,380,000 | 200 | 1.815 | 76.532 | 0.0425 | 2.55 | 1.232 | 2222 | `true` | `true` |

- **Result:** Peak isolated Host WS remained completely flat at **`1.232 GiB`** from 1 minute through 30 minutes (`79.38M` stereo samples, `200` chunks), with **`2.55 s/min`** sustained throughput (`0.0425x` RTF) and exact sample alignment.

## 4. Security, Hardening, Fallback, Async Cancellation & Crash Recovery

- **Hardening negative tests (`6/6 PASS`):**
  1. Missing `--sha256` rejected (`rc=2`) before model load.
  2. Malformed `--sha256` (non-64-hex) rejected (`rc=3`) before model load.
  3. Mismatched `--sha256` digest rejected (`rc=3`) before model load.
  4. Existing destination file refused without overwrite (`rc=6`).
  5. Unknown CLI argument rejected (`rc=2`).
  6. Malformed WAV containing `NaN` / non-finite samples rejected (`rc=4`).
- **Real CUDA provider failure -> observable CPU fallback (`CUDA_VISIBLE_DEVICES=-1`):** Triggered genuine ONNX Runtime CUDA EP initialization failure under `--device auto`, emitted structured JSON `{"event":"gpu_fallback_to_cpu",...}` on `stderr`, switched `active_device` to `"cpu"`, and completed cleanly.
- **Race-safe exclusive publication & owned-artifact-only rollback:** Publication uses atomic `fs::hard_link` + `fs::remove_file` (never overwrites an existing destination) and tracks only paths created by this worker in `owned_published`.
  - *Concurrent writer race test:* When an external writer creates `me_bed.wav` mid-run, the worker fails exclusive publication (`rc=6`), rolls back its own `dialogue.wav` and `.kator-stage-*` directory, and leaves the pre-existing `me_bed.wav` untouched.
  - *Injected inter-step rollback tests (`--fail-after-publish-step 1` and `2`):* Interrupting after publishing `dialogue.wav` or after publishing `me_bed.wav` (before `pair_complete.json`) exits `rc=7` and cleanly rolls back all owned artifacts and staging directories (`leftovers=[]`). *(Limitation: injected rollback exercises the in-process rollback path, not an abrupt OS `SIGKILL`/power-loss crash between publication steps; abrupt crash recovery between publication steps requires caller-level reconciliation of incomplete pairs lacking `pair_complete.json`.)*
- **Real mid-run asynchronous cancellation (`--cancel-file`, `rc=130` across all 5 phases):**
  - *Hashing:* `0.029 s` (`rc=130`, `cancelled_phase="hashing"`).
  - *Loading:* `0.797 s` (`rc=130`, `cancelled_phase="loading"`).
  - *Steady-state inference (60 s stereo):* **`0.575 s`** (`rc=130`, `3/7` chunks, `staging_cleaned: true`, passing `< 1.0 s`).
  - *Cold first-chunk inference (**MISS**):* Cancellation arriving during cold first-chunk CUDA cuDNN plan compilation was measured at **`1.033 s`** (`rc=130`, `staging_cleaned: true`), which **misses** the strict `< 1.0 s` target and is preserved explicitly here.
  - *Scanning & publication:* polled every 1 s of Pass-1 audio and before every exclusive publish step.
- **Unexpected crash cleanup & restart recovery (`SIGKILL` mid-run -> `--cleanup-stale-staging`):** Each staging directory writes `.kator-owner.json` (`worker` + `pid`). `--cleanup-stale-staging` removes a `.kator-stage-*` directory **only** after verifying both `.kator-owner.json` ownership and that the recorded owning PID is no longer active (leaving foreign or active-worker staging directories untouched). Killing the worker mid-run left 1 owned `.kator-stage-*` directory with zero published outputs; restarting with `--cleanup-stale-staging` removed it (`cleaned_stale_staging_dirs=1`, `stale_staging_cleaned` stderr event) and published a valid `pair_complete.json` pair cleanly.
- **Arbitrary durations & sample alignment:** `short_3_5s` (`154,350` samples, 1 chunk) and `partial_12_3s` (`542,430` samples, 2 chunks) both exited `0` with exact sample alignment.
- **Low-profile CPU-only qualification (`--device cpu --threads 4` on `drama_zh_stereo` `19.16 s`):** Load `0.801 s`, inference `8.910 s` (**`0.4650x` stereo RTF** = `27.9 s/min` on 4 CPU threads), isolated Host WS **`1.309 GiB`**, `0 MiB` VRAM, waveform parity **`6.4e-05` dialogue / `6.5e-05` M+E max abs diff** vs. PyTorch CPU FP32. *(Tested on development workstation constrained to 4 threads; dedicated low-profile hardware qualification remains unmeasured.)*

## 5. Reproducible Native Build & Verification

```bash
# Build pinned standalone worker (Rust 1.100.0 + Cargo.lock)
cargo build --release --locked --manifest-path tools/benchmarks/separation/htdemucs-rs/Cargo.toml

# Run offline evidence verifier and unit/negative tests
python tools/benchmarks/separation/verify_rust_worker.py
python -m unittest discover -s tools/benchmarks/separation -v
```
