# Persistent VoxPocket voice worker: CPU, Vulkan and CUDA

Isolated feasibility experiment, follow-up to the [GPU backend comparison](README.md). Nothing here
changes Kator's runtime, packaging or installer.

**Question.** Does keeping the voice model loaded, with each reference voice's conditioning cached,
bring VoxPocket within its targets on CPU, Vulkan or CUDA? The per-line `voxcpm_tts` process the app
runs today missed ≤0.60× on both GPU backends: Vulkan 1.31× and CUDA 0.76× warm.

**Answer.** Not at quality parity.

- **Prompt mode** (same conditioning as today): CUDA reaches 0.72× and Vulkan 1.17×, and quality is
  unchanged. Keeping the model loaded removes startup and re-encoding. It does not remove the
  per-line generation cost.
- **Reference-only mode** (the research's `voxcpm-server-ref`): CUDA reaches the target at 0.55×,
  but its error rate rises 6.9 points. Vulkan reaches 0.82×.
- **CPU** meets ≤4.0× on the 12-line pass (3.87×) but not across the 100-request sequence (4.55×).

## Setup

| | |
|---|---|
| Hardware | Same machine as the baseline: RTX 3080 Laptop GPU, 8 GB (driver 621.01), Ryzen 9 5900HS, 15.4 GB RAM; Vulkan pinned to the NVIDIA GPU with `GGML_VK_VISIBLE_DEVICES` |
| Worker | VoxCPM.cpp `voxcpm-server`, commit `e5b89534e379c79b923c9969b79c3858d140bedb` + `tools/benchmarks/voxpocket/windows.patch` (fixed seed 4101) + [`server-ref.patch`](../../../tools/benchmarks/gpu-backends/server-ref.patch) (sha256 `d6f425b6d21d6458148bfd7c9fd2b58e0b995209febab3b80df1b7bea6504114`). The patch routes an empty voice `text` to `encode_reference_audio`. Same portable CPU flags and CUDA architectures as the baseline. |
| Settings | VoxPocket v6.3 Q8_0, 5 steps, CFG 2.0, 8 threads, 1 attempt (no retries), WAV output. Identical to the baseline CLI runs. |
| Decode budget | `--max-decode-steps 2000`. Without it the stock server caps decoding at 32–128 frames (about 5–20 s of audio) and silently truncates long lines. With 2000, its budget equals the CLI's natural limit. |
| Isolation | Clean environment (System32-only `PATH`); 127.0.0.1 with a random bearer token. The voice store is in a per-run temporary folder that is deleted when the worker stops. |
| Harness | [`persist.py`](../../../tools/benchmarks/gpu-backends/persist.py). RTF is HTTP request time ÷ returned audio duration, timed by the harness clock. Buckets: short < 5 s, medium 5–12 s, long ≥ 12 s of audio. |

**Conditioning modes:**

- **prompt**: prompt audio plus its transcript (continuation), the conditioning the app uses today.
  The worker caches the encoded prompt per voice.
- **ref**: reference-only conditioning, the `voxcpm-server-ref` approach in
  [nextgen-khmer-benchmark.md](../voxpocket-khmer/nextgen-khmer-benchmark.md).

## Results against the requirements

| Requirement | CPU | Vulkan | CUDA |
|---|---|---|---|
| Cold start to ready ≤ 5 s (warm shader cache) | **1.0 s** | **2.1 s** | **1.5 s** |
| First-ever start, fresh shader cache (one-off) | 1.1 s | 3.9 s ready; +29.1 s to first audio | 4.4 s ready |
| Warm RTF, 12-cue pass 02–12, prompt (GPU ≤ 0.60×, CPU ≤ 4.0×) | **3.87×** | 1.17× ✗ | 0.72× ✗ |
| Warm RTF, 12-cue pass 02–12, ref | 3.23× | 0.82× ✗ | **0.55×** |
| Warm RTF, 100-request sequence, prompt | 4.55× ✗ | 1.15× ✗ | 0.73× ✗ |
| 100 sequential valid WAVs | **100/100** | **100/100** | **100/100** |
| Khmer CER vs established per-line reference (≤ +1 pp), prompt | **10.89% vs 10.89% (0.00)** | **13.44% vs 13.44% (0.00)** | **10.11% vs 10.56% (−0.45)** |
| Same, ref | 13.78% (+2.89) ✗ | 12.22% (−1.22) | 17.44% (+6.88) ✗ |
| Cancellation < 1 s (kill mid-request → process exit) | **0.08 s** | **0.13 s** | **0.10 s** |
| GPU memory released after exit | n/a | **0.08–0.31 s** | **0.07–0.08 s** |
| Crashes, OOMs, orphan processes | **0** | **0** | **0** |

Every worker exited with code 1 when stopped. That is the code `TerminateProcess` assigns: the server
has no shutdown endpoint. Every request returned HTTP 200 and finite audio.

### Quality: prompt mode reproduces the per-line CLI

The CLI and the persistent worker run the same synthesis with the same seed:

- **CPU and Vulkan:** all 12 prompt-mode WAVs match the baseline CLI's sample for sample (max
  difference < 1e-3).
