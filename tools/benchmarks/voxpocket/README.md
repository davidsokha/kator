# Reproduce the isolated VoxPocket research

The [report](../../../docs/research/voxpocket-khmer/stage-b-benchmark.md) describes the decision and limitations. Nothing in this directory is a workspace dependency. The scripts are formatted, path-independent adaptations of the archived one-off scripts. They add hash checks, explicit cell selection, exclusive output directories and a numeric export. The archive retains the originals.

## Check the evidence without inference

From Kator's root with Python 3.11, no third-party imports or network required:

```powershell
python -B tools/benchmarks/voxpocket/evidence.py
python -B -m unittest discover -s tools/benchmarks/voxpocket
```

The check verifies cue and patch hashes, coverage, duration ratios, peak counters, exit flags, CER denominators and all CSV fields. For a fresh completed run `evidence.py --export .` writes numeric-only metrics.json and summary.csv in the run directory. Inspect before sharing. Raw logs, ASR text, references and cached voice features stay private.

## Optional Windows reproduction

Only reproduce for a defined validation question. Use a short, private, fresh NTFS directory **outside Git** with enough space for model weights, compilation, outputs and Python. Copy this directory's files and [model-manifest.json](../../../docs/research/voxpocket-khmer/model-manifest.json) there. Run all further commands from that directory in PowerShell 7, with Python optimization disabled. Do not run inside the archive or the repository. These commands describe the experiment, not automated installation.

> **Security warning:** The [inventory](stage-b-environment.txt) records the exact versions behind the published results, so it is not updated. Several of them, including Pillow, torch, transformers and fsspec, have known vulnerabilities, some critical. Install them only in an isolated, disposable environment, and load only the pinned model files and fixtures. Never use this list for Kator itself or for new work.

1. Provision Windows x64, Visual Studio 2022 Community with MSVC 19.44.35228, CUDA Toolkit 13.2.78, SM86 and driver 621.01. CMake 3.31.10 and Ninja 1.13.2 are in the Python inventory. The two build scripts assume the default VS installation. Use the recorded GPU for comparable numbers.
2. Setup requires access to PyPI, PyTorch, GitHub and Hugging Face unless already mirrored. The [inventory](stage-b-environment.txt) is an environment snapshot, not a hash-locked installer. The historical environment lacked `av` required by qwen-omni-utils. WAV transcription ran successfully. Installing the freeze with normal dependency resolution may add packages. Record any differences. No Python wheels are distributed.
3. Obtain only the root files named in the manifest under `checkpoint.files` and `asr.files` in local `model/` and `asr/`. Use each listed repo and revision via `https://huggingface.co/<repo>/resolve/<revision>/<filename>`. Do not substitute a numbered training checkpoint. Keep the pinned README files. Only with appropriate authorization, stage the publisher demo's `voices/man-1` and `voices/woman-1` WAV and TXT pairs directly in the run directory, preserving bytes. [Fixture hashes](inputs.csv) cover the published pairs and original mixed-line-ending corpus. The supplied transcripts were used as-is with outer whitespace removed. Other voices constitute a different experiment.

```powershell
$env:PYTHONUTF8 = '1'
uv venv --python 3.11.15
uv pip install torch==2.8.0 torchaudio==2.8.0 --index-url https://download.pytorch.org/whl/cu128
uv pip install -r stage-b-environment.txt
uv pip check
$py = '.venv/Scripts/python.exe'
& $py inputs.py checkpoint asr fixtures
git clone https://github.com/bluryar/VoxCPM.cpp.git cpp
git -C cpp checkout --detach e5b89534e379c79b923c9969b79c3858d140bedb
git -C cpp apply --check ../windows.patch
git -C cpp apply ../windows.patch
.\build.cmd
.\cpu.cmd
```

Stop on a failed command. CMake fetches nlohmann/json 3.11.3 in the CUDA build. The CPU build reuses that source. Compare the downloaded json.tar.xz hash with the manifest. Both use Release static project libraries, GGML native AVX2/OpenMP, no MP3, Opus, tests or internal benchmarks. CUDA uses architecture 86. [Build flags](build.cmd), [CPU flags](cpu.cmd) and [patch](windows.patch) capture the MSVC changes including /O2 /DNDEBUG /MD, C++20 designated initializer support and UTF-16 CLI conversion to UTF-8. The patch also fixes the C++ seed at 4101 for every cue in both processes. See [license review](../../../docs/research/voxpocket-khmer/license-review.md).

## Optional generation and scoring

Block non-loopback egress after provisioning. Check inputs first. Reproduce Stage A with the same reference assignments and per-cue seeds 4100 + cue number (10b shares 10). Use the original BF16-configured directory as the converter input. The pinned upstream converter writes base.gguf, then the CPU quantizer applies each mixed recipe with AudioVAE mode f16 and eight threads. Model hashes can differ across environments. Investigate before accepting a replacement.

```powershell
& $py stage_a.py --check
& $py stage_a.py float32 fp32
& $py stage_a.py float16 f16
.\quantize.ps1
$order = (Get-Content model-manifest.json -Raw | ConvertFrom-Json).experiment.order
& $py bench.py @order
& $py score.py f16 fp32
& $py score.py (Get-ChildItem runs -Directory).FullName
& $py compare.py
& $py evidence.py --export .
```

A single explicit label such as `Q8_0-5-cuda` exercises only that cell. Full reconciliation and blind pair generation require every cell. Check server logs for decode-cap warnings and CLI logs for the requested backend. Compare the numeric summary with [the original](../../../docs/research/voxpocket-khmer/results.csv). Confirm the candidate's audio manually. The blind script uses seed 121226 and writes separate answer keys. It requires fresh output directories. Private inputs may appear in local process arguments and raw logs. Use a dedicated trusted machine, never public CI.
