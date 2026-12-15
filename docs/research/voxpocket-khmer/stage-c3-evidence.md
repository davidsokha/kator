# Khmer TTS — Stage C3 Automated Validation & Blind Listening Pack Evidence

Standalone Stage C3 engineering validation for Kator's patched native Khmer TTS runtime (`voxcpm-server-ref.exe` with `VoxPocket v6.3 Q8_0`, `983.66 MiB`, SHA-256 `8592cfd0cb43fdd4de38d3e48a6f2865018a74e2ec90f79e0e6083ef7a7bfb70`) and preparation of the randomized 3-listener native Khmer blind listening pack.

> **Human evaluation boundary:** All automated engineering checks (100-WAV endurance, kill/restart recovery, number/currency normalization synthesis, CPU RTF spot-check, and 108-WAV blind listening pack generation) are complete. **Human listener ratings are explicitly `PENDING_HUMAN_PANEL` — zero human ratings were fabricated.**

## 1. Original Stage C Acceptance Threshold Reconciliation

Every original measurable threshold from [stage-c-validation.md](stage-c-validation.md) is preserved and reconciled explicitly (no silent threshold relaxation):

| Acceptance Metric | Original Target | Measured Evidence | Status |
| --- | --- | --- | --- |
| Startup on SSD | `<= 5.0 s` | `1.875 s` cold start (`1.576 s` post-kill restart) | **PASS** |
| Weighted cached CUDA RTF (`v6.3` 5-step) | `<= 0.60x` | `0.5607x` across `100` sequential WAVs (`482.88 s` audio / `270.77 s` wall) | **PASS** |
| Weighted cached CUDA RTF (`v6.3` 10-step / `VoxCPM2`) | `<= 0.60x` | `0.6471x` / `0.8302x` (Stage C2) | **FAIL_REQUIRES_ADR_OR_TIER_RETIREMENT** |
| Target CPU RTF (`Q8_0` 5-step, 8 threads) | `<= 4.0x` | `3.6546x` (2-cue spot-check, `1.068 s` ready, `2.524 GiB` peak WS) | **PASS_SPOT_CHECK** |
| Low-profile `Q4_K` working set | `<= 2 GB` | Unmeasured for `v6.3 Q4_K` (`Q8_0` CPU peak WS was `2.524 GiB`, exceeding `2 GB`) | **UNMEASURED_REQUIRES_Q4K_OR_ADR** |
| CER regression vs. F16 | `<= 1 pp` | `+6.11 pp` (5-step) / `+2.55 pp` (10-step) literal CER under reference-only conditioning | **OPEN_PENDING_NORMALIZED_CER_AND_LISTENING** |
| Endurance (`100` valid sequential WAVs) | `100` valid WAVs | `100/100` valid finite non-silent WAVs; peak VRAM `2965 MiB`, peak WS `0.894 GiB` | **PASS** |
| Crashes, OOMs, and orphan workers | `0` | `crashes=0`, `ooms=0`, `orphans=0` (including forceful kill/restart test) | **PASS** |
| Native Khmer blind listening panel | `3` native listeners | `108` blinded WAVs + blank CSV scoring forms prepared; ratings pending | **PENDING_HUMAN_PANEL** |
| Playback/export GPU contention | Coexistence verified | Unmeasured (standalone VRAM `2965 MiB` on `8192 MiB` GPU) | **UNMEASURED** |

## 2. Endurance (100 Sequential WAVs) & Stability Checkpoints

`VoxPocket v6.3 Q8_0` (5 steps, CUDA, `voxcpm-server-ref.exe`) generated `100` sequential valid WAVs (`482.88 s` audio in `270.77 s` wall -> **`0.5607x` weighted cached CUDA RTF**) with flat memory across the entire run:

| Checkpoint | Device VRAM (`nvidia-smi`, MiB) | Resident Host WS (GiB) |
| --- | ---: | ---: |
| Cue 1 | 2125 | 0.694 |
| Cue 25 | 2841 | 0.700 |
| Cue 50 | 2933 | 0.702 |
| Cue 75 | 2903 | 0.703 |
| Cue 100 | 2965 | 0.703 |

- **Kill & Restart Recovery:** Forceful `proc.kill()` left **`0` orphan workers**; clean restart succeeded in **`1.576 s`** and synthesized a valid `2.560 s` verification WAV in `1.630 s` (`recovery_check.passed = true`).

## 3. Khmer Number & Currency Normalization Synthesis (6 Cues)

Deterministic normalized Khmer strings synthesized cleanly on `woman-1` (`voxcpm-server-ref.exe`, 5 steps, CUDA):

| Case ID | Raw Input | Normalized Khmer Text | Audio (s) | Wall (s) | RTF | Valid |
| --- | --- | --- | ---: | ---: | ---: | --- |
| `usd` | `$12.50` | តម្លៃដប់ពីរដុល្លារហាសិបសេន។ | 2.080 | 1.235 | 0.5935 | true |
| `riel` | `5000 រៀល` | ថ្លៃប្រាំពាន់រៀល។ | 1.280 | 0.876 | 0.6841 | true |
| `year` | `2026` | នៅឆ្នាំពីរពាន់ម្ភៃប្រាំមួយ។ | 1.920 | 1.206 | 0.6281 | true |
| `time` | `3:30` | ជួបគ្នានៅម៉ោងបីសាមសិបនាទី។ | 2.080 | 1.290 | 0.6202 | true |
| `percent` | `50%` | បញ្ចុះតម្លៃហាសិបភាគរយ។ | 2.080 | 1.217 | 0.5850 | true |
| `khmer_digits` | `១២៣៤` | លេខមួយពាន់ពីររយសាមសិបបួន។ | 2.080 | 1.210 | 0.5815 | true |

## 4. Randomized 3-Listener Native Khmer Blind Listening Pack (Ready for Human Panel)

- **Scope:** `3` native Khmer listeners × `12` cues × `3` provisional profiles (`v63_5step`, `v63_10step`, `voxcpm2_10step`) = **`108` blinded WAVs**, randomized `A/B/C` per cue per listener.
- **Provenance:** Separate `blind_key.json` archived locally outside Git (SHA-256 `f7fe0a41ef6a3675d22d7afbcabe24f1d116f9b97fd22c2c5cccc2d728f7844f`) alongside blank per-listener CSV scoring forms (`naturalness_1_to_5`, `pronunciation_1_to_5`, `emotion_match_1_to_5`, `preferred_sample_A_B_C`, `notes`).
- **Status:** **`pending-native-khmer-panel`** — required before deciding whether to retain `v63_10step` / `voxcpm2_10step` alongside `v63_5step`.

## Verification

```bash
python tools/benchmarks/voxpocket/verify_stage_c3.py
python -m unittest discover -s tools/benchmarks/voxpocket -p "test_verify_stage_c3.py" -v
```