- **CUDA:** the WAVs have identical durations and small numerical differences, which accounts for
  its −0.45 pp.

The persistent worker therefore adds speed without a quality trade-off in prompt mode.

**The 100-request sequence is a larger CER sample:** 7,375 reference characters, against 900 for
the 12-cue pass.

| Backend | Sequence CER (prompt, 100 WAVs) |
|---|---|
| CPU | 8.87% (654/7375) |
| Vulkan | 8.88% (655/7375) |
| CUDA | 9.14% (674/7375) |

All three backends are within 0.3 pp. The baseline's Vulkan gap (13.44% vs 10.89%, 12 cues) is
sampling noise, not a Vulkan quality problem. Per-voice CER in the same sequence ranges from 4% to
24% across voices and backends, which shows how much a 12-cue sample can swing.

**Reference-only CER.** This rests only on the 12-cue sample: +6.88 pp on CUDA, +2.89 on CPU and
−1.22 on Vulkan. The CUDA figure agrees with the research's +6.11 pp at 5 steps. Treat reference-only
mode as failing the ≤ 1 pp limit until a larger sample shows otherwise.

### Short dialogue

| Prompt mode, 100-request sequence | Short (< 5 s, n=83) median / p95 RTF | Short weighted | Median short request | Medium (n=8) weighted | Long (n=8) weighted | All: median / p95 / weighted |
|---|---|---|---|---|---|---|
| CPU | 5.10× / 6.09× | 5.11× | 20.8 s | 4.29× | 3.72× | 5.04× / 6.05× / 4.55× |
| Vulkan | 1.39× / 1.57× | 1.35× | 5.3 s | 1.07× | 0.87× | 1.32× / 1.56× / 1.15× |
| CUDA | 0.82× / 0.92× | 0.82× | 3.3 s | 0.72× | 0.59× | 0.82× / 0.91× / 0.73× |

| Reference-only, 12-cue pass (02–12) | Short (n=10) weighted | Median short request | Long (n=1) | All: median / p95 / weighted |
|---|---|---|---|---|
| CPU | 2.82× | 9.6 s | 3.89× | 2.82× / 3.89× / 3.23× |
| Vulkan | 0.79× | 2.8 s | 0.86× | 0.81× / 0.88× / 0.82× |
| CUDA | 0.54× | 1.9 s | 0.56× | 0.55× / 0.63× / 0.55× |

- **Short lines are the slowest per second of audio in prompt mode.** Each request prefills the
  cached prompt (prompt audio frames plus prompt text plus target text, about 400 tokens) before
  decoding. On a 3 s line that prefill is a large share of the time.
- **Reference-only conditioning prefills a much shorter sequence:** 146 vs 424 tokens for cue 01.
  Its short-line RTF is therefore flat.
- **The weighted figure flatters prompt mode.** It is dominated by the long lines, which run close
  to 0.6× on CUDA.

### Against today's per-line process

| | Per-line CLI (baseline), end-to-end | Persistent worker, prompt, 100-request weighted | Change |
|---|---|---|---|
| CPU | 4.47× | 4.55× (3.87× on the same 12 cues) | −13% on the same cues |
| Vulkan | 1.60× | 1.15× | −28% |
| CUDA | 0.94× | 0.73× | −23% |

The worker removes three costs from every line:

- **Process start and model load:** 1–2 s.
- **Re-encoding the reference voice:** 0.4–0.6 s on CUDA, 0.6–1.3 s on Vulkan, 6.2–10.5 s on CPU.
  Each encode is now paid once per voice.
- **On Vulkan, the one-off shader compile:** it is now paid per worker lifetime instead of on a
  fresh install, and the driver cache makes later starts cheap.

