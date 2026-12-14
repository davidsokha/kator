# Multilingual ASR research benchmark (Chinese, Korean, English)

Measured 2026-12-14 in an isolated standalone harness on Windows 11 (NVIDIA GeForce RTX 3080 Laptop GPU, 8192 MiB VRAM; 8 CPU threads). This research track evaluates local ASR engines for Kator's [Short-Drama → Khmer Reel workflow](../../flagship-workflows.md), where source dramas are primarily **Chinese (Mandarin), Korean, and English** and need fast, timestamped transcription prior to Khmer translation and dubbing.

No models, binaries, audio samples, transcripts, credentials, or local machine paths are committed here. All candidates remain research-only and do not alter Kator's workspace packages or [launch gate decisions](../../launch-checklist.md).

## Pinned candidates, licenses, and artifact hashes

| Candidate | Pinned Revision | License | Artifact & Size | SHA-256 |
| --- | --- | --- | --- | --- |
| **`SenseVoiceSmall` INT8** ([`csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17`](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17), upstream [`FunAudioLLM/SenseVoiceSmall`](https://huggingface.co/FunAudioLLM/SenseVoiceSmall) @ `3847d57b6bdf`) | `2365baeacb50` | FunASR Model Open Source License Agreement v1.1 *(commercial use permitted with attribution)* | `model.int8.onnx` (`228.15 MiB` / `239,233,841` B) | `c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51` |
| **`whisper-large-v3-turbo` `Q5_0`** ([`ggerganov/whisper.cpp`](https://huggingface.co/ggerganov/whisper.cpp), runtime `ggml-org/whisper.cpp` `b5907`) | `5359861c739e` | **MIT** | `ggml-large-v3-turbo-q5_0.bin` (`547.45 MiB` / `574,041,195` B) | `394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2` |
| **`Qwen/Qwen3-ASR-0.6B`** ([`Qwen/Qwen3-ASR-0.6B`](https://huggingface.co/Qwen/Qwen3-ASR-0.6B)) | `5eb144179a02` | **Apache-2.0** | `model.safetensors` (`1789.18 MiB` / `1,876,091,704` B) | `79d6cbd4c98c7bbffe9db2edac07f56cd6637d0d5944b27f6c2b8353840323ea` |

Also downloaded and hashed outside Git for follow-up GPU testing: `ggml-large-v3-turbo-q8_0.bin` (`874,188,075` B, `sha256: 317eb69c11673c9de1e1f0d459b253999804ec71ac4c23c17ecf5fbe24e259a1`).

## Measured results (`google/fleurs`, `cc-by-4.0`, 16 kHz mono)

Evaluation splits (`google/fleurs` @ `70bb2e84b976`): `cmn_hans_cn` (`zh`, 25 clips / `298.86 s`), `ko_kr` (`ko`, 25 clips / `325.68 s`), `en_us` (`en`, 25 clips / `234.86 s`). Metrics report character error rate (CER) for `zh`/`ko` and word error rate (WER) for `en`.

| Engine | Runtime | Load | Peak Host WS | Peak VRAM | RTF (`zh` / `ko` / `en`) | `zh` CER *(literal)* | `ko` CER | `en` WER | Timestamps & Extra |
| --- | --- | ---: | ---: | ---: | --- | ---: | ---: | ---: | --- |
| **`SenseVoiceSmall` INT8** | `sherpa-onnx` CPU (8t) | **`1.829 s`** | **`0.452 GB`** | **0 MB** | **`0.0311×` / `0.0312×` / `0.0312×`** (`~1.9 s`/min) | `12.68%` (`138/1088`, 25 clips) | `6.70%` (`80/1194`, 25 clips) | `8.43%` (`43/510`, 25 clips) | Frame/token alignment + external VAD; built-in emotion & audio-event tags |
| **`whisper.cpp` `turbo-q5_0`** | Native C++ CPU (8t) | `< 2 s` | **`0.873 GB`** | **0 MB** | `~1.20×` / `1.1093×` / `1.6009×` *(CPU)* | `12.38%` (`4.85%` no-gloss, 24 clips) | `5.67%` (`14/247`, 5 clips) | `9.47%` (`9/95`, 5 clips) | **Native segment & word SRT/JSON timestamps** |
| **`Qwen/Qwen3-ASR-0.6B`** | PyTorch BF16 CUDA (b=4) | `4.993 s` | `2.873 GB` | `2.87 GB` | `0.1065×` / `0.1100×` / `0.1064×` (`~6.5 s`/min) | **`11.31%`** (`123/1088`, 25 clips) | **`3.94%`** (`47/1194`, 25 clips) | **`5.10%`** (`26/510`, 25 clips) | None *(requires separate forced aligner or VAD)* |

- **`FLEURS cmn_hans_cn` gloss note:** Reference strings in `FLEURS zh` include unspoken parenthetical English glosses (e.g. foreign names/institutions), inflating literal `zh` CER by ~7–8 percentage points across all three engines. Stripping parenthetical glosses reduced `whisper.cpp` `q5_0` `zh` CER from `12.38%` to **`4.85%`**, and inspected `Qwen3-ASR-0.6B` clips matched spoken Mandarin cleanly.
- **CPU slice scope for `whisper.cpp`:** Because `whisper.cpp` CPU ran at `~1.11–1.60×` RTF (vs. `0.031×` for `SenseVoiceSmall` CPU), `ko` and `en` CPU passes were bounded to 5 clips each (`24` clips scored on `zh`). Full 25-clip CUDA/Vulkan `whisper.cpp` passes remain a follow-up item.

## Provisional Kator ZH / KO / EN ASR tier direction

| Tier *(Provisional)* | Candidate | Why | Open Prerequisite |
| --- | --- | --- | --- |
| **Performance / Low-Profile CPU** *(Default for 8 GB laptops)* | **`SenseVoiceSmall` INT8 (`sherpa-onnx`, `228 MiB`)** + Silero VAD | `0.031×` RTF (`~1.9 s`/min) on CPU, `0.452 GB` RAM, `0` VRAM, plus built-in emotion/BGM tags useful for Khmer TTS style prompting | Verify real short-drama BGM/SFX segmentation and FunASR v1.1 attribution checklist |
| **Balanced / Native Timestamped** | **`whisper.cpp` `large-v3-turbo` `Q5_0`/`Q8_0` (`547–834 MiB`, MIT)** | Pure C++ binary, native segment/word SRT timestamps, `0.873 GB` RAM | Benchmark CUDA/Vulkan GPU build on Windows for sub-real-time speed |
| **Best Accuracy (Optional GPU)** | **`Qwen/Qwen3-ASR-0.6B` (`1.79 GiB`, Apache-2.0)** | Lowest measured error across all three languages (`3.94%` KO, `5.10%` EN) at `0.108×` RTF (`2.87 GB` VRAM) | Pair with VAD/forced aligner for subtitle timestamps; evaluate native non-Python runtime |

## Secondary note on Khmer ASR audit

An initial Khmer ASR audit was also completed before prioritizing ZH/KO/EN source transcription:

- `muyleanging/Sota-ASR-Khmer-26M-ONNX` (`02e1a5cf7026`, `290 MB`) is auto-gated (`403`) under a `sota-preview` license prohibiting commercial use or redistribution without written permission.
- `seanghay/Qwen3-ASR-0.6B-Khmer-v4` (`595b075fba55`, `1.51 GB`, `apache-2.0`) is manual-gated (`403`).
- `nphearum/PsarAI-Whisper-Turbo-Asia` (`dabceb7f2f04`) is `cc-by-nc-4.0` (NonCommercial), and `Vira21/Whisper-large-v3-turbo-khmer-V3` (`2401a7858908`) has no declared license.
- Public `metythorn/whisper-large-v3-turbo-mixed-20eps-clean-text-197k` (`bd43b9837a34`, `MIT`) ran fast (`0.215×` RTF) but scored `32.85%` CER on `FLEURS km_kh` (vs. `23.07%` for `seanghay/Qwen3-ASR-0.6B-Khmer` v1), too inaccurate for automatic Khmer TTS verification.

## Offline reconciliation

Run `python tools/benchmarks/asr/verify_multilingual.py` from the repository root with Python 3.11+ (standard library only, no network) to reconcile [metrics.json](metrics.json) against this report, verify all recomputed RTF/CER/WER values and pinned SHA-256 hashes, and confirm path/secret sanitization.
