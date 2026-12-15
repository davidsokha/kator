# Kator Flagship Localization — Consolidated Native AI Architecture

Authoritative research-to-production model selection register for Kator's offline localization workflow (ASR, subtitle OCR, audio separation, speaker diarization, and Khmer voice synthesis).

**Model discovery status:** **Closed.** Broad model discovery is complete for the flagship localization workflow. Further model searches require a concrete demonstrated failure in the selected stack. This document captures research-backed implementation direction, **not** release or distribution approval; real-drama validation on authorized footage remains pending across all capabilities.

## Runtime Architecture (Zero Production Python)

All selected models map onto **four native C++/Rust runtime families** supervised by Kator's Rust/Tauri host process (plus FFmpeg + native DSP for decoding, resampling, frame extraction, mixing, and export):

```mermaid
flowchart LR
  Host["Kator Rust / Tauri Host\n(Supervision · Cancellation · Resource Release · Project Assets)"]
  Host --> Sherpa["sherpa-onnx (Apache-2.0)\nCPU ASR + Diarization"]
  Host --> ORT["ONNX Runtime (MIT)\nOCR + Audio Separation"]
  Host --> Whisper["whisper.cpp (MIT)\nGPU Multilingual ASR"]
  Host --> VoxCPM["VoxCPM.cpp / voxcpm-server-ref\nKhmer TTS Synthesis"]
  Host --> FFmpeg["FFmpeg + Native DSP\nMedia I/O · STFT/iSTFT · Mixing"]
```

- **No production Python or PyTorch runtime** is introduced.
- **No general-purpose AI orchestration platform or model manager** is introduced; models are optional user-initiated downloads verified by SHA-256 before activation.
- **Privacy & locality:** All inference runs locally; speaker embeddings and authorized voice references remain private, anonymous, and project-local.

## Selected Model Inventory (7 Optional Packages)

Exact optional weight storage recomputed directly from artifact byte counts (excludes runtime shared libraries, supporting assets, and caches):
- **Without premium TTS (`VoxCPM2 Q8_0`):** `2,241,404,931` bytes = **`2.087 GiB`**
- **All 7 packages:** `4,879,167,715` bytes = **`4.544 GiB`**

