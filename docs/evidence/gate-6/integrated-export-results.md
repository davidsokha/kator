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

## 3. Historical Outstanding Gate 6 Acceptance Requirements (at PR #34)

PR #34 established the incremental Kator-owned export foundation. At that time, the following items remained mandatory Gate 6 acceptance requirements in follow-up PRs (subsequent progress is recorded in Section 4):

- **Exact frame-count validation** (`nb_frames` / decoded frame-count parity against expected composition frame count, beyond duration tolerance).
- **Preview/export composition parity** (overlapping video layers, transparent image compositing, independent audio mixing, and marker-based A/V sync verification).
- **Active-encoding cancellation** (proven termination of an actively encoding FFmpeg subprocess mid-render with zero surviving child processes).
- **Gate 5 template rendering** (`editorial title`, `lower third`, `callout` wired into `buildCompositionRenderPlan` once the Gate 5 template contract merges).
- **Canonical 30-second showcase & physical low-end PC acceptance (`PERF-09`).**

## 4. Gate 6 Hardening and Export Correctness (G6-B)

- **PR #31 merged (`8f5ac4f` on `main`):** Reconciled proxy acceptance hardening (`kator-proxy-v2`, sequential full-frame `frame=pts_time` verification, exact frame-count equality, strict `parseFramePtsOutput`, confirmed subprocess termination, and atomic lease handoff with zero-leak HTTP early-return cleanup).
- **Exporter fixes (`apps/server/src/media-export.ts`):**
  - `validateExportedMp4` verifies exact decoded `nb_read_frames` (`-count_frames`) against expected rational composition frame count.
  - `buildCompositionFfmpegArgs` preserves alpha transparency on `<img>` overlays (`format=rgba`, `pad=...:color=black@0`), sets `-framerate` to the project frame rate on looped `<img>` inputs, normalizes `<video>` streams with `fps=${fpsExpr}` before `setpts` placement so all placement rounding happens on the project frame grid (`round((at.ticks * at.rateDenominator / at.rateNumerator) / TB)`), uses half-open `gte(t,at)*lt(t,end)` overlay intervals, and applies a `1e-6` boundary epsilon (`bound`) on `trim` and `overlay` expressions.
- **Automated G6-B verification (`apps/server/src/gate6-export-parity.test.ts`, 6 tests; `apps/server/src/templates/template-export.test.ts`, 5 tests):**
  - Fractional frame rates (`24000/1001` 48 frames, `30000/1001` 90 frames) and VFR (`15` + `30` fps, pre-verified `45` VFR frames with varying PTS deltas) -> CFR `30/1` (`60` frames) export with exact decoded frame counts and pixel-verified transition boundaries (expected `fps=30/1` `round=near` selection at frame `29`, the `0.9667s` midpoint between `14/15s` and `1.0s`).
  - Non-integer-second clip boundaries (`[2, 5)` frames at `30`, `23.976` (`24000/1001`), and `29.97` (`30000/1001`) fps) verified frame-by-frame across frames `1`, `2`, `4`, and `5`.
  - Time-varying source-frame identity (`[2, 5)` placed at `at=1/30s`) and fractional `lower_third` template placement (`at=1/30s`) confirming exact source-frame mapping and `templateOpacity` fade alignment.
  - Project-grid placement for still images (`<img>`) and mixed-rate `25` fps `<video>` at `at=3/30s` on a `30` fps project.
  - Marker-based A/V synchronization (`<= 33.4 ms`, within one `30` fps output frame) measured with 2 ms RMS windows between visual flash and 1 kHz audio burst onsets across `at=0.5s` timeline placement.
  - Exporter-side overlapping video layers (`v1` + `v2`), transparent RGBA PNG composition (`v3`), independent audio mixing (`a1` 440 Hz + `a2` 880 Hz verified via direct FFmpeg bandpass probe), and all three approved templates (`editorial_title`, `lower_third`, `callout`).
