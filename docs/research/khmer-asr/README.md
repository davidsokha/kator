# Khmer ASR → Usable Subtitles Research & Qualification Charter

**Status:** Research & qualification charter opened (2026-12-21). **No production Khmer ASR model is selected yet**, and **none of the targets below are achieved results.**

Khmer automatic subtitles are prioritized as **P0** ahead of additional TTS models, hosted AI inference, and advanced editing features. Having `whisper.cpp` and `SenseVoiceSmall` integrated does not mean Kator produces sufficiently accurate or readable Khmer subtitles; the goal is **minimizing manual correction time**, not merely outputting raw text.

Related research already in this repository:
- [Multilingual ASR benchmark (`zh`/`ko`/`en` + earlier Khmer audit)](../multilingual-asr/README.md)
- [Subtitle alignment spike](../subtitle-alignment/README.md)
- [GPU backend feasibility (CPU, Vulkan, CUDA)](../gpu-backends/README.md)
- [VoxPocket Khmer research & license review](../voxpocket-khmer/README.md)

---

## 1. Revised Kator priorities

| Priority | Feature |
| --- | --- |
| **P0** | Khmer ASR → usable automatic subtitles |
| **P0** | Windows alpha stability |
| **P0** | Gate 6 qualification |
| **P1** | Khmer dubbing and voice quality |
| **P1** | Subtitle translation |
| **P1** | Editing usability |
| **P2** | Automatic speaker diarization |
| **P2** | Kator-hosted AI |

---

## 2. Target user workflow

1. **Import Khmer video or audio** (originals remain read-only).
2. **Khmer speech recognition** — voice activity detection (VAD), transcription, and timestamps, reusing Kator's existing `whisper.cpp` (`b5907`, CPU + Vulkan) runtime wherever possible instead of introducing a second inference engine unnecessarily.
3. **Subtitle refinement** — Unicode normalization, spelling/punctuation hygiene, grapheme-safe phrase segmentation, timing cleanup, and line wrapping.
4. **Review and correct** — editable text, per-line audio preview, and timeline synchronization inside the existing Transcript / Subtitles workflow.
5. **Usable subtitles** — timeline captions, `.srt` export, and burned-in video subtitles (with pinned Khmer font shaping).

Optional post-pass: a consent-gated AI proofreading step using Kator's existing Codex or Claude integration to improve spelling and readability, with explicit safeguards against altering meaning.

---

## 3. Preliminary model shortlist & initial license/runtime screening

> Preliminary metadata gathered 2026-12-21 from Hugging Face search results and Kator's prior [multilingual ASR audit](../multilingual-asr/README.md). **No Khmer model has been newly benchmarked here.** Pin exact commit SHAs, SHA-256 hashes, dataset inheritance, and full license review before distributing or recommending any weights.

| Candidate | Architecture / Runtime | Reported License (verify card + training data) | Status & Fit |
| --- | --- | --- | --- |
| **`openai/whisper-large-v3`** | Whisper (`whisper.cpp` GGML, CPU/Vulkan) | MIT | **Quality baseline.** Reuses existing `whisper.cpp` runtime; test quantized `Q5_0`/`Q8_0` conversion. |
| **`openai/whisper-large-v3-turbo`** | Whisper (`whisper.cpp` GGML, CPU/Vulkan) | MIT *(already integrated at `Q5_0`)* | **Speed baseline.** Pruned decoder (4 layers vs 32) is much faster, but accuracy drop on low-resource Khmer must be measured vs full Large V3. |
| **`metythorn/whisper-large-v3`** | Whisper Large V3 fine-tune (convert to GGML for `whisper.cpp`) | MIT *(per HF listing; verify training data)* | **High-priority candidate.** Needs exact revision pin, license/data provenance review, GGML conversion check, and matched benchmark. |
| **`seanghay/whisper-small-khmer-v2`** | Whisper Small fine-tune (convert to GGML for `whisper.cpp`) | Apache-2.0 *(per HF listing; verify training data)* | **Lightweight/CPU candidate.** Worth testing speed/accuracy trade-off on CPU-only machines. |
| **`Tnaot/whisper-large-v3-khmer-ct2`** | CTranslate2 conversion of Khmer Large V3 | Apache-2.0 *(per HF listing; check upstream weights + data)* | **Reference / conversion source.** Check upstream provenance before comparing; `whisper.cpp` GGML remains preferred runtime. |
| **`metythorn/whisper-large-v3-turbo-mixed-20eps-clean-text-197k`** | Whisper Large V3 Turbo fine-tune | MIT *(prior audit @ `bd43b9837a34`)* | **Low priority.** Prior internal `FLEURS km_kh` check measured `32.85%` CER (`0.215×` RTF) — worse than `seanghay/Qwen3-ASR-0.6B-Khmer` v1 (`23.07%` CER). |
| **`seanghay/Qwen3-ASR-0.6B-Khmer-v4`** | Qwen3-ASR (non-`whisper.cpp` runtime) | Apache-2.0 *(manual-gated `403` @ `595b075fba55`)* | **Research comparison only** if legitimate access is granted; requires separate runtime and forced aligner. |
| **Meta MMS-1B-all (`khm`)** | Wav2Vec2 + adapter *(not `whisper.cpp`-compatible)* | **CC-BY-NC 4.0 (NonCommercial)** | **Comparison only.** Incompatible with GGML/`whisper.cpp` and restricted from commercial distribution. |
| **Google USM / Chirp** | Cloud API | Proprietary commercial API | **Cloud quality reference only** (consent-gated; not offline, never bundled). |
| **`SenseVoiceSmall` INT8** | `sherpa-onnx` | FunASR Open Source License v1.1 | **Excluded for Khmer.** Officially supports only `zh`, `yue`, `en`, `ja`, and `ko` — no Khmer. |
| **`muyleanging/Sota-ASR-Khmer-26M-ONNX`** | ONNX (`290 MB`) | `sota-preview` *(auto-gated `403`, commercial/redistribution restricted)* | **Hold** pending written license clarification. |
| **`nphearum/PsarAI-Whisper-Turbo-Asia`** | Whisper Turbo fine-tune | **CC-BY-NC 4.0 (NonCommercial)** | **Excluded** from commercial distribution. |
| **`Vira21/Whisper-large-v3-turbo-khmer-V3`** | Whisper Turbo fine-tune | Undeclared | **Hold** until license is declared. |

