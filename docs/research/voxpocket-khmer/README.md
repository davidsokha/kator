# VoxPocket Khmer dubbing research

**Selected for validation only · Q8_0 CUDA, five steps.** A 1.03 GB model produced 65.44 seconds of audio in 46.15 seconds with both voices registered. Its cached RTF of 0.698 missed the 0.60 CUDA target. Overall ASR character error was 22.11%. The CPU server exceeded 4 GB of working set in every cell. No low-profile or production approval follows from this experiment.

This is a separate research track for the [Short-Drama → Khmer Reel workflow](../../flagship-workflows.md). The editor, supported packages, [gate decisions](../../launch-checklist.md) and acceptance criteria remain unchanged. The research harness does not install a runtime in Kator or require a model download to check the evidence.

- [Measured results, method and failures](stage-b-benchmark.md)
- [Pinned inputs, hardware and hashes](model-manifest.json)
- [Sanitized measurements](metrics.json) and [reconciled summary](results.csv)
- [Offline checks and optional reproduction](../../../tools/benchmarks/voxpocket/README.md)
- [Attribution and distribution review](license-review.md)
- [Bounded Stage C plan](stage-c-validation.md)
- [Next-generation Khmer TTS follow-up benchmark (Stages C1 & C2: VoxPocket v6.3 & VoxCPM2)](nextgen-khmer-benchmark.md) and [sanitized Stage C1/C2 measurements](nextgen-metrics.json)

Run `python tools/benchmarks/voxpocket/evidence.py` from the repository root to verify preserved Stage B (`VoxPocket v5`) evidence, and `python tools/benchmarks/voxpocket/verify_nextgen.py` to reconcile Stage C1/C2 (`VoxPocket v6.3` & `VoxCPM2`) evidence. Both checks require Python 3.11+ standard library only (no packages or network). Keep recordings, voice features, model files, binaries, logs and listening material outside the checkout. The proposed Hugging Face package remains private pending explicit release approval.
