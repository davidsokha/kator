# CPU vs Vulkan vs CUDA for local voice and transcription

**Status:** isolated feasibility experiment, 2026-12-18. No production installer, packaging or
runtime behaviour changed. Nothing was uploaded or redistributed. Method, pins and reproduction:
[tools/benchmarks/gpu-backends](../../../tools/benchmarks/gpu-backends/README.md).

**Question:** can ggml's Vulkan backend replace the 500+ MB CUDA runtime as Kator's bundled GPU
acceleration for VoxPocket TTS and Accurate (Whisper) transcription?

**Short answer:**

- **Transcription:** yes. Vulkan Whisper matches CUDA accuracy, runs 20–30× faster than real time,
  and adds 13 MB compressed instead of 490 MB.
- **Voice generation:** Vulkan is usable (3.3× faster than CPU) but misses the 0.60× target and is
  about 1.7× slower than CUDA on this GPU. Under Kator's current one-process-per-request path, CUDA
  misses the target too.

Per the decision table, that means: bundle CPU + Vulkan, evaluate optional CUDA for voice. The
recommendation below also names the larger lever, a persistent voice worker, which was not
measured here.

> **Follow-up:** [persistent-worker.md](persistent-worker.md) measures that worker. Keeping the
> model loaded gives 0.73× on CUDA and 1.15× on Vulkan with unchanged quality. Only
> reference-only conditioning on CUDA reaches 0.55×, and it raises CER by 6.9 pp. On a
> 7,375-character sample, the CPU, Vulkan and CUDA CERs are within 0.3 pp of each other, so this
> report's 12-cue Vulkan CER gap is sampling noise. This report's own measurements stand unchanged.

## Setup

- One machine: RTX 3080 Laptop GPU (8 GB, driver 621.01), AMD Radeon integrated GPU (Ryzen 9
  5900HS), 15.4 GB RAM, Windows 11, Performance power plan, on AC.
- Ordinary desktop apps stayed open (editor, browser, launcher), so absolute numbers carry some noise.
- Same sources and portable CPU flags (AVX2 baseline) for every backend:
  - VoxCPM.cpp `e5b8953` + Kator's patch.
  - whisper.cpp `b5907`, the official CUDA 12.4 build as an extra reference.
- Same models and settings:
  - VoxPocket v6.3 Q8_0, 5 steps, CFG 2.0, research cues 01–12.
  - Whisper large-v3-turbo Q5_0, matched 25×3 FLEURS zh/ko/en corpus.
- Every binary ran with only the Windows system folders on `PATH`, so it had to work from its own
  staged folder.

## Distribution size

| Runtime | Installed | Compressed (zip) | Beside the executable |
| --- | ---: | ---: | --- |
| TTS CPU | 2.6 MB | 1.0 MB | VC++ runtime |
| TTS Vulkan | 56.5 MB | 17.1 MB | VC++ runtime |
| TTS CUDA 13 | 606.1 MB | 480.7 MB | VC++ runtime, cuBLAS 13, CUDA EULA |
| Whisper CPU | 2.9 MB | 1.2 MB | VC++ runtime |
| Whisper Vulkan | 41.5 MB | 13.1 MB | VC++ runtime |
| Whisper CUDA 13 | 619.8 MB | 490.2 MB | VC++ runtime, cuBLAS 13 |
| Whisper official CUDA 12.4 (reference) | 1,262.5 MB | 689.1 MB | 23 files incl. cuBLAS 12, cudart, nvrtc |

- **cuBLAS dominates CUDA's size.** TTS and Whisper CUDA 13 load the same `cublas64_13.dll` and
  `cublasLt64_13.dll`, so one shared copy (≈ 480 MB compressed) would serve both.
- **The Vulkan builds import only `vulkan-1.dll`**, which ships with NVIDIA, AMD and Intel display
  drivers, plus the app-local VC++ runtime.

## Voice generation (VoxPocket v6.3 Q8_0, 5 steps)

