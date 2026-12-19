# CPU vs Vulkan vs CUDA backend feasibility (isolated experiment)

Measures whether ggml's Vulkan backend can replace CUDA as Kator's bundled GPU acceleration for
VoxPocket TTS (VoxCPM.cpp `voxcpm_tts`) and Accurate transcription (whisper.cpp `whisper-cli`).
Results and the decision are in [docs/research/gpu-backends/README.md](../../../docs/research/gpu-backends/README.md).

Nothing here is a workspace dependency or production packaging. All builds, environments and
results stay under `build/` (gitignored). No binaries or results are uploaded or redistributed.

## Inputs

| Input | Pin |
| --- | --- |
| VoxCPM.cpp | `e5b89534e379c79b923c9969b79c3858d140bedb` + `tools/benchmarks/voxpocket/windows.patch`, the same checkout `scripts/build-voxpocket-runtime.mjs` verifies |
| whisper.cpp | tag `b5907` (`5eaee0cc9024eb9e9a99469199920c8b7f5cb9ec`), the release Kator pins |
| CMake / Ninja | 3.31.10 / 1.13.2, checksum-pinned in `scripts/runtime-pins.mjs` |
| CUDA Toolkit | 13.2 (local install), cuBLAS 13 staged beside the CUDA builds |
| Vulkan build env | conda-forge, scoped to `build/vk-env` (below); binaries use the GPU driver's `vulkan-1.dll` at run time |
| TTS model | VoxPocket v6.3 Q8_0 (`8592cfd0…`), 5 steps, CFG 2.0, 8 threads, research cues 01–12 with `man-1`/`woman-1` references |
| ASR model | Whisper large-v3-turbo Q5_0 as installed by Kator, matched 25×3 FLEURS zh/ko/en corpus from the multilingual ASR research, 8 threads |

Scoped Vulkan build environment (`conda create -p build/vk-env -c conda-forge --override-channels`):

```
shaderc-2025.5-h8fa7867_1                 sha256 b2f6e199df47ca314294ad393818d6b499fd544703abcede0f19007b8f8f10e4
spirv-tools-2026.5-ha52be66_0             sha256 720b222d90cb8948ad4a3820b31245995881b50e3949ae38c05e47486b32f14a
spirv-headers-1.4.370.0-hebfdc57_0        sha256 5b12b95f0dc6c1654f5104d62e10c7401d28f00a5d0ccd8694df7473930449c8
libvulkan-headers-1.4.370.0-h18f690b_0    sha256 4ebc6adfe2b00c611128b06569e4414e1ef97da3e9eb79d80d02916029b787ce
libvulkan-loader-1.4.370.0-h18f690b_0     sha256 503da8e6434bdc0a421fef40a343cf776ad53713089a4d3c9f95a875730ce9bf
```

shaderc 2026.5 cannot build ggml 0.9.7's Vulkan shaders (its optimizer rejects a duplicated
`RoundingModeRTE` execution mode, fixed in later ggml); 2025.5 builds both projects unmodified.

## Reproduce (Windows x64, VS 2022 C++, CUDA 13.x)

`scripts/build-voxpocket-runtime.mjs` (the shipped CPU voice build, the pinned and patched
VoxCPM.cpp checkout, and checksum-pinned CMake and Ninja) lands with the CPU-only voice runtime
packaging PR, not in this one; the first step below needs it until it reaches `main`. Production
does not ship CUDA, so the measured CUDA voice build (`voxcpm-cuda`) and the official whisper.cpp
CUDA 12.4 archive (`whisper-cuda124-official`) are research targets of `build.mjs`.

