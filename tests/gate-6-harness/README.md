# Gate 6 / PERF-09 Physical Hardware Acceptance Harness

This directory contains the reproducible Chromium benchmark and physical reference-hardware acceptance harness for **Gate 6 (Issue #7)**.

## Target Reference Hardware (`PERF-09`)

- **OS:** Windows 11
- **CPU:** Intel Core i5-8250U (4 cores) or equivalent
- **GPU:** Intel UHD 620-class integrated graphics
- **RAM:** 8 GB RAM, SSD

## Staged Physical Execution Sequence

1. Build the production workspace once:
   ```bash
   pnpm build
   ```
2. **Stage 1 — Quick preflight** (pass `--idle-stabilize-sec 60 --idle-sample-sec 30` so physical idle memory uses the adopted 60 s stabilization / 30 s sampling windows rather than quick-mode 3 s / 4 s defaults):
   ```bash
   node tests/gate-6-harness/run-perf09-acceptance.mjs --mode quick --idle-stabilize-sec 60 --idle-sample-sec 30 --out-dir ./perf09-out
   ```
3. **Stage 2 — Full interactive benchmark** (only after Stage 1 succeeds; 3 comparable startup & cohort runs, `>= 100` warm intra & `>= 100` warm cross seeks, 10,000 seeded seeks, 5-minute drag, separate 60 s single-track & multi-track 540p/30fps playback, 3 Chromium lifecycle reopen cycles):
   ```bash
   node tests/gate-6-harness/run-perf09-acceptance.mjs --mode full --endurance-sec 0 --out-dir ./perf09-out
   ```
4. **Stage 3 — Complete acceptance with 2-hour endurance** (only after Stage 2 passes):
   ```bash
   node tests/gate-6-harness/run-perf09-acceptance.mjs --mode full --out-dir ./perf09-out
   ```

## Mandatory Manual Physical-Acceptance Evidence Checklist

Automated provenance captures OS, CPU, RAM, GPU adapter/driver, Chrome version/flags, `gitSha`, `gitDirty`, `pnpm-lock.yaml` SHA-256, and fixture SHA-256 hashes. Complete and attach the following manual checks alongside `perf09-full-report.json`:

- [ ] **Reference hardware equivalence:** Confirm physical test machine matches Win11 / Core i5-8250U (4 cores) / Intel UHD 620 / 8 GB RAM / SSD (no AC throttling or background heavy workloads).
- [ ] **Repository & lockfile cleanliness:** Confirm `gitDirty === false` and `pnpm-lock.yaml` matches the reviewed commit.
- [ ] **Browser hardware video decoding:** Save `chrome://gpu` ("Graphics Feature Status" -> Video Decode: Hardware accelerated) alongside the report.
- [ ] **Storage & cache state:** Confirm cold proxy cache directory and SSD free space (`>= 10 GB`) before starting Stage 3.
- [ ] **Partial evidence:** If a run aborts mid-flight, preserve `perf09-<mode>-report-partial.json` and explain the failure before retrying.

## What It Measures & Enforces (`perf09-evaluator.mjs`)

- **Cold startup median:** Median across `>= 3` comparable runs from stopped processes to a visible project and a confirmed timeline selection (`<= 2,000 ms`). Before timing, the harness seeds one clip and prepares its verified proxy. It switches to the seek workload after timing. The OS cache is left as found. Add `--startup-trace` to a diagnostic run to retain local Chrome traces of navigation, snapshot parsing, rendering and readiness. Review trace contents before sharing them.
- **Private resident memory:** `WorkingSetPrivate` on Windows or `/proc/<pid>/smaps_rollup` on Linux in decimal MB:
  - Initial idle on small paused project (`singleTrack60s`, no active jobs, `60 s` stabilization + `30 s` sampling; `<= 300 MB` idle)
  - Post-seek idle, post-close, and post-reopen medians retained separately as resource-retention evidence
  - Single-track proxy editing (`<= 1,000 MB` decimal peak budget)
  - Multi-track editing & post-close recovery (reported separately)
  - Interrupted workloads (visibility/focus loss) are marked incomplete (`UNAVAILABLE`) rather than passing
- **Committed-input seek attribution & frame identity:** Verifies `op.presented === true`, exact asset ID, `undispatchedCommits === 0`, and `presentedFrameMaxErrorSec <= 0.017` across cohort seeks, final seeded-stress click, final drag release, and post-reopen lifecycle seeks (zero adjacent-frame excuse).
- **Endurance memory growth:** Compares equivalent workload-phase medians at minutes 10–20 vs 110–120 sampled every 5 seconds (`<= max(50 MB, 10% of baseline)`), retaining timestamped raw samples.
- **Visibility-aware playback attribution:** Unobscured single-track playback requires `>= 29` FPS and `<= 1%` dropped frames with valid `requestVideoFrameCallback` (`rVFC`) compositor evidence and explicit unobscured visibility throughout playback. Multi-track playback evaluates the topmost visible video layer (`visibleLayer`) plus `<= 60 ms` post-`0.6 s` synchronization (failing on any missing post-settle master or follower observations) while preserving occluded primary counters (`occludedPrimary`). Contradictory or missing evidence fails closed as `UNAVAILABLE`. Note that `rVFC` establishes frame submission to the compositor rather than independently verified physical screen presentation.
- **Playhead feedback attribution:** Measures browser `pointerdown`/`pointermove` `event.timeStamp` → verified matching playhead mutation → `requestAnimationFrame` (`<= 33 ms` p95), preserving CDP transport timing (`CDP→rAF`), handler input delay, display refresh rate (`Hz`), and full input accounting (`noOpTargets`, `supersededDragTargets`, `invalidCoordinates`, `mismatchedAtRaf`, `missingObservations`, `failedFinalTargets`) within viewport-reachable ruler bounds. Note that `rAF` indicates a rendering opportunity rather than independently verified physical scanout.
- **Evaluator regressions:** `apps/server/src/gate6-perf09-evaluator.test.ts` (10 tests).

## Known Measurement Limitations & Freeze Status (Development Integration)

This harness is integrated as a diagnostic baseline and **frozen** for development readiness; integration does **not** certify PERF-09 or close Gate 6. Remaining validation items are retained on the Gate 6 release-readiness track:

- **Compositor vs. physical scanout:** `rVFC` (`requestVideoFrameCallback`) measures frame submission to the compositor and `rAF` (`requestAnimationFrame`) measures rendering opportunities, not independently verified physical display scanout.
- **Unverified post-PR-#62 physical preflight & idle memory:** Prior Stage 1 preflight on non-reference hardware (`DESKTOP-9GPA2N7`) failed the `300 MB` idle private working set limit (`355.7 MB`), and no post-PR-#62 Stage 1 preflight has been run.
- **Deferred full physical acceptance:** Reference-hardware qualification (`Core i5-8250U / UHD 620 / 8 GB RAM / Windows 11`), Stage 2 (`10,000` seeded seeks, resource retention), Stage 3 (`2-hour` endurance), and intermittent Linux synchronization under load remain open on the release-readiness track.
