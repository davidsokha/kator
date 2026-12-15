# Multilingual ASR research benchmark (Chinese, Korean, English)

Measured 2026-12-14 in an isolated standalone harness on Windows 11 (development laptop: NVIDIA GeForce RTX 3080 Laptop GPU, 8192 MiB VRAM; 8 CPU threads). This research track evaluates local ASR engines for Kator's [Short-Drama → Khmer Reel workflow](../../flagship-workflows.md), where source dramas are primarily **Chinese (Mandarin), Korean, and English** and require fast, timestamped transcription prior to Khmer translation and dubbing.

No models, binaries, audio samples, transcripts, credentials, or local machine paths are committed here. All candidates remain research-only and do not alter Kator's workspace packages or [launch gate decisions](../../launch-checklist.md).

- **Follow-up matched 25×3 benchmark & candidate selection:** [followup-benchmark.md](followup-benchmark.md) and [followup-metrics.json](followup-metrics.json) (closes broad multilingual ASR discovery with two provisional native profiles: `SenseVoiceSmall` INT8 CPU and `whisper.cpp` `large-v3-turbo` `Q5_0` CUDA).

## Pinned candidates, licenses, and artifact hashes

| Candidate | Pinned Revision | License | Artifact & Size | SHA-256 |
| --- | --- | --- | --- | --- |
| **`SenseVoiceSmall` INT8** ([`csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17`](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17), upstream [`FunAudioLLM/SenseVoiceSmall`](https://huggingface.co/FunAudioLLM/SenseVoiceSmall) @ `3847d57b6bdf`) | `2365baeacb50` | FunASR Model Open Source License Agreement v1.1 *(commercial use permitted with attribution)* | `model.int8.onnx` (`228.15 MiB` / `239,233,841` B) | `c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51` |
| **`whisper-large-v3-turbo` `Q5_0`** ([`ggerganov/whisper.cpp`](https://huggingface.co/ggerganov/whisper.cpp), runtime `ggml-org/whisper.cpp` `b5907`) | `5359861c739e` | **MIT** | `ggml-large-v3-turbo-q5_0.bin` (`547.45 MiB` / `574,041,195` B) | `394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2` |
| **`Qwen/Qwen3-ASR-0.6B`** ([`Qwen/Qwen3-ASR-0.6B`](https://huggingface.co/Qwen/Qwen3-ASR-0.6B)) | `5eb144179a02` | **Apache-2.0** | `model.safetensors` (`1.75 GiB` / `1789.18 MiB` / `1,876,091,704` B) | `79d6cbd4c98c7bbffe9db2edac07f56cd6637d0d5944b27f6c2b8353840323ea` |

Also downloaded and hashed outside Git for follow-up GPU testing: `ggml-large-v3-turbo-q8_0.bin` (`833.69 MiB` / `874,188,075` B, `sha256: 317eb69c11673c9de1e1f0d459b253999804ec71ac4c23c17ecf5fbe24e259a1`).

## Measured results (`google/fleurs`, `cc-by-4.0`, 16 kHz mono)

Full test subsets (`google/fleurs` @ `70bb2e84b976`): `cmn_hans_cn` (`zh`, 25 clips / `298.86 s`), `ko_kr` (`ko`, 25 clips / `325.68 s`), `en_us` (`en`, 25 clips / `234.90 s`). Metrics report character error rate (CER) for `zh`/`ko` and word error rate (WER) for `en`.

**Subset-matching boundary:** `SenseVoiceSmall` and `Qwen3-ASR-0.6B` evaluated the identical 25-clip subsets for all three languages (`Qwen3-ASR-0.6B` outperformed `SenseVoiceSmall` on all three matched subsets). `whisper.cpp` CPU evaluated an **incomplete, unmatched** subset (`24` `zh` clips from an interrupted 25-clip run, and bounded `5`-clip slices for `ko` and `en`), so **no three-engine overall accuracy winner is claimed here** pending matched 25-clip Whisper CUDA runs.

| Engine | Runtime | Subset Coverage | Load | Peak Host WS | Peak VRAM | RTF (`zh` / `ko` / `en`) | `zh` CER *(literal)* | `ko` CER | `en` WER | Timestamp Support *(Accuracy Unmeasured)* |
| --- | --- | --- | ---: | ---: | ---: | --- | ---: | ---: | ---: | --- |
| **`SenseVoiceSmall` INT8** | `sherpa-onnx` CPU (8t) | Matched (`25 / 25 / 25`) | **`1.829 s`** | **`0.452 GB`** | **0 MB** | **`0.0311×` / `0.0312×` / `0.0312×`** (`~1.9 s`/min) | `12.68%` (`138/1088`) | `6.70%` (`80/1194`) | `8.43%` (`43/510`) | Frame/token alignment + external VAD *(unmeasured)*; built-in emotion/event tags *(mostly neutral on FLEURS)* |
| **`whisper.cpp` `turbo-q5_0`** | Native C++ CPU (8t) | **Unmatched (`24 / 5 / 5`)** | Unmeasured | **`0.873 GB`** | **0 MB** | `~1.20×` *(approx.)* / `1.1093×` / `1.6009×` | `12.38%` *(24 clips)* | `5.67%` (`14/247`, 5 clips) | `9.47%` (`9/95`, 5 clips) | Native segment & word SRT/JSON *(accuracy unmeasured)* |
| **`Qwen/Qwen3-ASR-0.6B`** | PyTorch BF16 CUDA (b=4) | Matched (`25 / 25 / 25`) | `4.993 s` | `2.873 GB` | `2.87 GB` | `0.1065×` / `0.1100×` / `0.1064×` (`~6.5 s`/min) | `11.31%` (`123/1088`) | `3.94%` (`47/1194`) | `5.10%` (`26/510`) | None *(requires separate forced aligner or VAD)* |

- **Chinese gloss normalization (incomplete across engines):** Reference strings in `FLEURS cmn_hans_cn` contain unspoken parenthetical English glosses (e.g. foreign names/institutions), inflating literal `zh` CER across engines. Stripping parenthetical glosses was computed only for the 24-clip `whisper.cpp` `q5_0` run (`12.38%` -> `4.85%`); identical gloss-stripped normalization across all three engines on the matched 25-clip set is pending the follow-up benchmark.
- **Timestamp accuracy & emotion tags:** Timestamp capability rows above describe upstream-supported features only; subtitle boundary accuracy was **not measured** in this pass. Likewise, `SenseVoiceSmall` classified almost all FLEURS clips as neutral, so emotion-tag utility must be tested on real dramatic dialogue before feeding TTS acting prompts.

## Provisional Kator ZH / KO / EN ASR profile direction

| Profile *(Provisional)* | Candidate | Status | Open Prerequisites |
| --- | --- | --- | --- |
| **Performance** | **`SenseVoiceSmall` INT8 (`sherpa-onnx` CPU, `228.15 MiB`)** | Primary CPU candidate | Target low-profile hardware (`i5-8250U` / `8 GB`) qualification is **pending** (results above are from the development laptop); validate VAD segmentation, dramatic emotion tags, and FunASR v1.1 attribution |
| **Balanced** | **`whisper.cpp` `large-v3-turbo` `Q5_0`/`Q8_0` (`547.45–833.69 MiB`, MIT)** | Pending GPU benchmark | Run matched 25-clip CUDA/Vulkan benchmarks and measure subtitle timestamp accuracy |
| **Best Accuracy** | **`Qwen/Qwen3-ASR-0.6B` (`1.75 GiB`, Apache-2.0)** | Research candidate | Evaluate native non-Python inference and external forced-alignment timestamps |

## Secondary note on Khmer ASR audit

An initial Khmer ASR audit was recorded prior to prioritizing ZH/KO/EN source transcription (findings reflect repository metadata observed during research, not independent legal determinations):

- `muyleanging/Sota-ASR-Khmer-26M-ONNX` (`02e1a5cf7026`, `290 MB`): auto-gated (`403`), `sota-preview` license restricting commercial use/redistribution without written permission — seek written clarification rather than bypassing.
- `seanghay/Qwen3-ASR-0.6B-Khmer-v4` (`595b075fba55`, `1.51 GB`, `apache-2.0`): manual-gated (`403`) — request legitimate access.
- `nphearum/PsarAI-Whisper-Turbo-Asia` (`dabceb7f2f04`): `cc-by-nc-4.0` (NonCommercial) — exclude from commercial distribution.
- `Vira21/Whisper-large-v3-turbo-khmer-V3` (`2401a7858908`): no declared license — hold.
- `metythorn/whisper-large-v3-turbo-mixed-20eps-clean-text-197k` (`bd43b9837a34`, `MIT`): `0.215×` RTF but `32.85%` CER on `FLEURS km_kh` (vs. `23.07%` for retained evaluator `seanghay/Qwen3-ASR-0.6B-Khmer` v1) — low priority.

## Offline reconciliation

Run `python tools/benchmarks/asr/verify_multilingual.py` (and `python -m unittest discover -s tools/benchmarks/asr`) from the repository root with Python 3.11+ (standard library only, no network).

- **What it verifies:** JSON schema, required run and language coverage (`zh`, `ko`, `en`), `subset_matched` consistency against the 25-clip dataset counts, row-level recomputation of every stored `rtf` and `cer_pct`/`wer_pct` from raw timings/edits/denominators, 64-character lowercase hex SHA-256 format and presence of pinned artifact hashes and key summary metrics in this README, and basic path/token pattern checks.
- **What it does not verify:** Physical model archive contents on disk, raw ASR transcription quality, unmeasured quantities (such as timestamp error or approximate Whisper CPU Mandarin RTF), or comprehensive secret scanning.
