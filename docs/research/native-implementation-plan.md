# Kator — Native AI Worker Implementation Readiness Plan

Phased implementation plan to transition Kator's validated research candidates (see [ai-stack-architecture.md](ai-stack-architecture.md)) into Python-free native workers integrated with Kator's **planned post-Phase-0 Rust/Tauri foundation** (process supervision, revision-aware command path, and project-local media architecture).

> **Standalone AI Feasibility Research Status: CLOSED (2026-12-15).** Broad model discovery and standalone engine optimization are closed and the model inventory is **frozen** (no new model packages or runtime families approved). All five core localization capabilities have demonstrated Python-free native feasibility outside the 4-package Phase 0 workspace (PRs #92, #93, #94, #95, #97). Remaining work focuses on human/real-media validation (Khmer listening panel, authorized real-drama trial, physical low-profile hardware) and product delivery (independent Gate 6 acceptance -> Tauri/Rust desktop foundation).

**Architecture & sequencing boundary (ADR-D01 authoritative):**
- **Research closure vs. product Phase 0:** Standalone AI feasibility closure is strictly independent of Kator's existing **product Phase 0 and Gates 1–6** (`docs/launch-checklist.md`). Per **ADR-D01**, production Rust/Tauri workspace integration follows product Phase 0 acceptance. Until Gate 6 closes, all native AI workers remain **isolated standalone feasibility crates** outside the 4-package TypeScript workspace (`apps/*`, `packages/*`).

## Subtitle-Source Selection Decision (OCR-First)

Based on the bounded subtitle alignment spike ([subtitle-alignment/README.md](subtitle-alignment/README.md)), where all three audio-only configurations failed the unrelaxed `<= 300 ms` p95 boundary target (`0/6` fixtures passing; best p95 `906.8 ms`), Kator adopts an **OCR-first subtitle-source hierarchy**:

1. **Priority 1 — Validated embedded or external text subtitles (`SRT`, `ASS`, `VTT`):** Inspect and validate existing subtitle streams/files first.
2. **Priority 2 — Burned-in subtitle OCR (`PP-OCRv6 Small`, CPU):** Extract visible subtitle text and on-screen timing anchors (`6.2 ms` mean error on the 44 s controlled corpus; real-drama validation pending). **Caveat:** OCR display intervals reflect visual on-screen subtitle timing, **not** exact spoken-word boundaries for dubbing.
3. **Priority 3 — Audio-only transcription drafts (`SenseVoiceSmall` CPU / `Whisper Large v3 Turbo Q5_0` CUDA + `Pyannote 3 + CAM++` diarization):** Generate an editable draft and explicitly flag uncertain or merged boundaries for manual editor correction.

- Use ASR and diarization as corroborating evidence alongside OCR where useful, keeping every cue and boundary editable in the single transcript draft.
- **Deferred alignment models:** `Silero VAD` and dedicated forced-alignment models are **explicitly deferred** unless real-drama localization trials demonstrate that audio-only timing is a significant user bottleneck justifying a narrow ADR.

## Consolidated Research Readiness & Open Acceptance Gates

| Capability | Pinned Candidate | Native Feasibility | Remaining Open Acceptance Requirements |
| --- | --- | --- | --- |
| Audio separation | `HTDemucs FP32 ONNX` (`319.97 MiB`, MIT) | **Demonstrated** (PR #92 merged) | Cold first-chunk cancel (`1.033 s` vs `< 1.0 s`), abrupt publish-crash caller reconciliation, physical low-profile hardware |
| Chinese subtitle OCR | `PP-OCRv6 Small` (`29.60 MiB`, Apache-2.0) | **Demonstrated** (PR #94 merged) | Real-world wild drama footage (stylized fonts, watermarks), physical low-profile hardware |
| Multilingual ASR (CPU/GPU) | `SenseVoiceSmall INT8` CPU / `Whisper Turbo Q5_0` CUDA | **Demonstrated** (PR #95) | `SenseVoice` ZH CER `+0.92 pp` delta vs PR #84 (`> 0.5 pp`), physical low-profile hardware, FunASR v1.1 redistribution review |
| Speaker diarization | `Pyannote 3 INT8 + CAM++` (`28.44 MiB`, CPU) | **Demonstrated** (PR #95) | Real-drama footage validation, manual character-merge/reassignment UX |
| Audio-only subtitle alignment | Existing engines only | **Unqualified / Failed** (PR #97) | `0/6` pass `<= 300 ms` p95; OCR-first adopted; Silero VAD / forced alignment deferred |
| Khmer TTS | `VoxPocket v6.3 Q8_0` / `VoxCPM2 Q8_0` | **Partial Stage C3** (PR #93 merged) | **Failed speed/CER criteria retained:** `v6.3` 10-step (`0.6471x`) and `VoxCPM2` (`0.8302x`) miss `<= 0.60x` CUDA RTF; step-matched BF16-vs-Q8 CER (`+4.00 pp` / `+3.00 pp`) exceeds `<= 1 pp` (non-isolated runtime/conditioning). **Pending:** 3-listener native Khmer blind panel, semantic accuracy, duration alignment, playback/export GPU contention, physical `i5-8250U` / `Q4_K` check, distribution rights clearance |
| Production integration | Rust / Tauri desktop foundation | **Post-Phase-0** (ADR-D01) | Independent Gate 6 acceptance, home-server research archive backups, authorized real-drama end-to-end trial |

**Constraints (non-negotiable):**
- Zero production Python or PyTorch dependencies.
- Do **not** scaffold the production Rust/Tauri package tree or add native dependencies to `apps/*` / `packages/*` before product Phase 0 exit; once post-Phase 0 Tauri integration begins, reuse Kator's supervision, cancellation, and media-asset boundaries without introducing a general-purpose AI orchestration framework, database, plugin framework, or separate worker protocol per model.
- All persistent timeline edits pass through Kator's revision-aware validated command path (reversible, no silent stale writes, no locked-property overwrites, originals preserved untouched).
- All generated stems, transcripts, OCR cues, speaker clusters, and authorized voice references remain **private and project-local**; no undisclosed outbound network requests.
- Existing Phase 0 launch gates and Stage C acceptance thresholds remain unchanged unless explicitly amended via an approved ADR.

## Shared Native Worker Contract (Cross-Cutting)

Every native worker binary or in-process Rust library adheres to one minimal contract:

1. **Optional model provisioning:** Models are downloaded only on explicit user action into an application-managed model cache, verified against pinned **64-hex SHA-256** checksums (every required artifact, including `tokens.txt` and det+rec pairs) before first load. Missing or corrupted artifacts fail fast with actionable recovery UI.
2. **GPU worker residency, memory release & coexistence:** Serialization of inference alone is insufficient if multiple heavy models remain resident in VRAM (`HTDemucs` `~2.16 GiB`, `Whisper Q5_0` `~1.03 GiB`, `VoxPocket v6.3` `~5.45 GiB`, `VoxCPM2` `~6.03 GiB` standalone). The single heavy-GPU job slot enforces:
   - **Queue -> check available VRAM -> unload/release any incompatible resident heavy GPU worker -> verify VRAM reclaimed -> execute -> publish verified output.**
   - Measure GPU coexistence with timeline playback, hardware video decoding, and FFmpeg export.
   - CPU-only workers (`SenseVoiceSmall`, `PP-OCRv6 Small`, `Pyannote 3 + CAM++`) enforce explicit thread caps.
3. **Observable, bounded, cancellable CPU fallback:** Automatic CPU fallback on GPU initialization failure or OOM must **never** silently conceal GPU errors. Fallback must emit an explicit structured warning/status event, enforce a bounded wall-clock/chunk budget, and remain immediately cancellable by the user.
4. **Cooperative cancellation & crash recovery:** Every long-running job polls cancellation between fixed chunks (audio chunks, frame batches, TTS cues), cleans up partial staging files on abort/crash, and never leaves partial accepted mutations in `film.html`.
5. **Early low-profile hardware qualification:** Qualify individual native workers on low-profile hardware (CPU-only / constrained RAM / integrated GPU) as each worker completes in Phases 1–4 rather than deferring all hardware qualification to Phase 5.

## Parallel Delivery Sequence & PR Boundaries

Standalone native feasibility (PRs #82, #89, #90, #91, #92, #93, #94, #95, #97) is merged on `main`; **home-server mirroring of local research archives remains pending manual operator sync**. Post-Phase-0 production integration proceeds in parallel tracks before converging in **Phase 5**:

- **Track A — Native Media AI:** Phase 1 (`HTDemucs` DSP parity & worker) -> Phase 2 (`PP-OCRv6` native OCR worker)
- **Track B — Speech AI:** Phase 3 (`ASR` & `Diarization` contracts + shared `sherpa-onnx` / `whisper.cpp` workers) || Phase 4 (`Khmer TTS` Stage C3 validation & `voxcpm-server-ref` supervision)
- **Convergence:** Phase 5 (Minimal reversible editor integration & authorized real-drama end-to-end trial)

### Phase 1 — HTDemucs Native DSP Parity & Separation Worker (`Separate dialogue`, Track A) — *Standalone Feasibility Merged (PR #92)*
- **Depends on:** [native-onnx-spike.md](audio-separation/native-onnx-spike.md), [rust-worker-feasibility.md](audio-separation/rust-worker-feasibility.md), `hdemucs_high_fp32.onnx` (`319.97 MiB`, MIT).
- **Status:** Historical `0.0876–1.1020 dB` M+E drift **resolved** against deterministic PyTorch CPU FP32 (`0.00003–0.00246 dB` across all 7 fixtures, PR #92). Standalone O(1)-streaming Rust worker (`kator-htdemucs-worker`) demonstrated `1.232 GiB` flat Host WS across 1/10/30 min stereo (`2.55 s/min` sustained GPU) and `0.575 s` steady-state cancel (`1.033 s` cold first-chunk cancel miss and abrupt publish-crash caller reconciliation preserved open).
- **Remaining before production integration:** Physical low-profile hardware qualification, automatic bypass when imported media already provides discrete dialogue and M+E tracks, and post-Phase-0 Tauri supervision wiring.

### Phase 2 — PP-OCRv6 Small Native Subtitle Extraction Worker (Track A)
- **Depends on:** [subtitle-ocr/README.md](subtitle-ocr/README.md), `PP-OCRv6 Small` det+rec ONNX (`29.60 MiB`, Apache-2.0), shared `ort` dependency from Phase 1.
- **Scope:**
  - Port 10 FPS ROI change detection (`t = 2.0` MAD threshold), DBNet box post-processing, CTC decoding, and temporal cue deduplication into native Rust + `ort` CPU.
  - Emit structured subtitle cue JSON (`start_ms`, `end_ms`, `text`, `confidence`) with exact millisecond timestamps.
- **Acceptance criteria:**
  - Matches reference `tools/benchmarks/ocr/extract_and_score.py` on the 44 s controlled Chinese corpus (`16/16` cues, `100%` precision/recall, `<= 0.5%` CER, `<= 20 s/min` CPU, `0` VRAM).
  - Cooperative cancellation, zero leaked frame buffers, and low-profile CPU RAM/throughput qualification.
- **PR boundary:** Standalone native OCR module + deterministic parity test suite.

### Phase 3 — Shared `sherpa-onnx` Worker (CPU ASR + Diarization) & `whisper.cpp` Timestamp Contract (Track B)
- **Depends on:** [multilingual-asr/README.md](multilingual-asr/README.md), [speaker-diarization/README.md](speaker-diarization/README.md).
- **Scope:**
  - Define one canonical **Transcript & Speaker Draft Schema** in `packages/contracts` (`Cue { id, start_ms, end_ms, text, lang, speaker_id }`, `Speaker { id, display_label, voice_ref_asset_id }`) — strictly anonymous, project-local speaker IDs (`SPEAKER_00`, ...).
  - Integrate one shared native `sherpa-onnx` worker supporting both `SenseVoiceSmall INT8` (`228.45 MiB` incl. `tokens.txt`; `FunASR Model License v1.1` redistribution review tracked as release gate) and `Pyannote 3 INT8 + CAM++` (`28.44 MiB`, original mixed audio provisional default with manual separated-audio option; never auto-run twice).
  - Wrap `whisper.cpp` (`ggml-large-v3-turbo-q5_0.bin`, `547.45 MiB`, CUDA) behind the same transcript contract for GPU-accelerated ZH/KO/EN transcription.
- **Acceptance criteria:**
  - **ASR timestamp accuracy:** monotonic millisecond timestamps (`0 <= start_ms < end_ms`), zero overlapping same-speaker cues, median cue boundary error `<= 150 ms` and p95 boundary error `<= 300 ms` against reference alignments on controlled ZH/KO/EN fixtures (plus `0 ms` and `250 ms` collar DER logged for diarization).
  - Matches benchmark CER/WER and DER within `<= 0.5 pp`; zero cross-project leakage of speaker embeddings; bounded CPU RAM (`<= 1.0 GiB` for `sherpa-onnx`) and low-profile CPU qualification.
- **PR boundary:** Contract schema PR + native `sherpa-onnx`/`whisper.cpp` worker PR.

### Phase 4 — Khmer TTS Stage C3 Validation & `voxcpm-server-ref` Supervision (Track B)
- **Depends on:** PR #82 merged onto `main`, [stage-c-validation.md](voxpocket-khmer/stage-c-validation.md), `VoxPocket v6.3 Q8_0` (`983.66 MiB`) & `VoxCPM2 Q8_0` (`2515.57 MiB`).
- **Scope:**
  - Complete **Stage C3 validation** independently of Track A: randomized 3-listener native Khmer blind panel, per-cue reference-only literal CER analysis, Khmer number/currency normalization, duration alignment, GPU contention, endurance, and recovery.
  - Supervise `voxcpm-server-ref` under Kator's single-GPU job slot with explicit VRAM release before admitting other heavy GPU workers, idle unload timeout, health checks, and crash restart.
  - Enforce explicit user authorization for any project-local voice reference clip; verify model distribution rights before any public release.
- **Original Stage C acceptance thresholds (preserved — no silent relaxation):**
  - Stage C3 must explicitly record **pass / fail / unmeasured / ADR-amendment-required** for every original threshold:
    - Startup on SSD: **`<= 5 s`**
    - Weighted cached CUDA RTF: **`<= 0.60x`** (note: `VoxPocket v6.3` 5-step passes at `0.5303x`; 10-step `0.6471x` and `VoxCPM2` `0.8302x` miss this original target and must be reconciled explicitly)
    - Target CPU RTF: **`<= 4.0x`** (currently unmeasured for `Q8_0`-only next-gen checkpoints — must be measured or explicitly reconciled via ADR)
    - Low-profile `Q4_K` working set: **`<= 2 GB`** (not yet qualified for `Q8_0`-only profiles — do **not** silently drop this requirement; record unmeasured/fail or propose narrow ADR)
    - CER regression vs. F16: **`<= 1 pp`** (investigate reference-only literal CER delta via per-cue analysis + listening panel)
    - Endurance: **`100` valid sequential WAVs** with **`0` crashes, `0` OOMs, and `0` orphan workers**
    - Human listening: **`3` native Khmer listeners** (randomized blind panel resolving final tier count)
- **PR boundary:** Stage C3 research evidence PR, followed by supervised TTS worker PR.

### Phase 5 — Minimal Localization Editor Integration & Real-Drama End-to-End Trial
- **Depends on:** Product Phase 0 Gate 6 acceptance, post-Phase-0 Tauri/Rust foundation, standalone worker readiness for the selected path, and authorized real drama test footage. **Unqualified audio-only subtitle alignment (PR #97) does not block validation of the OCR-first or embedded-subtitle localization path.**
- **Scope:**
  - Expose minimal, reversible localization actions in the editor UI: `Separate dialogue` (1 action, no tier selector), `Extract subtitles / transcribe`, editable `Dialogue & characters` draft table (1-click character merge, per-cue reassignment, manual overlap handling, per-character authorized TTS voice assignment), and optional SHA-256-verified model download dialog.
  - Run a full end-to-end localization trial on **authorized real drama footage** (separating dialogue, transcribing/OCR, diarizing + manual character cleanup, synthesizing Khmer dubbing, mixing with preserved M+E bed, exporting MP4).
- **Acceptance criteria:**
  - Full workflow executes with zero production Python, preserves originals, supports undo/redo and checkpoint recovery via `film.html`, passes GPU coexistence tests with playback/hwdec/export, and documents real-drama quality, timing, and failure modes honestly.
- **PR boundary:** UI + command-path integration PR (following `docs/09-ux-ui-guidelines.md` and `BRAND.md`) + real-drama trial evidence PR.
