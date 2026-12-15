# Bounded Subtitle Alignment Spike (Audio-Only vs. OCR-Anchored)

Timeboxed evaluation of three audio-only subtitle alignment configurations using **only Kator's already-selected engines** (`Whisper Large v3 Turbo Q5_0` CUDA, `SenseVoiceSmall INT8` CPU, and `Pyannote 3 INT8 + CAM++` CPU — **zero new alignment model introduced**) against Kator's unrelaxed **`<= 150 ms` median** and **`<= 300 ms` p95** boundary targets.

> **Architecture boundary (ADR-D01):** Research evidence only; no production workspace dependencies, no new alignment model, and no acceptance threshold relaxation.

## 1. Corpora & Configurations Evaluated

Evaluated across **6 independently annotated multi-speaker fixtures** (`60` ground-truth turns total):
- **Original controlled drama corpus (`3` fixtures, `33` turns):** `zh_drama_3spk`, `ko_drama_3spk`, `en_drama_3spk` (`43.20 s` each, `3` speakers, `11` turns, including `0.8 s` overlap + `3.0 s` music/SFX scene cut).
- **Held-out controlled corpus (`3` fixtures, `27` turns):** `heldout_zh_3spk`, `heldout_ko_3spk`, `heldout_en_3spk` synthesized from disjoint `FLEURS` clips (`[15..23]`, zero speaker overlap with the original 3 fixtures) with `0.35–0.55 s` rapid turn gaps, `2.5 s` music/SFX scene cut, and `-26 dB` background ambience.

Three configurations:
1. **`config1_raw_whisper`:** Raw un-segmented `whisper-cli` (`ggml-large-v3-turbo-q5_0.bin`, CUDA `-oj`).
2. **`config2_vad_sensevoice`:** Speaker-agnostic speech-activity intervals extracted from existing `pyannote3_int8` (`min_duration_off=0.15 s`) + `SenseVoiceSmall` CPU transcription with exact source-offset restoration.
3. **`config3_vad_diar_token`:** Diarization-informed speaker turns (`pyannote3_int8 + 3dspeaker_campplus`, `min_duration_off=0.15 s`) + `SenseVoiceSmall` native token-level onset/offset tightening + anonymous project-local speaker labels (`same_speaker_overlaps = 0`).

## 2. Exact Median & p95 Results (Unrelaxed `<= 150 ms` / `<= 300 ms` Targets)

### Config 1 — Raw Whisper CUDA Baseline

| Fixture | Corpus | RTF | Coverage (%) | Missed | Dup | Merged | Median Err (ms) | p95 Err (ms) | Target (`<=150/<=300`) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `zh_drama_3spk` | `original_drama` | 0.0899 | 90.9 | 1 | 2 | 4 | 470.0 | 1612.0 | **FAIL** |
| `ko_drama_3spk` | `original_drama` | 0.0643 | 81.8 | 2 | 1 | 2 | 230.0 | 1674.0 | **FAIL** |
| `en_drama_3spk` | `original_drama` | 0.0603 | 18.2 | 9 | 0 | 10 | 4800.0 | 22043.0 | **FAIL** |
| `heldout_zh_3spk` | `heldout` | 0.1126 | 22.2 | 7 | 0 | 5 | 6580.0 | 9255.0 | **FAIL** |
| `heldout_ko_3spk` | `heldout` | 0.1021 | 22.2 | 7 | 0 | 7 | 3450.0 | 19243.5 | **FAIL** |
| `heldout_en_3spk` | `heldout` | 0.0537 | 33.3 | 6 | 0 | 5 | 1415.0 | 9550.0 | **FAIL** |

### Config 2 — VAD-Segmented `SenseVoiceSmall` CPU (Source-Offset Restoration)

| Fixture | Corpus | RTF | Coverage (%) | Missed | Dup | Merged | Median Err (ms) | p95 Err (ms) | Target (`<=150/<=300`) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `zh_drama_3spk` | `original_drama` | 0.1364 | 81.8 | 2 | 4 | 2 | 403.0 | 1825.0 | **FAIL** |
| `ko_drama_3spk` | `original_drama` | 0.1279 | 90.9 | 1 | 4 | 1 | 78.0 | 1519.8 | **FAIL** |
| `en_drama_3spk` | `original_drama` | 0.1350 | 100.0 | 0 | 5 | 2 | 170.0 | 1158.4 | **FAIL** |
| `heldout_zh_3spk` | `heldout` | 0.1547 | 77.8 | 2 | 0 | 2 | 103.0 | 3955.1 | **FAIL** |
| `heldout_ko_3spk` | `heldout` | 0.1220 | 44.4 | 5 | 0 | 2 | 358.0 | 3732.6 | **FAIL** |
| `heldout_en_3spk` | `heldout` | 0.0683 | 33.3 | 6 | 0 | 0 | 96.0 | 906.8 | **FAIL** |

