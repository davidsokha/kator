# Gate 6 / Track B1 (PERF-02) — Real Chromium Before/After Benchmark & Evidence Report

- **Baseline SHA:** `b1defdc722367a54288b1330a9ce1140bbfe33b1` (`origin/main`)
- **Candidate SHA:** `ddb8c11` (`vivid_zenith_leaps_16h26`, PR #22 / PR A)
- **Reproducible harness:** `tests/gate-6-harness/run-b1-chromium-bench.mjs` (auto-generates the 3-clip 1080p 30 fps H.264 `-g 150` MP4 fixture via FFmpeg, serves the production `apps/web/dist` bundle against `apps/server/dist/kator.js`, drives real Chrome via CDP `Input.dispatchMouseEvent`, samples Windows Chrome PID-tree `PrivateMemorySize64`, and measures presented-frame latency via `requestVideoFrameCallback`).
- **Browser:** Google Chrome `158.0.8127.108` (dedicated temp `--user-data-dir`, `1440x900`).
- **Host Machine:** Windows 11 Home `10.0.26300`, AMD Ryzen 9 5900HS (8C/16T), RTX 3080 Laptop GPU + AMD Radeon Graphics, 15.4 GB RAM (diagnostic workstation; **does not substitute for physical i5-8250U / Intel UHD 620 / 8 GB reference hardware**).

## 1. Five-Minute Continuous Cross-Asset Scrubbing Benchmark (200 Seeded Seeks + 300 s Drag)

| Metric (65 PID-tree memory samples / trial) | Baseline (`b1defdc`) | Candidate (`ddb8c11`) | Delta / Outcome |
| --- | --- | --- | --- |
| **Browser / GPU crashes** | 0 (not reproduced on 15.4 GB workstation) | 0 | Not reproduced on this workstation |
| **Peak total Chrome RAM (PID tree)** | **1,866.2 MB** | **903.5 MB** | **-51.6% (-962.7 MB)** |
| **Peak GPU process RAM** | **1,444.8 MB** | **525.3 MB** | **-63.6% (-919.5 MB)** |
| **Peak renderer RAM** | **348.6 MB** | **289.1 MB** | **-17.1% (-59.5 MB)** |
| **Final total Chrome RAM** | **1,038.9 MB** | **723.6 MB** | **-30.3% (-315.3 MB)** |
| **Media errors (`<video>` `error` events)** | **18** | **0** | **-100% (eliminated)** |
| **Video element mounts** | **555** | **341** | **-38.6%** |
| **Live `<video>` elements at end** | **2** (`preload="auto"`) | **1** (`preload="metadata"`) | **-50%** |
| **Presented-frame latency (`rVFC`) p50** | **159.6 ms** | **144.0 ms** | **-9.8%** |
| **Presented-frame latency (`rVFC`) p95** | **366.1 ms** | **292.4 ms** | **-20.1%** |
| **Presented frames (`rVFC` completions)** | **635** | **958** | **+50.9% more frames presented** |
| **Final-frame accuracy (`finalCurrentTime` / `lastPresentedMediaTime`)** | **`0.000 s` / `3.000 s` (mismatched / stuck)** | **`9.333 s` / `9.333 s` (exact match)** | **Exact presented-frame convergence** |

### Raw 5-Minute Trial Data

**Baseline (`b1defdc`):**
```json
{"trial":1,"browserCrashed":false,"dragSeconds":300,"seededSeeks":200,"dragMoves":7642,"videoMounts":555,"liveVideoCount":2,"preloadAttr":"auto","currentTimeWrites":748,"nonNoOpSeeks":748,"noOpWrites":0,"canceledSeeks":261,"seekedCount":731,"presentedFrames":635,"mediaErrors":18,"seekedLatencyP50Ms":0.1,"seekedLatencyP95Ms":304.6,"presentedLatencyP50Ms":159.6,"presentedLatencyP95Ms":366.1,"finalCurrentTime":0,"lastPresentedMediaTime":3,"finalReadyState":4,"memSampleCount":65,"peakTotalChromeMb":1866.2,"peakRendererMb":348.6,"peakGpuProcessMb":1444.8,"finalTotalChromeMb":1038.9}
```

**Candidate (`ddb8c11`):**
```json
{"trial":1,"browserCrashed":false,"dragSeconds":300,"seededSeeks":200,"dragMoves":7489,"videoMounts":341,"liveVideoCount":1,"preloadAttr":"metadata","currentTimeWrites":1528,"nonNoOpSeeks":1528,"noOpWrites":0,"canceledSeeks":641,"seekedCount":1197,"presentedFrames":958,"mediaErrors":0,"seekedLatencyP50Ms":0.1,"seekedLatencyP95Ms":0.2,"presentedLatencyP50Ms":144,"presentedLatencyP95Ms":292.4,"finalCurrentTime":9.333,"lastPresentedMediaTime":9.333,"finalReadyState":4,"memSampleCount":65,"peakTotalChromeMb":903.5,"peakRendererMb":289.1,"peakGpuProcessMb":525.3,"finalTotalChromeMb":723.6}
```

## 2. Three-Trial Short Scrubbing Benchmark (200 Seeded Seeks + 30 s Drag × 3 Trials)

| Metric (3-trial median) | Baseline (`b1defdc`) | Candidate (`ddb8c11`) | Delta |
| --- | --- | --- | --- |
| **Media errors** | 23 (20–28) | 0 (0–0) | -100% |
| **Video element mounts** | 250 (234–252) | 127 (119–129) | -49.2% |
| **Final-frame convergence (`finalCurrentTime`)** | `0.000 s` (all 3 trials) | `9.333 s` (all 3 trials) | Deterministic |

## 3. Clarification of Instrumentation & `currentTime` Write Counts

- **Why `seekedLatencyP50Ms` reads ~0.1 ms while `presentedLatencyP50Ms` reads 144 ms:** In Chromium, the `seeked` event fires as soon as the media pipeline accepts/queues the seek target, whereas actual decoded frame presentation happens asynchronously when `requestVideoFrameCallback` (`rVFC`) fires (`144 ms` median, `292.4 ms` p95 on raw 1080p `-g 150` originals). All primary latency comparisons above use `rVFC` presented-frame latency, not `seeked` alone.
- **Why `currentTimeWrites` is higher on `ddb8c11` (1,528 vs 748):** On `b1defdc`, rapid cross-asset scrubbing suffered 18 media errors and stalled on `0.000 s`, suppressing subsequent seeks and presenting only 635 frames. On `ddb8c11`, zero media errors occurred and the scheduler delivered 958 presented frames (+50.9%) while cutting peak GPU process RAM by **63.6%** (`1,444.8 MB` → `525.3 MB`) and peak total Chrome RAM by **51.6%** (`1,866.2 MB` → `903.5 MB`).

## 4. Limitations & Pending Gate 6 Acceptance

- **Original low-spec crash:** Not reproduced on this 15.4 GB / RTX 3080 workstation (though baseline's `1,444.8 MB` GPU process spike and 18 media errors provide strong diagnostic evidence). Physical Windows 11 / i5-8250U / Intel UHD 620 / 8 GB RAM `PERF-09` acceptance and the full 2-hour endurance test remain mandatory before closing Gate 6.
- **Shared GPU video memory & CPU %:** Not collected by this script; marked unavailable, not zero.
- **Preserved future tracks:** Track C, B2, and D remain preserved on `origin/gate-6/backup-full-6b62629` for staged PR B and PR C.
