# Gate 6 / Track B1 (PERF-02) — Real Chromium Before/After Benchmark & Evidence Report

- **Baseline SHA:** `b1defdc722367a54288b1330a9ce1140bbfe33b1` (`origin/main`)
- **Candidate SHA:** `ddb8c11` (`vivid_zenith_leaps_16h26`, PR #22 / PR A)
- **Browser:** Google Chrome `158.0.8127.108` (dedicated temp `--user-data-dir`, `1440x900`, production Vite build `apps/web/dist` served against real `apps/server/dist/kator.js`)
- **Host Machine:** Windows 11 Home `10.0.26300`, AMD Ryzen 9 5900HS (8C/16T), RTX 3080 Laptop GPU + AMD Radeon Graphics, 15.4 GB RAM (diagnostic workstation; **does not substitute for physical i5-8250U / Intel UHD 620 / 8 GB reference hardware**).
- **Fixture:** 3 synthesized 10-second 1080p 30 fps H.264 MP4 clips (`-g 150`, AAC audio; 30 seconds total timeline duration), identical across all trials.
- **Workload per trial (3 trials per commit):** 200 seeded cross-asset ruler pointer clicks + 30 seconds of continuous direction-reversal ruler dragging (~750–800 CDP `mouseMoved` events) + final pointer release (`mouseReleased`) at timeline midpoint.

## 1. Real Chrome Before/After Summary (3-Trial Median)

| Metric | Baseline (`b1defdc`) | Candidate (`ddb8c11`) | Delta / Outcome |
| --- | --- | --- | --- |
| **Browser / GPU crashes** | 0 (not reproduced on this workstation) | 0 | Crash not reproduced on 15.4 GB workstation |
| **Media errors (`<video>` `error` events)** | **23** (range: 20–28) | **0** (range: 0–0) | **-100% (eliminated)** |
| **Video element mounts / trial** | **250** (range: 234–252) | **127** (range: 119–129) | **-49.2%** |
| **Live `<video>` elements at end** | **2** (`preload="auto"`) | **1** (`preload="metadata"`) | **-50%** |
| **Seek latency p95** | **258.8 ms** (range: 256.4–273.5 ms) | **140.1 ms** (range: 124.7–190.6 ms) | **-45.9%** |
| **Final-frame convergence (`finalCurrentTime`)** | **`0.000 s`** (stuck / incorrect on all 3 trials) | **`9.333 s`** (`readyState = 4`, identical on all 3 trials) | **Deterministic convergence restored** |
| **Chrome renderer / GPU process RAM** | Unavailable (WMI command-line filter returned empty) | Unavailable (WMI command-line filter returned empty) | Marked unavailable, not zero |
| **Shared GPU video memory / CPU %** | Unavailable | Unavailable | Marked unavailable, not zero |

## 2. Raw Trial Data

### Baseline (`b1defdc`)

```json
{"trial":1,"browserCrashed":false,"dragSeconds":30,"seededSeeks":200,"dragMoves":773,"videoMounts":234,"liveVideoCount":2,"preloadAttr":"auto","currentTimeWrites":178,"seekedCount":156,"mediaErrors":28,"seekLatencyP50Ms":0.1,"seekLatencyP95Ms":256.4,"finalCurrentTime":0,"finalReadyState":4}
{"trial":2,"browserCrashed":false,"dragSeconds":30,"seededSeeks":200,"dragMoves":759,"videoMounts":252,"liveVideoCount":2,"preloadAttr":"auto","currentTimeWrites":176,"seekedCount":154,"mediaErrors":23,"seekLatencyP50Ms":0.1,"seekLatencyP95Ms":258.8,"finalCurrentTime":0,"finalReadyState":4}
{"trial":3,"browserCrashed":false,"dragSeconds":30,"seededSeeks":200,"dragMoves":746,"videoMounts":250,"liveVideoCount":2,"preloadAttr":"auto","currentTimeWrites":186,"seekedCount":165,"mediaErrors":20,"seekLatencyP50Ms":0.1,"seekLatencyP95Ms":273.5,"finalCurrentTime":0,"finalReadyState":4}
```

### Candidate (`ddb8c11`)

```json
{"trial":1,"browserCrashed":false,"dragSeconds":30,"seededSeeks":200,"dragMoves":800,"videoMounts":119,"liveVideoCount":1,"preloadAttr":"metadata","currentTimeWrites":245,"seekedCount":138,"mediaErrors":0,"seekLatencyP50Ms":0.1,"seekLatencyP95Ms":190.6,"finalCurrentTime":9.333,"finalReadyState":4}
{"trial":2,"browserCrashed":false,"dragSeconds":30,"seededSeeks":200,"dragMoves":801,"videoMounts":129,"liveVideoCount":1,"preloadAttr":"metadata","currentTimeWrites":258,"seekedCount":140,"mediaErrors":0,"seekLatencyP50Ms":0,"seekLatencyP95Ms":140.1,"finalCurrentTime":9.333,"finalReadyState":4}
{"trial":3,"browserCrashed":false,"dragSeconds":30,"seededSeeks":200,"dragMoves":800,"videoMounts":127,"liveVideoCount":1,"preloadAttr":"metadata","currentTimeWrites":262,"seekedCount":145,"mediaErrors":0,"seekLatencyP50Ms":0.1,"seekLatencyP95Ms":124.7,"finalCurrentTime":9.333,"finalReadyState":4}
```

## 3. Automated CI & Unit Verification

- `pnpm typecheck` (all 4 workspace packages): **Passed**
- `pnpm --filter @kator/web test -- src/editor/preview-seek-scheduler.test.ts src/editor/preview-media-error.test.tsx src/editor/perf-baseline.test.tsx`: **3 passed (15 tests)**
- `pnpm build`: **Passed**

## 4. Limitations & Pending Acceptance

- **Original browser crash:** Not reproduced on this 15.4 GB / RTX 3080 workstation; this report does **not** claim the low-spec crash is resolved until verified on physical reference hardware.
- **Unavailable / pending metrics:** Windows per-process private working set (renderer/GPU RAM), shared GPU memory, CPU %, full 5-minute continuous drag endurance, and physical Windows 11 / i5-8250U / Intel UHD 620 / 8 GB RAM `PERF-09` acceptance remain pending for Gate 6 exit.
- **Preserved future tracks:** Track C, B2, and D remain preserved on `origin/gate-6/backup-full-6b62629` for staged PR B and PR C.
