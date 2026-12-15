# Cinematic Audio Source Separation Benchmark (Standalone Research)

Standalone feasibility benchmark of local cinematic audio source separation (`Dialogue / Music / SFX` and `Dialogue / M+E`) for Kator's dubbing workflow. All measurements were collected outside the Kator workspace (`apps/*`, `packages/*`) with zero production dependencies added and zero launch gates modified.

> **Native deployment status (superseded by follow-up spike):** Neither selected candidate (`DBS-TIGER-DnR` nor `HTDemucs`) had demonstrated Python-free native runtime deployment in this initial benchmark. See **[native-onnx-spike.md](native-onnx-spike.md)** for the completed FP32 ONNX native deployment spike, which selected **`HTDemucs FP32 ONNX`** as Kator's single provisional separation engine (**Feasibility GO**), deferred `DBS-TIGER-DnR`, and closed broad audio separation model discovery.

## Scope and Fixtures

- **Hardware:** Windows 11, NVIDIA GeForce RTX 3080 Laptop GPU (`8192 MiB` / 8 GiB VRAM, driver `621.01`), 8 CPU threads.
- **Controlled 3-stem stereo multitrack corpus (7 fixtures, 44.1 kHz stereo, 2.0 s dialogue-free intro & outro):**
  - `drama_zh_stereo` (`19.16 s`), `drama_ko_stereo` (`18.16 s`), `drama_en_stereo` (`16.64 s`): authorized speech from FLEURS (`cc-by-4.0`) mixed with deterministic stereo cinematic music pads/chords and broadband SFX (ambient bed + panned footsteps/knocks).
  - `drama_km_angry` (`8.00 s`), `drama_km_sad` (`8.80 s`), `drama_km_whisper` (`7.04 s`), `drama_km_happy` (`8.80 s`): controlled synthetic emotional Khmer speech clips mixed with the same stereo music + SFX generator to probe shouting vs. whispering leakage.
- **ASR evaluator:** `whisper.cpp` `large-v3-turbo` `Q5_0` CUDA (`sm_86`) run before vs. after dialogue separation on `ZH` (CER), `KO` (CER), and `EN` (WER).
- **Metric definitions:**
  - **Footprint (MiB):** Exact checkpoint byte size divided by `1,048,576`.
  - **PyTorch Allocated GPU Memory (GiB):** `torch.cuda.max_memory_allocated()` — measures PyTorch tensor allocations only, **not** total device VRAM (which additionally includes CUDA context, driver, and cuDNN/cuBLAS workspaces).
  - **Stereo Side-Channel Corr (`M+E L-R` vs. Ref):** Pearson correlation between the estimated M+E side channel (`L - R`) and the reference M+E side channel (`L - R`), measuring preservation of reference stereo imaging/width rather than raw L-vs-R channel similarity.
  - **Dialogue Leak in M+E (dB):** Energy ratio of reference dialogue projected onto the estimated M+E bed during active speech (more negative = lower dialogue leakage).
- **Evidence boundary:** These are controlled synthetic 3-stem mixtures, not broadcast drama soundtracks. Real-drama listening validation (reverb, overlapping speakers, crowd/action SFX) remains pending.

## Summary Comparison (CUDA, 7 Controlled Fixtures)

| Model Key | Footprint (MiB) | Stems | Mean ZH/KO/EN Dial SI-SDR (dB) | Mean KM Emo Dial SI-SDR (dB) | Mean M+E SI-SDR (dB) | Mean Dial Leak in M+E (dB) | Mean M+E Side Corr | Mean CUDA Stereo RTF | PyTorch Alloc GPU (GiB) |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `dbs-tiger-dnr` | 3.92 | 3 (D/M/E) | 19.39 | 18.47 | 12.03 | -31.22 | 0.9685 | 0.6082 | 1.154 |
| `tiger-dnr-pt` | 16.34 | 3 (D/M/E) | 18.36 | 16.93 | 10.71 | -31.50 | 0.9631 | 2.7796 | 1.032 |
| `tiger-dnr-onnx` | 6.98 | 3 (D/M/E) | 18.35 | 16.91 | 10.70 | -32.56 | 0.9628 | 4.8161 | unavailable |
| `hdemucs` | 319.19 | 4 (V/D/B/O) | 16.66 | 15.42 | 8.46 | -33.64 | 0.9905 | 0.0298 | 0.822 |

> Notes:
> - **No single model wins every metric.** `dbs-tiger-dnr` leads in dialogue SI-SDR (`19.39 dB` ZH/KO/EN, `18.47 dB` KM emo) and M+E bed SI-SDR (`12.03 dB`) while providing true 3-stem `Dialogue / Music / SFX` separation; `hdemucs` achieves lower average dialogue leakage in the reconstructed M+E bed (`-33.64 dB` vs. `-31.22 dB`), stronger side-channel preservation against reference stereo imaging (`0.9905` vs. `0.9685`), and `~20x` faster GPU inference (`0.0298x` vs. `0.6082x` mean stereo RTF).
> - `tiger-dnr-onnx` ran under `onnxruntime-gpu 1.32.0` (`CUDAExecutionProvider`); ORT does not expose a PyTorch-equivalent tensor allocation counter, so GPU allocation is recorded as `unavailable` rather than `0`. Peak Host WS was `1.955 GiB` (`dbs-tiger-dnr`: `1.481 GiB`, `tiger-dnr-pt`: `1.329 GiB`, `hdemucs`: `1.854 GiB`).

## Per-Fixture Breakdown

### ZH / KO / EN Speech + Whisper `Q5_0` Before vs. After Separation

| Model Key | Fixture | Dial SI-SDR (dB) | M+E SI-SDR (dB) | Dial Leak in M+E (dB) | M+E Side Corr | CUDA Stereo RTF | ASR Before (%) | ASR After (%) |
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

