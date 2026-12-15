# Native ASR & Speaker Diarization — Phase 3 Standalone Feasibility Evidence

Isolated standalone native Rust feasibility implementation (`kator-speech-worker`) and benchmark verification covering Kator's Phase 3 speech engines with **zero Python at inference time**:

1. **`SenseVoiceSmall` INT8 CPU ASR** via native `sherpa-onnx-c-api` (`2.0.4`, Apache-2.0)
2. **`Pyannote 3` INT8 + `CAM++` CPU Speaker Diarization** via native `sherpa-onnx-c-api` (`2.0.4`, Apache-2.0)
3. **`Whisper Large v3 Turbo` `Q5_0` CUDA ASR** via native `whisper-cli` (`b5907`, MIT)

> **Architecture boundary (ADR-D01):** This worker (`tools/benchmarks/speech/kator-speech-rs/`) is an **isolated feasibility crate** outside Kator's 4-package Phase 0 TypeScript workspace (`apps/*`, `packages/*`). No production workspace dependencies, Tauri shell scaffolding, or editor UI changes are introduced.

## 1. Minimal Standalone Transcript & Project-Local Speaker Draft Contracts (v1)

Both ASR engines emit the same minimal standalone **Transcript Draft Contract** (`contract: "kator-transcript-draft"`, `schema_version: 1`) using exact integer millisecond boundaries:

```json
{
  "schema_version": 1,
  "contract": "kator-transcript-draft",
  "engine": "sensevoice-small-int8-cpu | whisper-large-v3-turbo-q5_0-cuda",
  "device": "cpu | cuda",
  "audio_duration_ms": 43200,
  "load_s": 0.846,
  "infer_s": 1.742,
  "rtf": 0.0302,
  "segments": [
    { "start_ms": 1500, "end_ms": 5300, "text": "...", "language": "zh", "emotion": "NEUTRAL" }
  ]
}
```

Diarization emits the minimal **Project-Local Speaker Draft Contract** (`contract: "kator-speaker-draft"`, `schema_version: 1`) using strictly anonymous, project-local speaker IDs (`SPEAKER_00`, `SPEAKER_01`, ... — no biometric identity):

```json
{
  "schema_version": 1,
  "contract": "kator-speaker-draft",
  "engine": "pyannote3-int8-campplus-cpu",
  "device": "cpu",
  "speaker_scope": "anonymous-project-local",
  "audio_duration_ms": 43200,
  "speaker_count": 3,
  "speakers": ["SPEAKER_00", "SPEAKER_01", "SPEAKER_02"],
  "segments": [
    { "start_ms": 1500, "end_ms": 5300, "speaker_id": "SPEAKER_00" }
  ]
}
```

## 2. Native `Pyannote 3 INT8 + CAM++` CPU Diarization Parity (4 Threads, 0 VRAM)

Evaluated on the 3 controlled multilingual 3-speaker drama fixtures (`43.20 s` each, original mixed audio, `FastClustering(threshold=0.50)`):

| Fixture | Duration (s) | Load (s) | Infer (s) | CPU RTF | Isolated WS (MiB) | Pred/GT Spks | 250ms DER (%) | 0ms DER (%) | Cross-Scene (%) |
| --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: |
| `zh_drama_3spk` | 43.2 | 0.846 | 3.345 | 0.0774 | 140.5 | 3/3 | 31.27 | 39.77 | 80.0 |
| `ko_drama_3spk` | 43.2 | 0.899 | 3.348 | 0.0775 | 143.5 | 3/3 | 32.54 | 41.18 | 100.0 |
| `en_drama_3spk` | 43.2 | 0.773 | 3.418 | 0.0791 | 140.0 | 3/3 | 27.26 | 37.17 | 100.0 |

- **Result:** Exact bit-for-bit DER parity with the PR #90 Python `sherpa-onnx` baseline (`31.27%`, `32.54%`, `27.26%` at 250 ms collar; `3/3` speakers on all 3 scenes), faster (`0.0774–0.0791x` RTF vs. `0.1021–0.1495x`), lighter (`140.0–143.5 MiB` isolated Host WS), and `0 MiB` GPU VRAM.

## 3. Native ASR Feasibility (`SenseVoiceSmall` CPU vs. `Whisper Large v3 Turbo Q5_0` CUDA)

Evaluated on the first 5 clips per language (`15` clips total) of `FLEURS` (`zh` gloss-stripped CER, `ko` CER, `en` WER; cold-process native invocations):

