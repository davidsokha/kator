# Gate 2 — Creative runtime feasibility harness and acceptance criteria

**Status:** Isolated harness and acceptance criteria prepared (`2026-12-08`); Gate 2 execution remains pending owner review of Gate 1 and explicit Gate 2 run.

This document defines the exact verification protocol and pass/fail criteria for [Gate 2](06-phase-0.md#gate-by-gate-work-items) and [Issue #3](https://github.com/davidsokha/kator/issues/3) before adding `openfilm` (`0.5.4`) to the production workspace.

## 1. Isolation boundary

- The Gate 2 harness lives in [`tests/gate-2-harness/`](../tests/gate-2-harness/) and is **not** a pnpm workspace package.
- Production `package.json` and `pnpm-lock.yaml` must **not** depend on `openfilm` or `@ui-sdk/*` until Gate 2 feasibility evidence passes.
- All generated test clips and outputs write to `tests/gate-2-harness/.out/` (gitignored) or OS temp directories; never commit large media binaries to Git.
- Any isolated `openfilm@0.5.4` installation runs inside an external temporary directory (`os.tmpdir()`) when explicitly invoked with `--allow-install`.

## 2. Synthetic rights-cleared test corpus

`node tests/gate-2-harness/generate-fixtures.mjs` generates deterministic FFmpeg synthetic media (zero private/copyrighted footage):

| Fixture | Specification | Purpose |
| --- | --- | --- |
| `clip-01.mp4`, `clip-02.mp4`, `clip-03.mp4` | Three `1920x1080`, `30/1` fps, `10s` each (`30s` total), H.264 + AAC 48 kHz | 30-second vertical slice timeline assembly, trim, and export |
| `clip-2997.mp4` | `1920x1080`, `30000/1001` (`29.97`) fps, `5s`, H.264 + AAC | Rational timing, `#t=in,out` round-trip, and non-integer fps bounds |
| `clip-vfr.mp4` | Synthetic variable frame rate (`fps_mode vfr`, mixed frame durations) | Verify VFR source PTS handling or explicit deterministic rejection |
| `sync-flash.mp4` | `6s` `1920x1080` `30/1` fps with white visual flash + `1 kHz` audio impulse at `0.5s` and `5.0s` | End-to-end A/V sync measurement within `±1` frame (`±33.33 ms`) |
| `title.html` | Deterministic page implementing `window.film.frame(t)` | Out-of-order sampled frame hash determinism check |
| `film.html` | Canonical composition referencing local clips + `title.html` | Load, edit round-trip, lock/disabled attribute preservation |

`manifest.json` records exact SHA-256 checksums, dimensions, rational `avg_frame_rate` / `r_frame_rate`, durations, and audio sample rates.

## 3. Mandatory Gate 2 acceptance criteria

All criteria below must pass without conditional workarounds to mark Gate 2 passed:

1. **Canonical `film.html` round-trip:**
   - Load `film.html`, trim a clip, select a clip, preserve stable clip/track IDs, preserve `<section locked>` and `<video disabled>`, and retain unknown attributes or fail explicitly.
   - Verify round-trip quantization of `30000/1001` frame intervals (`1.001s` = `30` frames) through OpenFilm `#t=in,out` decimal seconds without frame drift.
   - Verify VFR clip (`clip-vfr.mp4`) either maps source PTS accurately or fails with an explicit structured diagnostic (no silent drift).
2. **Deterministic procedural frame rendering:**
   - Sample `window.film.frame(t)` out of order (e.g. `t = 2.5, 0.0, 4.0, 2.5, 1.0`) under pinned Chromium switches in `openfilm@0.5.4`.
   - Repeated timestamps (`t = 2.5`) must yield identical frame pixel hashes in the pinned environment.
3. **Export & media correctness (`verify-media.mjs`):**
   - Exported `1080p` MP4 passes `ffprobe` stream validation (1 H.264 video stream `1920x1080`, 1 AAC audio stream when audio tracks exist).
   - Export duration matches expected sequence duration within `±1` output frame (`1 / fps`).
   - Full decode `ffmpeg -v error -i <export.mp4> -f null -` exits `0` with zero decode errors.
   - `sync-flash.mp4` round-trip export preserves visual-flash to audio-impulse offset within `±1` frame at both start (`0.5s`) and end (`5.0s`).
4. **Source media integrity & relink:**
   - All original source SHA-256 digests match `manifest.json` after import, editing, preview, failed/cancelled export, and completed export.
   - Missing asset path triggers an explicit missing-media error without silent fallback; relinking validates metadata/fingerprint.
5. **Offline & egress isolation:**
   - Editing, preview, and MP4 export succeed completely offline (`unshare --net` or equivalent network isolation) once Chromium is cached, with zero calls to `openfilm.dev` (`account.mjs`, `community-*`, `fetch-hosted.mjs`).

## 4. Running the harness locally

```sh
# 1. Generate synthetic media fixtures and baseline film.html / title.html
node tests/gate-2-harness/generate-fixtures.mjs

# 2. Verify source SHA-256 hashes and FFprobe metadata
node tests/gate-2-harness/verify-media.mjs --manifest tests/gate-2-harness/.out/manifest.json

# 3. Verify an exported MP4 (once rendered during Gate 2)
node tests/gate-2-harness/verify-media.mjs \
  --manifest tests/gate-2-harness/.out/manifest.json \
  --export tests/gate-2-harness/.out/export.mp4 \
  --expected-duration 30

# 4. Run isolated OpenFilm 0.5.4 probe in an external temp dir (opt-in; downloads openfilm@0.5.4 only outside repo)
node tests/gate-2-harness/run-isolated-openfilm-probe.mjs --allow-install
```

**Gate 2 decision rule:** Any failure on timing drift, source mutation, decode errors, non-deterministic frames, or unexpected outbound egress triggers a Go/No-Go ADR before expanding workspace dependencies. A conditional result is not a pass.
