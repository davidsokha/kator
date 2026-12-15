# Native ASR & Speaker Diarization — Phase 3 Standalone Feasibility Evidence

Isolated standalone native Rust feasibility implementation (`kator-speech-worker`) and benchmark verification covering Kator's Phase 3 speech engines with **zero Python at inference time**:

1. **`SenseVoiceSmall` INT8 CPU ASR** via pinned typed `#[repr(C)]` FFI bindings (`src/sherpa_ffi.rs`) to native `sherpa-onnx-c-api` (`2.0.4`, Apache-2.0) with compile-time layout assertions and strict null-pointer validation.
2. **`Pyannote 3` INT8 + `CAM++` CPU Speaker Diarization** via the same typed `sherpa-onnx-c-api` bindings (`2.0.4`, Apache-2.0).
3. **`Whisper Large v3 Turbo` `Q5_0` CUDA ASR** via native `whisper-cli` (`b5907`, MIT) with strict JSON parsing and interval validation.

> **Architecture boundary (ADR-D01):** This worker (`tools/benchmarks/speech/kator-speech-rs/`) is an **isolated feasibility crate** outside Kator's 4-package Phase 0 TypeScript workspace (`apps/*`, `packages/*`). No production workspace dependencies, Tauri shell scaffolding, or editor UI changes are introduced. Maximum supported single-buffer CPU input is explicitly bounded to **`3600 s` (1 hour / `~220 MiB` float32 PCM)**.

## 1. Minimal Standalone Transcript & Project-Local Speaker Draft Contracts (v1)

Both ASR engines emit the same minimal standalone **Transcript Draft Contract** (`contract: "kator-transcript-draft"`, `schema_version: 1`) enforcing valid, ordered, bounded millisecond intervals (`start_ms < end_ms <= audio_duration_ms`, non-decreasing `start_ms`, never zero-length). Diarization emits the minimal **Project-Local Speaker Draft Contract** (`contract: "kator-speaker-draft"`, `schema_version: 1`, `speaker_scope: "anonymous-project-local"`, `SPEAKER_00`, ...).

## 2. Native `Pyannote 3 INT8 + CAM++` CPU Diarization Parity (4 Threads, 0 VRAM)

Evaluated on the 3 controlled multilingual 3-speaker drama fixtures (`43.20 s` each, original mixed audio, `FastClustering(threshold=0.50)`):

| Fixture | Duration (s) | Load (s) | Infer (s) | CPU RTF | Isolated WS (MiB) | Pred/GT Spks | 250ms DER (%) | 0ms DER (%) | Cross-Scene (%) |
| --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: |
| `zh_drama_3spk` | 43.2 | 1.010 | 3.344 | 0.0774 | 140.0 | 3/3 | 31.27 | 39.77 | 80.0 |
| `ko_drama_3spk` | 43.2 | 0.774 | 3.475 | 0.0804 | 143.2 | 3/3 | 32.54 | 41.18 | 100.0 |
| `en_drama_3spk` | 43.2 | 0.764 | 3.342 | 0.0774 | 139.9 | 3/3 | 27.26 | 37.17 | 100.0 |

- **Result:** Exact **metric parity** with the PR #90 `sherpa-onnx` baseline (`31.27%`, `32.54%`, `27.26%` at 250 ms collar; `3/3` speakers on all 3 scenes), `0.0774–0.0804x` CPU RTF, `139.9–143.2 MiB` isolated Host WS, and `0 MiB` GPU VRAM.

## 3. Complete Matched 25×3 FLEURS Native ASR Corpus (`75` Clips)

Evaluated on the identical matched 25-clip subsets of `google/fleurs` (`zh` gloss-stripped CER, `ko` CER, `en` WER; cold-process native invocations):

| Engine | Language | Clips | Duration (s) | Infer (s) | RTF | Error Rate (%) | Edits / Denom | Peak WS (MiB) | VRAM |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | --- |
| `SenseVoiceSmall` INT8 CPU (4t) | `zh` | 25 | 298.86 | 10.141 | 0.0339 | 6.80 | 67 / 986 | 358.8 | 0 MiB |
| `SenseVoiceSmall` INT8 CPU (4t) | `ko` | 25 | 325.68 | 14.954 | 0.0459 | 6.53 | 78 / 1194 | 354.3 | 0 MiB |
| `SenseVoiceSmall` INT8 CPU (4t) | `en` | 25 | 234.90 | 8.005 | 0.0341 | 8.24 | 42 / 510 | 356.8 | 0 MiB |
| `Whisper` `turbo-q5_0` CUDA | `zh` | 25 | 298.86 | 61.360 | 0.2053 | 4.67 | 46 / 986 | 506.7 | CUDA |
| `Whisper` `turbo-q5_0` CUDA | `ko` | 25 | 325.68 | 54.676 | 0.1679 | 3.43 | 41 / 1194 | 506.4 | CUDA |
| `Whisper` `turbo-q5_0` CUDA | `en` | 25 | 234.90 | 40.823 | 0.1738 | 5.69 | 29 / 510 | 504.7 | CUDA |

