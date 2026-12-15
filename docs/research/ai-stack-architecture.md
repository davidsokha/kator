# Kator Flagship Localization — Consolidated Native AI Architecture

Authoritative research-to-production model selection register for Kator's offline localization workflow (ASR, subtitle OCR, audio separation, speaker diarization, and Khmer voice synthesis).

**Model discovery & standalone feasibility status:** **Closed / Inventory Frozen (2026-12-15).** All five core localization capabilities have demonstrated Python-free native feasibility outside the 4-package Phase 0 workspace (PRs #92, #93, #94, #95, #97). Kator adopts an **OCR-first subtitle-source hierarchy** (Priority 1: validated embedded/external text subtitles -> Priority 2: `PP-OCRv6 Small` burned-in subtitle OCR -> Priority 3: audio-only ASR/diarization drafts with manual timing correction); `Silero VAD` and dedicated forced-alignment models are deferred. This document captures research-backed implementation direction, **not** release or distribution approval; real-drama validation, Khmer human listening, and physical low-profile hardware qualification remain pending.

## Runtime Architecture (Zero Production Python)

All selected models map onto **four native C++/Rust runtime families** supervised by Kator's **planned post-Phase-0 Rust/Tauri host process** (plus FFmpeg + native DSP for decoding, resampling, frame extraction, mixing, and export):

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
| **Chinese Subtitle OCR** | `PP-OCRv6 Small` | `ONNX Runtime` (CPU) | `v6_small_det/inference.onnx` + `v6_small_rec/inference.onnx` + `v6_small_rec/dict.txt` | `9,880,512` (`9.42 MiB`) + `21,159,378` (`20.18 MiB`) + `93,655` (`0.09 MiB`) = **`29.69 MiB`** | `d73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e` (`det`) · `5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634` (`rec`) · `769e7fa79bb297b5f18d8dbd149e364a45bc61f2b3f574e5ea836f0b261c23a6` (`dict.txt`) | Apache-2.0 / Apache-2.0 | [subtitle-ocr](subtitle-ocr/rust-worker-feasibility.md) |
| **Audio Separation (`Separate dialogue`)** | `HTDemucs FP32 ONNX` (`HDEMUCS_HIGH_MUSDB_PLUS`) | `ONNX Runtime` (CUDA / CPU) | `hdemucs_high_fp32.onnx` (from `hdemucs_high_trained.pt`) | `335,508,274` (`319.97 MiB`) | `12919bda2d7e9fa4fddd6c9800188ad0d30ca91e63ebe9dc9ea3beed0c3daab1` | MIT / MIT (`torchaudio`/`demucs`) | [audio-separation](audio-separation/native-onnx-spike.md) |
| **Speaker Diarization** | `Pyannote 3 INT8` + `3D-Speaker CAM++` | `sherpa-onnx` (CPU) | `pyannote-segmentation-3-0/model.int8.onnx` + `3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx` | `1,540,506` (`1.47 MiB`) + `28,281,139` (`26.97 MiB`) = **`28.44 MiB`** | `d582f4b4c6b48205de7e0643c57df0df5615a3c176189be3fc461e9d18827b5d` (`seg`) · `e6af4d4c444f3dab01d991bb9b7d5af98eb979e329f6c8880a19d5553561ed25` (`emb`) | MIT (`seg`) + Apache-2.0 (`emb`) / Apache-2.0 (`sherpa-onnx`) | [speaker-diarization](speaker-diarization/README.md) |
| **Standard Khmer TTS** | `VoxPocket v6.3 Q8_0` (5/10 steps provisional) | `VoxCPM.cpp` (`voxcpm-server-ref`) | `voxpocket-v6.3-Q8_0.gguf` | `1,031,444,192` (`983.66 MiB`) | `8592cfd0cb43fdd4de38d3e48a6f2865018a74e2ec90f79e0e6083ef7a7bfb70` | Upstream terms & attribution required before distribution | [voxpocket-khmer](voxpocket-khmer/stage-c-validation.md) (PR #82 finalized onto `main`) |
| **Premium Khmer TTS** | `VoxCPM2 Q8_0` (10 steps provisional) | `VoxCPM.cpp` (`voxcpm-server-ref`) | `voxcpm2-Q8_0.gguf` | `2,637,762,784` (`2515.57 MiB`) | `20bd0220d9be0240ca7f723baf458e16ce8756c8012a7f19ae8f615d1a36c3e3` | Upstream terms & attribution required before distribution | [voxpocket-khmer](voxpocket-khmer/stage-c-validation.md) (PR #82 finalized onto `main`) |

> **Archive & backup status:** All 7 model packages and their source checkpoints are SHA-256-verified on the development workstation outside Git. **Home-server mirroring remains pending manual operator sync** (no network share was mounted in the automated agent environment).

## Open Acceptance Items by Capability

| Capability | Current Status | Open Acceptance Items Before Production Ship |
| --- | --- | --- |
| **Audio Separation (`HTDemucs FP32 ONNX`)** | **Native feasibility merged (PR #92)** | Historical M+E drift resolved (`0.00003–0.00246 dB` vs CPU FP32); O(1) streaming verified (`1.232 GiB` flat across 1/10/30 min). Open: `1.033 s` cold first-chunk cancel miss, abrupt publish-crash caller reconciliation, physical low-profile hardware, real-drama listening. |
| **Chinese Subtitle OCR (`PP-OCRv6 Small`)** | **Native feasibility merged (PR #94)** | Standalone Rust worker verified on 44 s controlled corpus (`16/16` cues, `0.00%` CER, `5.34 s/min` CPU wall, `110 MiB` WS, `0` VRAM, `6.2 ms` mean timing error, PTS/rotation/VFR hardened). Open: real-world wild drama footage (stylized fonts, watermarks), physical low-profile hardware. |
| **Multilingual ASR (`SenseVoiceSmall` + `Whisper Q5_0`)** | **Native feasibility merged (PR #95); alignment failed (PR #97)** | Native 25×3 FLEURS verified (`SenseVoice` ZH `6.80%` CER = `+0.92 pp` vs PR #84, exceeding `<= 0.5 pp` tolerance; `Whisper` ZH `4.67%` / KO `3.43%` / EN `5.69%`). Audio-only alignment failed `<= 300 ms` p95 (`0/6` fixtures); OCR-first adopted. Open: `FunASR Model License v1.1` review, physical low-profile hardware, real-drama GPU coexistence. |
| **Speaker Diarization (`Pyannote 3 INT8 + CAM++`)** | **Native feasibility merged (PR #95)** | Exact metric parity with PR #90 (`31.27%` / `32.54%` / `27.26%` 250 ms DER, `3/3` speakers, `140–143 MiB` WS, `0` VRAM). Open: editable timeline draft UX (1-click character merge, per-cue reassignment, manual overlap handling) and real-drama validation. |
| **Khmer TTS (`VoxPocket v6.3` + `VoxCPM2`)** | **Partial Stage C3 merged (PR #93)** | Automated endurance (`100/100`), post-exit VRAM release (`100%`), restart recovery, and blind listening packs complete. **Failed criteria preserved:** `v6.3` 10-step (`0.6471x`) and `VoxCPM2` (`0.8302x`) miss `<= 0.60x` CUDA RTF; step-matched BF16-vs-Q8 CER (`+4.00 pp` / `+3.00 pp`) exceeds `<= 1 pp`. **Open:** 3-listener native Khmer blind panel, semantic accuracy, duration alignment, playback/export GPU contention, physical `i5-8250U` / `Q4_K` qualification, distribution rights clearance. |

## Deferred & Retired Alternatives (Do Not Re-Open Without Demonstrated Failure)

- **Audio separation:** `DBS-TIGER-DnR FP32 ONNX` (`97.86 MiB`, Apache-2.0) deferred due to `10x` ORT CUDA slowdown (`6.94x` stereo RTF, `4317 MiB` device VRAM); original `TIGER-DnR` FP32/INT8 retired; `BandIt v2` and `Cocktail Fork MRX` not prioritized.
- **Speaker diarization:** `reverb-diarization-v1` (high false alarms on mixed music/SFX), `WeSpeaker ResNet34-LM`, and `NeMo TitaNet-Small` (poor speaker-count accuracy `2/6` on ZH/KO/EN) retired.
- **Multilingual ASR:** `Qwen3-ASR 0.6B`, `FireRedASR2-AED/CTC`, `Whisper Q8_0` retired in favor of the 2-profile CPU/GPU pair (`SenseVoiceSmall INT8` + `Whisper Turbo Q5_0`).
- **Subtitle OCR:** `PP-OCRv6 Tiny/Medium` and `PP-OCRv5 Mobile` retired in favor of single-profile `PP-OCRv6 Small`.
- **Blocked / Deferred workstreams:** Khmer ASR (`Sota v4b`, `Qwen3-ASR Khmer` — access/licensing blocked) and Khmer OCR (`Chakkhu`, `Anaksor` — deferred).
