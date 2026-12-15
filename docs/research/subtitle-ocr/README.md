# Chinese subtitle video OCR research benchmark

Measured 2026-12-14 in an isolated standalone harness on Windows 11 (development laptop: Ryzen 9 5900HS, 8 CPU threads, **0 MB GPU VRAM**; ONNX Runtime `1.32.0` via `rapidocr-onnxruntime 1.4.4`). This track evaluates local Chinese burned-in subtitle extraction for Kator's [Short-Drama → Khmer Reel workflow](../../flagship-workflows.md).

**Provisional primary candidate (single OCR profile):** **`PP-OCRv6 Small`** (`29.60 MiB`, Apache-2.0) paired with FFmpeg subtitle-band cropping and 10 FPS edge/luminance change detection (`threshold = 2.0`), targeting native Rust ONNX integration via [`GreatV/oar-ocr`](https://github.com/GreatV/oar-ocr) (Apache-2.0).

> **Scope boundary:** The `0.00%` CER (`0/222`) and `6.2 ms` mean start/end timestamp error below apply **only to the controlled 44-second synthetic corpus** (`16` cues). Real short-drama validation (camera cuts, stylized/fading captions, BGM/SFX alongside Whisper `Q5_0`), target `i5-8250U / 8 GB` CPU contention, and native Rust `oar-ocr` output parity remain open before any production integration.

No models, binaries, videos, private footage, credentials, or local machine paths are committed here. Kator's workspace packages and [launch gate decisions](../../launch-checklist.md) remain unchanged.

## Pinned models, licenses, and artifact hashes

All eight official PaddlePaddle ONNX artifacts are public and licensed under **Apache-2.0**:

| Model Pair | Component | Upstream Repo & Revision | Bytes | SHA-256 |
| --- | --- | --- | ---: | --- |
| **`PP-OCRv6 Tiny`** (`5.95 MiB`) | Det | [`PaddlePaddle/PP-OCRv6_tiny_det_onnx`](https://huggingface.co/PaddlePaddle/PP-OCRv6_tiny_det_onnx) @ `2ba1506c0380` | `1,780,590` | `193bab7a04fca699a6c82e6abb5b81bdb28177f0abd4062552b04908dafb19f8` |
| **`PP-OCRv6 Tiny`** | Rec | [`PaddlePaddle/PP-OCRv6_tiny_rec_onnx`](https://huggingface.co/PaddlePaddle/PP-OCRv6_tiny_rec_onnx) @ `2612ab37152a` | `4,462,639` | `9ef676d6ed3c88256a2d92c640c44f25b0c40947e111b14b8be8f594091563e6` |
| **`PP-OCRv6 Small`** (`29.60 MiB`) | Det | [`PaddlePaddle/PP-OCRv6_small_det_onnx`](https://huggingface.co/PaddlePaddle/PP-OCRv6_small_det_onnx) @ `28fe5895c24f` | `9,880,512` | `d73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e` |
| **`PP-OCRv6 Small`** | Rec | [`PaddlePaddle/PP-OCRv6_small_rec_onnx`](https://huggingface.co/PaddlePaddle/PP-OCRv6_small_rec_onnx) @ `b8f84f0b80c5` | `21,159,378` | `5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634` |
| **`PP-OCRv6 Medium`** (`132.17 MiB`) | Det | [`PaddlePaddle/PP-OCRv6_medium_det_onnx`](https://huggingface.co/PaddlePaddle/PP-OCRv6_medium_det_onnx) @ `61323801669c` | `62,032,837` | `eb13b44b25bb36f89528b68720af8a61d9cf381176107f465db1757b65d086e1` |
| **`PP-OCRv6 Medium`** | Rec | [`PaddlePaddle/PP-OCRv6_medium_rec_onnx`](https://huggingface.co/PaddlePaddle/PP-OCRv6_medium_rec_onnx) @ `50c7eacafc52` | `76,554,979` | `9c09abf0957f7968c7586464b7397b84ad2387a0497a351af40e9acc71b673ba` |
| **`PP-OCRv5 Mobile`** (`20.37 MiB`) | Det | [`PaddlePaddle/PP-OCRv5_mobile_det_onnx`](https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_det_onnx) @ `e6f4fa85f00e` | `4,826,518` | `a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d` |
| **`PP-OCRv5 Mobile`** | Rec | [`PaddlePaddle/PP-OCRv5_mobile_rec_onnx`](https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_rec_onnx) @ `ed152b8b495f` | `16,534,782` | `da72dc72ca4dc220df0dfde68c1dedc31c58d3e76a25871122e5056227d50092` |

Native & reference toolkits audited: [`GreatV/oar-ocr`](https://github.com/GreatV/oar-ocr) (Rust ONNX runtime, Apache-2.0; supports PP-OCRv5/v6 — output parity against this benchmark pending) and [`SWHL/RapidVideOCR`](https://github.com/SWHL/RapidVideOCR) (Apache-2.0 video subtitle extraction reference).

## Controlled corpus and extraction pipeline

Generated reproducibly via [`tools/benchmarks/ocr/generate_corpus.py`](../../../tools/benchmarks/ocr/generate_corpus.py): 3 H.264 MP4 videos (`44.0 s` total, 25 FPS, `16` ground-truth cues, `222` normalized characters) spanning Simplified and Traditional Chinese, portrait (`720×1280`, `540×960`) and landscape (`1280×720`), outlined+shadowed white and yellow text, moving gradient backgrounds, static top-right watermarks, no-subtitle gaps, numbers/currencies (`35,000元`, `10%`), English code-mix (`Telegram`), `0.64 s` zero-gap dialogue transitions, and heavy CRF 34 compression.

- **Preprocessing & crop selection:** FFmpeg decodes and crops a fixed bottom vertical subtitle band (`y = 0.72..0.96` of frame height; **not** derived from ground-truth boxes) directly to raw `bgr24` frames.
- **Change-detection algorithm:** At 10 FPS (`100 ms` intervals), each cropped frame is converted to a `160×32` binary stroke signature (`grayscale > 195` AND `3×3`-dilated `Canny(100, 220)`). Frames with `< 18` active pixels are treated as subtitle-free; otherwise OCR is invoked only when the mean absolute difference from the last recognized signature exceeds the threshold (`6.5` in the initial pass, tightened to `2.0` to catch zero-gap dialogue transitions — frozen at `2.0` for upcoming unseen real-drama tests).
- **Timestamp extraction & error note:** No sub-frame timestamp refinement is performed; start/end timestamps are quantized to the `100 ms` (10 FPS) or `200 ms` (5 FPS) sampling grid, with consecutive frames merged at `>= 0.78` Levenshtein similarity and `< 200 ms` single-frame glitches dropped. The low measured `6.2 ms` mean (`40.0 ms` p95) timestamp error reflects the controlled 25-FPS cue boundaries aligned near `100 ms` multiples and should not be extrapolated to arbitrary real-video fades without real-footage validation.

## Measured results (pure CPU, 8 threads, 0 MB VRAM)

### Fixed 5 FPS baseline vs. tuned 10 FPS change detection (`t = 2.0`)

| Model | Strategy | OCR Calls / Frames | Speed (s/min) | Peak WS | CER | Exact Lines | P / R | Missed / Dup | Mean Start / End TS Err (p95) | Disposition |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| **`PP-OCRv6 Tiny`** (`5.95 MiB`) | `fixed_5fps` | `220 / 220` | `174.72 s/min` | — | `4.50%` (`10/222`) | `11/16` | `100.0 / 100.0%` | `0 / 0` | `10.0 / 10.0 ms` (`58.0 ms`) | Archive *(lightweight alt)* |
| **`PP-OCRv6 Tiny`** (`5.95 MiB`) | `change_10fps_t2_0` | `16 / 440` | **`10.28 s/min`** | `0.740 GB` | `4.95%` (`11/222`) | `10/16` | `100.0 / 100.0%` | `0 / 0` | `6.2 / 6.2 ms` (`40.0 ms`) | Archive *(lightweight alt)* |
| **`PP-OCRv6 Small`** (`29.60 MiB`) | `fixed_5fps` | `220 / 220` | `251.01 s/min` | — | **`0.00%`** (`0/222`) | **`16/16`** | `100.0 / 100.0%` | `0 / 0` | `10.0 / 10.0 ms` (`58.0 ms`) | **Primary candidate** |
| **`PP-OCRv6 Small`** (`29.60 MiB`) | **`change_10fps_t2_0`** | **`16 / 440`** | **`15.12 s/min`** | **`0.985 GB`** | **`0.00%`** (`0/222`) | **`16/16`** | **`100.0 / 100.0%`** | **`0 / 0`** | **`6.2 / 6.2 ms`** (`40.0 ms`) | **Primary candidate** |
| **`PP-OCRv6 Medium`** (`132.17 MiB`) | `fixed_5fps` | `220 / 220` | `657.30 s/min` | — | `0.00%` (`0/222`) | `16/16` | `100.0 / 100.0%` | `0 / 0` | `10.0 / 10.0 ms` (`58.0 ms`) | Defer *(no quality gain)* |
| **`PP-OCRv6 Medium`** (`132.17 MiB`) | `change_10fps_t2_0` | `16 / 440` | `43.56 s/min` | `1.745 GB` | `0.00%` (`0/222`) | `16/16` | `100.0 / 100.0%` | `0 / 0` | `6.2 / 6.2 ms` (`40.0 ms`) | Defer *(no quality gain)* |
| **`PP-OCRv5 Mobile`** (`20.37 MiB`) | `fixed_5fps` | `220 / 220` | `211.77 s/min` | — | `8.56%` (`19/222`) | `12/16` | `76.2 / 100.0%` | `0 / 5` | `35.0 / 122.5 ms` (`470.0 ms`) | Historical baseline |
| **`PP-OCRv5 Mobile`** (`20.37 MiB`) | `change_10fps_t2_0` | `16 / 440` | `18.13 s/min` | `1.745 GB` | `8.11%` (`18/222`) | `11/16` | `100.0 / 100.0%` | `0 / 0` | `6.2 / 6.2 ms` (`40.0 ms`) | Historical baseline |

- **Initial threshold (`t = 6.5`) corrected with 1-to-1 matching (and historical defect preserved in [metrics.json](metrics.json)):** An initial many-to-one scorer allowed two ground-truth cues to match one merged emitted cue, producing an invalid `114.3%` precision (`16/14`) across all four `change_10fps_t6_5` runs; those original erroneous values are preserved under `historical_erroneous_many_to_one` in `metrics.json`. Re-scoring with strict one-to-one matching ([`tools/benchmarks/ocr/extract_and_score.py`](../../../tools/benchmarks/ocr/extract_and_score.py)) distinguishes OCR calls from emitted cues and yields **`14` emitted cues, `TP = 14`, `Precision = 100.0%`, `Recall = 87.5%`, `2` missed cues, `0` duplicates** across all four models (`PP-OCRv6 Small`: `13.96%` CER / `13/16` exact lines / `54.3 / 108.6 ms` TS error). Tightening the threshold to `t = 2.0` recovered all `16/16` emitted cues (`Precision = 100.0%`, `Recall = 100.0%`, `0` missed/dup) while maintaining a **16.6× speedup** (`15.12 s/min` vs `251.01 s/min`) and **92.7% fewer OCR calls** (`16` vs `220`).

## Open validation before integration (Task C)

1. Freeze `threshold = 2.0` and test on unseen authorized real Chinese short-drama footage (moving camera backgrounds, fading/animated captions, stylized fonts, and overlapping dialogue).
2. Compare OCR-only (`PP-OCRv6 Small`), ASR-only (`whisper.cpp Q5_0`), and combined ASR+OCR extraction against independently reviewed ground truth.
3. Verify exact `PP-OCRv6 Small` ONNX inference parity through native Rust (`GreatV/oar-ocr`) without Python.
4. Measure CPU contention during concurrent timeline playback/export and qualify on low-profile (`i5-8250U / 8 GB`) hardware.

## Offline reconciliation

Run `python tools/benchmarks/ocr/verify_ocr.py` and `python -m unittest discover -s tools/benchmarks/ocr -v` from the repository root (Python 3.11+ standard library only, no network).

- **What it verifies:** JSON schema, all 4 models × 3 strategies, CER recomputation from `edits / chars`, strict one-to-one detection invariants (`0 <= precision_pct <= 100`, `0 <= recall_pct <= 100`, `tp + missed_cues == gt_cues`, `tp <= emitted_cues`, exact precision/recall recomputation), per-row markdown reconciliation (`footprint_mb`, `ocr_calls/frames`, `sec_per_min_video`, `cer_pct`, `edits/chars`, `exact_lines/gt_cues`), 64-hex SHA-256 format and presence of all 8 ONNX digests in this README, and basic path/token sanitization.
- **What it does not verify:** Physical ONNX model files on disk, real-video generalization, native Rust parity, or comprehensive secret scanning.
