# Khmer TTS — Stage C3 Automated Validation & Blind Listening Pack Evidence

Standalone Stage C3 engineering validation for Kator's patched native Khmer TTS runtime (`voxcpm-server-ref.exe` with `VoxPocket v6.3 Q8_0`, `983.66 MiB`, SHA-256 `8592cfd0cb43fdd4de38d3e48a6f2865018a74e2ec90f79e0e6083ef7a7bfb70`) and preparation of the randomized 3-listener native Khmer blind listening packs.

> **Human evaluation boundary:** Automated engineering checks (100-WAV endurance, post-exit VRAM release, kill/restart recovery, normalized-text WAV synthesis, dev-workstation CPU spot-check, and blinded listening pack generation) are complete. **Human listener ratings, spoken semantic accuracy, physical `i5-8250U` CPU qualification, duration alignment, and playback/export GPU contention remain explicitly open/unmeasured — zero human ratings were fabricated.**

## 1. Original Stage C Acceptance Threshold Reconciliation

Every original measurable threshold from [stage-c-validation.md](stage-c-validation.md) is preserved and reconciled explicitly (no silent threshold relaxation):

| Acceptance Metric | Original Target | Measured Evidence | Status |
| --- | --- | --- | --- |
| Startup on SSD | `<= 5.0 s` | `1.875 s` cold start (`1.576 s` post-kill restart) | **PASS** |
| Weighted cached CUDA RTF (`v6.3` 5-step) | `<= 0.60x` | `0.5607x` across `100` sequential WAVs (`482.88 s` audio / `270.77 s` wall) | **PASS** |
| Weighted cached CUDA RTF (`v6.3` 10-step / `VoxCPM2`) | `<= 0.60x` | `0.6471x` / `0.8302x` (Stage C2) | **FAIL_REQUIRES_ADR_OR_TIER_RETIREMENT** |
| Target low-profile CPU RTF (`i5-8250U`) | `<= 4.0x` | Physical `i5-8250U` **UNMEASURED** (dev workstation 8-thread spot-check was `3.6546x`, `1.068 s` ready, `2.524 GiB` peak WS) | **UNMEASURED_TARGET_HARDWARE** |
| Low-profile `Q4_K` working set | `<= 2 GB` | Unmeasured for `v6.3 Q4_K` (dev `Q8_0` CPU peak WS was `2.524 GiB`, exceeding `2 GB`) | **UNMEASURED_REQUIRES_Q4K_OR_ADR** |
| CER regression vs. full-precision BF16/F16 | `<= 1 pp` | `+4.00 pp` (`v6.3` 10-step matched), `+3.00 pp` (`VoxCPM2` 10-step matched), `+2.67 pp` (`v6.3` 5-step vs. 10-step BF16) — step-matched rows still combine quantization with Python-vs-C++ reference-conditioning differences | **FAIL_OPEN_PENDING_NORMALIZATION_AND_LISTENING** |
| Endurance (`100` valid sequential WAVs) | `100` valid WAVs | `100/100` valid finite non-silent WAVs; peak VRAM `2965 MiB`, peak WS `0.894 GiB` | **PASS** |
| Crashes, OOMs, and orphan workers | `0` | `crashes=0`, `ooms=0`, `orphans=0` (including forceful kill/restart test) | **PASS** |
| Post-exit GPU VRAM release | Full release on exit | `0 MiB` before -> `2001 MiB` active -> `0 MiB` after exit (`2001 MiB` released) | **PASS** |
| Native Khmer blind listening panel | `3` native listeners | `108`-WAV profile pack + `72`-WAV BF16-vs-Q8 pack prepared with full rubric; ratings pending | **PENDING_HUMAN_PANEL** |
| Khmer number/currency semantic accuracy | Human verification | `6/6` normalized cues synthesized valid WAVs; spoken semantic correctness pending human review | **SYNTH_VALID_SEMANTIC_PENDING** |
| Duration alignment | Target cue windows | Unmeasured | **UNMEASURED** |
| Playback/export GPU contention | Coexistence verified | Unmeasured (standalone VRAM `2965 MiB` on `8192 MiB` GPU) | **UNMEASURED** |

## 2. Full-Precision BF16 Reference vs. Stock-vs-Patched CER Distinction

Previous Stage C2 measurements must be separated cleanly into (a) **full-precision BF16 vs. native Q8** comparisons and (b) **stock vs. patched reference-only native server** deltas:

| Configuration | BF16 Ref CER (%) | Native Q8 CER (%) | Diff vs. BF16 (pp) | Step-Matched / Quantization Isolation |
| --- | ---: | ---: | ---: | --- |
| `VoxPocket v6.3` 5-step Q8 | 13.11 | 15.78 | +2.67 | Not step-matched (5-step vs. 10-step BF16) and not isolated quantization |
| `VoxPocket v6.3` 10-step Q8 | 13.11 | 17.11 | +4.00 | Step-matched (10-step), **not** isolated quantization (Python vs. C++ conditioning/silence-trimming differ); exceeds `<= 1 pp` target |
| `VoxCPM2` 10-step Q8 | 10.56 | 13.56 | +3.00 | Step-matched (10-step), **not** isolated quantization (Python vs. C++ conditioning/silence-trimming differ); exceeds `<= 1 pp` target |

