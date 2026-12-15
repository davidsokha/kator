# Kator — Native AI Worker Implementation Readiness Plan

Phased implementation plan to transition Kator's validated research candidates (see [ai-stack-architecture.md](ai-stack-architecture.md)) into Python-free native workers integrated with Kator's existing Rust/Tauri process supervision, revision-aware command path, and project-local media architecture.

**Constraints (non-negotiable):**
- Zero production Python or PyTorch dependencies.
- Reuse Kator's existing Rust/Tauri job supervision, cancellation, and media-asset boundaries; do **not** introduce a general-purpose AI orchestration framework or model manager.
- All persistent timeline edits pass through Kator's revision-aware validated command path (reversible, no silent stale writes, no locked-property overwrites, originals preserved untouched).
- All generated stems, transcripts, OCR cues, speaker clusters, and voice references remain **private and project-local**; no undisclosed outbound network requests.
- Existing Phase 0 launch gates and acceptance thresholds remain unchanged.

## Shared Native Worker Contract (Cross-Cutting)

Every native worker binary or in-process Rust library adheres to one minimal contract:

1. **Optional model provisioning:** Models are downloaded only on explicit user action into an application-managed model cache, verified against pinned **64-hex SHA-256** checksums before first load. Missing or corrupted artifacts fail fast with actionable recovery UI.
2. **Bounded memory & single-GPU serialization:** Heavy GPU jobs (`HTDemucs` CUDA, `Whisper Q5_0` CUDA, `VoxCPM` CUDA) share a single GPU job slot (extending Kator's existing media job-slot pattern) so peak device VRAM stays bounded on 8 GiB laptops. CPU-only workers (`SenseVoiceSmall`, `PP-OCRv6 Small`, `Pyannote 3 + CAM++`) enforce explicit thread caps.
3. **Cooperative cancellation & crash recovery:** Every long-running job polls cancellation between fixed chunks (audio chunks, frame batches, TTS cues), cleans up partial staging files on abort/crash, and never leaves partial accepted mutations in `film.html`.
4. **Canonical output staging:** Workers emit immutable derived artifacts under the project's owned derived directory (never mutating originals); applying results to `film.html` requires a single revision-aware command.

## Phased Delivery Sequence & PR Boundaries

Each phase maps to an independently reviewable PR with explicit entry dependencies and pass/fail acceptance criteria.

### Phase 1 — HTDemucs Native DSP Parity & Separation Worker (`Separate dialogue`)
- **Depends on:** [native-onnx-spike.md](audio-separation/native-onnx-spike.md), `hdemucs_high_fp32.onnx` (`319.97 MiB`, MIT).
- **Scope:**
  - Implement native Rust STFT/iSTFT (`rustfft`), overlap-add chunking (`10 s` stereo window, `10%` overlap), stereo channel preservation, and partial final-chunk handling matching `torchaudio.models.HDemucs` exactly.
  - Run `hdemucs_high_fp32.onnx` via Rust `ort` (CUDA with automatic CPU fallback) under Kator's job supervisor.
  - Bypass separation automatically when imported media already provides discrete dialogue and M+E tracks.
- **Acceptance criteria:**
  - **Root-cause and eliminate the `0.0876–1.1020 dB` M+E reconstruction drift:** waveform parity against PyTorch `HDEMUCS_HIGH_MUSDB_PLUS` reference achieves `max_abs_diff < 1e-3` and dialogue/M+E SI-SDR diff `< 0.05 dB` across arbitrary durations (including `< 10 s` and non-multiple-of-10 s clips).
  - Exact sample alignment (`len(out) == len(in)`), cooperative cancellation within `< 1.0 s` with zero leaked staging files, and bounded VRAM (`<= 2.5 GiB` device VRAM on 8 GiB GPU).
- **PR boundary:** Standalone native worker crate + parity tests (no editor UI wiring until verified).

### Phase 2 — PP-OCRv6 Small Native Subtitle Extraction Worker
- **Depends on:** [subtitle-ocr/README.md](subtitle-ocr/README.md), `PP-OCRv6 Small` det+rec ONNX (`29.60 MiB`, Apache-2.0), shared `ort` dependency from Phase 1.
- **Scope:**
  - Port 10 FPS ROI change detection (`t = 2.0` MAD threshold), DBNet box post-processing, CTC decoding, and temporal cue deduplication into native Rust + `ort` CPU.
  - Emit structured subtitle cue JSON (`start_ms`, `end_ms`, `text`, `confidence`) with exact millisecond timestamps.
- **Acceptance criteria:**
  - Matches reference `tools/benchmarks/ocr/extract_and_score.py` on the 44 s controlled Chinese corpus (`16/16` cues, `100%` precision/recall, `<= 0.5%` CER, `<= 20 s/min` CPU, `0` VRAM).
  - Cooperative cancellation and zero leaked frame buffers.
- **PR boundary:** Standalone native OCR module + deterministic parity test suite.

### Phase 3 — Shared `sherpa-onnx` Worker (CPU ASR + Speaker Diarization) & `whisper.cpp` Timestamp Contract
- **Depends on:** [multilingual-asr/README.md](multilingual-asr/README.md), [speaker-diarization/README.md](speaker-diarization/README.md).
- **Scope:**
  - Define one canonical **Transcript & Speaker Draft Schema** in `packages/contracts` (`Cue { id, start_ms, end_ms, text, lang, speaker_id }`, `Speaker { id, display_label, voice_ref_asset_id }`) — strictly anonymous, project-local speaker IDs (`SPEAKER_00`, ...).
  - Integrate one shared native `sherpa-onnx` worker supporting both `SenseVoiceSmall INT8` (`228.15 MiB`) and `Pyannote 3 INT8 + CAM++` (`28.44 MiB`, original mixed audio default with optional separated-audio fallback; never auto-run twice).
  - Wrap `whisper.cpp` (`ggml-large-v3-turbo-q5_0.bin`, `547.45 MiB`, CUDA) behind the same transcript contract for GPU-accelerated ZH/KO/EN transcription.
- **Acceptance criteria:**
  - Deterministic speaker clustering and timestamp alignment across `SenseVoiceSmall`, `Whisper Q5_0`, and `Pyannote 3 + CAM++` on controlled ZH/KO/EN fixtures (matching benchmark CER/WER and DER within `<= 0.5 pp`).
  - Zero cross-project leakage of speaker embeddings; bounded CPU RAM (`<= 1.0 GiB` for `sherpa-onnx`).
- **PR boundary:** Contract schema PR + native `sherpa-onnx`/`whisper.cpp` worker PR.

### Phase 4 — Khmer TTS Stage C3 Validation & `voxcpm-server-ref` Supervision
- **Depends on:** PR #82 (Khmer TTS Stages C1 & C2), `VoxPocket v6.3 Q8_0` (`983.66 MiB`) & `VoxCPM2 Q8_0` (`2515.57 MiB`).
- **Scope:**
  - Complete **Stage C3 validation** (standalone before production wiring): randomized 3-listener native Khmer listening panel, literal CER / reference-conditioning error analysis, Khmer number/currency normalization, duration alignment, GPU contention, and endurance/recovery.
  - Supervise `voxcpm-server-ref` under Kator's single-GPU job slot with idle unload timeout, health checks, and crash restart.
  - Enforce explicit user authorization for any project-local voice reference clip; verify model distribution rights before any public release.
- **Acceptance criteria:**
  - Stage C3 listening panel confirms final tier count (1 or 2 profiles) and acceptable pronunciation/prosody.
  - Endurance run (100+ sequential cues + mid-generation cancellation + worker kill/restart) completes with zero VRAM leak and clean recovery.
- **PR boundary:** Stage C3 research evidence PR, followed by supervised TTS worker PR.

### Phase 5 — Minimal Localization Editor Integration & Real-Drama End-to-End Trial
- **Depends on:** Phases 1–4 passing standalone parity and resource-budget gates; authorized real drama test footage.
- **Scope:**
  - Expose minimal, reversible localization actions in the editor UI: `Separate dialogue` (1 action, no tier selector), `Extract subtitles / transcribe`, editable `Dialogue & characters` draft table (1-click character merge, per-cue reassignment, manual overlap handling, per-character authorized TTS voice assignment), and optional SHA-256-verified model download dialog.
  - Run a full end-to-end localization trial on **authorized real drama footage** (separating dialogue, transcribing/OCR, diarizing + manual character cleanup, synthesizing Khmer dubbing, mixing with preserved M+E bed, exporting MP4) and qualify on low-profile hardware.
- **Acceptance criteria:**
  - Full workflow executes with zero production Python, preserves originals, supports undo/redo and checkpoint recovery via `film.html`, and documents real-drama quality, timing, and failure modes honestly.
- **PR boundary:** UI + command-path integration PR (following `docs/09-ux-ui-guidelines.md` and `BRAND.md`) + real-drama trial evidence PR.
