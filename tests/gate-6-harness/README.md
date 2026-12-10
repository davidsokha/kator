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
2. Run a quick verification pass (100 seeks, 30 s drag, 10 s playback):
   ```bash
   node tests/gate-6-harness/run-perf09-acceptance.mjs --mode quick --out-dir ./perf09-out
   ```
3. Run the full `PERF-09` physical acceptance pass (cold startup, 60 s idle stabilization + 30 s idle memory window, 10,000 seeded seeks, 5-minute continuous cross-asset drag, 60 s 540p playback FPS/dropped-frame check):
   ```bash
   node tests/gate-6-harness/run-perf09-acceptance.mjs --mode full --out-dir ./perf09-out
   ```

## What It Measures

- **Per-operation seek attribution:** Assigns a monotonic `opId` to every active-video seek and matches `requestVideoFrameCallback` (`meta.mediaTime`) back to that exact `opId`, reporting **warm intra-clip p95** (`≤ 250 ms` target) and **warm cross-asset p95** (`≤ 500 ms` target) separately.
- **Windows Private Resident Working Set:** Samples `WorkingSetPrivate` (`Win32_PerfFormattedData_PerfProc_Process`) across the dedicated Chrome process tree + Kator Node server PID (primary 300 MB idle / 1 GB editing budget).
- **Crash & stability monitoring:** Detects Chrome process exit, CDP `Inspector.targetCrashed`, GPU process PID restarts, and Kator server early exits.
- **Playback quality:** Records displayed FPS (`≥ 29 FPS` target) and dropped frames (`≤ 1%` target) via `HTMLVideoElement.getVideoPlaybackQuality()`.
