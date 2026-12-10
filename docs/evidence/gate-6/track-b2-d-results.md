# Gate 6 / Track B2 + Track D (PR #29) — Real Chromium Proxy & Contact-Sheet Benchmark

- **Branch:** `gate-6/track-b2-d-proxy-integration` (PR #29 / PR C, based on merged Track C `3a3bd24`)
- **Harness:** `tests/gate-6-harness/run-b1-chromium-bench.mjs` (same 3-clip 1080p 30 fps H.264 `-g 150` MP4 fixture, production `apps/web/dist` bundle served against `apps/server/dist/kator.js`, Google Chrome `158.0.8127.108`).
- **Host Machine:** Windows 11 Home `10.0.26300`, AMD Ryzen 9 5900HS (8C/16T), RTX 3080 Laptop GPU + AMD Radeon Graphics, 15.4 GB RAM (diagnostic workstation; **does not substitute for physical i5-8250U / Intel UHD 620 / 8 GB reference hardware**).
- **Workload:** 200 seeded cross-asset seeks + 60 s continuous direction-reversal dragging per trial, run consecutively on the same project cache:
  - **Trial 1 (Cold):** First run generating 540p short-GOP proxies and contact sheets on demand.
  - **Trial 2 (Warm):** Second run reusing cached 540p short-GOP proxies and contact sheets.

## 1. Real Chrome 158 Progression Summary

| Metric | Original (`b1defdc`, 300 s) | Track B1 (`3efd561`, 300 s) | **PR #29 Cold (60 s)** | **PR #29 Warm (60 s)** | Warm vs Original |
| --- | --- | --- | --- | --- | --- |
| **Presented-frame latency (`rVFC`) p50** | 159.6 ms | 144.0 ms | **12.5 ms** | **10.2 ms** | **-93.6% (15.6× faster)** |
| **Presented-frame latency (`rVFC`) p95** | 366.1 ms | 292.4 ms | **43.3 ms** | **45.5 ms** | **-87.6% (8.0× faster)** |
| **Peak Chrome private memory (`PrivateMemorySize64`)** | 1,866.2 MB | 903.5 MB | **715.2 MB** | **620.0 MB** | **-66.8% (-1,246.2 MB)** |
| **Peak GPU process private memory** | 1,444.8 MB | 525.3 MB | **304.5 MB** | **292.7 MB** | **-79.7% (-1,152.1 MB)** |
| **Peak renderer private memory** | 348.6 MB | 289.1 MB | **302.9 MB** | **264.6 MB** | **-24.1%** |
| **Final Chrome private memory** | 1,038.9 MB | 723.6 MB | **483.8 MB** | **460.1 MB** | **-55.7%** |
| **Media errors (`<video>` `error`)** | 18 | 0 | **0** | **0** | **-100%** |
| **Final-frame convergence (`currentTime` / `rVFC`)** | `0.000 s` / `3.000 s` (stuck) | `9.333 s` / `9.333 s` | `9.333 s` / `0.533 s` | **`9.333 s` / `9.333 s` (exact)** | **Exact** |

*Note: `PrivateMemorySize64` measures Windows process private allocated bytes, not physical private working set or GPU VRAM. PR #29 trials used 60 s continuous drag (vs 300 s for earlier B1 trials).*

## 2. Raw Trial Data

**Trial 1 — Cold proxy + contact-sheet generation:**
```json
{"trial":1,"browserCrashed":false,"dragSeconds":60,"seededSeeks":200,"dragMoves":1304,"videoMounts":135,"liveVideoCount":1,"preloadAttr":"metadata","currentTimeWrites":219,"nonNoOpSeeks":219,"noOpWrites":0,"canceledSeeks":128,"seekedCount":176,"presentedFrames":129,"mediaErrors":0,"seekedLatencyP50Ms":7.1,"seekedLatencyP95Ms":32.5,"presentedLatencyP50Ms":12.5,"presentedLatencyP95Ms":43.3,"finalCurrentTime":9.333,"lastPresentedMediaTime":0.533,"finalReadyState":4,"memSampleCount":17,"peakTotalChromeMb":715.2,"peakRendererMb":302.9,"peakGpuProcessMb":304.5,"finalTotalChromeMb":483.8}
```

**Trial 2 — Warm 540p proxy + contact-sheet editing:**
```json
{"trial":2,"browserCrashed":false,"dragSeconds":60,"seededSeeks":200,"dragMoves":1214,"videoMounts":141,"liveVideoCount":1,"preloadAttr":"metadata","currentTimeWrites":234,"nonNoOpSeeks":234,"noOpWrites":0,"canceledSeeks":148,"seekedCount":178,"presentedFrames":120,"mediaErrors":0,"seekedLatencyP50Ms":6.7,"seekedLatencyP95Ms":35.4,"presentedLatencyP50Ms":10.2,"presentedLatencyP95Ms":45.5,"finalCurrentTime":9.333,"lastPresentedMediaTime":9.333,"finalReadyState":4,"memSampleCount":17,"peakTotalChromeMb":620,"peakRendererMb":264.6,"peakGpuProcessMb":292.7,"finalTotalChromeMb":460.1}
```

## 3. Remaining Gate 6 Exit Requirements (`PERF-09`)

- Physical Windows 11 / Intel Core i5-8250U / Intel UHD 620 / 8 GB RAM acceptance (10,000 seeks, 5-minute continuous scrub, 2-hour endurance, and 30-second canonical showcase) remains mandatory before closing Gate 6 / Issue #7.
- Per-frame source-to-proxy PTS validation for non-zero `start_time` / VFR sources remains an explicit follow-up before claiming universal format coverage.
