# Gate 6 / Track B2 + Track D (PR #29) — Controlled 300-Second Real Chromium Benchmark

- **Branch:** `gate-6/track-b2-d-proxy-integration` (PR #29 / PR C, based on merged Track C `3a3bd24`)
- **Harness:** `tests/gate-6-harness/run-b1-chromium-bench.mjs` (updated with active-video `rVFC` attribution, `usingProxySrc` verification, `overlayAppearances` counter, and 1.5 s final-frame settle window; identical 3-clip 1080p 30 fps H.264 `-g 150` MP4 fixture, production `apps/web/dist` bundle served against `apps/server/dist/kator.js`, Google Chrome `158.0.8127.108`).
- **Host Machine:** Windows 11 Home `10.0.26300`, AMD Ryzen 9 5900HS (8C/16T), RTX 3080 Laptop GPU + AMD Radeon Graphics, 15.4 GB RAM (diagnostic workstation; **does not substitute for physical i5-8250U / Intel UHD 620 / 8 GB reference hardware**).
- **Controlled Workload (identical to `b1defdc` and `3efd561`):** 200 seeded cross-asset seeks + **300 seconds (5 minutes)** continuous direction-reversal dragging per trial (64–65 PID-tree memory samples per trial):
  - **Trial 1 (Cold):** Generates 540p short-GOP proxies and contact sheets on demand.
  - **Trial 2 (Warm):** Reuses cached 540p short-GOP proxies and contact sheets.

## 1. Controlled 300-Second Apples-to-Apples Comparison

| Metric (200 seeded seeks + 300 s drag) | Original (`b1defdc`) | Track B1 (`3efd561`) | **PR #29 Cold (300 s)** | **PR #29 Warm (300 s)** | Warm vs Original |
| --- | --- | --- | --- | --- | --- |
| **Using 540p `/proxy` stream** | No (1080p) | No (1080p) | **Yes (`usingProxySrc: true`)** | **Yes (`usingProxySrc: true`)** | — |
| **Contact-sheet overlay appearances** | 0 | 0 | **20** | **43** | — |
| **Video `currentTime` writes** | 748 | 1,528 | **360** | **406** | **-73.4% vs B1** |
| **Presented-frame latency (`rVFC`) p50** | 159.6 ms | 144.0 ms | **23.3 ms** | **16.5 ms** | **9.7× faster (-89.7%)** |
| **Presented-frame latency (`rVFC`) p95** | 366.1 ms | 292.4 ms | **52.0 ms** | **37.9 ms** | **9.7× faster (-89.6%)** |
| **Peak Chrome private memory (`PrivateMemorySize64`)** | 1,866.2 MB | 903.5 MB | **721.0 MB** | **701.8 MB** | **-62.4% (-1,164.4 MB)** |
| **Peak GPU process private memory** | 1,444.8 MB | 525.3 MB | **315.1 MB** | **292.6 MB** | **-79.7% (-1,152.2 MB)** |
| **Peak renderer private memory** | 348.6 MB | 289.1 MB | **307.3 MB** | **300.8 MB** | **-13.7%** |
| **Final Chrome private memory** | 1,038.9 MB | 723.6 MB | **500.8 MB** | **611.8 MB** | **-41.1%** |
| **Media errors (`<video>` `error`)** | 18 | 0 | **0** | **0** | **-100%** |
| **Final-frame accuracy (`currentTime` / `rVFC`)** | `0.000 s` / `3.000 s` (stuck) | `9.333 s` / `9.333 s` | **`9.333 s` / `9.333 s` (exact)** | **`9.333 s` / `9.333 s` (exact)** | **Exact (0.000 s error)** |

*Notes:*
- **Instrumentation caveats (provisional multipliers):** Earlier `b1defdc` and `3efd561` trials counted `currentTime` writes across all media elements with a 600 ms settle window, whereas PR #29 trials counted only the active preview video with a 1.5 s settle window and still share a single pending-seek timestamp. Performance multipliers above are therefore provisional until re-measured under unified per-operation attribution.
- **Cold-trial convergence:** Both cold and warm 300-second trials converged to `finalCurrentTime = 9.333 s` and `lastPresentedMediaTime = 9.333 s` (`0.000 s` discrepancy).
- `PrivateMemorySize64` measures Windows process private allocated bytes, not physical private working set or GPU VRAM.

## 2. Raw 300-Second Trial Data

**Trial 1 — Cold proxy + contact-sheet generation (300 s):**
```json
{"trial":1,"browserCrashed":false,"dragSeconds":300,"seededSeeks":200,"dragMoves":5646,"videoMounts":279,"liveVideoCount":1,"preloadAttr":"metadata","usingProxySrc":true,"overlayAppearances":20,"currentTimeWrites":360,"nonNoOpSeeks":360,"noOpWrites":0,"canceledSeeks":225,"seekedCount":303,"presentedFrames":165,"mediaErrors":0,"seekedLatencyP50Ms":23.4,"seekedLatencyP95Ms":48.8,"presentedLatencyP50Ms":23.3,"presentedLatencyP95Ms":52,"finalCurrentTime":9.333,"lastPresentedMediaTime":9.333,"finalReadyState":4,"memSampleCount":64,"peakTotalChromeMb":721,"peakRendererMb":307.3,"peakGpuProcessMb":315.1,"finalTotalChromeMb":500.8}
```

**Trial 2 — Warm 540p proxy + contact-sheet editing (300 s):**
```json
{"trial":2,"browserCrashed":false,"dragSeconds":300,"seededSeeks":200,"dragMoves":6412,"videoMounts":315,"liveVideoCount":1,"preloadAttr":"metadata","usingProxySrc":true,"overlayAppearances":43,"currentTimeWrites":406,"nonNoOpSeeks":406,"noOpWrites":0,"canceledSeeks":229,"seekedCount":355,"presentedFrames":218,"mediaErrors":0,"seekedLatencyP50Ms":17.4,"seekedLatencyP95Ms":31.7,"presentedLatencyP50Ms":16.5,"presentedLatencyP95Ms":37.9,"finalCurrentTime":9.333,"lastPresentedMediaTime":9.333,"finalReadyState":4,"memSampleCount":65,"peakTotalChromeMb":701.8,"peakRendererMb":300.8,"peakGpuProcessMb":292.6,"finalTotalChromeMb":611.8}
```

## 3. Remaining Gate 6 Exit Requirements (`PERF-09`)

- Physical Windows 11 / Intel Core i5-8250U / Intel UHD 620 / 8 GB RAM acceptance (10,000 seeks, 5-minute continuous scrub, 2-hour endurance, and 30-second canonical showcase) remains mandatory before closing Gate 6 / Issue #7.
- Outstanding Gate 6 integration items: active-encoding cancellation, generation-to-stream lease handoff under aggregate disk pressure, and per-operation benchmark attribution.
- Source-to-proxy timing guard now refuses non-zero `start_time` (>50 ms), heuristic VFR (>2% divergence), and post-encode proxy duration mismatch (>100 ms), falling back safely to original media.
