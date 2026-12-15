# Trial 1A, phase C: end-to-end 9:16 Khmer reel production run (partial, not accepted)

Date: 2026-12-16. Code: `main` at `22b0a53` (built via `pnpm build`). This records the first phase C run of [Trial 1A](../../launch-checklist.md), following [phase A](phase-a.md) and [phase B](phase-b.md). **Trial 1A is not accepted.** Written footage rights, human review of the Khmer caption draft, and visible-window playback/Windows qualification remain open.

## Footage, rights and privacy

- Same episode as phases A and B: one commercial streaming series episode in Matroska (`H.264` `1920x1080` at `24000/1001` fps, one `AAC` stereo audio stream, six SubRip text subtitle streams, `3906.653 s`, `2,808,122,851` bytes), linked read-only in place from the owner's mounted drive.
- **No written rights statement has been provided.** Recorded as owner-directed local use only; permission for public use or release is not established.
- **Khmer translations:** No live provider calls ran (`KATOR_LIVE_PROVIDER_CONSENT` unset). Thirty English cues covering a `75.993 s` (`~76 s`) interrogation dialogue scene were translated into Khmer in-session (`0` `captionTextProblem` errors) so the real transcript-review, `libass` shaping, and export paths ran end to end. The `Reviewed` state exercised in the Transcript UI is **product review state, not human linguistic approval**; it was set in the same automated session. **Human review of the Khmer captions remains open.**
- Project state and the extended proxy cache were written to physical `ext4` outside the repository; the exported MP4 and draft JSON were kept locally outside the repository for owner review. No file name, path, hash, subtitle text, frame, or audio is committed here.

## Environment and method

- Linux, Node `v22.23.2`, FFmpeg `8.0.1` (`--enable-libass`, `--enable-libharfbuzz`, `--enable-libfreetype`, `--enable-libx264`).
- Real launcher (`apps/server/dist/kator.js --editor`) with `KATOR_MEDIA_CACHE_PROFILE=extended` on physical `ext4`, plus headless Chromium (`Playwright`) at `1440x900`.
- **Two initial harness observations:**
  1. Running with `stateDir` on `/tmp` (`tmpfs`) caused Kator's cache policy (`media-cache-config.ts`) to fall back from `extended` to `standard` (`512 MiB`) and fail the build cleanly in `2.46 s` while concurrent transcript review (`50.4 s`) stayed responsive. Moving project/state to `ext4` enabled the `2 GiB` extended profile.
  2. Warm UI interaction runs executed after the cold proxy build finished; lock/stale-command refusals were exercised against the running server, and stale-proposal approval (`409 STALE_REVISION`) was exercised in a temporary copy of the reopened project via `ProjectManager.stageProposal` and `POST /proposals/:id/approve`.

## Phase C checklist status

| Checklist item | Outcome | Evidence / measured result |
| --- | --- | --- |
| 1. Confirm documented footage rights | **Open (owner)** | Owner-directed local drive path only; no written rights statement provided |
| 2. Select and review acquired transcript | **Passed** | Imported in place (`9.1 s`); inventory `84 ms`; acquired `eng` non-SDH (`693 ms`, `815` cues, `0` caption-font problems) |
| 3. Choose 60–90 s narrative segment | **Passed** | Isolated `75.993 s` (`1,822` frames at `24000/1001` fps) scene with `30` non-overlapping dialogue cues |
| 4. Prepare and review Khmer translations | **Drafted (human review open)** | Translated 30 cues in-session (`0` live provider calls); edited and toggled the Transcript UI `Reviewed` state (`67.1 s` cold concurrent / `4.2–5.9 s` warm). UI review state is not human linguistic approval; human review remains open |
| 5. Apply timed Khmer captions | **Passed** | Applied `Add 30 subtitles` from Transcript tab into `t-captions` (`firstDraftMs: 25.4 s` warm reopen) |
| 6. Reframe to `1080 × 1920` | **Passed (friction noted)** | Applied `Fill frame`, `Zoom: 128%`, `X: -4.0%` in Inspector; alternating reverse-shots show per-shot split/pan is needed (finding 3) |
| 7. Apply source-space subtitle mask | **Passed** | Applied `Cover subtitles` -> `Black` (`drawbox=96:864:1728:140` in export) |
| 8. Perform manual corrections | **Passed** | Script-table speaker labels, `Subtitle 30 end` edit (`1:15.20` -> `1:15.50`), `Ctrl+Z` / `Ctrl+Shift+Z` verified; `Kator Caption Khmer` webfont loaded |
| 9. Verify locks and stale-proposal refusal | **Passed** | `Lock V1` -> `409 LOCKED_PROPERTY`; stale `/commands` -> `409 STALE_REVISION`; staged proposal after manual edit (`rev-0023` -> `rev-0024`) -> `409 STALE_REVISION` |
| 10. Export and inspect finished MP4 | **Passed (technical)** | Exported `1080x1920` MP4 in `266.9 s` (`45,538,338` bytes, `75.993 s`, `1,822` H.264 frames + `3,564` stereo `48 kHz` AAC frames, `start_time: 0.000000`); Khmer glyphs shaped cleanly in inspected frames. Technical export passed; publishable editorial quality remains unverified |
| 11. Verify original SHA-256 and egress | **Observed during monitoring** | Original `2.8 GB` MKV SHA-256 identical (`12.0 s` before, `12.7 s` after); no non-loopback sockets or browser requests were observed during monitoring (`19` loopback/listening sockets sampled across `kator`, Vite, Chromium). This is a bounded observation, not exhaustive proof of zero egress |
| 12. Record first-draft and last-mile times | **Passed** | Recorded below; draft assembly excludes translation, human review, proxy preparation and export |