| Capability | Selected Model | Native Runtime | Required Artifact(s) | Exact Size (Bytes / MiB) | SHA-256 (Verified Local Archive) | License (Weights / Packaging) | Research Evidence |
| --- | --- | --- | --- | ---: | --- | --- | --- |
| **CPU Multilingual ASR** | `SenseVoiceSmall INT8` | `sherpa-onnx` (CPU) | `model.int8.onnx` + `tokens.txt` | `239,233,841` (`228.15 MiB`) + `315,894` (`0.30 MiB`) = **`228.45 MiB`** | `c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51` (`model.int8.onnx`) · `f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc` (`tokens.txt`) | **FunASR Model License v1.1** (redistribution review pending) / Apache-2.0 (`sherpa-onnx`) | [multilingual-asr](multilingual-asr/README.md) |
| **GPU Multilingual ASR** | `Whisper Large v3 Turbo Q5_0` | `whisper.cpp` (CUDA) | `ggml-large-v3-turbo-q5_0.bin` | `574,041,195` (`547.45 MiB`) | `394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2` | MIT / MIT (`ggml`/`whisper.cpp`) | [multilingual-asr](multilingual-asr/README.md) |
| **Chinese Subtitle OCR** | `PP-OCRv6 Small` | `ONNX Runtime` (CPU) | `v6_small_det/inference.onnx` + `v6_small_rec/inference.onnx` | `9,880,512` (`9.42 MiB`) + `21,159,378` (`20.18 MiB`) = **`29.60 MiB`** | `d73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e` (`det`) · `5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634` (`rec`) | Apache-2.0 / Apache-2.0 | [subtitle-ocr](subtitle-ocr/README.md) |
| **Audio Separation (`Separate dialogue`)** | `HTDemucs FP32 ONNX` (`HDEMUCS_HIGH_MUSDB_PLUS`) | `ONNX Runtime` (CUDA / CPU) | `hdemucs_high_fp32.onnx` (from `hdemucs_high_trained.pt`) | `335,508,274` (`319.97 MiB`) | `12919bda2d7e9fa4fddd6c9800188ad0d30ca91e63ebe9dc9ea3beed0c3daab1` | MIT / MIT (`torchaudio`/`demucs`) | [audio-separation](audio-separation/native-onnx-spike.md) |
| **Speaker Diarization** | `Pyannote 3 INT8` + `3D-Speaker CAM++` | `sherpa-onnx` (CPU) | `pyannote-segmentation-3-0/model.int8.onnx` + `3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx` | `1,540,506` (`1.47 MiB`) + `28,281,139` (`26.97 MiB`) = **`28.44 MiB`** | `d582f4b4c6b48205de7e0643c57df0df5615a3c176189be3fc461e9d18827b5d` (`seg`) · `e6af4d4c444f3dab01d991bb9b7d5af98eb979e329f6c8880a19d5553561ed25` (`emb`) | MIT (`seg`) + Apache-2.0 (`emb`) / Apache-2.0 (`sherpa-onnx`) | [speaker-diarization](speaker-diarization/README.md) |
| **Standard Khmer TTS** | `VoxPocket v6.3 Q8_0` (5/10 steps provisional) | `VoxCPM.cpp` (`voxcpm-server-ref`) | `voxpocket-v6.3-Q8_0.gguf` | `1,031,444,192` (`983.66 MiB`) | `8592cfd0cb43fdd4de38d3e48a6f2865018a74e2ec90f79e0e6083ef7a7bfb70` | Upstream terms & attribution required before distribution | [voxpocket-khmer](voxpocket-khmer/stage-c-validation.md) (PR #82 finalized onto `main`) |
| **Premium Khmer TTS** | `VoxCPM2 Q8_0` (10 steps provisional) | `VoxCPM.cpp` (`voxcpm-server-ref`) | `voxcpm2-Q8_0.gguf` | `2,637,762,784` (`2515.57 MiB`) | `20bd0220d9be0240ca7f723baf458e16ce8756c8012a7f19ae8f615d1a36c3e3` | Upstream terms & attribution required before distribution | [voxpocket-khmer](voxpocket-khmer/stage-c-validation.md) (PR #82 finalized onto `main`) |

> **Archive & backup status:** All 7 model packages and their source checkpoints are SHA-256-verified on the development workstation outside Git. **Home-server mirroring remains pending manual operator sync** (no network share was mounted in the automated agent environment).

## Open Acceptance Items by Capability

| Capability | Current Gate | Open Acceptance Items Before Production Ship |
| --- | --- | --- |
| **Audio Separation (`HTDemucs FP32 ONNX`)** | Feasibility GO | 1) Root-cause and eliminate the `0.0876–1.1020 dB` M+E reconstruction drift in external STFT/iSTFT/overlap-add DSP (`2.62e-05` neural core parity already proven). 2) Validate final Python-free Rust/C++ worker across arbitrary durations and partial final chunks. 3) Real-drama listening validation. |
| **Chinese Subtitle OCR (`PP-OCRv6 Small`)** | Research merged | 1) Verify native Rust/C++ ONNX Runtime preprocessing/postprocessing parity against the `0.00%` CER (`t = 2.0`) reference on controlled fixtures. 2) Validate on authorized real drama footage (varied fonts, outlines, motion backgrounds). |
| **Multilingual ASR (`SenseVoiceSmall` + `Whisper Q5_0`)** | Research merged | 1) Complete `FunASR Model License v1.1` redistribution review for `SenseVoiceSmall` before shipping. 2) Meet explicit ASR timestamp accuracy thresholds (`<= 150 ms` median / `<= 300 ms` p95 boundary error, monotonic non-overlapping cues) and shared cue contract with diarization. 3) Real-drama accuracy & GPU coexistence testing. |
| **Speaker Diarization (`Pyannote 3 INT8 + CAM++`)** | Research merged | 1) Use original mixed audio as provisional default (optional separated-audio fallback on severe music/SFX; never auto-run twice). 2) Ship editable timeline draft UI (1-click character merge, per-cue reassignment, manual overlap handling) given `30.36%` mixed DER (`37.17–41.18%` at 0 ms collar) and whisper over-splitting. 3) Real-drama validation. |
| **Khmer TTS (`VoxPocket v6.3` + `VoxCPM2`)** | Stage C3 pending | Reconcile every original measurable Stage C threshold explicitly (see [native-implementation-plan.md](native-implementation-plan.md#phase-4--khmer-tts-stage-c3-validation--voxcpm-server-ref-supervision-track-b)): 3-listener native Khmer blind panel, number/currency normalization, duration alignment, endurance (`100` valid sequential WAVs, `0` crashes/OOM/orphans), and explicit reconciliation of `Q8_0`-only profiles against the original `<= 2 GB` low-profile `Q4_K` and `<= 4.0x` CPU RTF thresholds. |

## Deferred & Retired Alternatives (Do Not Re-Open Without Demonstrated Failure)

- **Audio separation:** `DBS-TIGER-DnR FP32 ONNX` (`97.86 MiB`, Apache-2.0) deferred due to `10x` ORT CUDA slowdown (`6.94x` stereo RTF, `4317 MiB` device VRAM); original `TIGER-DnR` FP32/INT8 retired; `BandIt v2` and `Cocktail Fork MRX` not prioritized.
- **Speaker diarization:** `reverb-diarization-v1` (high false alarms on mixed music/SFX), `WeSpeaker ResNet34-LM`, and `NeMo TitaNet-Small` (poor speaker-count accuracy `2/6` on ZH/KO/EN) retired.
- **Multilingual ASR:** `Qwen3-ASR 0.6B`, `FireRedASR2-AED/CTC`, `Whisper Q8_0` retired in favor of the 2-profile CPU/GPU pair (`SenseVoiceSmall INT8` + `Whisper Turbo Q5_0`).
- **Subtitle OCR:** `PP-OCRv6 Tiny/Medium` and `PP-OCRv5 Mobile` retired in favor of single-profile `PP-OCRv6 Small`.
- **Blocked / Deferred workstreams:** Khmer ASR (`Sota v4b`, `Qwen3-ASR Khmer` — access/licensing blocked) and Khmer OCR (`Chakkhu`, `Anaksor` — deferred).
