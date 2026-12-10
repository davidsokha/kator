# Gate 6 — Kator Authoritative FFmpeg MP4 Export Evidence (ADR-G6-01)

- **Branch:** `gate-6/integrated-mp4-export` (PR #34)
- **Architecture:** Per **ADR-G6-01** (`docs/08-roadmap-decisions.md`), Kator owns its authoritative FFmpeg-based export engine (`apps/server/src/media-export.ts`), consuming canonical `film.html` via `@kator/core` `parseFilmComposition()` with no OpenFilm runtime dependency.

## 1. Implemented Capabilities (not full acceptance)

The following describes code paths merged in PR #34, not proof of complete composition fidelity. The test matrix below defines the verified subset.

1. **Timeline-faithful Composition-to-FFmpeg render planner (`buildCompositionRenderPlan` / `buildCompositionFfmpegArgs`):**
   - Preserves **timeline gaps** via a black base canvas (`color=c=black`) and silent base audio (`anullsrc`).
   - Composites **overlapping video & image layers** in track z-order via `overlay=enable='between(t,at,end)'`.
   - Mixes **independent audio tracks** and video-embedded audio via `adelay` + `amix` (probes `hasAudio` so silent videos never fail FFmpeg).
   - Honors **stage dimensions**, **trims/source offsets**, **rational timebase**, **track `hidden`** (skips visual overlay while preserving audio), and **track `muted`** (omits audio while preserving picture).
   - **Fails closed** (`UNSUPPORTED_EXPORT_ELEMENT`) on unsupported elements instead of silently omitting them.
2. **Hardened export lifecycle & editor integration:**
   - Mandatory `baseRevision` (`400`/`409`), single concurrent export (`409`), **atomic no-overwrite publication** (`fs.linkSync` + `fs.unlinkSync`, rejecting `EEXIST` with `EXPORT_FILE_EXISTS`), pre/post original SHA-256 verification, fail-closed `probeHasAudioStream()`, real FFmpeg `-progress pipe:1`, **confirmed subprocess termination** on cancellation/timeout (no premature settlement fallback; export slot stays occupied until `child` emits `close`/`error`), `cancelAllAndWait()` on server shutdown, frame-aware `validateExportedMp4()` via `ffprobe`, and full `App.tsx` + `agent-client.ts` + `EditorShell.tsx` integration.

## 2. Real FFmpeg Automated Verification (Zero Mock Renderers)

| Test | Result |
| --- | --- |
| `pnpm typecheck` (all 4 packages) | Passed |
| `media-export.test.ts` — 3.0 s gapped timeline export (`ffprobe` H.264 + AAC, 640×360, 3.0 s duration, audio/video stream-duration agreement (not marker-based sync), untouched original SHA-256, `400`/`409` HTTP checks) | Passed |
| `media-export.test.ts` — Decoded `volumedetect` silence on muted track (`< -60 dB`), cross-platform `ffmpeg blackdetect` (`black_duration >= 0.9 s`) on the muted+hidden fixture; a separate hidden-only fixture verifies audible audio (`> -30 dB`), fail-closed on unsupported `<iframe>`, and `cancelAllAndWait()` `.tmp` cleanup | Passed |
| `media-export.test.ts` — End-to-end HTTP `/export` + polling on silent 29.97 fps (`30000/1001`) video with `ffprobe` frame-rate verification | Passed |

## 3. Outstanding Gate 6 Acceptance Requirements

This PR establishes the incremental Kator-owned export foundation. The following items remain mandatory Gate 6 acceptance requirements in follow-up PRs (Issue #7 remains open):

- **Exact frame-count validation** (`nb_frames` / decoded frame-count parity against expected composition frame count, beyond duration tolerance).
- **Preview/export composition parity** (overlapping video layers, transparent image compositing, independent audio mixing, and marker-based A/V sync verification).
- **Active-encoding cancellation** (proven termination of an actively encoding FFmpeg subprocess mid-render with zero surviving child processes).
- **Gate 5 template rendering** (`editorial title`, `lower third`, `callout` wired into `buildCompositionRenderPlan` once the Gate 5 template contract merges).
- **Canonical 30-second showcase & physical low-end PC acceptance (`PERF-09`).**
