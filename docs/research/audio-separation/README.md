# Cinematic Audio Source Separation Benchmark (Standalone Research)

Standalone evaluation of local cinematic audio source separation (`Dialogue / Music / SFX` and `Dialogue / M+E`) for Kator's dubbing workflow. All measurements were collected outside the Kator workspace (`apps/*`, `packages/*`) with zero production dependencies added and zero launch gates modified.

## Scope and Fixtures

- **Hardware:** Windows 11, NVIDIA GeForce RTX 3080 Laptop GPU (16 GB VRAM), 8 CPU threads.
- **Controlled 3-stem stereo multitrack corpus (7 fixtures, 44.1 kHz stereo, 2.0 s dialogue-free intro & outro):**
  - `drama_zh_stereo` (`19.16 s`), `drama_ko_stereo` (`18.16 s`), `drama_en_stereo` (`16.64 s`): authorized speech from FLEURS (`cc-by-4.0`) mixed with deterministic stereo cinematic music pads/chords and broadband SFX (ambient bed + panned footsteps/knocks).
  - `drama_km_angry` (`8.00 s`), `drama_km_sad` (`8.80 s`), `drama_km_whisper` (`7.04 s`), `drama_km_happy` (`8.80 s`): controlled synthetic emotional Khmer speech clips mixed with the same stereo music + SFX generator to probe shouting vs. whispering leakage.
- **ASR evaluator:** `whisper.cpp` `large-v3-turbo` `Q5_0` CUDA (`sm_86`) run before vs. after dialogue separation on `ZH` (CER), `KO` (CER), and `EN` (WER).
- **Evidence boundary:** These are controlled synthetic 3-stem mixtures, not broadcast drama soundtracks. Real-drama listening validation (reverb, overlapping speakers, crowd/action SFX) remains a required next step before production integration.

## Summary Comparison (CUDA, 7 Controlled Fixtures)

| Model Key | Footprint (MB) | Stems | Mean ZH/KO/EN Dial SI-SDR (dB) | Mean KM Emo Dial SI-SDR (dB) | Mean M+E SI-SDR (dB) | Mean Dial Leak in M+E (dB) | Mean Stereo L/R Corr | Mean CUDA Stereo RTF | Peak VRAM (GB) |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `dbs-tiger-dnr` | 3.92 | 3 (D/M/E) | 19.39 | 18.47 | 12.03 | -31.22 | 0.9685 | 0.6082 | 1.154 |
| `tiger-dnr-pt` | 16.34 | 3 (D/M/E) | 18.36 | 16.93 | 10.71 | -31.50 | 0.9631 | 2.7796 | 1.032 |
| `tiger-dnr-onnx` | 6.98 | 3 (D/M/E) | 18.35 | 16.91 | 10.70 | -32.56 | 0.9628 | 4.8161 | unavailable |
| `hdemucs` | 319.06 | 4 (V/D/B/O) | 16.66 | 15.42 | 8.46 | -33.64 | 0.9905 | 0.0298 | 0.822 |

> Note: `tiger-dnr-onnx` ran under `onnxruntime-gpu 1.32.0` (`CUDAExecutionProvider`); ORT does not expose a PyTorch-equivalent `max_memory_allocated()` counter, so peak VRAM is recorded as `unavailable` rather than `0`. Peak Host WS was `1.955 GB` (`dbs-tiger-dnr`: `1.481 GB`, `tiger-dnr-pt`: `1.329 GB`, `hdemucs`: `1.854 GB`).

## Per-Fixture Breakdown

### ZH / KO / EN Speech + Whisper `Q5_0` Before vs. After Separation

| Model Key | Fixture | Dial SI-SDR (dB) | M+E SI-SDR (dB) | Dial Leak in M+E (dB) | Stereo Corr | CUDA Stereo RTF | ASR Before (%) | ASR After (%) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `dbs-tiger-dnr` | `drama_zh_stereo` | 22.25 | 13.57 | -40.04 | 0.9675 | 0.6812 | 0.00 | 0.00 |
| `dbs-tiger-dnr` | `drama_ko_stereo` | 23.61 | 15.02 | -39.22 | 0.9752 | 0.7206 | 0.00 | 0.00 |
| `dbs-tiger-dnr` | `drama_en_stereo` | 12.31 | 3.95 | -23.65 | 0.9784 | 0.6600 | 23.53 | 17.65 |
| `tiger-dnr-pt` | `drama_zh_stereo` | 20.70 | 11.95 | -38.30 | 0.9558 | 1.9742 | 0.00 | 0.00 |
| `tiger-dnr-pt` | `drama_ko_stereo` | 22.25 | 13.63 | -38.52 | 0.9674 | 2.1337 | 0.00 | 0.00 |
| `tiger-dnr-pt` | `drama_en_stereo` | 12.12 | 3.60 | -23.76 | 0.9731 | 2.3419 | 23.53 | 23.53 |
| `tiger-dnr-onnx` | `drama_zh_stereo` | 20.68 | 11.94 | -40.05 | 0.9555 | 3.5770 | 0.00 | 0.00 |
| `tiger-dnr-onnx` | `drama_ko_stereo` | 22.25 | 13.63 | -39.45 | 0.9674 | 3.8570 | 0.00 | 0.00 |
| `tiger-dnr-onnx` | `drama_en_stereo` | 12.12 | 3.61 | -24.18 | 0.9727 | 4.2016 | 23.53 | 23.53 |
| `hdemucs` | `drama_zh_stereo` | 18.85 | 9.56 | -39.94 | 0.9923 | 0.0352 | 0.00 | 0.00 |
| `hdemucs` | `drama_ko_stereo` | 19.26 | 9.77 | -36.88 | 0.9986 | 0.0349 | 0.00 | 0.00 |
| `hdemucs` | `drama_en_stereo` | 11.87 | 2.94 | -23.42 | 0.9828 | 0.0323 | 23.53 | 23.53 |