## Measured timings

| Stage | Time | Context |
| --- | --- | --- |
| Baseline original SHA-256 | `12.0 s` | Before import |
| Project create (`1080x1920`) + in-place MKV import + stream inventory + `eng` acquire | `0.11 s` + `9.1 s` + `0.08 s` + `0.69 s` | `815` cues acquired |
| Reopen `kator.js --editor` to listening | `9.6 s` | Consistent with phase B |
| Cold extended proxy build (`preparing` -> `generating` -> `verifying` -> `ready`) | `437.8 s` (`7m 18s`) | Concurrent 30-cue Khmer review (`67.1 s`) completed without UI freeze |
| Warm proxy reuse on reopen | `1.1 s` | `990 MiB` cached proxy reused |
| First-draft assembly (warm reopen -> isolate 76 s clip + drag to `0:00` + `Add 30 subtitles`) | `25.4 s` | Warm-reopen UI assembly only; **excludes translation, human review, proxy preparation (`437.8 s` cold), and export (`266.9 s`)**; `8.6 s` when already isolated |
| Last-mile UI pass (reframe + mask + script table + undo/redo + lock & stale checks) | `50.8 s` | End-to-end automated UI interaction |
| Authoritative FFmpeg `1080x1920` MP4 export | `266.9 s` (`4m 27s`) | `45.5 MB`, decodes from `0:00` to `28:02` before encoding `76 s` output |
| Post-run original SHA-256 | `12.7 s` | Identical to baseline |

## Workflow friction observed (candidates for narrow fixes)

1. **Transcript pagination slows mid-episode segment work:** All `815` cues are listed behind `Show N more` pagination with no search box, time jump, or filter for cues inside placed timeline clips (`2` pagination clicks needed just to reach `28:03`).
2. **Isolating a mid-episode segment leaves a leading gap:** Splitting at `28:02` and deleting `0:00..28:02` leaves the `76 s` clip at `28:02`, with no ripple-delete or numeric `Start` input in the Inspector. Dragging left under `Fit timeline to view` (`F`) clamped cleanly at `0:00` via `planMove`, though dragging at coarse fit-zoom pixels is unintuitive for long sources.
3. **Single static pan vs reverse-shot dialogue and `2.39:1` letterboxing:** In this scene, alternating reverse-shot characters sit on opposite sides of the `1920x1080` frame, so one continuous clip with static `X = -4.0%` clips faces near the edges across camera cuts; editorial finishing requires per-shot splits (`S`) with individual `X` offsets. Additionally, `2.39:1` black bars inside `16:9` still left narrow bars at `128%` zoom (~`133%` is needed to fill `1080x1920` bar-free).
4. **Sequential decode from `00:00` makes late-episode reel exports slow (`266.9 s`):** Exporting a `76 s` clip anchored at `sourceIn = 1682 s` omits input `-ss` before `-i`, forcing FFmpeg (`drawbox` + `filter_complex trim`) to decode ~`40,328` discarded `1080p` frames before encoding the reel.
5. **`Playhead` `<input type="range">` uses unrounded `24000/1001` step values:** Browser/automation callers attempting integer `.fill("1682")` hit HTML5 `step` validation errors against `step="0.04170833333333333"`.

## Not done (Trial 1A stays open)

- Owner written rights confirmation for the footage.
- Human review/sign-off of the drafted Khmer captions (the Transcript UI `Reviewed` flag is not linguistic approval).
- Explicit caption overlap resolution: not exercised here, because the selected `30` cues do not overlap; remains outstanding for Trial 1A.
- Publishable editorial finishing quality and visible-window A/V synchronization review of the exported reel.
- Multi-split per-shot reframing refinement if a publishable cut is desired beyond this end-to-end validation pass.
- Windows reference-hardware verification and visible-window A/V sync measurement remain open (tracked independently in Gate 6).
