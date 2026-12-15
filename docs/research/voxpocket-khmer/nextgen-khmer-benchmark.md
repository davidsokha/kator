# Next-generation Khmer TTS research benchmark (Stages C1 & C2)

Measured 2026-12-14 in an isolated standalone harness reusing the fixed 12-cue Khmer benchmark corpus (`tools/benchmarks/voxpocket/cues.txt`, 900 normalized characters for `01`–`12` plus expanded `10b`) and the same two authorized Stage A/B reference clips. Preserved Stage A/B archives, [Stage B measurements](stage-b-benchmark.md), the [bounded Stage C plan](stage-c-validation.md), and [launch gate decisions](../../launch-checklist.md) remain unchanged.

No models, binaries, audio samples, transcripts, keys, or local machine paths are included here. Broad TTS model discovery is closed; all selected candidates remain research-only until Stage C3 human listening, text normalization, and concurrent editor contention checks are completed.

## Research history and stage reconciliation

This document records two distinct experimental rounds (**Stage C1** and **Stage C2**) and reconciles them with the existing [Stage C validation plan](stage-c-validation.md) without replacing it:

| Stage | Scope | Status |
| --- | --- | --- |
| **A** | Original `VoxPocket v5` Python feasibility | Complete *(historical baseline)* |
| **B** | `VoxPocket v5` GGUF quantization and Windows benchmark ([stage-b-benchmark.md](stage-b-benchmark.md)) | Complete *(historical baseline)* |
| **C1** | Next-generation model comparison (Python BF16 + stock `VoxCPM.cpp` `Q8_0` server) | Complete *(this document)* |
| **C2** | Patched native reference-only runtime (`[103, ref_feats, 104]`) and `VoxCPM2` `Q8_0` quantization | Complete at experimental level *(this document)* |
| **C3** | Human blind listening (3-listener panel) and concurrent editor resource validation ([stage-c-validation.md](stage-c-validation.md)) | Pending |
| **D** | Standalone dubbing workflow | Pending |
| **E** | Kator integration | Pending |

## Closed candidate discovery and provenance

Published author claims are kept strictly separate from Kator's local measurements. Broad model search is closed in favor of the two working Apache-2.0 candidates below.

