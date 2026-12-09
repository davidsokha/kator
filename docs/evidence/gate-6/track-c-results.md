# Gate 6 / Track C (PERF-03 / PERF-04) — Verification & Evidence Report

- **Branch:** `gate-6/track-c-proxies` (PR #28 / PR B, based on merged PR #22 `3efd561`)
- **Scope:** Server-side 540p short-GOP H.264 proxy generation, hardware encoder probe with software fallback, bounded derived-media cache & stream leases, original-media SHA-256 verification, and authorized HTTP routes (`/proxy`, `/contact-sheet`). Frontend proxy/contact-sheet integration (Track B2) and shared job scheduling (Track D) remain separate for PR C.

## 1. Hardening Implemented

1. **Shared derived-media lifecycle (`#generateDerivedAtomically`):** Both `ensureProxy()` and `ensureContactSheet()` share disk-headroom checks (`128 MiB`), fail-closed cancellable SHA-256 verification, active output-size monitoring during FFmpeg execution (kills FFmpeg if `.tmp` exceeds `maxBudgetBytes`), confirmed child-process exit on cancellation/timeout, atomic `renameSync`, and lease-release cache reconciliation.
2. **Server shutdown cancellation & CI provisioning:** `startLocalServer().close()` calls `cancelAll()`; `.github/workflows/ci.yml` installs and verifies `ffmpeg` and `ffprobe` on Ubuntu runners.
3. **Verified FFprobe output & HTTP integration tests (`apps/server/src/media-proxy.test.ts`):**
   - Verified 1280×720 → 960×540 H.264 output, `has_b_frames === 0`, actual keyframe spacing (`≤ 0.55 s` via `ffprobe -skip_frame nokey`), AAC audio stream, and A/V duration alignment (`< 80 ms`).
   - Verified malformed SHA-256 fails closed (`ORIGINAL_MEDIA_CHANGED`), real failed hardware encoder candidate (`h264_nonexistent_hw`) falls back to `libx264`, and oversized artifacts are rejected (`DERIVED_ARTIFACT_TOO_LARGE`).
   - Verified end-to-end HTTP routes: `405` (POST), `403` (`sec-fetch-site: cross-site`), `401` (missing grant), concurrent `206` Partial Content subscribers, `416` Range Not Satisfiable, and `200` contact-sheet metadata + JPEG.

## 2. Automated Verification

| Command | Result |
| --- | --- |
| `pnpm --filter @kator/server typecheck` | Passed |
| `pnpm --filter @kator/server test -- src/media-proxy.test.ts` | Passed (`1` test file, `6` tests) |
