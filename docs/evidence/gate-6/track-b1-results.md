# Gate 6 / Track B1 (PERF-02) — Verification & Evidence Report

- **Base SHA:** `b1defdc722367a54288b1330a9ce1140bbfe33b1` (`origin/main`)
- **PR Scope (PR A):** Spec (`docs/gate-6-performance-spec.md`), Provenance Gate, Track A (`PERF-01`), and Track B1 (`PERF-02`)
- **Preserved Future Tracks:** Track C, B2, and D are preserved on `origin/gate-6/backup-full-6b62629` for staged PR B and PR C.

## 1. Track B1 Changes Completed

1. **Single-in-flight seek scheduler (`apps/web/src/editor/preview-seek-scheduler.ts`):**
   - Enforces at most 1 active seek + 1 replaceable pending target (no unbounded backlog).
   - Monotonic source generation IDs reject stale `loadedmetadata` / `seeked` callbacks after source switches.
   - 15 Hz (`66 ms`) drag-cadence rate limiting with immediate flush on explicit `seekVersion` jumps/releases.
   - 4 s stuck-seek timeout recovery.
   - Tightened `clampMediaOffset` from `duration - 0.05` to `duration - 0.001` so legitimate final frames are preserved.
2. **Consolidated seek path & low-profile teardown (`apps/web/src/editor/PreviewMonitor.tsx`):**
   - Consolidated overlapping `seekVersion` and paused `activeOffset` effects into one unified video seek effect connected to the 15 Hz drag cadence.
   - Defaulted `lowSpecProfile = true` (disables speculative hidden `nextVideoUrl` `<video preload="auto">`, uses `preload="metadata"` on active `<video>`/`<audio>`).
   - Coordinated `setSource()` and `teardownMediaElement()` (`pause()`, `removeAttribute('src')`, `load()`) strictly inside `useEffect`.
3. **Playhead state isolation (`EditorShell.tsx`):**
   - Explicitly deferred pending real Chromium profiling to confirm whether shell-level playhead updates exceed the 33 ms input-to-playhead budget after Track B1 decoder stabilization.

## 2. Automated Verification

| Check | Scope | Result |
| --- | --- | --- |
| `pnpm fmt:check` | Workspace | Passed |
| `pnpm typecheck` | All 4 workspace packages | Passed |
| `pnpm --filter @kator/web test` | All web unit & harness tests | Passed |

## 3. Pending / Unavailable Evidence (Required Before Gate 6 Exit)

- **Real Chromium before/after benchmark (5-minute continuous cross-asset scrubbing):** Not yet executed in this environment; jsdom tests verify scheduler/lifecycle invariants only and do not substitute for real Chromium decoder/GPU memory measurements.
- **Physical reference-hardware acceptance (`PERF-09` on Windows 11 / i5-8250U / Intel UHD 620 / 8 GB RAM):** Pending. The original browser scrubbing crash is **not** declared resolved until verified on real Chromium and reference hardware.