### Cold start and shader compilation

The NVIDIA driver's shader cache was redirected to an empty temporary folder
(`__GL_SHADER_DISK_CACHE_PATH`), so the first-ever cost could be measured without clearing the
user's own cache. "Start → first audio" covers process start, voice encode and the first 3.8 s line.

| | Run | Ready | Voice encode | First line | Start → first audio |
|---|---|---|---|---|---|
| Vulkan | fresh cache | 3.93 s | 9.82 s | 23.67 s | **37.4 s** |
| Vulkan | cached (×2) | 2.07–2.09 s | 0.99–1.03 s | 5.17–5.21 s | **8.2–8.3 s** |
| CUDA | first run | 4.41 s | 0.70 s | 3.45 s | 8.6 s |
| CUDA | later (×2) | 1.53–1.54 s | 0.56–0.57 s | 3.15–3.20 s | **5.2–5.3 s** |
| CPU | (×3) | 1.02–1.08 s | 6.37–7.29 s | 15.2–18.7 s | 22.6–27.1 s |

- **Vulkan's one-off pipeline compile costs about 29 s.** It is spread across the first voice encode
  and the first line, and the populated cache removes it.
- **The driver caches per executable.** The 12-cue Vulkan pass used the default cache location and
  paid the compile again for `voxcpm-server.exe`: first voice encode 11.2 s, first line 21.7 s. The
  CLI's earlier compile did not carry over to the server.
- **A background warm-up after the voice feature is activated** would hide this cost, provided it
  runs the shipped executable on the target GPU.

### Memory, idle cost and release

| | Loaded, idle | After 100 requests, idle | Peak during sequence | Released after exit |
|---|---|---|---|---|
| CPU | 2.0 GB RAM | 2.8 GB RAM | 4.9 GB RAM | yes, 0.29 s |
| Vulkan | 0.2 GB RAM, 2.6 GB VRAM | 0.7 GB RAM, 3.7 GB VRAM | 2.8 GB RAM, **7.8 GB VRAM** | yes, 0.08 s |
| CUDA | 0.5 GB RAM, 2.9 GB VRAM | 0.3 GB RAM, 3.3 GB VRAM | 1.0 GB RAM, 6.7 GB VRAM | yes, 0.08 s |

- **An idle worker holds 2.6–3.7 GB of VRAM** (or 2–2.8 GB of RAM on CPU) indefinitely. That
  supports the lazy start with a 60-second idle shutdown and explicit release before other heavy GPU
  jobs.
- **Exit always returned GPU memory to its baseline within 0.4 s.**
- **Vulkan's 7.8 GB peak exceeds the baseline CLI's 6.3 GB.** It is a delta over the desktop's own
  use on this 8 GB GPU, so the long lines ran close to the card's limit. They completed without
  errors, but GPUs under 8 GB are unlikely to fit the longest lines on Vulkan.

### Cancellation and recovery

The server has no cancel endpoint, and a client disconnect does not stop synthesis. To cancel, the
harness killed the worker 3 s into the 25 s line.

| | Kill → exit | GPU memory released | New worker → first audio (3.8 s line) | Orphans |
|---|---|---|---|---|
| CPU | 0.08 s | n/a | 25.9 s | 0 |
| Vulkan | 0.13 s | 0.08 s | 8.4 s | 0 |
| CUDA | 0.10 s | 0.07 s | 5.6 s | 0 |

The client receives a connection reset. Cancelling is instant, but the next request pays a full cold
start plus a voice re-encode. A production worker needs either an in-process cancel point in the
decode loop or a restart cost the user can see.

## Decision against the agreed criteria

- **Vulkan misses the performance target in both modes:** 1.15–1.17× prompt, 0.82× ref. Its quality
  equals CPU and CUDA on the 7,375-character sample. This is the "Vulkan usable but misses
  performance targets → evaluate optional CUDA" branch.
- **CUDA does not resolve it.** CUDA meets ≤ 0.60× only in reference-only mode, and that mode
  currently fails the ≤ 1 pp CER limit (+6.9 pp). In the prompt mode that preserves quality, CUDA
  reaches 0.73×. An optional CUDA download would buy about 1.6× over Vulkan without reaching the
  target.
- **CPU meets ≤ 4.0× on the 12-cue pass (3.87×) but misses on the 100-request mix (4.55×).** The
  mix is weighted toward short lines (83 of 100), and short lines run at 5.1×.