| Metric | CPU | Vulkan (RTX 3080) | CUDA (RTX 3080) | Vulkan (AMD iGPU) |
| --- | ---: | ---: | ---: | ---: |
| Startup, process to model ready (first / median) | 1.71 / 0.54 s | 1.99 / 1.49 s | 1.20 / 0.99 s | 1.75 / 1.38 s |
| First-ever run wall time, cue 01 (3.2 s audio) | 19.6 s | **31.2 s** ¹ | 4.7 s | 31.9 s ¹ |
| Warm RTF, Σgen/Σaudio, cues 02–12 | 4.349× | 1.314× | 0.757× | 5.919× |
| End-to-end RTF incl. process start | 4.466× | 1.604× | 0.944× | 6.210× |
| Long cue 12 only (≈ 25 s audio) | 3.12× | 1.02× | 0.58× | 4.52× |
| **≤ 0.60× target** | no | **no** | no (long cue only) | no |
| Peak host working set | 5,045 MB | 2,399 MB | 985 MB | 6,033 MB |
| Peak NVIDIA VRAM over baseline (short / long cue) | 0 | ≈ 3.0 / 6.2 GB | ≈ 3.2 / 6.3 GB | unavailable ² |
| Khmer ASR CER, cues 01–12 (900 chars) | 10.89 % | 13.44 % | 10.56 % | 12.56 % |
| Duration vs CPU output | reference | 0.96–1.00 | 0.92–1.04 | 0.96–1.07 |
| Kill mid-generation, then rerun | ok | ok | ok | not run |
| GPU memory back to baseline after exit | n/a | 0.06 s | 0.06 s | unavailable ² |
| 20 consecutive long-cue runs | not run | 20/20, gen 23.1–26.7 s | 20/20, gen 14.6–17.7 s | not run |
| Warm RTF, cues 02–06, alone → with x264 export + HW decode ³ | 5.01 → 40.21× | 1.54 → 1.95× | 0.89 → 1.44× | not run |

¹ **First use compiles shaders.** Vulkan builds its pipelines the first time and the driver caches
them. Rerunning cue 01 took 6.5 s of generation instead of 28.9 s. Expect about 20 s extra once
per program per driver install or update.

² The integrated GPU uses shared system memory, and no per-device counter was available.

³ An ffmpeg libx264 1080p encode and a D3D11VA decode ran concurrently. In Kator, export and local
AI tasks share one media-job slot and do not overlap. Playback can overlap.

- **What the target compares against.** The research's 0.5303× (v6.3 Q8_0, 5 steps) came from a
  *persistent, patched reference-only server with a cached voice*; the stock server measured
  0.662×. Kator currently starts `voxcpm_tts` per request and re-encodes the voice each time, which
  adds about 1–1.5 s of startup and the prompt encode to every line. Short lines are dominated by
  that fixed cost.
- **Vulkan steady state.** On the long cue, Vulkan is 1.75× slower than CUDA and 3× faster than CPU.
- **Quality.** CPU 10.89 % and CUDA 10.56 % are consistent with the research's stock-server 9.67 %.
  Vulkan's 13.44 % (+23 edits over 900 characters) and the AMD iGPU's 12.56 % come from single runs
  of 12 cues. Each backend's floating-point differences lead generation down a different path, so
  this sample cannot separate a real gap from run-to-run variation. It needs a larger set or a
  blind listening check before any claim either way.
- **Integrated GPU.** For TTS the AMD integrated GPU is slower than the CPU, so it must never be
  chosen automatically for voice.

## Transcription (Whisper large-v3-turbo Q5_0, 25 clips × zh/ko/en)

| Metric | CPU | Vulkan (RTX 3080) | CUDA 13 (RTX 3080) | CUDA 12.4 official | Vulkan (AMD iGPU) |
| --- | ---: | ---: | ---: | ---: | ---: |
| RTF zh / ko / en (wall, incl. load) | 1.057 / 0.962 / 1.298 | 0.109 ¹ / 0.035 / 0.045 | 0.043 / 0.030 / 0.034 | 0.044 / 0.031 / 0.034 | 0.458 / 0.387 / 0.508 |
| zh with warm shader cache | — | 0.050 | — | — | — |
| Startup to first file (zh / ko / en) | 0.88 / 0.69 / 0.69 s | 1.44 / 1.22 / 1.23 s | 2.68 / 0.90 / 0.90 s | 2.44 / 1.05 / 0.98 s | 1.60 / 1.05 / 1.01 s |
| zh CER (no-gloss) | 11.95 % (4.67 %) | 12.04 % (4.77 %) | 11.95 % (4.67 %) | 11.95 % (4.67 %) | 11.86 % (4.56 %) |
| ko CER | 3.52 % | 3.27 % | 3.52 % | 3.43 % | 3.18 % |
| en WER | 6.08 % | 5.29 % | 5.69 % | 6.47 % | 5.69 % |
| Peak host working set | 841 MB | 634 MB | 487 MB | 501 MB | 1,078 MB |
| Peak NVIDIA VRAM over baseline | 0 | 912 MB | 1,031 MB | 1,031 MB | unavailable |
| Kill mid-batch, then rerun | ok | ok | ok | not run | not run |
| GPU memory back to baseline | n/a | 0.05–0.06 s | 0.06 s | 0.06 s | unavailable |

¹ First-ever Vulkan run, which includes shader compilation (see above).

- **Accuracy** is equivalent across all backends: differences of a few edits either way.
- **Speed:** with warm shaders, Vulkan is about 1.2–1.4× slower than CUDA. That is still 20–30×
  faster than real time, so the difference is seconds per hour of audio.
