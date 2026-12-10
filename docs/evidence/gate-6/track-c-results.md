# Gate 6 / Track C (PERF-03 / PERF-04) — Verification & Evidence Report

- **Branch:** `gate-6/track-c-proxies` (PR #28 / PR B, based on merged PR #22 `3efd561`)
- **Scope:** Server-side 540p short-GOP H.264 proxy generation, hardware encoder probe with software fallback, bounded derived-media cache & stream leases, original-media SHA-256 verification, and authorized HTTP routes (`/proxy`, `/contact-sheet`). Frontend proxy/contact-sheet integration (Track B2) and shared job scheduling (Track D) remain separate for PR C.

## 1. Hardening Implemented

1. **Shared derived-media lifecycle (`#generateDerivedAtomically`):** Both `ensureProxy()` and `ensureContactSheet()` share disk-headroom checks (`128 MiB`), aggregate cache-budget accounting (`maxBudgetBytes - leasedBytes`, refusing with `INSUFFICIENT_CACHE_BUDGET`), fail-closed cancellable `verifyFileSha256()`, active `.tmp` output-size monitoring during FFmpeg execution, confirmed child-process exit on cancellation/timeout, atomic `renameSync`, and lease-release cache reconciliation.
2. **Initial Phase 0 CFR timing heuristic (`assertSupportedSourceTiming`):** Asynchronously probes source `r_frame_rate` / `avg_frame_rate` via cancellable `ffprobe` before proxy generation; supports standard CFR (including fractional `29.97` / `30000/1001`) and screens obvious VFR (`UNSUPPORTED_VFR_TIMING`, >2% divergence). This is a **heuristic screen**, not guaranteed VFR/PTS equivalence.
3. **Server shutdown cancellation & CI provisioning:** `startLocalServer().close()` calls `cancelAll()`; `.github/workflows/ci.yml` installs and verifies `ffmpeg` and `ffprobe` on Ubuntu runners.
4. **Verified FFprobe output & HTTP integration tests (`apps/server/src/media-proxy.test.ts`):**
   - Verified 1280×720 → 960×540 H.264 output, `has_b_frames === 0`, actual keyframe spacing (`≤ 0.55 s` via `ffprobe` packet `K` flags), fractional `30000/1001` (29.97 fps) preservation, AAC audio stream, and A/V duration alignment (`< 80 ms`).
   - Verified malformed SHA-256 fails closed (`ORIGINAL_MEDIA_CHANGED`), real failed hardware encoder candidate (`h264_nonexistent_hw`) falls back to `libx264`, oversized and leased-budget-exceeding artifacts are rejected (`DERIVED_ARTIFACT_TOO_LARGE` / `INSUFFICIENT_CACHE_BUDGET`), and early-cancellation `cancelAll()` leaves zero `.tmp` files.
   - Verified end-to-end HTTP routes: `405` (POST), `403` (`sec-fetch-site: cross-site`), `401` (missing grant), early subscriber disconnect while concurrent subscribers succeed (`206` Partial Content), `416` Range Not Satisfiable, and `200` contact-sheet metadata + JPEG.

## 2. Automated Verification

| Command | Result |
| --- | --- |
| `pnpm --filter @kator/server typecheck` | Passed |
| `pnpm --filter @kator/server test -- src/media-proxy.test.ts` | Passed (`1` test file, `7` tests) |

## 3. Known Limitations & Mandatory PR C Integration Checks

- **VFR detection is heuristic only** (`r_frame_rate` vs `avg_frame_rate` >2%); does not yet validate non-zero `start_time` or per-frame source-to-proxy PTS equivalence.
- **Cache limits are partially enforced:** leased-byte accounting improves bounds, but strict aggregate disk-pressure verification under concurrent streams remains to be tested.
- **Cancellation tests cover early cancellation** (before FFmpeg mid-encode); active-encoding cancellation and generation-to-stream lease handoff under cache pressure are mandatory PR C integration acceptance checks before enabling proxy playback in the editor.