### Recommendation

1. **Adopt the persistent worker in prompt mode for CPU and Vulkan.** It is 13–28% faster per line
   than today, with bit-identical audio on CPU and Vulkan. It also matches the agreed lifecycle:
   lazy start, voice conditioning cached for the session, 60 s idle shutdown, explicit release
   before heavy GPU jobs, nothing persisted.
2. **Keep the CUDA downloader deferred.** Measured, it does not meet the target at quality parity,
   so it does not yet justify a second distribution mechanism.
3. **Investigate before the backend decision (priority 5):**
   - Where Vulkan spends its time on short lines: the prefill of the cached prompt vs. the decode
     steps.
   - Whether a shorter cached prompt (fewer prompt frames or a trimmed transcript) narrows the gap
     without raising CER.
4. **Use the expanded Khmer accuracy work (priority 3) to settle reference-only mode.** Score at
   least the 100-request scale, plus blind listening. Reference-only is the only configuration that
   has met 0.60×.
5. **Production worker requirements found here:**
   - Always pass a decode budget; the stock server truncates at 5–20 s.
   - Add an in-process cancel, or accept the cold-start cost after a cancel.
   - Expect a per-executable shader compile on Vulkan.
   - Budget about 8 GB of VRAM for the longest lines on Vulkan (6.7 GB on CUDA), or split long lines.

## Owner decision for the experimental preview (2026-12-18)

Recorded after review of these results and the [baseline](README.md):

| Component | Decision |
|---|---|
| Whisper CPU + Vulkan | Adopt |
| VoxPocket persistent worker, CPU + Vulkan | Adopt for the experimental preview |
| Current voice cloning method (prompt mode) | Default |
| Reference-only cloning | Research only |
| CUDA downloader | Deferred |
| Automatic GPU selection | Required |
| Idle worker shutdown | 60 seconds |
| Shader warm-up | Runs the actual shipped executable |

- **Quality takes priority over the speed target.** A 6.9 pp CER regression is too expensive for
  faster generation.
- **The performance thresholds are unchanged:** GPU ≤ 0.60×, CPU ≤ 4.0×.
- **Production qualification of voice generation remains open.** The preview ships knowing that
  Vulkan measures 1.15× (about 5.3 s for a typical short line).
- **Preview conditions:**
  - handle memory pressure
  - prevent silent truncation
  - clear the applicable distribution and voice permissions
- **Next optimization:** measure whether VoxCPM.cpp can safely reuse more of the cached voice
  conditioning. Candidates are the reference audio embeddings, the encoded transcript, the prompt
  state and, where supported, the attention KV cache.
  - Invalidate on any change to the reference audio, transcript, model or relevant generation
    settings.
  - Keep the cache in memory and project-local.

### Not verified

- GPUs with less than 8 GB of VRAM.
- AMD and Intel discrete GPUs. The Radeon iGPU was not re-run with the worker because it already
  measured 5.9× per line.
- A clean Windows install.
- Contention with playback or export while the worker is running.
- Thermal behavior beyond the 47-minute CPU sequence.
- Listening tests.

## Reproduce

```powershell
node tools/benchmarks/gpu-backends/build.mjs server-cpu server-vulkan server-cuda
$py = '<python 3.11 with numpy, soundfile, psutil>'
foreach ($v in 'vulkan','cuda','cpu') { & $py -I tools/benchmarks/gpu-backends/persist.py cold $v }
foreach ($m in 'prompt','ref') { foreach ($v in 'cuda','vulkan','cpu') { & $py -I tools/benchmarks/gpu-backends/persist.py pass $v $m } }
foreach ($v in 'cuda','vulkan','cpu') { & $py -I tools/benchmarks/gpu-backends/persist.py cancel $v }
foreach ($v in 'cuda','vulkan','cpu') { & $py -I tools/benchmarks/gpu-backends/persist.py sequence $v 100 }
& <asr-env python> -I tools/benchmarks/gpu-backends/score_tts.py persist/pass-prompt-cuda persist/sequence-cuda  # etc.
```

Raw logs, WAVs and per-request metrics are in `build/gpu-bench/results/persist/`, outside Git. The
build took 45 s for CPU, 227 s for Vulkan and 2,058 s for CUDA (six architectures). The measurement
run took 84 minutes, and the CPU 100-request sequence alone took 47 minutes.
