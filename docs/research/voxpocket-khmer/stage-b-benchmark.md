# Stage B · Windows Khmer dubbing benchmark

Measured 2026-12-12 at Kator `75c8a78006c01af707d3ccf6264f07984f6a7f42`. This is an isolated experiment. The [manifest](model-manifest.json) pins inputs and binaries. [Reproduction instructions](../../../tools/benchmarks/voxpocket/README.md) cover the local modifications, compilation and scoring.

## Decision

Advance Q8_0 CUDA at five steps to [Stage C](stage-c-validation.md) only. It had the lowest observed CUDA RTF and pooled ASR error. Its 0.698 RTF exceeds 0.60 and its **22.11% overall CER** warrants targeted listening. One pass cannot establish a speed ranking, a perceptual advantage or a minimum machine specification.

No cell met every proposed threshold. Keep the low-profile path independent of this runtime. Two five-step CPU runs met the 4.0 speed target on a Ryzen 9 5900HS. Neither tested the i5-8250U. Both Q4_K CPU runs exceeded the 2.0 GB working-set budget, even in the CLI. Allocation causes remain unknown.

## Setup and baseline

Windows 11 Home, 16 GB system RAM class, RTX 3080 Laptop GPU with 8 GiB VRAM, driver 621.01. No 8 GB host cap. Disk model and SSD cache state were not recorded. No Vulkan trial. Initial compiler failure on C++17 designated initializers was corrected with C++20. A two-cue CPU smoke test during compilation is excluded.

Stage A ran the original checkpoint in Python with eager CUDA, no denoiser or normalization, CFG 2.0 and ten steps. The root safetensors header lists 467 F32 tensors. The upstream configuration selects BF16. Separate configs selected FP32 and FP16 language-model inference with FP32 AudioVAE. **There was no F16 GGUF.** The conversion intermediate contained 690 FP32 tensors. The converter logged a duplicate architecture key and wrote `llama` for the container. This file requires the VoxCPM runtime. The original weights, config overrides and WAV outputs are the baseline. The owner accepted the FP32 reel for further investigation. No panel validated the selected candidate.

| Python baseline | Load after imports | Cues 02–12 wall / speech | RTF | Overall CER |
| --- | ---: | ---: | ---: | ---: |
| FP32 | 21.55 s | 103.59 / 61.28 s | 1.690 | 24.00% |
| F16 | 11.56 s | 130.34 / 61.76 s | 2.110 | 23.78% |

Python supplies the reference on every call. Its load and generation times are not equivalent to server readiness and cached inference. The model, runtime, AudioVAE precision and RNG differ across stages. Cross-stage differences cannot be attributed to quantization alone.

## Stage B measurements

Each cell used eight threads, CFG 2.0, a fresh CLI process and then a fresh authenticated loopback server. One pass per cell in [recorded order](model-manifest.json). OS caches were not flushed. WS is peak process working set in decimal GB, sampled via Windows peak counters every 10 ms. GPU VRAM usage during Stage B was **unmeasured**.

| Device | Quant | Steps | Ready s | Cold CLI s | Cached RTF | Server WS GB | CER | Δ vs F16 pp |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| CUDA | Q8_0 | 5 | 1.25 | 4.92 | 0.698 | 1.06 | 22.11% | −1.67 |
| CUDA | Q8_0 | 10 | 1.27 | 4.93 | 0.781 | 1.06 | 24.89% | +1.11 |
| CUDA | Q4_K | 5 | 2.26 | 7.95 | 0.711 | 1.07 | 24.56% | +0.78 |
| CUDA | Q4_K | 10 | 0.84 | 4.70 | 0.809 | 1.08 | 25.22% | +1.44 |
| CPU | Q8_0 | 5 | 0.59 | 20.47 | 3.616 | 4.34 | 23.56% | −0.22 |
| CPU | Q8_0 | 10 | 0.57 | 22.40 | 4.261 | 4.41 | 25.89% | +2.11 |
| CPU | Q4_K | 5 | 0.57 | 25.64 | 3.410 | 4.34 | 26.56% | +2.78 |
| CPU | Q4_K | 10 | 0.55 | 22.65 | 4.833 | 4.05 | 23.22% | −0.56 |

- Cold CLI measures launch to exit for cue 01, including prompt encoding and WAV writing. Server readiness measures launch to successful `GET /healthz` after model load. All were under five seconds by this proxy. The requested `GET /v1/voices` returned 404 in every cell. Each multipart registration returned 201 and was checked by ID.
- Sequential non-streaming requests passed empty instructions and a cached voice ID. The default cap for long sequences is 32 CPU or 64 GPU steps. All cells used the supported 256-step cap to avoid cutting off cue 12. No cap warnings occurred. All 112 Stage B files were mono 44.1 kHz WAVs, including eight cold outputs and eight extra spelling takes. All 16 processes exited. PID disappearance does not quantify post-exit system memory.
- Cached RTF is summed HTTP wall time through WAV receipt divided by summed speech duration for cues 02–12. Cue 01 warms the server. Cue 10b tests expanded spelling separately. Short RTF uses 02–09. The selected run took 43.556 s for 62.40 s cached, or 46.148 s for 65.44 s including cue 01. Adding 1.251 s readiness and 0.600 / 0.470 s registration gives 48.47 s of measured components. This excludes video work, alignment and transcription.

## Quality and failure evidence

The [corpus](../../../tools/benchmarks/voxpocket/cues.txt) fixes one reference per line. It includes four emotional and two code-mixed cues. Qwen3-ASR Khmer ran locally with automatic language detection, BF16 CUDA, batches of up to four and 768 maximum new tokens. Remove the leading style prompt from reference text, casefold, apply NFC and keep Unicode letters, marks and numbers. Pool code-point Levenshtein edits over 900 reference characters for 01–12. No translation or digit expansion. The proposed regression limit is +1 absolute percentage point against F16.

- F16 had 214 edits. Q8_0 CUDA five steps had 199. For 01–09 the scores were 9.69% and 6.38%, and for Khmer-only 01–07 they were 4.55% and 3.57%. These are ASR proxies. English transliteration and written versus spoken digits can inflate error.
- Cue 11 (price) contributed 30 edits and cue 12 (437 characters before normalization) contributed 137 for the candidate. Cue 12 alone accounts for 420 reference characters. A stop token does not prove complete reading. All cells had fewer literal edits on raw ៗ than on the expanded spelling. ASR spelling conventions can explain this.
- The owner identified an artifact at 56–57 s in the blind Q4_K CUDA step comparison. PCM matched the second take of cue 09, five steps, beginning at 54.96 s. No isolated cause was established. This cell stayed within one point overall while 01–09 deteriorated to 14.29%. Its CPU counterpart missed the overall regression limit.
- [Numeric evidence](metrics.json) retains unrounded timings, peak counters, per-cue edit counts and denominators. It excludes ASR transcripts, media, credentials, paths and logs. The [CSV](results.csv) rounds to four decimals. Recomputing edit distances requires the private run outputs or a new authorized synthesis.