- **Integrated GPU:** unlike TTS, the AMD integrated GPU is 2.1–2.5× faster than the CPU for Whisper.
- **The CUDA 13 build matches the official CUDA 12.4 build** at half the installed size.

## Compatibility and fallback

| Case | Result |
| --- | --- |
| Vulkan with no usable driver (`VK_LOADER_DRIVERS_DISABLE=*`) | Whisper: falls back to CPU automatically and transcribes. TTS `--backend auto`: falls back to CPU and generates. TTS `--backend vulkan`: exits 1 with a clear error; Kator's server already retries the CPU build when a GPU build fails |
| CUDA with no device (`CUDA_VISIBLE_DEVICES=-1`) | Whisper and TTS `--backend auto` fall back to CPU |
| **Two GPUs (hybrid laptop)** | **ggml-vulkan enumerates the AMD integrated GPU as device 0 and uses it by default.** Without device selection, voice would run 4.5× slower than on the RTX 3080, and slower than on the CPU |
| AMD (integrated, RDNA2, AMD proprietary driver 2.0.279) | Works for both programs on physical hardware; quality in range |
| Intel GPUs, AMD discrete, NVIDIA pre-Turing | **Unverified** (no hardware) |
| Clean Windows without a vendor display driver | **Unverified physically** (Windows 11 Home has no Sandbox). Import analysis: the Vulkan builds need only `vulkan-1.dll`, which comes with vendor display drivers and is absent on Microsoft Basic Display Adapter or VM setups. There the GPU build cannot start, and Kator must use the CPU build |
| GPUs with less than ~6.5 GB VRAM | **Unverified.** The long TTS cue peaked at ≈ 6.2–6.3 GB on both GPU backends |

Thermal behaviour under sustained load is recorded in [the sustained-run note](#sustained-load).

## Decision against the agreed criteria

| Workload | Criterion met | Decision |
| --- | --- | --- |
| Transcription | Vulkan meets accuracy and remains far faster than real time | **Bundle CPU + Vulkan.** CUDA's extra 1.2–1.4× does not justify ≈ 490 MB |
| Voice generation | Vulkan usable (3.3× CPU) but misses ≤ 0.60×; CUDA ≈ 1.7× faster | **Bundle CPU + Vulkan, and evaluate optional CUDA.** See the recommendation for why a persistent worker should be measured before deciding on CUDA |

## Recommendation (for review)

1. **Bundle CPU + Vulkan builds of both programs** (≈ 31 MB compressed together). Every user gets
   a working CPU path, and every Vulkan-capable GPU gets acceleration with no download.
2. **Choose the device automatically; never ask the user.**
   - Prefer a discrete GPU, passing `GGML_VK_VISIBLE_DEVICES` from the server.
   - For voice, use the CPU rather than an integrated GPU.
   - For transcription, an integrated GPU is still better than the CPU.
   - Keep the existing retry on the CPU build.
3. **Hide the first-use shader compile.** Run one short warm-up per program in the background after
   install or a driver update, so the user never pays the ≈ 20 s on their first real request.
4. **Measure a persistent voice worker on Vulkan and CUDA next**, the research's server path with
   the model loaded and the voice cached. It removes the per-line startup and prompt encode that
   dominate short lines, and it is the only configuration that has met 0.60× so far. If Vulkan
   reaches the target there, CUDA is not needed for voice. This experiment did not measure it.
5. **Only if Vulkan still misses after step 4**, offer CUDA as an optional "NVIDIA speed-up"
   download: one shared cuBLAS 13 for voice and transcription (≈ 480 MB compressed), fetched from
   NVIDIA's redistribution server with pinned checksums, offered only when an NVIDIA GPU is detected,
   while work continues on Vulkan or CPU.
6. **Keep offline install from folders** alongside any future one-click download, for runtimes and
   models alike.

## Sustained load

20 consecutive long-cue generations (≈ 25 s of audio each) succeeded on both GPU backends:

- CUDA: generation 14.6–17.7 s, median 15.5 s.
- Vulkan: generation 23.1–26.7 s, median 23.9 s.

A separate 8-run sample per backend recorded GPU temperature, SM clock and power after each run:

| Backend | Runs ok | Generation (min / median / max) | GPU temperature | SM clock | Power |
| --- | --- | --- | --- | --- | --- |
| CUDA | 8/8 | 15.3 / 15.6 / 17.9 s | 72.9 → 84.2 °C | 1,815 → 1,800 MHz | 43.8–51.2 W |
| Vulkan | 8/8 | 23.6 / 24.4 / 24.7 s | 79.6–81.0 °C | 1,800 MHz | 44.0–52.4 W |

- **No thermal throttling** within these runs: the SM clock held at 1,800 MHz throughout.
- Generation time did not drift upward.
- Readings were taken just after each run ended, not at peak load.
- Longer sessions, and laptops with weaker cooling, are unmeasured.
