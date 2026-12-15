# Cinematic Audio Source Separation — Native FP32 ONNX Deployment Spike

Bounded standalone feasibility spike evaluating fixed-shape FP32 ONNX export and ONNX Runtime (`1.32.0`) execution for the two research candidates selected in [README.md](README.md): **`HTDemucs`** (`HDEMUCS_HIGH_MUSDB_PLUS`, MIT) and **`DBS-TIGER-DnR`** (`JusperLee/DBS-TIGER-DnR`, Apache-2.0).

**Discovery status:** **Closed.** Broad audio separation model discovery is complete; future audio separation model searches require a specific demonstrated deficiency.

> **Scope & acceptance boundary:** The verdict for **`HTDemucs FP32 ONNX`** is **GO for native implementation feasibility**, **not** final production acceptance. Inference in this spike ran through ONNX Runtime via a Python research harness (zero PyTorch at inference time, pure NumPy STFT/iSTFT), which does **not** yet prove the final Python-free Rust worker, resolve the `0.0876–1.1020 dB` M+E DSP reconstruction drift, or complete real-drama listening validation.

## Decision Summary

| Model ID | Decision | License | Exported ONNX (MiB) | Neural-Core Parity | End-to-End Waveform / SI-SDR Parity | ORT CUDA Stereo RTF | ORT CPU (8t) Stereo RTF | Device VRAM (`nvidia-smi`) | Cancellation |
| --- | --- | --- | ---: | --- | --- | ---: | ---: | ---: | --- |
| `hdemucs-fp32-onnx` | **Selected provisional engine (Feasibility GO)** | MIT | 319.97 | `x_freq` `2.62e-05`, `xt_out` `7.67e-06` | Dial diff `0.0001–0.0023 dB`; **M+E drift `0.0876–1.1020 dB` (open)** | 0.0651–0.1208 (mean `0.0850`) | 0.3745 (`drama_zh_stereo`) | 2213 MiB | 0.561 s (1 chunk) |
| `dbs-tiger-dnr-fp32-onnx` | **Deferred research candidate (NO-GO for ORT)** | Apache-2.0 | 97.86 | Eager wrapper `1.19e-07` | `drama_zh_stereo`: `0.0002 dB` dial/M+E diff, `6.21e-05` RMSE | 6.9428 (`drama_zh_stereo`) | 10.643 (est. from 6 s chunk) | 4317 MiB | ~11 s/chunk (CUDA) |

## Product & Runtime Simplification

- **Single provisional native engine:** **`HTDemucs FP32 ONNX`** (`Separate dialogue` mode: dialogue approximation + combined background bed, keeping originals untouched and bypassing AI separation whenever imported footage already provides discrete dialogue and M+E tracks).
- **No mode/tier selector required:** The same `319.97 MiB` FP32 ONNX artifact runs on both CUDA (`3.9–7.2 s/min` stereo) and 8-thread CPU (`22.5 s/min` stereo, faster than PyTorch CPU `0.4911x`).
- **`DBS-TIGER-DnR` deferred:** Although semantically exact FP32 ONNX export succeeded (`0.0002 dB` SI-SDR parity), ORT CUDA ran `10x` slower than PyTorch (`6.9428x` stereo RTF = `~416.6 s/min`, `4317 MiB` total device VRAM) and unrolling shared dual-path blocks bloated the `3.92 MiB` safetensors `25x` to `97.86 MiB`. Removed from the active deployment roadmap; export findings and SHA-256 artifacts remain archived.

## Hardware, Runtime, and Provenance

