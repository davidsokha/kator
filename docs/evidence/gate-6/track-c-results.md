# Gate 6 / Track C (PERF-03 / PERF-04) — Verification & Evidence Report

- **Branch:** `gate-6/track-c-proxies` (PR #28 / PR B, based on merged PR #22 `3efd561`)
- **Scope:** Server-side 540p short-GOP H.264 proxy generation, hardware encoder probe with software fallback, bounded derived-media cache & stream leases, original-media SHA-256 verification, and authorized HTTP routes (`/proxy`, `/contact-sheet`). Frontend proxy/contact-sheet integration (Track B2) and shared job scheduling (Track D) remain separate for PR C.

## 1. Hardening Implemented

1. **Server shutdown cancellation:** `startLocalServer().close()` invokes `mediaProxyManagers.get(runtime)?.cancelAll()`, aborting active/queued FFmpeg jobs and hardware probes.
2. **Disk headroom & strict cache budget:** `assertDiskHeadroom()` checks available filesystem space (`DEFAULT_MIN_DISK_HEADROOM_BYTES = 128 MiB`) before generation; oversized outputs (`> maxBudgetBytes`) are rejected before atomic `renameSync`; releasing the last lease in `acquireLease()` reconciles `enforceCacheBudget()`.
3. **Original-media integrity verification:** On cache miss, `verifyFileSha256()` streams the source file to verify it matches the registered `asset.sha256` before publishing under that fingerprint (`ORIGINAL_MEDIA_CHANGED` on mismatch).
4. **Verified FFprobe output & HTTP integration tests (`apps/server/src/media-proxy.test.ts`):**
   - Verified 1280×720 → 960×540 H.264 output, `has_b_frames === 0`, AAC audio stream, and duration alignment via real `ffprobe`.
   - Verified real failed hardware encoder candidate (`h264_nonexistent_hw`) falls back to `libx264`.
   - Verified end-to-end HTTP routes: `405` (POST), `403` (`sec-fetch-site: cross-site`), `401` (missing grant), `206` Partial Content, `416` Range Not Satisfiable, and `200` contact-sheet metadata + JPEG.

## 2. Automated Verification

| Command | Result |
| --- | --- |
| `pnpm --filter @kator/server typecheck` | Passed |
| `pnpm --filter @kator/server test -- src/media-proxy.test.ts` | Passed (`1` test file, `6` tests) |