---

## 4. Subtitle quality requirements (beyond raw CER)

Raw Khmer ASR output frequently arrives as an unbroken run of syllables with inconsistent spacing, missing punctuation, and mid-word splits:

```text
Raw ASR (illustrative):
ថ្ងៃនេះយើងនឹងមកនិយាយអំពីរបៀបកាត់តវីដេអូដោយប្រើកម្មវិធីថ្មីមួយ

Desired subtitles (illustrative):
00:00:00.000 — 00:00:03.200
ថ្ងៃនេះ យើងនឹងមកនិយាយអំពី

00:00:03.200 — 00:00:06.500
របៀបកាត់តវីដេអូដោយប្រើកម្មវិធីថ្មីមួយ។
```

The refinement stage must explicitly handle:
- **Unicode normalization** (consistent NFC ordering, stripping stray control characters while preserving intentional ZWSP `U+200B` where needed).
- **Zero broken Khmer graphemes** (never split base consonant + coeng `U+17D2` + subscript + vowel/diacritic across lines or cues; segment on extended grapheme clusters / phrase boundaries).
- **Phrase segmentation & natural line wrapping** (respect reading speed, max line length, and safe margins; avoid arbitrary mid-word spaces).
- **Punctuation & numeral normalization** (consistent Khmer/Arabic numerals and sentence-ending `។`).
- **Mixed Khmer–English speech** (preserve Latin technical terms/brand names cleanly).
- **Silence / hallucination gating** (suppress ASR output during verified silence intervals; prevent repetition loops).
- **Optional AI proofreading pass** (consent-gated Codex/Claude call; preserve cue IDs/timings and refuse meaning changes).

---

## 5. Evaluation corpus (60 minutes of Cambodian content)

Do not rely solely on clean academic read-speech benchmarks (e.g. `FLEURS km_kh`). Evaluate on real Cambodian audio:

| Test category | Proposed duration |
| --- | --- |
| Clean Khmer narration | 10 min |
| Casual conversation | 10 min |
| Facebook and TikTok videos | 10 min |
| Drama dialogue with background music | 10 min |
| Khmer–English mixed speech | 10 min |
| Regional accents and noisy audio | 10 min |
| **Total** | **60 min** |

Record **space-normalized CER** (primary metric — written Khmer omits inter-word spaces, so standard whitespace WER is misleading), raw CER, RTF (GPU and CPU), median/p95 subtitle boundary error, hallucination count during silence, missing-speech rate, broken-grapheme count, and manual correction minutes per minute of footage.

---

## 6. Proposed acceptance targets

> These are **proposed targets**, not measured or achieved results.

| Metric | Target |
| --- | --- |
| Clean speech character error rate | ≤ 10% |
| Difficult speech character error rate | ≤ 20% |
| Median subtitle boundary error | ≤ 200 ms |
| GPU processing RTF | ≤ 0.25× |
| CPU processing RTF | ≤ 1.0× |
| Manual correction effort | ≤ 2 min per min of footage |
| Broken Khmer graphemes | Zero |
| Hallucinated subtitles during silence | Zero in qualification corpus |
| Offline operation | Supported |

---

## 7. Phased workstream plan

1. **License & revision audit** — Verify full model cards, training dataset licenses, and exact commit SHAs for `metythorn/whisper-large-v3`, `seanghay/whisper-small-khmer-v2`, `openai/whisper-large-v3`, and any newer Khmer Whisper releases; record in `license-review.md`.
2. **Corpus & deterministic evaluator** — Assemble consented 60-minute Cambodian evaluation set (outside Git) and add an offline scorer computing space-normalized CER, grapheme integrity, silence hallucinations, boundary error, and RTF.
3. **Matched baseline runs** — Convert shortlisted MIT/Apache Whisper fine-tunes to GGML and benchmark inside Kator's pinned `whisper.cpp` `b5907` (CPU + Vulkan) alongside stock Large V3 and Large V3 Turbo, plus optional Google USM/Chirp cloud reference.
4. **Khmer subtitle refinement pass** — Build deterministic Unicode/grapheme/phrase/VAD refinement plus optional consent-gated Codex/Claude proofreading.
5. **Qualification & selection** — Measure human correction time (minutes per minute of footage) on the 60-minute corpus and propose an ADR before changing Kator's default Khmer ASR model.