- **Hardware:** Windows 11, NVIDIA GeForce RTX 3080 Laptop GPU (`8192 MiB` VRAM, driver `621.01`), 8 CPU threads.
- **Versions:** PyTorch `2.8.0+cu128` (export/reference only), `onnx 1.23.2`, `onnxruntime-gpu 1.32.0`, ONNX opset `17`.
- **Archive & redistribution status:**
  - Development PC local archive: **SHA-256 verified** for both source checkpoints (`hdemucs_high_trained.pt`, `model.safetensors`) and both exported FP32 ONNX graphs (`hdemucs_high_fp32.onnx`, `dbs_tiger_dnr_fp32.onnx`).
  - Home-server mirror: **Pending manual sync** (no network share was mounted in the agent environment).
  - Redistribution terms: `HTDemucs` weights and upstream code (`facebookresearch/demucs` `e976d93ecc38`, archived; `torchaudio` `HDEMUCS_HIGH_MUSDB_PLUS`) are **MIT**-licensed (compatible with Kator's MIT license; preserve upstream Meta/torchaudio copyright notices). `DBS-TIGER-DnR` is **Apache-2.0**.

## HTDemucs FP32 ONNX — Per-Fixture Parity & Performance (CUDA)

Export patch summary (reproducible via [export_hdemucs_onnx.py](../../../tools/benchmarks/separation/export_hdemucs_onnx.py)):
1. Externalized standard Hann STFT/iSTFT outside the ONNX graph (`xt_in [1, 2, 441000]`, `mag_in [1, 4, 2048, 431]` -> `x_freq [1, 4, 4, 2048, 431]`, `xt_out [1, 4, 2, 441000]`).
2. Replaced dynamic `torch.eye` in `LocalState` attention with a constant tensor during fixed-shape trace so ORT CUDA does not fail on an unassigned `EyeLike` node.

| Fixture | Duration (s) | Chunks | CUDA Elapsed (s) | CUDA Stereo RTF | Waveform Max Abs Diff | Waveform RMSE | Dial SI-SDR Diff (dB) | M+E SI-SDR Diff (dB) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `drama_zh_stereo` | 19.16 | 3 | 2.315 | 0.1208 | 0.0416291 | 0.0035660 | 0.0001 | 0.4248 |
| `drama_ko_stereo` | 18.16 | 3 | 2.037 | 0.1122 | 0.0636639 | 0.0058382 | 0.0008 | 1.1020 |
| `drama_en_stereo` | 16.64 | 2 | 1.189 | 0.0715 | 0.0441388 | 0.0036556 | 0.0003 | 0.0876 |
| `drama_km_angry` | 8.00 | 1 | 0.596 | 0.0745 | 0.0620249 | 0.0044824 | 0.0003 | 0.4648 |
| `drama_km_sad` | 8.80 | 1 | 0.598 | 0.0679 | 0.0174818 | 0.0021481 | 0.0001 | 0.1365 |
| `drama_km_whisper` | 7.04 | 1 | 0.582 | 0.0827 | 0.0228477 | 0.0023388 | 0.0023 | 0.4060 |
| `drama_km_happy` | 8.80 | 1 | 0.573 | 0.0651 | 0.0365092 | 0.0029389 | 0.0008 | 0.2024 |

- **Load & memory:** CUDA load `2.282 s`, total device VRAM `2213 MiB` (`nvidia-smi`), CPU (8t) load `0.624 s`, CPU `drama_zh_stereo` `7.175 s` (`0.3745x` stereo RTF), Peak Host WS `6.607 GiB` (combined export + reference + ORT harness process).
- **Cancellation:** Stopped cleanly after 1 of 3 chunks on `drama_zh_stereo` in **`0.561 s`**.

### Open Acceptance Item — Unresolved `0.0876–1.1020 dB` M+E Reconstruction Drift

While the exported HTDemucs ONNX neural core itself matches PyTorch to **`2.62e-05` (`x_freq`)** and **`7.67e-06` (`xt_out`)** on identical STFT inputs, the full waveform pipeline using the research NumPy STFT/iSTFT helper showed **`0.0876–1.1020 dB` M+E SI-SDR drift** (`waveform_max_abs_diff` up to `0.0637`). Before production acceptance, the native Rust/C++ worker must root-cause and eliminate this drift by matching `torchaudio.models.HDemucs`'s exact STFT/iSTFT padding, windowing, normalization, overlap-add weights, stereo channel ordering, and final partial-chunk handling, verified at the waveform level against the PyTorch reference.

## Verification

```bash
python tools/benchmarks/separation/verify_native_onnx.py
python -m unittest discover -s tools/benchmarks/separation -v
```