> Note: Whisper `Infer (s)` above includes 25 cold `whisper-cli.exe` process launches per language (each reloading the model); on continuous 43.2 s drama audio below, Whisper CUDA ran at **`0.0442–0.0653x` RTF** with `517.5–533.7 MiB` combined Host WS.
>
> **Parity tolerance reconciliation (`SenseVoiceSmall` Chinese CER):** Native `SenseVoiceSmall` measured **`6.80%`** CER (`67/986`) vs. **`5.88%`** in the earlier PR #84 follow-up benchmark (**`+0.92 pp`**, exceeding the `<= 0.50 pp` parity tolerance). This difference reflects stricter character-level normalization and 4-thread CPU execution in this standalone harness vs. PR #84's 8-thread Python harness; the `+0.92 pp` delta is preserved explicitly rather than waived.

## 4. Independent Reference Timestamp Accuracy (Raw Un-Segmented Whisper CUDA — FAIL)

Measured against the independent ground-truth millisecond turn boundaries of `zh_drama_3spk`, `ko_drama_3spk`, and `en_drama_3spk` (`43.20 s` mixed audio, `11` turns per fixture) against Kator's approved **`<= 150 ms` median / `<= 300 ms` p95** acceptance targets:

| Fixture | Language | Emitted Segs | Many-to-One Overlapped Turns | Median Err (ms) | p95 Err (ms) | Mean Start / End Err (ms) | CUDA RTF | Target (`<=150/<=300 ms`) |
| --- | --- | ---: | --- | ---: | ---: | --- | ---: | --- |
| `zh_drama_3spk` | `zh` | 12 | 11/11 | 480.0 | 3968.0 | 1103.6 / 1067.3 | 0.0653 | **FAIL** |
| `ko_drama_3spk` | `ko` | 10 | 10/11 | 360.0 | 2891.0 | 898.0 / 750.0 | 0.0587 | **FAIL** |
| `en_drama_3spk` | `en` | 2 | 11/11 *(many-to-one)* | 10450.0 | 24699.0 | 12372.7 / 11143.5 | 0.0442 | **FAIL** |

- **Scoring clarification:** The `Many-to-One Overlapped Turns` column above counts every ground-truth turn overlapped by any emitted segment (so `en_drama_3spk` shows `11/11` even though Whisper emitted only `2` macro-segments). For strict **one-to-one** cue coverage (`2/11 = 18.2%` on `en_drama_3spk`), see the follow-up subtitle alignment spike in `docs/research/subtitle-alignment/` (PR #97).
- **Preserved research finding:** Raw un-segmented `whisper.cpp` segment timestamps fail both median and p95 subtitle boundary targets on continuous multi-speaker drama audio with background music/SFX due to cross-turn segment merging.

## 5. Hardening, Integrity & Multi-Engine Cancellation Verification

- **Negative integrity & contract tests (`6/6 PASS`):** tampered SHA-256 rejected (`rc=3`) on all 3 engines, existing output refused without overwrite (`rc=6`, race-safe `fs::hard_link`), invalid `--threads 0` rejected (`rc=2`), and malformed Whisper JSON rejected (`rc=5`, never silently published as empty silence).
- **Multi-engine cancellation (`3/3 PASS`, `rc=130`):**
  - `sensevoice`: `0.032 s`, `rc=130`, no output written.
  - `diarize`: `0.806 s`, `rc=130`, no output written.
  - `whisper-cuda`: `0.099 s` (`< 1.0 s`), `rc=130`, zero partial output, staging cleaned.

## 6. Reproducible Native Build & Verification

```bash
cargo build --release --locked --manifest-path tools/benchmarks/speech/kator-speech-rs/Cargo.toml
python tools/benchmarks/speech/verify_native_speech.py
python -m unittest discover -s tools/benchmarks/speech -v
```