### Config 3 — Diarization-Informed + `SenseVoiceSmall` Token-Level Alignment

| Fixture | Corpus | RTF | Coverage (%) | Missed | Dup | Merged | Median Err (ms) | p95 Err (ms) | Same-Spk Overlaps | Target (`<=150/<=300`) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `zh_drama_3spk` | `original_drama` | 0.1376 | 90.9 | 1 | 4 | 1 | 120.0 | 1228.9 | 0 | **FAIL** |
| `ko_drama_3spk` | `original_drama` | 0.1336 | 100.0 | 0 | 6 | 2 | 159.5 | 1562.2 | 0 | **FAIL** |
| `en_drama_3spk` | `original_drama` | 0.1375 | 100.0 | 0 | 8 | 1 | 445.0 | 1431.1 | 0 | **FAIL** |
| `heldout_zh_3spk` | `heldout` | 0.1489 | 88.9 | 1 | 1 | 1 | 86.5 | 1361.5 | 0 | **FAIL** |
| `heldout_ko_3spk` | `heldout` | 0.1205 | 55.6 | 4 | 0 | 1 | 192.5 | 2500.2 | 0 | **FAIL** |
| `heldout_en_3spk` | `heldout` | 0.0738 | 33.3 | 6 | 0 | 0 | 140.0 | 966.8 | 0 | **FAIL** |

- **Resource profile:** Combined Python harness startup `7.965 s` (3 SenseVoice recognizers + Pyannote + CAM++), peak harness WS `1052.7 MiB`, `0 MiB` VRAM for Config 2/3 (`0.0683–0.1547x` CPU RTF), `0` same-speaker overlap violations.

## 3. Honest Findings & Decision Recommendation

1. **Audio-only segmentation (`C2`/`C3`) dramatically outperforms raw Whisper (`C1`),** cutting median boundary error from `230–6580 ms` down to **`78–170 ms` (`C2`) / `86.5–159.5 ms` (`C3`)** on most scenes and raising original-drama coverage to **`90.9–100.0%`**.
2. **None of the three audio-only configurations pass the strict `<= 300 ms` p95 target (`906.8–3955.1 ms` p95).** Two concrete failure modes remain:
   - Pyannote's 10 s sliding-window segmentation (`pyannote3_int8`) still misses low-energy speech turns against `-26 dB` ambience (`heldout_en` `33.3%` coverage) and merges occasional overlapping/rapid turns (`merged_turns = 1–2`), inflating p95 into `1–3.9 s`.
   - `SenseVoiceSmall` CTC token timestamps do not eliminate window-level misses/merges when upstream segmentation drops or merges a turn.
3. **Hard-subbed video path (flagship Chinese short-drama workflow):** On hard-subbed footage, Kator's already-verified **`PP-OCRv6 Small` native Rust worker** (PR #94) delivers **`6.2 ms` mean start/end error (`16/16` cues, `0.00%` CER)** — orders of magnitude tighter than audio-only alignment. Using OCR cue intervals as primary timing anchors on hard-subbed drama clips solves the flagship workflow immediately without adding a new audio model.
4. **Audio-only path (no burned-in subtitles):** Because all three existing-engine configurations failed the `<= 300 ms` p95 target on both original and held-out corpora, audio-only subtitle timing should either:
   - Surface uncertain/merged boundaries for manual editor review in the draft timeline, **or**
   - Propose a narrow follow-up ADR to evaluate a dedicated lightweight VAD (`Silero VAD v5`, `~2 MiB`, MIT) + CTC forced-alignment pass if unattended `< 300 ms` p95 audio-only timing is required.

## Verification

```bash
python tools/benchmarks/speech/verify_alignment_spike.py
python -m unittest discover -s tools/benchmarks/speech -p "test_verify_alignment_spike.py" -v
```
