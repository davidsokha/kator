# Gate 6 — Kator Authoritative FFmpeg MP4 Export Evidence (ADR-G6-01)

- **Branch:** `gate-6/integrated-mp4-export` (PR #34)
- **Architecture:** Per **ADR-G6-01** (`docs/08-roadmap-decisions.md`), Kator owns its authoritative FFmpeg-based export engine (`apps/server/src/media-export.ts`), consuming canonical `film.html` via `@kator/core` `parseFilmComposition()` with no OpenFilm runtime dependency.

## 1. Implemented Capabilities

1. **Timeline-faithful Composition-to-FFmpeg render planner (`buildCompositionRenderPlan` / `buildCompositionFfmpegArgs`):**
   - Preserves **timeline gaps** via a black base canvas (`color=c=black`) and silent base audio (`anullsrc`).
   - Composites **overlapping video & image layers** in track z-order via `overlay=enable='between(t,at,end)'`.
   - Mixes **independent audio tracks** and video-embedded audio via `adelay` + `amix` (probes `hasAudio` so silent videos never fail FFmpeg).
   - Honors **stage dimensions**, **trims/source offsets**, **rational timebase**, **track `hidden`** (skips visual overlay while preserving audio), and **track `muted`** (omits audio while preserving picture).
   - **Fails closed** (`UNSUPPORTED_EXPORT_ELEMENT`) on unsupported elements instead of silently omitting them.
2. **Hardened export lifecycle & editor integration:**
   - Mandatory `baseRevision` (`400`/`409`), single concurrent export (`409`), no-overwrite check (`409`), pre/post original SHA-256 verification, real FFmpeg `-progress pipe:1`, `cancelAllAndWait()` on server shutdown, `validateExportedMp4()` via `ffprobe`, and full `App.tsx` + `agent-client.ts` + `EditorShell.tsx` integration.

## 2. Real FFmpeg Automated Verification (Zero Mock Renderers)

| Test | Result |
| --- | --- |
| `pnpm typecheck` (all 4 packages) | Passed |
| `media-export.test.ts` — 3.0 s gapped timeline export (`ffprobe` H.264 + AAC, 640×360, 3.0 s duration, A/V sync, untouched original SHA-256, `400`/`409` HTTP checks) | Passed |
| `media-export.test.ts` — Decoded `volumedetect` silence on muted track (`< -60 dB`), decoded `signalstats` black pixels on hidden track (`YAVG <= 17`) with audible audio (`> -30 dB`), fail-closed on unsupported `<iframe>`, and `cancelAllAndWait()` `.tmp` cleanup | Passed |
| `media-export.test.ts` — End-to-end HTTP `/export` + polling on silent 29.97 fps (`30000/1001`) video with `ffprobe` frame-rate verification | Passed |

## 3. Remaining Follow-ups

- Gate 5 parameterized template rendering (`editorial title`, `lower third`, `callout`) will be wired into `buildCompositionRenderPlan` once the parallel Gate 5 template contract merges.