### Emotional Khmer Drama Leakage (`angry`, `sad`, `whisper`, `happy`)

- **Whisper leakage is the hardest edge case across every model:** on `drama_km_whisper` (low-energy breathy speech), dialogue leakage into the M+E bed rose to `-17.56 dB` (`dbs-tiger-dnr`), `-20.88 dB` (`tiger-dnr-pt`), `-21.09 dB` (`tiger-dnr-onnx`), and `-19.44 dB` (`hdemucs`), compared to `-33.04 dB` to `-43.04 dB` on `drama_km_angry`.
- **`dbs-tiger-dnr` still led all 4 emotional fixtures in dialogue SI-SDR:** `19.68 dB` (angry), `20.50 dB` (sad), `14.05 dB` (whisper, `+15.39 dB` SI-SDRi), and `19.65 dB` (happy).
- **Direct auditory check (`dbs-tiger-dnr`, `drama_zh_stereo`):** isolated Mandarin dialogue had zero audible music bleed, silent 2.0 s intro/outro, and no chunk-boundary clicks; M+E bed preserved stereo chords and panned knocks with dialogue suppressed to a faint `-40 dB` breath floor.

## CPU Spot-Checks (`drama_zh_stereo`, 19.16 s, 8 Threads)

- **`hdemucs` CPU:** `9.410 s` -> **`0.4911x` stereo RTF** (`29.5 s/min` stereo) — the **only** tested model faster than real time on CPU.
- **`tiger-dnr-onnx` CPU:** `11.545 s` load, `62.857 s` for a single 12.0 s mono chunk (`2.539 GB` WS; `~31.43x` stereo RTF with 3x overlap) — impractical on CPU.
- **`dbs-tiger-dnr` CPU:** terminated after `>180 s` (`>9.5x` stereo RTF) on 8-thread CPU due to dual-path frequency/time recurrent memory bandwidth.

## Native ONNX Parity and Compatibility Findings

1. **`audiojs/tiger-dnr` (`tiger.int8.onnx`) vs. `JusperLee/TIGER-DnR` (FP32 PyTorch):** Near-exact numerical parity across all 7 fixtures — max absolute difference is **`0.05 dB`** dialogue SI-SDR and **`0.04 dB`** M+E bed SI-SDR. However, because `TIGER-DnR` runs 3 separate TIGER submodels with 3x overlap and dynamic INT8 QDQ nodes incur overhead in ORT CUDA, `tiger.int8.onnx` (`4.82x` mean CUDA stereo RTF) is both slower and lower-quality than `DBS-TIGER-DnR`.
2. **`JusperLee/DBS-TIGER-DnR` ONNX export status:** Naive `torch.onnx.export(..., dynamo=False)` fails at `dbs/models/tiger.py:154` (`F.adaptive_avg_pool1d` with traced zero output size + data-dependent Top-K boundary slicing). Deploying `DBS-TIGER-DnR` in Kator's zero-Python Rust/ONNX runtime requires a dedicated ONNX export spike (replacing traced `adaptive_avg_pool1d` and dynamic Top-K slice with fixed-shape ops).
3. **Upstream candidates audited but not benchmarked:**
   - `kwatcharasupat/bandit-v2` (`d5563d9031e9`, Apache-2.0): PyTorch Lightning DnR v3 research repo with no official ONNX export and larger footprint than `DBS-TIGER-DnR`.
   - `merlresearch/cocktail-fork-separation` (`19b3de827ebc`, MIT): legacy DnR v2 PyTorch baseline with no official ONNX export.
   - `facebookresearch/demucs` (`e976d93ecc38`, MIT): **archived** upstream; `torchaudio`'s `HDEMUCS_HIGH_MUSDB_PLUS` weights (`319 MB`) remain usable as a 4-stem music baseline (`vocals` vs. `drums+bass+other`) but cannot split Music from SFX independently.

## Provisional Deployment Recommendation (Smallest Justified Stack)

Keep separation candidates provisional until real-drama listening validation and ONNX export verification complete:

1. **Primary GPU / 3-Stem (`Dialogue / Music / SFX`) candidate:** **`JusperLee/DBS-TIGER-DnR`** (`3.92 MB`, 1.0M params, Apache-2.0). Highest separation quality on every fixture (`19.39 dB` mean ZH/KO/EN dialogue SI-SDR, `12.03 dB` mean M+E SI-SDR), the only model to improve Whisper `Q5_0` EN WER (`23.53% -> 17.65%`), true 3-stem DnR separation, and `0.50–0.72x` CUDA stereo RTF (`1.154 GB` VRAM). Next gate: custom ONNX export + real-drama listening panel.
2. **CPU / Fast 2-Stem (`Dialogue + M+E`) fallback candidate:** **`HTDemucs`** (`HDEMUCS_HIGH_MUSDB_PLUS`, MIT, `319 MB`, or quantized ONNX export). Only candidate faster than real time on CPU (`0.491x` stereo RTF) and `20x` faster on GPU (`0.030x` stereo RTF, `0.822 GB` VRAM) with native stereo imaging (`0.9905` mean L/R correlation), suitable when independent Music vs. SFX separation is not required.

## Verification

Run the offline verifier and its unit/negative tests:

```bash
python tools/benchmarks/separation/verify_separation.py
python -m unittest discover -s tools/benchmarks/separation -v
```