- **Conditioning-pipeline caveat:** Even when inference step counts match (`10` steps), comparing the Python BF16 reference against native `voxcpm.cpp` Q8 does not fully isolate weight quantization from runtime and reference-conditioning pipeline differences (notably reference-audio silence trimming).
- Separately, switching from the stock native server to the patched reference-only server shifted literal CER by `+6.11 pp` (`9.67% -> 15.78%` on `v6.3` 5-step) and `+2.55 pp` (`14.56% -> 17.11%` on `v6.3` 10-step) — those are server-conditioning deltas, **not** full-precision quantization regressions.

## 3. Endurance (100 Sequential WAVs), Post-Exit VRAM & Recovery

`VoxPocket v6.3 Q8_0` (5 steps, CUDA, `voxcpm-server-ref.exe`) generated `100` sequential valid WAVs (`482.88 s` audio in `270.77 s` wall -> **`0.5607x` weighted cached CUDA RTF**):

| Checkpoint | Device VRAM (`nvidia-smi`, MiB) | Resident Host WS (GiB) |
| --- | ---: | ---: |
| Cue 1 | 2125 | 0.694 |
| Cue 25 | 2841 | 0.700 |
| Cue 50 | 2933 | 0.702 |
| Cue 75 | 2903 | 0.703 |
| Cue 100 | 2965 | 0.703 |

- **VRAM behavior & post-exit release:** While device VRAM rose from `2125 MiB` (Cue 1) to `2965 MiB` (Cue 100) during sustained synthesis (stabilizing around `2841–2965 MiB` from Cue 25 onward), terminating `voxcpm-server-ref.exe` released **100% of GPU memory** (`0 MiB` before -> `2001 MiB` active -> `0 MiB` after exit).
- **Kill & Restart Recovery:** Forceful `proc.kill()` left **`0` orphan workers**; clean restart succeeded in **`1.576 s`** and synthesized a valid `2.560 s` verification WAV in **`1.548 s`** (`recovery_check.passed = true`).

## 4. Khmer Number & Currency Normalization Synthesis (6 Cues)

Valid WAV generation verified on `woman-1` (`voxcpm-server-ref.exe`, 5 steps, CUDA); **spoken semantic accuracy remains pending native human review**:

| Case ID | Raw Input | Normalized Khmer Text | Audio (s) | Wall (s) | RTF | Valid WAV |
| --- | --- | --- | ---: | ---: | ---: | --- |
| `usd` | `$12.50` | តម្លៃដប់ពីរដុល្លារហាសិបសេន។ | 2.080 | 1.235 | 0.5935 | true |
| `riel` | `5000 រៀល` | ថ្លៃប្រាំពាន់រៀល។ | 1.280 | 0.876 | 0.6841 | true |
| `year` | `2026` | នៅឆ្នាំពីរពាន់ម្ភៃប្រាំមួយ។ | 1.920 | 1.206 | 0.6281 | true |
| `time` | `3:30` | ជួបគ្នានៅម៉ោងបីសាមសិបនាទី។ | 2.080 | 1.290 | 0.6202 | true |
| `percent` | `50%` | បញ្ចុះតម្លៃហាសិបភាគរយ។ | 2.080 | 1.217 | 0.5850 | true |
| `khmer_digits` | `១២៣៤` | លេខមួយពាន់ពីររយសាមសិបបួន។ | 2.080 | 1.210 | 0.5815 | true |

## 5. Blinded 3-Listener Native Khmer Listening Packs (Full Original Rubric)

Two separate randomized packs are prepared locally outside Git with blank CSV scoring sheets covering the **full original listening rubric** (`speaker_match_1_to_5`, `intelligibility_1_to_5`, `semantic_accuracy_1_to_5`, `artifacts_1_to_5`, `naturalness_1_to_5`, `emotion_match_1_to_5`, `preferred_sample`, `notes`):

1. **Deployment Profile Comparison Pack (`108` WAVs):** `3` listeners × `12` cues × `3` profiles (`v63_5step`, `v63_10step`, `voxcpm2_10step`), `blind_key.json` SHA-256 `f7fe0a41ef6a3675d22d7afbcabe24f1d116f9b97fd22c2c5cccc2d728f7844f`.
2. **Matched Full-Precision Reference Pack (`72` WAVs):** `3` listeners × `12` cues × `2` matched 10-step outputs (`v63_bf16_10step_ref` vs. `v63_q8_10step_native`), `blind_key.json` SHA-256 `4eb298dd7234fcb471f78083f6904813cf082e8c869c2a89c0eaa7886473dea0`.
- **Status:** **`pending-native-khmer-panel`** (zero human ratings fabricated).

## Verification

```bash
python tools/benchmarks/voxpocket/verify_stage_c3.py
python -m unittest discover -s tools/benchmarks/voxpocket -p "test_verify_stage_c3.py" -v
```