> Note: On the single 16.64 s English synthetic fixture (`drama_en_stereo`), `dbs-tiger-dnr` reduced Whisper `Q5_0` WER from `23.53%` to `17.65%` while the other three runs stayed at `23.53%`. This single-fixture observation is **not** generalizable ASR evidence.

### Emotional Khmer Drama Leakage (`angry`, `sad`, `whisper`, `happy`)

- **Whisper leakage is the hardest edge case across every model:** on `drama_km_whisper` (low-energy breathy speech), dialogue leakage into the M+E bed rose to `-17.56 dB` (`dbs-tiger-dnr`), `-20.88 dB` (`tiger-dnr-pt`), `-21.09 dB` (`tiger-dnr-onnx`), and `-19.44 dB` (`hdemucs`), compared to `-33.04 dB` to `-43.04 dB` on `drama_km_angry`.
- **`dbs-tiger-dnr` led all 4 emotional fixtures in dialogue SI-SDR:** `19.68 dB` (angry), `20.50 dB` (sad), `14.05 dB` (whisper, `+15.39 dB` SI-SDRi), and `19.65 dB` (happy), whereas `hdemucs` achieved lower average dialogue leakage in M+E across the 4 emotional clips (`-33.81 dB` vs. `-28.91 dB` for `dbs-tiger-dnr`).
- **Direct auditory check (`dbs-tiger-dnr`, `drama_zh_stereo`):** isolated Mandarin dialogue had zero audible music bleed, silent 2.0 s intro/outro, and no chunk-boundary clicks; M+E bed preserved stereo chords and panned knocks with dialogue suppressed to a faint `-40 dB` breath floor.

## CPU Spot-Checks (`drama_zh_stereo`, 19.16 s, 8 Threads)

- **`hdemucs` CPU:** `9.410 s` -> **`0.4911x` stereo RTF** (`29.5 s/min` stereo on this single 19.16 s fixture) — the **only** tested model faster than real time on CPU.
- **`tiger-dnr-onnx` CPU:** `11.545 s` load, `62.857 s` for a single 12.0 s mono chunk (`2.539 GiB` Host WS; `~31.43x` implied stereo RTF with 3x overlap) — impractical on CPU.
- **`dbs-tiger-dnr` CPU:** terminated after `>180 s` (`>9.5x` stereo RTF) on 8-thread CPU due to dual-path frequency/time recurrent memory bandwidth.

## Native ONNX Status and Upstream Provenance

1. **`audiojs/tiger-dnr` (`tiger.int8.onnx`) vs. `JusperLee/TIGER-DnR` (FP32 PyTorch) — SI-SDR Metric Parity (Retired):** Matched by fixture ID across all 7 fixtures, `tiger.int8.onnx` achieves **SI-SDR metric parity** within `0.05 dB` dialogue SI-SDR and `0.04 dB` M+E SI-SDR (not sample-level waveform parity). Both original `TIGER-DnR` configurations are retired from active research because running 3 separate TIGER submodels with 3x overlap (plus dynamic INT8 QDQ overhead in ORT CUDA) is much slower and lower SI-SDR than `DBS-TIGER-DnR`.
2. **`JusperLee/DBS-TIGER-DnR` (`3.92 MiB`, Apache-2.0) — Research Candidate, Native Export Blocked:** Naive `torch.onnx.export(..., dynamo=False)` fails at `dbs/models/tiger.py:154` (`F.adaptive_avg_pool1d` with traced zero output size + data-dependent Top-K boundary slicing). Requires a dedicated semantically exact ONNX export spike before native deployment.
3. **`HTDemucs` (`hdemucs_high_trained.pt`, `319.19 MiB`, MIT, SHA-256 `a004b2790d73ffeaa535db458a1a79b539dfdbafbccc31f275d07e632ebd7816`) — Research Candidate, Native Export Unverified:** Upstream `facebookresearch/demucs` (`e976d93ecc38`) is archived; `torchaudio`'s `HDEMUCS_HIGH_MUSDB_PLUS` weights remain MIT-licensed and fast on both GPU and CPU, but require native ONNX export verification.
4. **Upstream candidates audited but not benchmarked:**
   - `kwatcharasupat/bandit-v2` (`d5563d9031e9`, Apache-2.0): PyTorch Lightning DnR v3 research repo with no official ONNX export and larger footprint than `DBS-TIGER-DnR`.
   - `merlresearch/cocktail-fork-separation` (`19b3de827ebc`, MIT): legacy DnR v2 PyTorch baseline with no official ONNX export.

## Provisional Product Mode Framing (Pending Native Validation)

If both candidates pass native Python-free runtime validation and real-drama listening tests, expose two user-facing modes rather than generic speed/quality labels (and bypass AI separation whenever imported footage already provides discrete dialogue and M+E tracks):

1. **Separate dialogue (`HTDemucs` candidate, MIT, `319.19 MiB`):** fast dialogue approximation + combined background bed (`0.0298x` GPU / `0.4911x` CPU stereo RTF) for rapid replacement dubbing.
2. **Separate all audio (`DBS-TIGER-DnR` candidate, Apache-2.0, `3.92 MiB`):** independent `Dialogue`, `Music`, and `Sound effects` stems (`19.39 dB` ZH/KO/EN dialogue SI-SDR, `12.03 dB` M+E SI-SDR, `0.6082x` GPU stereo RTF) for independent soundtrack editing.

If only one candidate deploys cleanly without Python, start with that single native engine rather than maintaining multiple inference runtimes.

## Verification

Run the offline verifier and its unit/negative tests:

```bash
python tools/benchmarks/separation/verify_separation.py
python -m unittest discover -s tools/benchmarks/separation -v
```
