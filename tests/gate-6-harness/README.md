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
2. Run a quick verification pass (1 startup run, 100 seeks, 20 s drag, 8 s single-track + 8 s multi-track playback, 1 lifecycle cycle):
   ```bash
   node tests/gate-6-harness/run-perf09-acceptance.mjs --mode quick --out-dir ./perf09-out
   ```
3. Run the full `PERF-09` physical acceptance pass (3 comparable cold startup & cohort runs excluding fixture prep, `>= 100` warm intra & `>= 100` warm cross seeks, 60 s idle stabilization + 30 s idle memory window, 10,000 seeded seeks, 5-minute continuous cross-asset drag, separate 60 s single-track and 60 s multi-track 540p/30fps playback & sync checks, 3 lifecycle recovery cycles):
   ```bash
   node tests/gate-6-harness/run-perf09-acceptance.mjs --mode full --out-dir ./perf09-out
   ```
4. Run the 2-hour endurance pass (`--endurance-sec 7200`, enforcing zero failures/crashes and `<= 150 MB` memory growth):
   ```bash
   node tests/gate-6-harness/run-perf09-acceptance.mjs --mode endurance --out-dir ./perf09-out
   ```

## What It Measures & Enforces (`perf09-evaluator.mjs`)

- **Cold startup median:** Median across `>= 3` comparable runs excluding fixture generation/seeding (`<= 2,000 ms`).
- **Private resident memory:** `WorkingSetPrivate` on Windows or `/proc/<pid>/smaps_rollup` (`Private_Clean + Private_Dirty`) on Linux in decimal MB across the Chrome process tree + Kator server PID (`<= 300 MB` idle, `<= 1,000 MB` editing peak).
- **Playhead feedback & committed-input seek attribution:** Measures timeline playhead DOM/ARIA update latency (`p95 <= 33 ms`) and committed-input (`mouseReleased`) to `requestVideoFrameCallback` frame presentation separately for cold first-asset seeks, warm intra-clip seeks (`>= 100` samples, `p95 <= 250 ms`), and warm cross-asset seeks (`>= 100` samples, `p95 <= 500 ms`), validating presented-frame identity (`<= 0.05 s`) and `stuckSeeks === 0`.
- **Separated single-track & multi-track playback:** Runs dedicated 60 s single-track (`v1 + a1`) and 60 s multi-track (`v1 + v2 + a1 + a2`) `Play preview` workloads (`>= 29 fps`, `<= 1%` dropped frames, and `< 60 ms` multi-track drift with zero skipped followers).
- **Crash, lifecycle recovery & endurance:** Detects Chrome exits, CDP `Inspector.targetCrashed`, GPU process restarts, early server exits, repeated `kator.js` open/close recovery (`--lifecycle-cycles`), and endurance failures/memory growth (`<= 150 MB`). Unit regressions live in `apps/server/src/gate6-perf09-evaluator.test.ts`.