```powershell
node scripts/build-voxpocket-runtime.mjs                      # CPU TTS, pinned checkout, verified tools
node tools/benchmarks/gpu-backends/build.mjs                  # Vulkan + CUDA TTS, whisper CPU/Vulkan/CUDA 13/CUDA 12.4
$py = '<python 3.11 with numpy, soundfile, psutil>'
& $py -I tools/benchmarks/gpu-backends/bench.py sizes
& $py -I tools/benchmarks/gpu-backends/bench.py tts cpu cuda vulkan vulkan-amd
& $py -I tools/benchmarks/gpu-backends/bench.py asr cpu cuda cuda124 vulkan vulkan-amd
& $py -I tools/benchmarks/gpu-backends/bench.py quality cuda vulkan vulkan-amd
# Khmer ASR CER needs torch 2.8.0+cu128 and qwen-asr 0.0.6 (versions from ../voxpocket/stage-b-requirements.txt)
& <asr-env python> -I tools/benchmarks/gpu-backends/score_tts.py cpu cuda vulkan vulkan-amd
& $py -I tools/benchmarks/gpu-backends/bench.py cancel tts vulkan   # also cpu/cuda, and asr
& $py -I tools/benchmarks/gpu-backends/bench.py fallback
& $py -I tools/benchmarks/gpu-backends/bench.py contention vulkan   # also cpu/cuda
& $py -I tools/benchmarks/gpu-backends/bench.py sustained vulkan 20 # also cuda
```

Run one benchmark at a time on an otherwise idle machine. Every binary runs with a `PATH` of only
the Windows system folders, so it must work from its own staged folder.

## Measurement notes

- Timing uses the harness's own clock on streamed output lines, not the binaries' internal timers:
  on CPU, `voxcpm_tts`'s reported phase total exceeded the whole process wall time.
- TTS `startup` is process start to "Encoding prompt audio" (backend init + GGUF load); `gen` is
  from there to "Saved audio" (voice-prompt encode, prefill, decode, waveform). Warm RTF is
  Σgen / Σaudio over cues 02–12; end-to-end RTF is Σwall / Σaudio, what Kator's one-process-per-request
  path costs today. The research's 0.5303× was measured on a persistent reference-only server with
  a cached voice, a different path.
- Whisper `startup` is process start to the first "main: processing" line; RTF is wall / audio per
  language (one process per language, as in the research harness).
- VRAM is NVIDIA device memory sampled every ~100 ms minus the pre-run baseline. The AMD
  integrated GPU's memory is shared system RAM and has no per-device counter here: unavailable.
- Vulkan compiles its pipelines on first use and the driver caches them; the first-ever run per
  program and driver is much slower (see the report). The driver cache was not cleared, because
  that would also clear other applications' shader caches.

## Persistent voice worker (`persist.py`)

[Report](../../../docs/research/gpu-backends/persistent-worker.md). `voxcpm-server` is built from a
separate worktree of the same pinned commit, with `windows.patch` and the benchmark-only
[`server-ref.patch`](server-ref.patch) (an empty voice `text` selects reference-only conditioning).
The verified production checkout is left untouched.

```powershell
node tools/benchmarks/gpu-backends/build.mjs server-cpu server-vulkan server-cuda
& $py -I tools/benchmarks/gpu-backends/persist.py cold <cpu|cuda|vulkan>
& $py -I tools/benchmarks/gpu-backends/persist.py pass <variant> <prompt|ref>   # cues 01-12
& $py -I tools/benchmarks/gpu-backends/persist.py cancel <variant>
& $py -I tools/benchmarks/gpu-backends/persist.py sequence <variant> 100
& <asr-env python> -I tools/benchmarks/gpu-backends/score_tts.py persist/pass-prompt-<variant> persist/sequence-<variant>
```

- Always pass `--max-decode-steps`. The stock server otherwise caps decoding at 32-128 frames and
  silently truncates long lines. The harness passes 2000, the CLI's natural limit.
- RTF is HTTP request time / returned audio duration on the harness clock. Each 12-cue pass reports
  cues 02-12, the same window as the per-line baseline. The 100-request sequence rotates three
  voices and twelve cues, and adds a re-encoded voice mid-run.
- `cold` redirects the NVIDIA shader cache (`__GL_SHADER_DISK_CACHE_PATH`) to an empty temporary
  folder, so the first-ever Vulkan compile is measured without touching the user's cache.
- The voice store is a per-run temporary folder, deleted when the worker stops. The server binds
  127.0.0.1 with a random bearer token.