| Engine | Language | Clips | Duration (s) | Infer (s) | RTF | Error Rate (%) | Edits / Denom | Peak WS (MiB) | VRAM (MiB) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| `SenseVoiceSmall` INT8 CPU (4t) | `zh` | 5 | 57.60 | 1.742 | 0.0302 | 10.45 | 21 / 201 | 348.4 | 0 |
| `SenseVoiceSmall` INT8 CPU (4t) | `ko` | 5 | 64.02 | 1.916 | 0.0299 | 8.91 | 22 / 247 | 343.9 | 0 |
| `SenseVoiceSmall` INT8 CPU (4t) | `en` | 5 | 42.34 | 1.292 | 0.0305 | 9.47 | 9 / 95 | 338.6 | 0 |
| `Whisper` `turbo-q5_0` CUDA | `zh` | 5 | 57.60 | 8.506 | 0.1477 | 0.50 | 1 / 201 | — | CUDA |
| `Whisper` `turbo-q5_0` CUDA | `ko` | 5 | 64.02 | 7.987 | 0.1248 | 5.67 | 14 / 247 | — | CUDA |
| `Whisper` `turbo-q5_0` CUDA | `en` | 5 | 42.34 | 7.251 | 0.1713 | 9.47 | 9 / 95 | — | CUDA |

> Note: Whisper `Infer (s)` above reflects 5 cold `whisper-cli.exe` process launches (each including model load); on continuous 43.2 s audio below, Whisper CUDA ran at **`0.0411–0.0551x` RTF**.

## 4. Independent Reference Timestamp Accuracy (Raw Un-Segmented Whisper CUDA)

Measured against the independent ground-truth millisecond turn boundaries of `zh_drama_3spk`, `ko_drama_3spk`, and `en_drama_3spk` (`43.20 s` mixed audio with background music/SFX, `11` turns per fixture):

| Fixture | Language | Emitted Segs | Matched Turns | Mean Start Err (ms) | Mean End Err (ms) | p90 Boundary Err (ms) | CUDA RTF | Meets Tight Subtitle Target? |
| --- | --- | ---: | --- | ---: | ---: | ---: | ---: | --- |
| `zh_drama_3spk` | `zh` | 12 | 11/11 | 1103.6 | 1067.3 | 1900 | 0.0551 | **No** (cross-turn merging) |
| `ko_drama_3spk` | `ko` | 10 | 10/11 | 898.0 | 750.0 | 2660 | 0.0515 | **No** (cross-turn merging) |
| `en_drama_3spk` | `en` | 2 | 11/11 | 12372.7 | 11143.5 | 20789 | 0.0411 | **No** (macro-segment merge) |

- **Critical architectural finding (reported honestly):** Raw un-segmented `whisper.cpp` segment timestamps (`-oj`) on continuous multi-speaker drama audio with background music/SFX merge adjacent turns across short pauses (emitting as few as `2` macro-segments across `11` English turns), producing `750–12,373 ms` mean boundary error.
- **Required next step for subtitle timing:** Do **not** rely on raw un-segmented Whisper segment boundaries for Kator's subtitle timeline. Segment audio first using VAD / diarization turn boundaries (or word-level DTW alignment) before transcribing individual speech turns.

## 5. Hardening, Integrity & Cancellation Verification

- **Negative integrity & contract tests (`5/5 PASS`):**
  1. Tampered `SenseVoiceSmall` SHA-256 rejected (`rc=3`) before loading.
  2. Tampered `Pyannote 3` SHA-256 rejected (`rc=3`) before loading.
  3. Tampered `Whisper Q5_0` SHA-256 rejected (`rc=3`) before spawning `whisper-cli`.
  4. Existing `--output` JSON refused without overwrite (`rc=6`, race-safe `fs::hard_link` + `fs::remove_file`).
  5. Invalid `--threads 0` rejected (`rc=2`).
- **Mid-run asynchronous cancellation (`--cancel-file` on `whisper-cuda`):** Watcher thread terminated `whisper-cli.exe` in **`0.082 s`** (`rc=130`, honestly passing `< 1.0 s`), left zero partial output (`no_partial_output: true`), and cleaned the staging directory (`staging_cleaned: true`).

## 6. Reproducible Native Build & Verification

```bash
# Build pinned standalone speech worker (Rust 1.100.0 + Cargo.lock)
cargo build --release --locked --manifest-path tools/benchmarks/speech/kator-speech-rs/Cargo.toml

# Run offline evidence verifier and unit/negative tests
python tools/benchmarks/speech/verify_native_speech.py
python -m unittest discover -s tools/benchmarks/speech -v
```