- **PR #49 merged (`c6c2f60` on `main`):** G6-B export correctness complete and frozen.

## 5. Browser Preview/Export Composition Parity (G6-C)

- **Preview composition updates (`apps/web/src/editor/EditorShell.tsx`, `apps/web/src/editor/PreviewMonitor.tsx`, `apps/web/src/editor/PreviewLayers.tsx`, `apps/web/src/editor/template-overlay.tsx`, `apps/web/src/editor/editor.css`):**
  - `findActiveClipsOnTrackKind` resolves all active clips covering `playhead` in composition order (track order, then clip order) with per-layer `trackHidden` / `trackMuted` semantics and rational `sourceIn + offset` timing.
  - `compositionZOrder` assigns one unified z-index across all active visual clips (primary picture, secondary videos/transparent PNGs, and templates), and `activeTemplates` suppresses templates only beneath opaque `<video>` clips (preserving templates beneath transparent `<img>` overlays).
  - Preserves the single-track low-spec fast path (`0` extra overlay or audio elements when `<= 1` visual clip and `<= 1` audio clip are active).
  - Consolidates clock ownership: `PreviewMonitor` drives playhead from the primary `<video>` when active, and `EditorShell` owns the wall-clock loop when `!isOnPlayableVideo` (using the same composition-order primary check and rebasing immediately on explicit `seekVersion` seeks). Secondary followers pause when the primary `<video>` buffers/seeks, and all followers (primary independent `<audio>` + secondary `<video>`/`<audio>`) share `PLAYBACK_DRIFT_RESYNC_SEC = 0.06` (`400 ms` cooldown), `PreviewSeekScheduler` frame-accurate seeking, and `teardownMediaElement` cleanup.
- **Automated G6-C verification:**
  - `apps/web/src/editor/preview-composition-parity.test.tsx` (7 tests): verifies single-track fast path (`0` extra elements), multi-track visual stacking, unified template z-order above video overlays and beneath transparent `<img>` (and primary transparent `<img>` above template), single-frame 30 fps (`33.33 ms`) secondary `<video>` seeking, `teardownMediaElement` cleanup on unmount, primary-buffering follower pause/resume, independent audio mixing (`a1` + `a2`), half-open end boundaries, and per-track `hidden`/`muted` semantics.
  - `apps/web/e2e/composition-parity.e2e.ts` (1 Chromium E2E test): compares live `.kator-preview-stage` screenshot RGB pixels against the server-exported MP4 across `t=0.25s`, `t=1.00s`, and `t=1.75s` (time-varying `ramp.mp4`, overlapping `blue.mp4`, transparent red-box PNG, and `lower_third` lime plate pixels), measures live Chromium two-track `440 Hz` (`a1`) + `880 Hz` (`a2` via `ExtraAudioLayer`) audio mixing via Web Audio `AnalyserNode` alongside exported MP4 bandpass probes, and verifies video -> gap -> image clock transitions plus explicit seeks during image playback.
- **Evidence limitations carried into G6-D / `PERF-09`:**
  - `ramp.mp4` changes by `4` RGB levels per frame while `expectRgbMatch` allows `35` RGB units (proving time-varying content agreement across `t=0.25s` and `t=1.75s`, not single-frame offset detection).
  - `PLAYBACK_DRIFT_RESYNC_SEC = 0.06` (`400 ms` cooldown) is enforced by implementation; quantitative sustained playback drift measurement and stricter single-frame identity assertions are carried into G6-D and physical `PERF-09` acceptance.
- **Remaining Gate 6 workstreams:** G6-D (integrated reliability & security, including active export cancellation, genuine grant expiry, confirmed active-stream disconnect, exceptional stream-setup cleanup, resource exhaustion, sustained playback drift, and recovery), G6-E (physical `PERF-09` on reference hardware, PR #32), and G6-F (canonical 30-second demonstration).