| Candidate | Pinned Revision | License | Access & Artifact Provenance | Disposition |
| --- | --- | --- | --- | --- |
| [`muyleanging/VoxPocket-v6`](https://huggingface.co/muyleanging/VoxPocket-v6) (`v6.3`) | `868806e0ef2b268511984b7b9b4b30d6aa39d49f` (2026-12-09) | Apache-2.0 | Auto-gated; `model.safetensors` (`3,206,976,160` B, `sha256: 6726c472bd6ba3df6de7fe654480c4ceb1e3c0294e4c498d73dcf41a4b36dbd1`), `audiovae.pth` (`346,023,712` B, `sha256: 8160987a7f10acd4c49b72a9a3e974c0b5c1c786538cd4bcaac5f2df388c0f14`). Author reports 1,256 h training speech, 2.7% short / 3.4% long-form error, 0/174 skips, RTX 5090 BF16 `0.28` RTF / `5.0 GB` peak. | **Primary research candidate** |
| [`openbmb/VoxCPM2`](https://huggingface.co/openbmb/VoxCPM2) | `7936080b41163874f38610f46f438e2c0757f9fd` | Apache-2.0 | Public; `model.safetensors` (`4,580,080,592` B, `sha256: f7f964cfa9da23653baec6e6f7750719977ad944ed9f95fe52fe3a620506891d`), `audiovae.pth` (`376,951,122` B, `sha256: 94b5d51e107e0507d4acc976cfdadb64edd6fd06d1f751dadbf2fd1594274bf1`). | **Premium research candidate** |
| `VoxPocket v5` (`muyleanging/VoxPocket-TTS-Khmer`) | `7c4390ed1813b56a5b4c36d5ec29ee6d12eccbcb` | Apache-2.0 | Preserved in [model-manifest.json](model-manifest.json). | **Historical baseline** |
| `VoxPocket v6.1` | Not published | — | No checkpoint, branch, or tag released in `muyleanging/VoxPocket-v6`. | **Archived (unavailable weights)** |
| [`Mariya987/VoxCPM2-khmer-DDD-khmer-speech-LoRA-Fine-tuned`](https://huggingface.co/Mariya987/VoxCPM2-khmer-DDD-khmer-speech-LoRA-Fine-tuned) | `d3bb6be707e7d2d2f986401f1b10837adc8164de` | Apache-2.0 | Manual-gated (`403 Forbidden` without owner approval); README describes LoRA `r=32, alpha=64` on a 14 h single-speaker corpus. | **Deferred (gated access)** |
| [`PinRathana/voxcpm2-khmer-tts`](https://github.com/PinRathana/voxcpm2-khmer-tts) | `main` | None | Training/evaluation scripts only; no published weights and no repository `LICENSE`. | **Deferred (no weights / no license)** |
| [`arXiv:2606.26618`](https://arxiv.org/abs/2606.26618) *(Pov et al.)* | Preprint | N/A | Reports native MOS `3.85` -> `4.23` for rank-64 Khmer/Korean LoRA on VoxCPM2; official weights not publicly released. | **Deferred (unpublished weights)** |

## Shared measurement conditions

Hardware: Windows 11, NVIDIA GeForce RTX 3080 Laptop GPU (8192 MiB VRAM), CFG `2.0`, offline sequential execution. ASR scoring uses local `seanghay/Qwen3-ASR-0.6B-Khmer` (`BF16`, CUDA) with `tools/benchmarks/voxpocket/score.py` literal normalization (style control prefixes stripped from reference lines, 900 code points across cues `01`–`12`). **Zero digital clipping (`rails = 0`) and zero OOMs occurred in any run.** Stage B baseline GPU VRAM was unmeasured; Stages C1 and C2 record per-cue dedicated NVIDIA VRAM and Windows peak process working set.

---

## Stage C1 — Next-generation model comparison (pre-patch / stock server)

Evaluates `VoxPocket v6.3` (Python BF16 ref-only + stock `VoxCPM.cpp` `Q8_0` server) and `openbmb/VoxCPM2` (Python BF16 ref-only) against preserved Stage A/B `VoxPocket v5` baselines. Stock `VoxCPM.cpp` requires a reference transcript and strips `(style)` emotion prefixes whenever `prompt_audio_length > 0`.

| Model / Run (Stage C1 & Baselines) | Runtime Mode | Load / Ready | Cached RTF (`02`–`12`) | Short RTF (`02`–`09`) | Peak Host WS | VRAM Normal / Peak | Literal CER (`01`–`12`) | Khmer CER (`01`–`07`) | Cue 12 (`420 ch`) | Cue 11 (Digits/Price) | True Whisper & Acting w/ Ref |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| **Stage A `v5` FP32** *(baseline)* | PyTorch CUDA | `21.55 s` | `1.690×` | — | — | Unmeasured | `24.00%` | `4.55%` *(F16)* | High | Garbled | Weak |
| **Stage B `v5` `Q8_0` · 5 steps** *(baseline)* | `VoxCPM.cpp` stock | `1.25 s` | `0.698×` | — | `1.06 GB` | Unmeasured | `22.11%` | `3.57%` | `32.6%` | Garbled | Stripped by server |
| **Stage B `v5` `Q8_0` · 10 steps** *(baseline)* | `VoxCPM.cpp` stock | `1.27 s` | `0.781×` | — | `1.06 GB` | Unmeasured | `24.89%` | — | High | Garbled | Stripped by server |
| **`VoxPocket v6.3` BF16** (10 steps) | PyTorch CUDA ref-only | `10.43 s` | `1.983×` | `1.934×` | `7.92 GB` | `3.33 / 5.58 GB` | `13.11%` | `7.47%` | `6.43%` | Garbled | Yes (verified by ear) |
| **`VoxPocket v6.3` `Q8_0`** · 10 steps | `VoxCPM.cpp` stock | `1.63 s` | `0.756×` | `0.843×` | `1.06 GB` | `2.83 / 6.01 GB` | `14.56%` | `9.09%` | `11.67%` | Garbled | Stripped by server |
| **`VoxPocket v6.3` `Q8_0`** · 5 steps | `VoxCPM.cpp` stock | `1.64 s` | `0.662×` | `0.736×` | `1.06 GB` | `2.75 / 6.04 GB` | **`9.67%`** | **`4.55%`** | `6.90%` | Garbled | Stripped by server |
| **`openbmb/VoxCPM2` BF16** (`48 kHz`, 10 steps) | PyTorch CUDA ref-only | `31.13 s` | `2.269×` | `2.251×` | `8.23 GB` | `6.42 / 7.18 GB` | `10.56%` | **`4.55%`** | **`4.29%`** | Spoken accurately | Yes (cinema-grade) |

- **Stock-server boundary:** Stage C1 stock-server `v6.3` CER (`9.67%` at 5 steps, a `56.3%` relative reduction vs. Stage B `v5 Q8_0` 5-step `22.11%`) must **not** be presented as the CER of the patched reference-only server below.

---

## Stage C2 — Patched native reference-only runtime and `VoxCPM2` `Q8_0`

Inspecting pinned [`bluryar/VoxCPM.cpp`](https://github.com/bluryar/VoxCPM.cpp/tree/e5b89534e379c79b923c9969b79c3858d140bedb) showed that `server_common.cpp` already supports `[103, ref_feats, 104]` reference-only conditioning (`encode_reference_audio`) and preserves `(style)` prefixes whenever prompt-continuation length is zero; only `voxcpm_server.cpp` rejected omitted or empty `text` in `POST /v1/voices`. Routing empty `text` to `encode_reference_audio` unlocked no-transcript voice cloning and real whisper/emotion conditioning across both `VoxPocket v6.3` and `VoxCPM2` in one native C++ server executable.

### Stage C2 measured results (patched ref-only server)

| Model / Run (Stage C2 — Patched Ref-Only) | Sample Rate | Steps | Ready | Cached RTF (`02`–`12`) | Short RTF (`02`–`09`) | Peak Host WS | VRAM Normal / Peak | Literal CER (`01`–`12`) | Khmer CER (`01`–`07`) | Cue 12 (`420 ch`) | Cue 11 (Digits/Price) | True Whisper & Acting w/ Ref |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| **`VoxPocket v6.3` `Q8_0` ref-only** | `44.1 kHz` | `5` | **`1.65 s`** | **`0.5303×`** *(passes `<= 0.60×`)* | **`0.5311×`** | **`0.954 GB`** | **`2.37 / 5.43 GB`** | `15.78%` (`142/900`) | `11.36%` | `12.38%` | Garbled | Yes (verified by ear) |
| **`VoxPocket v6.3` `Q8_0` ref-only** | `44.1 kHz` | `10` | `3.88 s` | **`0.6471×`** | `0.6414×` | `0.955 GB` | `2.37 / 5.45 GB` | `17.11%` (`154/900`) | `14.61%` | `12.62%` | Garbled | Yes (verified by ear) |
| **`openbmb/VoxCPM2` `Q8_0` ref-only** | `48.0 kHz` | `10` | `3.35 s` | **`0.8302×`** | `0.7996×` | `0.966 GB` | `4.67–4.84 / 6.03 GB` | **`13.56%`** (`122/900`) | **`5.84%`** | **`7.38%`** | Spoken accurately | Yes (verified by ear) |

### Stage C1 vs. Stage C2 comparison (seconds to generate 60 s of speech)

| Profile | Stage C1 (Before) | Stage C2 (After) | Generation Time Delta | Attribution Note |
| --- | --- | --- | ---: | --- |
| **Performance** (`v6.3 Q8_0`, 5 steps) | `39.7 s` (`0.6624×`, stock server) | **`31.8 s`** (`0.5303×`, ref-only server) | **−19.9%** | Same `Q8_0` artifact; stock prompt-continuation vs. ref-only mode |
| **Balanced** (`v6.3 Q8_0`, 10 steps) | `45.4 s` (`0.7564×`, stock server) | **`38.8 s`** (`0.6471×`, ref-only server) | **−14.4%** | Same `Q8_0` artifact; stock prompt-continuation vs. ref-only mode |
| **Best Quality** (`VoxCPM2`, 10 steps) | `136.1 s` (`2.2685×`, Python BF16) | **`49.8 s`** (`0.8302×`, native `Q8_0` ref-only) | **−63.4%** | Compares Python BF16 vs. native `Q8_0` C++ runtime; not attributable to the ref-only patch alone |

### Stage C2 pinned artifacts and hashes

All GGUFs were converted via `convert_voxcpm_to_gguf.py` and quantized with `voxcpm_quantize` (`Q8_0` LM weights + `F16` AudioVAE) on pinned `bluryar/VoxCPM.cpp` commit `e5b89534e379c79b923c9969b79c3858d140bedb`:

| Artifact | Size | Layout / Notes | SHA-256 |
| --- | ---: | --- | --- |
| `voxpocket-v6.3-Q8_0.gguf` | `1,031,444,192` bytes (`983.70 MiB`) | `690` tensors, `0.888B` params (`3391.15 MB` F32 intermediate), `44.1 kHz` | `8592cfd0cb43fdd4de38d3e48a6f2865018a74e2ec90f79e0e6083ef7a7bfb70` |
| `voxcpm2-Q8_0.gguf` | `2,637,762,784` bytes (`2515.57 MiB`) | `813` tensors, `2.384B` params (`435 q8_0`, `88 f16`, `289 f32`, `1 i32`; `9097.96 MB` F32 intermediate), `48.0 kHz` | `20bd0220d9be0240ca7f723baf458e16ce8756c8012a7f19ae8f615d1a36c3e3` |
| `voxcpm_server_ref.cpp` | `22,293` bytes | 4-line `POST /v1/voices` patch routing empty `text` to `encode_reference_audio` | `5b708143436efb38a018c4e2b9e8ea2b224750bf93320f7bf05f13e0859cef52` |

- **Residual parity note:** `VoxCPM.cpp`'s `encode_reference_audio_locked()` invokes `trim_audio_silence_vad()` prior to encoding whereas Python `v6.3` and `VoxCPM2` do not. This likely accounts for part of the literal CER delta between Python BF16 and C++ ref-only runs (`13.11%` vs. `17.11%` on `v6.3`; `10.56%` vs. `13.56%` on `VoxCPM2`) and should be checked before integration.

---

## Provisional three-tier Kator profile direction

Three provisional profiles on a single native `VoxCPM.cpp` ref-only runtime (no Python/PyTorch production dependency). **Balanced is not yet proven to outperform Performance:** Performance (`0.5303×` RTF, `15.78%` literal CER) is ~18% faster than Balanced (`0.6471×` RTF, `17.11%` literal CER) and is the only profile passing the original `<= 0.60×` CUDA speed target. Keep all three profiles provisional until Stage C3 native listening establishes whether 10-step `VoxPocket v6.3` provides a meaningful perceptual advantage over 5 steps (Kator may ultimately retain only two profiles).

| Kator Profile *(Provisional)* | Candidate (`Q8_0` + `F16` AudioVAE) | Steps | Sample Rate | Artifact Size | Cached RTF (`02`–`12`) | Per-Min Speech | Host WS | VRAM Normal / Peak | Literal CER | Original `0.60×` Target |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| **Performance** | `VoxPocket v6.3` | `5` | `44.1 kHz` | `983.7 MiB` | **`0.5303×`** | **`31.8 s`** | `0.954 GB` | `2.37 / 5.43 GB` | `15.78%` | **Pass** |
| **Balanced** *(provisional)* | `VoxPocket v6.3` | `10` | `44.1 kHz` | `983.7 MiB` *(shared)* | `0.6471×` | `38.8 s` | `0.955 GB` | `2.37 / 5.45 GB` | `17.11%` | Miss |
| **Best Quality** | `openbmb/VoxCPM2` | `10` | `48.0 kHz` | `2515.6 MiB` | `0.8302×` | `49.8 s` | `0.966 GB` | `4.67–4.84 / 6.03 GB` | **`13.56%`** | Miss |

### Stock vs. reference-only literal CER jump (Stage C3 investigation item)

While reference-only conditioning improved generation speed and unlocked emotional acting/whispering, literal CER increased on both `VoxPocket v6.3` configs:

| `VoxPocket v6.3` Config | Stage C1 Stock Server | Stage C2 Reference-Only Server | Literal CER Delta |
| --- | ---: | ---: | ---: |
| **5 steps** | `9.67%` (`87/900`) | `15.78%` (`142/900`) | **`+6.11 pp`** |
| **10 steps** | `14.56%` (`131/900`) | `17.11%` (`154/900`) | **`+2.55 pp`** |

This delta is not necessarily a perceived-quality regression (expressive acting/whispering or `trim_audio_silence_vad()` on reference encoding may shift ASR alignment or pronunciation). Stage C3 must investigate this via per-cue error breakdown, VAD-trim parity testing, normalized CER, and native human listening before locking defaults.

## Offline reconciliation

- **Stage C1/C2 reconciliation:** Run `python tools/benchmarks/voxpocket/verify_nextgen.py` to reconcile [nextgen-metrics.json](nextgen-metrics.json) against this document (7 runs, per-cue timings/RTFs/WS/VRAM/literal CER sums, C1->C2 CER deltas, pinned SHA-256 hashes, and path/secret sanitization; no packages or network required).
- **Stage B boundary:** `python tools/benchmarks/voxpocket/evidence.py` validates preserved Stage B (`VoxPocket v5`) measurements only and does not independently verify Stages C1/C2.

## Speech evaluation metrics and link to upcoming ASR research

Direct listening exposed why literal ASR CER alone cannot rank Khmer TTS models:

- **Cue 11 (digits, currency, percentage):** Both `VoxCPM2` BF16 and `VoxCPM2 Q8_0` spoke `35,000 រៀល`, `2`, and `10%` accurately as Khmer words, but literal `Qwen3-ASR` scoring charged `30/50` (BF16) and `39/50` (`Q8_0`) edits because the reference string uses numerals while ASR outputs spelled-out Khmer words. Both `VoxPocket v5` and `v6.3` garbled those numerals without pre-normalization.
- **Cues 08–09 (Khmer–English code-mixed):** `Qwen3-ASR` transliterates English loanwords into Khmer script, inflating literal CER on cleaner English pronunciation.

Future Khmer TTS and ASR evaluations (including `Sota`, `Whisper`, and `Qwen3-ASR Khmer v4` on this corpus plus independently transcribed real speech) should report three distinct metrics:

| Metric | Purpose |
| --- | --- |
| **Literal CER** | Reproducible historical comparison against Stage A/B/C1/C2 baselines |
| **Normalized CER** | Equivalent digit, currency, percentage, and spelling normalization |
| **Human semantic accuracy** | Verifies correct spoken words, amounts, acting fit, and meaning |

## Open items before Stage C3 exit or integration

1. **Three-listener native Khmer blind panel:** Owner direct listening confirmed acting, whisper realism, and Cue 11 accuracy, but formal 3-listener blind scoring per [stage-c-validation.md](stage-c-validation.md) remains pending.
2. **Khmer digit, currency, and percentage normalizer:** Required prior to synthesis on `VoxPocket v6.3` **Performance** and **Balanced** profiles.
3. **Concurrent editor GPU contention test:** `VoxCPM2 Q8_0` uses `4.67–4.84 GB` normal VRAM (`6.03 GB` peak on stress cue `12`) standalone; concurrent timeline playback/export headroom on 8 GB GPUs remains to be measured.
4. **Low-profile CPU baseline:** The `<= 2.0 GB` host working-set / `i5-8250U` target remains separate and unpassed.
5. **Rights and distribution compliance:** Retain Apache-2.0 notices and follow [license-review.md](license-review.md) before any model packaging or performer voice use.
