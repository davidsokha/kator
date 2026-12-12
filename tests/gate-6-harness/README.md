# Gate 6 / PERF-09 Physical Hardware Acceptance Harness

This directory contains the reproducible Chromium benchmark and physical reference-hardware acceptance harness for **Gate 6 (Issue #7)**.

## Target Reference Hardware (`PERF-09`)

- **OS:** Windows 11
- **CPU:** Intel Core i5-8250U (4 cores) or equivalent
- **GPU:** Intel UHD 620-class integrated graphics
- **RAM:** 8 GB RAM, SSD

## One-Command Execution

1. Build the production workspace once:
   ```bash
   pnpm build
   ```
2. Run a quick verification pass (1 startup run, 100 seeks, 20 s drag, 8 s playback/sync, 1 lifecycle cycle):
   ```bash
   node tests/gate-6-harness/run-perf09-acceptance.mjs --mode quick --out-dir ./perf09-out
   ```
3. Run the full `PERF-09` physical acceptance pass (3 cold startup runs, 60 s idle stabilization + 30 s idle memory window, 10,000 seeded seeks, 5-minute continuous cross-asset drag, 60 s 540p/30fps playback & multi-layer sync, 3 lifecycle recovery cycles):
   ```bash
   node tests/gate-6-harness/run-perf09-acceptance.mjs --mode full --out-dir ./perf09-out
   ```
4. Run the 2-hour endurance pass (`--endurance-sec 7200`):
   ```bash
   node tests/gate-6-harness/run-perf09-acceptance.mjs --mode endurance --out-dir ./perf09-out
   ```

## What It Measures

- **Cold startup median:** Median across `--startup-runs` (`<= 2,000 ms` target).
- **Private resident memory:** `WorkingSetPrivate` (`Win32_PerfFormattedData_PerfProc_Process` on Windows) or `/proc/<pid>/smaps_rollup` (`Private_Clean + Private_Dirty` on Linux) across the Chrome process tree + Kator Node server PID (`<= 300 MB` idle, `<= 1,024 MB` editing peak).
- **Playhead feedback & presented-frame seek attribution:** Measures timeline playhead DOM/ARIA update latency (`p95 <= 33 ms`) and matches `opId -> seeked -> requestVideoFrameCallback` (`meta.mediaTime`) separately for cold first-asset seeks, warm intra-clip seeks (`p95 <= 250 ms`), and warm cross-asset seeks (`p95 <= 500 ms`), tracking stuck seeks (`0`).
- **Playback quality & sustained multi-layer sync:** Drives real editor playback (`Play preview`), checking `>= 29` displayed FPS and `<= 1%` dropped frames (`getVideoPlaybackQuality()`), plus sustained multi-layer synchronization (`v2`, `a1`, `a2` drift `< 60 ms` relative to primary `v1`).
- **Crash & lifecycle recovery:** Detects Chrome exits, CDP `Inspector.targetCrashed`, GPU process PID restarts, early server exits, and repeated project open/close recovery (`--lifecycle-cycles`). Reports explicit `PASS` / `FAIL` / `UNAVAILABLE` per check in JSON + Markdown.
