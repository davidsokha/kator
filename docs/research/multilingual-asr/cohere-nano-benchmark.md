# Cohere Transcribe 2 Nano benchmark (matched 25×3 FLEURS comparison)

Measured 2026-12-27 in an isolated standalone harness on Windows 11 (same development laptop as [followup-benchmark.md](followup-benchmark.md): AMD Ryzen 9 5900HS, 8 CPU threads; NVIDIA GeForce RTX 3080 Laptop GPU, 8192 MiB VRAM). Preserves [README.md](README.md) and [followup-benchmark.md](followup-benchmark.md) unchanged.

No models, binaries, audio samples, transcripts, credentials, or local machine paths are committed here.

## Pinned revisions, licenses, and artifact hashes

| Candidate | Pinned Revision & Runtime | License | Artifact(s) | SHA-256 |
| --- | --- | --- | --- | --- |
| **`Cohere Transcribe 2 Nano Q8_0`** *(CrispASR)* | [`cstr/cohere-transcribe-2.0-nano-GGUF`](https://huggingface.co/cstr/cohere-transcribe-2.0-nano-GGUF) @ `e6ea048e799a67d0d41085ccb48d72f34a6aaecb` (upstream [`CohereLabs/cohere-transcribe-2.0-nano`](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano)); `CrispASR v0.8.61` (`git 1c8cfaab`, MIT) CPU & Vulkan | **Apache-2.0** / **MIT** | `cohere-transcribe-2-nano-q8_0.gguf` (`504,498,240` B / `481.13 MiB`) | `190d17c4cc5eb57cea55d4b8dae41ec1c033c6f7e8a7bd1efcd526d0cc4e9037` |
| **`Cohere Transcribe 2 Nano INT8`** *(sherpa-onnx)* | `k2-fsa/sherpa-onnx` `asr-models` `sherpa-onnx-cohere-transcribe-2.0-nano-int8.tar.bz2`; `sherpa-onnx` nightly (`a6201488`, `onnxruntime 1.32.0`) CPU | **Apache-2.0** / **Apache-2.0** | `cohere-encoder.int8.onnx` (`754,558,826` B), `cohere-decoder.int8.onnx` (`199,935,724` B), `tokens.txt` (`207,432` B) = `910.47 MiB` | `7625f9d004119645e2060e4838ac89eeece62b7908d69b210a4d33af56723104` (`enc`), `2cf352c3c11f894d5bee528a5adbaa66751dd541655996085e3fb0d7a52ed706` (`dec`), `21ab6cd6f8e45f78021764f2e904e66434ff3a82508463a7f0a218eada320899` (`tokens`) |

## Matched 25×3 benchmark results (`google/fleurs` @ `70bb2e84b976`, `cc-by-4.0`, 16 kHz mono)

Identical 25-clip test subsets (`zh`: `298.86 s`, `1088` literal / `986` no-gloss chars; `ko`: `325.68 s`, `1194` chars; `en`: `234.90 s`, `510` words) compared against the baselines from [followup-benchmark.md](followup-benchmark.md):

| Engine | Unpacked Size | Runtime | Load | Peak Host WS | RTF (`zh` / `ko` / `en`) | `zh` CER *(lit / no-gloss)* | `ko` CER | `en` WER | Word/Char TS Returned | Disposition |
| --- | ---: | --- | ---: | ---: | --- | ---: | ---: | ---: | --- | --- |
| **`Cohere 2 Nano Q8_0`** *(CrispASR Vulkan)* | `481.13 MiB` | `CrispASR v0.8.61` Vulkan | `~1.0 s` | `0.66–0.84 GB` | **`0.0406×` / `0.0245×` / `0.0207×`** | `13.33%` / `6.19%` (`61/986`) | **`2.01%`** (`24/1194`) | **`3.73%`** (`19/510`) | **Yes (`25/25`, 10 ms)** | **Adopt (replaces `sensevoice-small` as Fast profile)** |
| **`Cohere 2 Nano Q8_0`** *(CrispASR CPU 8t)* | `481.13 MiB` | `CrispASR v0.8.61` CPU | **`~0.75 s`** | `0.974 GB` | `0.0573×` / `0.0532×` / `0.0526×` | *(same Q8_0 weights)* | *(same)* | *(same)* | **Yes (`25/25`, 10 ms)** | **Adopt (CPU fallback)** |
| **`Whisper Turbo Q5_0`** *(baseline)* | `547.45 MiB` | `whisper.cpp` CUDA `sm_86` | — | `0.534 GB` | `0.0429×` / `0.0360×` / `0.0402×` | `11.95%` / **`4.67%`** (`46/986`) | `3.43%` (`41/1194`) | `5.69%` (`29/510`) | Segment/token (`25/25`) | Retain (Accurate profile) |
| **`SenseVoiceSmall INT8`** *(baseline)* | `228.45 MiB` | `sherpa-onnx 2.0.4` CPU | `1.83 s` | `0.453 GB` | `0.0311×` / `0.0312×` / `0.0312×` | `12.68%` / `5.88%` (`58/986`) | `6.70%` (`80/1194`) | `8.43%` (`43/510`) | Token (`25/25`) | Retire from Fast profile *(FunASR v1.1 review blocker)* |
| **`Cohere 2 Nano INT8`** *(sherpa-onnx CPU)* | `910.47 MiB` | `sherpa-onnx` nightly CPU | `2.90–3.12 s` | `1.32–1.38 GB` | `0.1426×` / `0.1002×` / `0.1024×` | `86.76%` / `86.82%` *(loops)* | `2.85%` (`34/1194`) | `3.53%` (`18/510`) | **No (`0/25`)** | Reject tested ONNX/runtime config |

## Key technical notes

- **Why `sherpa-onnx` INT8 was rejected:** `k2-fsa/sherpa-onnx`'s `scripts/cohere_transcribe/v2/export_onnx.py` discards `alignment_head` (layer-8 CTC + layer-18 dilated-conv word-boundary heads), so `timestamps` are always empty (`0/25`). In addition, 5 of 25 Mandarin clips collapsed into repetition loops (`technicaltechnical...`, `至至至...`, `textex...`, `xxxx...`) under INT8 quantization.
- **Why `CrispASR` Q8_0 was adopted:** `CrispASR` (`cohere_v2` backend, MIT) preserves the native 10 ms dual timing heads (`969` Chinese characters, `381` Korean words, `503` English words timed across `25/25` clips per split), resolves the Mandarin collapse (`6.19%` no-gloss CER, `0` loops), improves Korean (`2.01%`) and English (`3.73%`) accuracy over all prior baselines, and clears the `FunASR Model License v1.1` redistribution blocker (`Apache-2.0` + `MIT`).
- **Open qualifications:** Subtitle boundary accuracy (`<= 300 ms` p95) on multi-minute dramatic dialogue with background music/SFX, `-l auto` language-ID accuracy across long videos, and physical low-profile (`i5-8250U` / `8 GB`) CPU qualification remain unmeasured.
