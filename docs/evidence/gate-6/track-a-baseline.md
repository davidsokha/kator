# Gate 6 / Track A (PERF-01) — Baseline Audit & Harness Report

- **Base SHA:** `b1defdc722367a54288b1330a9ce1140bbfe33b1` (`origin/main`)
- **Branch:** `vivid_zenith_leaps_16h26`
- **Recorded:** 2026-12-09
- **Provenance manifest:** [`provenance-manifest.json`](./provenance-manifest.json)
- **Harness:** `apps/web/src/editor/perf-baseline.test.tsx`

## 1. Automated Baseline Verification

| Command | Result |
| --- | --- |
| `pnpm --filter @kator/web test -- --run` | Passed (`20` test files, `97` tests) |
| `pnpm --filter @kator/web test -- src/editor/perf-baseline.test.tsx` | Passed (`1` test file, `3` tests: 500 seeded seeks, 200-step drag burst, 10 open/close cycles) |

## 2. Verified Code-Level Findings on `b1defdc`

1. **Dual `preload="auto"` video elements & full remounts on cross-clip scrub (`PreviewMonitor.tsx`):**
   - Renders both `<video key={activePreviewUrl} preload="auto">` and a hidden speculative `<video key={nextVideoUrl} data-preview-preload="next" preload="auto">` simultaneously.
   - Rapid cross-clip scrubbing remounts both elements without explicit `pause()`, `removeAttribute('src')`, or `load()` teardown on unmount/switch, creating a primary hypothesis for decoder/GPU memory accumulation on 8 GB integrated-GPU systems.
2. **Overlapping seek effects (`PreviewMonitor.tsx`):**
   - Three separate `useEffect` hooks (`isPlaying`, `seekVersion`, and paused `activeOffset`) invoke `requestVideoSeek`.
   - `findActiveClipOnTrackKind` and `nextVideoUrl` re-scan/sort `project.clips` on every playhead update.
3. **Editor-level playhead state (`EditorShell.tsx`):**
   - `state.playhead` lives in top-level `useReducer`, causing shell-level re-renders on every playhead tick.
4. **Background FFmpeg concurrency (`apps/server/src/media-peaks.ts`):**
   - `MAX_CONCURRENT_DECODES = 2`, exceeding the Track D low-profile budget of `1` concurrent background media job.
5. **Server byte-range cleanup (`apps/server/src/media-access.ts`):**
   - Already present at `b1defdc` with HMAC-signed short-lived grants and streaming byte ranges; regression tests for aborted-request stream destruction should be verified in Track B1.

## 3. Unavailable / Pending Evidence

- **Physical reference-hardware reproduction (i5-8250U / Intel UHD 620 / 8 GB RAM):** Not yet run (current workstation is AMD Ryzen 9 5900HS / RTX 3080 / 15.4 GB RAM).
- **Real browser crash reproduction, `chrome://gpu`, Windows private working set, and `requestVideoFrameCallback` seek latencies:** Unavailable from jsdom; requires a real Chromium run against a production build and pinned 30-second fixture.

## 4. Next Step

Proceed to **Track B1 (`PERF-02`)**: disable speculative `nextVideoUrl` preload on the low profile, unify `PreviewMonitor.tsx` seek scheduling into a single latest-request-wins controller with generation IDs, switch to `preload="metadata"` with explicit media teardown (`pause()`, `removeAttribute('src')`, `load()`), and isolate transient playhead updates.
