# Multilingual ASR follow-up benchmark (matched 25×3 comparison & candidate selection)

Measured 2026-12-14 in an isolated standalone harness on Windows 11 (development laptop: Ryzen 9 5900HS, 8 CPU threads; NVIDIA GeForce RTX 3080 Laptop GPU, 8192 MiB VRAM). Preserves the initial [PR #83 benchmark](README.md) and [metrics.json](metrics.json) unchanged.

**Decision:** Close broad multilingual ASR model discovery and retain **two provisional native profiles** (zero production Python dependency):
1. **Performance / CPU:** `SenseVoiceSmall` INT8 (`sherpa-onnx` CPU, `228.15 MiB`)
2. **Quality / GPU:** `whisper.cpp` `large-v3-turbo` `Q5_0` (`whisper.cpp` CUDA, `547.45 MiB`, MIT)

No models, binaries, audio samples, transcripts, credentials, or local machine paths are committed here. All candidates remain research-only pending real-drama validation, measured subtitle timestamp accuracy, SenseVoice commercial-attribution review, and low-profile (`i5-8250U` / `8 GB`) hardware qualification.

## Pinned revisions, licenses, and artifact hashes

| Candidate | Pinned Revision & Runtime | License | Artifact(s) | SHA-256 |
| --- | --- | --- | --- | --- |
| **`whisper.cpp` `turbo-q5_0`** | [`ggerganov/whisper.cpp`](https://huggingface.co/ggerganov/whisper.cpp) @ `5359861c739e`; `whisper.cpp 1.9.6-dev` CUDA `sm_86` | **MIT** | `ggml-large-v3-turbo-q5_0.bin` (`547.45 MiB`) | `394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2` |
| **`whisper.cpp` `turbo-q8_0`** | [`ggerganov/whisper.cpp`](https://huggingface.co/ggerganov/whisper.cpp) @ `5359861c739e`; `whisper.cpp 1.9.6-dev` CUDA `sm_86` | **MIT** | `ggml-large-v3-turbo-q8_0.bin` (`833.69 MiB`) | `317eb69c11673c9de1e1f0d459b253999804ec71ac4c23c17ecf5fbe24e259a1` |
| **`SenseVoiceSmall` INT8** | [`csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17`](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17) @ `2365baeacb50` (upstream `FunAudioLLM/SenseVoiceSmall` @ `3847d57b6bdf`); `sherpa-onnx 2.0.4` CPU | FunASR v1.1 *(commercial use permitted w/ attribution)* | `model.int8.onnx` (`228.15 MiB`) | `c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51` |
| **`Qwen/Qwen3-ASR-0.6B`** | [`Qwen/Qwen3-ASR-0.6B`](https://huggingface.co/Qwen/Qwen3-ASR-0.6B) @ `5eb144179a02`; PyTorch `2.8.0+cu128` BF16 CUDA | **Apache-2.0** | `model.safetensors` (`1.75 GiB` / `1789.18 MiB`) | `79d6cbd4c98c7bbffe9db2edac07f56cd6637d0d5944b27f6c2b8353840323ea` |
| **`FireRedASR2-AED` INT8** | [`csukuangfj2/sherpa-onnx-fire-red-asr2-zh_en-int8-2026-02-26`](https://huggingface.co/csukuangfj2/sherpa-onnx-fire-red-asr2-zh_en-int8-2026-02-26) @ `374cff185e95` (upstream `FireRedTeam/FireRedASR2-AED` @ `2304afed56ea`); `sherpa-onnx 2.0.4` CPU | Apache-2.0 upstream *(export repo undeclared)* | `encoder.int8.onnx` (`779.43 MiB`), `decoder.int8.onnx` (`397.96 MiB`) | `54048d66b6e8f3c80ea7ce95efe794587b0fd81d7271651d0decd3803852ae82`, `b840ce7196ae4a14d05ae84bbf56082b6b61ccec5610fda907dddbcea37354ff` |
| **`FireRedASR2-CTC` INT8** | [`csukuangfj2/sherpa-onnx-fire-red-asr2-ctc-zh_en-int8-2026-02-25`](https://huggingface.co/csukuangfj2/sherpa-onnx-fire-red-asr2-ctc-zh_en-int8-2026-02-25) @ `423be1acfdc5`; `sherpa-onnx 2.0.4` CPU | Apache-2.0 upstream *(export repo undeclared)* | `model.int8.onnx` (`739.92 MiB`) | `ca3dbabd82170110cc0b343c2890866d449984bc9cd92b9a18371ff80a81bb99` |
| **`Rumble-2-Flash` INT8** | [`csukuangfj/sherpa-onnx-rumble-2-flash-int8-2026-12-04`](https://huggingface.co/csukuangfj/sherpa-onnx-rumble-2-flash-int8-2026-12-04) @ `aab9cec2de7f` (upstream `Reson8/Rumble-2-Flash` @ `95bd5f9133a2`); `sherpa-onnx 2.0.4` CPU | **Apache-2.0** | `conv_frontend.onnx` (`42.10 MiB`), `encoder.int8.onnx` (`168.97 MiB`), `decoder.int8.onnx` (`406.65 MiB`) | `4d705c520fc7cd77faed8443ca62adb342378b64582d342a89d60a8b9567b0cd`, `929b6873de1261ef9fa50a8c875fd0af44bb095d042ecb67c7d1db93c3254cae`, `cce835bdd140e68fb1e7fdae13b54f39137c835545176418e9798cc60d7d1caa` |

## Matched 25×3 benchmark results (`google/fleurs`, `cc-by-4.0`, 16 kHz mono)

Identical 25-clip test subsets (`google/fleurs` @ `70bb2e84b976`): `zh` (`cmn_hans_cn`, `298.86 s`, `1088` literal chars / `986` parenthetical-gloss-stripped chars), `ko` (`ko_kr`, `325.68 s`, `1194` chars), and `en` (`en_us`, `234.90 s`, `510` words). Consistent parenthetical-gloss normalization was applied identically to all seven runs on `zh`.

| Engine | Size | Runtime | Peak WS | Peak VRAM | RTF (`zh` / `ko` / `en`) | `zh` CER *(literal / no-gloss)* | `ko` CER | `en` WER | Native TS Returned | Disposition |
| --- | ---: | --- | ---: | ---: | --- | ---: | ---: | ---: | --- | --- |
| **`whisper.cpp` `turbo-q5_0`** | `547.45 MiB` | CUDA `sm_86` | `0.534 GB` | **`1.03 GB`** (`1031 MB`) | **`0.0429×` / `0.0360×` / `0.0402×`** | `11.95%` (`130/1088`) / **`4.67%`** (`46/986`) | **`3.43%`** (`41/1194`) | `5.69%` (`29/510`) | **Yes (`25/25`)** | **Retain (Quality / GPU)** |
| **`whisper.cpp` `turbo-q8_0`** | `833.69 MiB` | CUDA `sm_86` | `0.542 GB` | `1.32 GB` (`1317 MB`) | `0.0462×` / `0.0361×` / `0.0387×` | `11.86%` (`129/1088`) / **`4.56%`** (`45/986`) | **`3.43%`** (`41/1194`) | `5.69%` (`29/510`) | **Yes (`25/25`)** | Archive *(0.11 pp zh gain)* |
| **`SenseVoiceSmall` INT8** | **`228.15 MiB`** | `sherpa-onnx` CPU | **`0.453 GB`** | **0 MB** | **`0.0311×` / `0.0312×` / `0.0312×`** *(isolated)* | `12.68%` (`138/1088`) / `5.88%` (`58/986`) | `6.70%` (`80/1194`) | `8.43%` (`43/510`) | **Yes (`25/25` token TS)** | **Retain (Performance / CPU)** |
| **`Qwen/Qwen3-ASR-0.6B`** | `1789.18 MiB` | PyTorch CUDA (b=4) | `2.873 GB` | `2.87 GB` (`2873 MB`) | `0.1065×` / `0.1100×` / `0.1064×` | `11.31%` (`123/1088`) / **`4.56%`** (`45/986`) | `3.94%` (`47/1194`) | **`5.10%`** (`26/510`) | **No (`0/25`)** | Archive *(Python + no TS)* |
| **`FireRedASR2-AED` INT8** | `1177.39 MiB` | `sherpa-onnx` CPU | `1.842 GB` | 0 MB | `0.5907×` / — / `0.7183×` | `15.35%` (`167/1088`) / `9.03%` (`89/986`) | Unsupported | `9.22%` (`47/510`) | **No (`0/25`)** | Defer |
| **`FireRedASR2-CTC` INT8** | `739.92 MiB` | `sherpa-onnx` CPU | `1.052 GB` | 0 MB | `0.3301×` / — / `0.3159×` | `17.19%` (`187/1088`) / `10.55%` (`104/986`) | Unsupported | `27.25%` (`139/510`) | Yes (`25/25`) | Defer |
| **`Rumble-2-Flash` INT8** | `617.72 MiB` | `sherpa-onnx` CPU | `1.816 GB` | 0 MB | `0.2826×` / `0.3231×` / `0.1895×` | `108.27%` (`1178/1088`) / `109.84%` (`1083/986`) | `142.96%` (`1707/1194`) | `134.90%` (`688/510`) | **No (`0/25`)** | Reject tested config |

### Failure & qualification notes

- **Rumble-2-Flash failure scope:** Under `sherpa-onnx 2.0.4` (`from_qwen3_asr`), `csukuangfj/sherpa-onnx-rumble-2-flash-int8-2026-12-04` collapsed into repetition loops and cross-language hallucinations on nearly every clip. This rejects the tested ONNX/runtime configuration; **it does not establish that the upstream `Reson8/Rumble-2-Flash` model itself is defective.**
- **SenseVoiceSmall timing note:** During the v2 re-score pass (`0.0427×` / `0.0496×` / `0.0361×`), `whisper.cpp` CUDA was compiling in parallel on 4 threads; isolated RTF from PR #83 (`0.0311×` / `0.0312×` / `0.0312×`) is preserved alongside it in [followup-metrics.json](followup-metrics.json).
- **Remaining qualifications before integration:**
  1. Real Chinese/Korean short-drama scenes with background music, SFX, fast dialogue, and overlapping speakers.
  2. Measured subtitle start/end timestamp accuracy (native timestamps were confirmed *returned* on `25/25` clips for Whisper and SenseVoice, not yet accuracy-scored against ground-truth subtitle boundaries).
  3. Target low-profile hardware (`i5-8250U` / `8 GB` RAM) validation for `SenseVoiceSmall` CPU.
  4. Legal/attribution verification of FunASR v1.1 for `SenseVoiceSmall` redistribution.

## Offline reconciliation

Run `python tools/benchmarks/asr/verify_followup.py` and `python -m unittest discover -s tools/benchmarks/asr` from the repository root (Python 3.11+ standard library only, no network).

- **What it verifies:** Schema, all 7 runs, exact matched 25-clip denominators (`1088` literal / `986` no-gloss `zh`, `1194` `ko`, `510` `en`), row-level recomputation of every stored `rtf`, `cer_pct`/`wer_pct`, and `no_gloss_cer_pct`, 64-hex SHA-256 format and presence of all 10 pinned artifact digests and summary numbers in this document, and basic path/token sanitization.
- **What it does not verify:** Physical model files on disk, raw transcription quality, unmeasured timestamp boundary error, or comprehensive secret scanning.
