# Browser regression suite (`apps/web/e2e`)

Gate 4 workspace fixtures and browser interaction tests. They run in Chromium through Playwright, against the real Kator server and the Vite dev server. Routine `pnpm test` does not need a browser. It runs only the baseline manifest check described below.

## Focused browser checks

Use the smallest matching check when behavior depends on the browser. The smoke configuration selects eighteen existing interaction, dubbing, home-creation and transcript tests. It uses the normal server build, synthetic media, FFmpeg, FFprobe and Playwright Chromium. It skips screenshot specs and the fontconfig preflight. Docker is optional.

```sh
pnpm --filter @kator/web test:smoke --grep "visible focus|editing shortcuts"
pnpm --filter @kator/web test:smoke
```

Run a specific spec with the standard configuration for risks outside that selection. Reserve the full suite for release qualification, broad browser changes or an explicit request. For release qualification, run both `pnpm --filter @kator/web test:e2e` and `pnpm build && pnpm --filter @kator/web test:e2e:production` (the default config excludes `production-runtime.e2e.ts`). Report unrelated failures separately. Do not rerun the entire suite on a clean checkout or regenerate screenshots as routine PR preparation. Keep the pinned environment and owner review for intentional baseline changes.

## Setup

- Node and pnpm as pinned in the repository root.
- `@playwright/test` is pinned to `1.63.0` as an `apps/web` devDependency. Install its Chromium build once with `pnpm --filter @kator/web exec playwright install chromium`, which downloads Chromium revision 1243 to `~/.cache/ms-playwright`. On a fresh Linux machine, `playwright install --with-deps chromium` also installs the system libraries.
- `ffmpeg` and `ffprobe` on `PATH`. The suite generates its media and the server probes it.
- Fonts `DejaVu Sans` and `DejaVu Sans Mono` (Debian/Ubuntu package `fonts-dejavu-core`). Screenshots pin these two fonts, so they don't depend on system fallbacks. Global setup fails if either font is missing.

## Commands

| Command                                              | What it does                                                                                                                                                                                                                            |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm --filter @kator/web test:e2e`                  | Runs every spec except `production-runtime.e2e.ts`, then checks the baseline manifest. It never writes a baseline, because `updateSnapshots: 'none'` makes a missing or changed baseline fail.                                                                              |
| `pnpm --filter @kator/web test:e2e:production`       | Runs `production-runtime.e2e.ts` against `pnpm build` output served directly by the Kator server (no Vite dev server or screenshot harness).                                                                                                                               |
| `pnpm --filter @kator/web test:e2e:update-baselines` | Regenerates screenshot candidates for `visual.e2e.ts`, `template-visual.e2e.ts` and `transcript-visual.e2e.ts` and records new or changed files in `baselines.json` as `pending-owner-review`. Run it only for an intended UI change, then ask the owner to review. |
| `pnpm --filter @kator/web baselines:check`           | Checks the manifest without a browser. `pnpm test` runs the same check.                                                                                                                                                                 |
| `node e2e/check-baselines.mjs --require-approved`    | Also fails while any baseline is still pending review.                                                                                                                                                                                  |

## What runs

Global setup ([global-setup.ts](global-setup.ts)) checks ffmpeg, ffprobe and the fonts. It builds `@kator/server` and generates the synthetic media into `$TMPDIR/kator-e2e-<uid>/media`, outside the Git worktree. It also writes `environment.json` there, recording the Node, platform, ffmpeg and font versions used.

Each test starts its own server through [`apps/server/src/e2e-server.ts`](../../server/src/e2e-server.ts), with a fresh temporary project folder and state folder. That launcher creates the project with `createProjectFromMedia` and reopens it with `openExistingProject`. These are the same functions `pnpm kator` uses, so media goes through the real ffprobe import. The one difference from `kator` is that the launcher registers the deterministic mock agent provider. Live providers are never registered. The capability token reaches Vite through a connection file with mode 0600, the same mechanism as `KATOR_CONNECTION_FILE`. Tests read the server's active revision over the loopback API, so a test checks what was committed, not what the page shows.

All traffic stays on `127.0.0.1`. The Vite server uses port 47174 and the Kator server uses port 47173; override them with `KATOR_E2E_WEB_PORT` and `KATOR_E2E_SERVER_PORT`. Tests run one at a time.

## Synthetic media

Each file comes from an ffmpeg lavfi source and is encoded single-threaded with bitexact flags. Two runs with the same ffmpeg build produce byte-identical files. The exact command lines, from [media.ts](media.ts), are:

```sh
ffmpeg -hide_banner -v error -y -f lavfi -i testsrc=size=640x360:rate=30:duration=4 -f lavfi -i sine=frequency=440:sample_rate=48000:duration=4 -map 0:v -map 1:a -c:v libx264 -preset ultrafast -pix_fmt yuv420p -threads 1 -g 30 -c:a aac -b:a 64k -shortest -fflags +bitexact -flags +bitexact -map_metadata -1 -movflags +faststart <dir>/bars_a.mp4
ffmpeg -hide_banner -v error -y -f lavfi -i smptebars=size=640x360:rate=30:duration=3 -c:v libx264 -preset ultrafast -pix_fmt yuv420p -threads 1 -g 30 -fflags +bitexact -flags +bitexact -map_metadata -1 -movflags +faststart <dir>/bars_b.mp4
ffmpeg -hide_banner -v error -y -f lavfi -i testsrc2=size=640x360:rate=30:duration=3 -c:v libx264 -preset ultrafast -pix_fmt yuv420p -threads 1 -g 30 -fflags +bitexact -flags +bitexact -map_metadata -1 -movflags +faststart <dir>/pattern_c.mp4
ffmpeg -hide_banner -v error -y -f lavfi -i sine=frequency=440:sample_rate=48000:duration=3 -c:a pcm_s16le -fflags +bitexact -flags +bitexact -map_metadata -1 <dir>/tone_440.wav
ffmpeg -hide_banner -v error -y -f lavfi -i smptehdbars=size=640x360 -frames:v 1 -fflags +bitexact -flags +bitexact -map_metadata -1 <dir>/still_card.png
```

`testsrc` and `testsrc2` draw a running frame counter, which acts as the timecode. These sources need no fonts, so the counter doesn't depend on fontconfig. No media is committed.

## Determinism

The capture environment is fixed: Chromium 1243 only, a 1× device scale, the `en-US` locale, the `UTC` timezone, a dark color scheme and reduced motion. Service workers are blocked. The page gets a test-only stylesheet that pins the fonts and disables transitions, animations, the text caret and smooth scrolling. App styles are not changed.

Screenshots wait for fonts, for every image to load and for every video to have a decoded frame, and then for two animation frames. Before a capture, the test removes focus and moves the mouse away. The comparison tolerance is `maxDiffPixelRatio: 0.002` with a per-pixel `threshold: 0.2`, which allows anti-aliasing noise only. No region is masked. Baselines are platform-specific (`*-chromium-linux.png`), so a run on another OS fails on missing baselines rather than comparing against Linux ones.

## Baseline approval

[`baselines.json`](baselines.json) lists every screenshot with its SHA-256 and a status. Tooling only ever writes `pending-owner-review`. To approve a file, the owner edits its entry (or explicitly instructs the change) to `"status": "approved"` and adds `approvedBy` and `approvedAt`. The check fails if a PNG is unlisted, a listed PNG is missing, or a file no longer matches its recorded hash.

The current 24 baselines were approved by the owner on 2026-12-10 after reviewing the full-resolution candidates generated at commit `314fbfb` (PR A + B + C).

[`template-visual.e2e.ts`](template-visual.e2e.ts) adds six template baselines (Gate 5 PR D): the editorial title, lower third and callout as the preview monitor shows them on a 1920×1080 and a 1080×1920 stage. The templates are placed after the footage, so the capture shows the template layer alone and does not depend on video decoding. The owner approved all six on 2026-12-11 after reviewing the files at `c964f0a`; with the 24 above, 30 baselines are approved.

The interface redesign on the `t3/ux-ui-design-workstream` branch changed every screenshot. The owner approved the full replacement set, 31 baselines, on 2026-12-13. The later sidebar, icon and header redesign changed 24 of them; the owner approved those on 2026-12-14 after reviewing before and after captures at `899c749`.

On 2026-12-16 the owner approved replacements for 38 of the 40 baselines, which had gone stale over several merged interface changes (Home screen, timeline zoom, volume slider, agent composer) and were recaptured on top of the inspector toggle fix (#134). The owner was shown each file beside its previous version. The external subtitle file picker screenshot did not change and keeps its earlier approval. Seven Transcript screenshots, including overlap resolution, were recaptured and approved the same day after #131 added the burned-in subtitles section. `test:e2e:update-baselines` does not run `proposal-review.e2e.ts`; run that spec with `--update-snapshots=changed` to recapture its screenshot.

On 2026-12-27, 32 screenshots were recaptured after later interface changes (asset categories, version history, chat, Transcript panel, lighter surfaces, timeline tools). The owner approved them the same day at `35f3a58`, after being shown each file beside its previous version, together with `transcript-tabs-narrow`, which did not change and had been pending since #146. All 40 baselines were approved then. The launcher now starts the background-task service, as `kator` does, so the header does not report it as unavailable. The Agent panel tests freeze the page's clock at the current time: with a date far from the server's, the page renewed its media links without a pause and the preview could be captured black.

On 2026-12-29, 33 screenshots were recaptured after the Built-in assets tab, narrower and resizable side panels in small windows, a right panel that opens at its specified 320 px, and shorter interface text. The owner approved them the same day at `8b1ae8c`, after being shown each file beside its previous version. All 40 baselines are approved.

`--update-snapshots=changed` keeps a file whose difference is within the tolerance, so a small change such as a header text can stay in it. Use `--update-snapshots=all` to recapture after such a change.

## Transcript tab (M1-E)

[`transcript.e2e.ts`](transcript.e2e.ts) runs the real server and Chromium end to end: subtitle file picker, review, overlap resolution, adding subtitles as one revision, undo, an unchanged acquired transcript, stale review version, stale project revision, and a changed subtitle file. It sets `KATOR_MEDIA_ROOTS` to the run folder so the file browser may show the subtitle files it writes there, and restores it afterwards. [`transcript-visual.e2e.ts`](transcript-visual.e2e.ts) adds nine baselines (empty, file picker, embedded tracks, populated with Chinese and Khmer text, overlap, stale, version conflict, 900×670 window, narrowest tab strip). They are approved (see below). The file picker baseline masks the folder path, which holds the machine's temporary folder. The Khmer and Chinese text uses the system's Noto fonts; the baselines are Linux-specific like the others.

## Right-panel tab strip baselines (M1-E)

The Transcript tab makes the right panel's tab strip four tabs wide, which is an intended visual change. On 2026-12-14, on top of `4ef45ed` plus the M1-E correctness follow-up, the three baseline-producing specs were regenerated (`playwright test visual.e2e.ts template-visual.e2e.ts proposal-review.e2e.ts --update-snapshots=all`, Chromium 1243, Linux, same fonts) with the comparison tolerance unchanged. Each regenerated file was compared with its committed version pixel by pixel. Findings:

- **Changed on purpose (19 files):** `populated`, `selected-clip`, `locked-track`, `missing-media` (compact and standard; `populated` also wide), `resized` (compact, standard, wide), `agent-idle`, `agent-error`, `agent-running` (compact and standard) and `proposal-review-standard`. Every one differs in the tab strip row (about 2,700 pixels for the narrower label-only strip, about 4,500 where the panel was dragged wider). They were recorded as `pending-owner-review` and approved by the owner afterwards (see below).
- **Noise outside the strip, not caused by this change:** about 1,000 pixels in four of those files (the three `agent-*-standard` shots and `proposal-review-standard`), from clip thumbnails whose frame-counter digit differs between runs and from the randomly generated proposal id text, plus a few single pixels in two more. They are inside the existing tolerance and are only a reason to look at those four files together with the strip.
- **Not changed (byte for byte):** all three `empty` shots (the three-tab strip keeps its icons and words: the new narrowing rules apply only to a four-tab strip), both `collapsed` shots (no strip; a regeneration differed only by noise and was discarded), and all six template shots.

On 2026-12-14 the owner reviewed all 28 candidates at commit `3a828b0` (the 9 Transcript screenshots and the 19 regenerated workspace screenshots above) and approved them, accepting the documented thumbnail and proposal-id noise and keeping the comparison tolerance unchanged. The manifest records each approval as the owner's, with `reviewedCommit`, and `recordedBy` states that Claude wrote the entries on the owner's written instruction. With the 12 unchanged approved files, all 40 baselines are approved.

**Re-render on top of the design-system work (2026-12-14, after #67 to #74 merged).** The owner's approval above covered files rendered before the design-system PRs (#72, #76, #77) reached `main`. After merging `main` into the M1-E branch, the same specs were rendered again and compared with the committed files. The same 19 workspace screenshots differ in the tab strip, and `proposal-review-standard` also differs elsewhere (about 7,300 pixels in the search placeholder, proposal id text and Restore button, from the design-system changes that `main` never re-rendered it for). Four Transcript screenshots (`populated`, `stale`, `conflict`, `compact`) moved by a few pixels in the ghost button text. Because these are different pixels from what was approved, they were `pending-owner-review` again (23 files) until the owner reviewed them (including a before-and-after comparison of `proposal-review-standard`) and approved all 23 at commit `7474e633926f94ca6f66c4f3ff163bf0d0bb912b` on 2026-12-14; the manifest records that commit and that Claude wrote the entries on the owner's written instruction. All 40 baselines are now approved. The five unchanged Transcript screenshots keep their approval at `3a828b0`, and the other 12 approved baselines are untouched. `collapsed-wide` differed by 5 pixels of noise and was left as it is on `main`. Comparison tolerance is unchanged.

## Subtitle and timeline regression evidence

2026-12-13, working tree based on `bcef006d26936f80a416a2816404d428c800683a`. Linux Chromium 1243, Node 22.23.2, pnpm 11.20.0 and FFmpeg 8.0.1-3ubuntu2. The reel test reproduced a caption request abort followed by a 503 for the same render. With the fix it loaded the pinned Khmer font, showed the rendered subtitle after seeking, opened the compact style controls in the wide table, verified the MP4, and reopened the project.

- `pnpm --filter @kator/web exec playwright test reel-workflow.e2e.ts` passed (1 test), with 1440×900 dark-mode captures of the subtitle list and script table. The script table capture shows the timeline dividers with subtitle, video and audio tracks.
- `pnpm --filter @kator/server exec vitest run --config ../../vitest.config.ts --root . src/reel-workflow.test.ts src/media-proxy.test.ts` passed (16 tests), including same-caption cancellation recovery and mixed Khmer/Latin preview/export pixel comparison.
- `pnpm --filter @kator/web exec vitest run --config ../../vitest.config.ts --root . src/editor/caption-overlay.test.tsx src/editor/reel-planning.test.tsx src/editor/reel-workflow.test.tsx src/editor/track-controls.test.tsx src/editor/context-menu.test.tsx src/editor/space-play.test.tsx src/editor/editor-shell.test.tsx` passed (43 tests).
- `pnpm typecheck`, Prettier on touched files, `pnpm check:baseline`, and `pnpm --filter @kator/web baselines:check` passed. The full browser and screenshot comparison suites, light-mode captures and physical reference hardware were outside this run.

## Dialog layout verification

2026-12-13, working tree based on `bcef006d26936f80a416a2816404d428c800683a`. The Chromium reel workflow captures light-mode Settings, enabled Import media, and Export MP4 preflight at 1440×900 and 900×670. It checks that Settings keeps the same bounds when switching between General and Agents, and that Escape restores focus. It also imports synthetic media, exports the MP4, and reopens the project. The run used `KATOR_E2E_SHOTS` and a temporary copy of the Playwright config with Vite's `--bypass-lock` flag to keep the interactive editor available on its own port.

- `pnpm --filter @kator/web exec vitest run --config ../../vitest.config.ts --root . src/editor/settings-dialog.test.tsx src/editor/reel-workflow.test.tsx src/editor/editor-shell.test.tsx src/ui/ui-sdk-integration.test.tsx` passed (15 tests).
- Web typecheck, build, targeted Prettier, and the 31-file baseline manifest check passed. Screenshot comparisons and dark-mode dialog captures were outside this run.

The Settings layout follow-up on the same working-tree base passed `pnpm --filter @kator/web exec playwright test reel-workflow.e2e.ts` with the temporary Vite lock override. It captured dark and light Settings at 1440×900, light mode at 900×670, and the stacked Agents form at 520×670. The test verified that settings search finds the Agents page by “project id”, reports a query with zero results, and leaves the dialog bounds steady when switching sections.

- `pnpm --filter @kator/web exec vitest run --config ../../vitest.config.ts --root . src/editor/settings-dialog.test.tsx src/editor/editor-shell.test.tsx src/editor/reel-workflow.test.tsx src/ui/ui-sdk-integration.test.tsx` passed (15 tests). Web typecheck, build, and touched-file formatting passed. The captures were reviewed separately from the screenshot baselines.

The full-height Settings rail follow-up uses the same commands and viewports. The Chromium fixture also checks that search and the active page title start near the top of the dialog, while the dialog retains its accessible Settings name.

The contrast and spacing polish on the same working-tree base adds Chromium checks for the 16 px dialog radius, 40 px search field, and 14 px theme labels. Relative luminance calculated from the theme tokens gives input border-to-fill contrast of 3.27:1 in light mode and 4.82:1 in dark mode. Search placeholder-to-fill contrast is 7.00:1 and 9.21:1, respectively. These measurements cover the specified color pairs.

The navigation follow-up uses Preferences and Resources groups and lighter selection and control outlines. The Chromium reel fixture checks the current page and link in their respective groups and captures the regular and narrow layouts. With the softened input border the calculated border-to-fill ratio is approximately 3.07:1 in light mode and 4.52:1 in dark mode.

The shared modal follow-up applies the dialog styling to Import media, Export MP4, Projects, and Open a project folder. The same reel fixture checks the shared corner radius, 36 px circular close button, Settings search fill against the sidebar, and focus restoration from the folder picker to Projects. Chromium captures use synthetic content, including compact Import and Export layouts. Web typecheck, build, and 15 focused Vitest tests passed. Approved screenshot baselines were outside this comparison.

## Full-suite classification (#150, 2026-12-31)

On `origin/main` at `7e3761c` (Linux, Playwright Chromium 1243, `updateSnapshots: 'none'`), all 41 E2E specs (145 tests) were run in batches without modifying any baselines, thresholds or CI workflows:

- **Historical `8ac21ff` failures (all resolved on `7e3761c`):** `reel-workflow.e2e.ts` (1/1), `transcript.e2e.ts` (4/4), `workspace-consolidation.e2e.ts` (5/5), `proposal-review.e2e.ts` (1/1), `transcript-visual.e2e.ts` (9/9) and `visual.e2e.ts` (24/24) all passed (44/44).
- **Remaining specs:** Batch A (`blending`, `clip-editing`, `groups`, `interaction`, `ui-critical-fixes`: 54/54), Batch B1 (`asset-browser` through `manage-voices`: 19/19), and Batch B2 (`masks` through `two-window`: 26/28) all passed except the two tests in `production-runtime.e2e.ts`.
- **Reproducible harness issues found and fixed:**
  - `playwright.config.ts` matched `**/*.e2e.ts` without excluding `production-runtime.e2e.ts`, while `global-setup.ts` only builds `@kator/server...`. Running `test:e2e` on a clean checkout failed both tests with `Build the workspace with "pnpm build" before running the production E2E test`. After `pnpm build`, `test:e2e:production` passed (2/2 in 5.8s). `playwright.config.ts` now ignores `production-runtime.e2e.ts` so the two harnesses stay separate.
  - `playwright.smoke.config.ts` kept the stale grep pattern `/pending agent launch/`, which matched zero tests after commit `1020ddf` renamed it to `a message sent while the agent starts waits for its turn`. Updating the pattern restores all 18 smoke tests.
- **Smoke run timing:** After restoring the renamed test pattern, `pnpm --filter @kator/web test:smoke` passed **18/18 in 2.3m** (`2m21s`, under the 3-minute target).

## Sidebar verification

2026-12-13, working tree based on `bcef006d26936f80a416a2816404d428c800683a`. Chromium 1243 verified the header order, full-width workspace on collapse, preview mount, restored sidebar width and view, keyboard focus, and unchanged project revision. The dark-mode expanded and collapsed captures use synthetic media at 1280×800.

- `pnpm --filter @kator/web exec playwright test interaction.e2e.ts two-window.e2e.ts --grep 'collapses the sidebar|editing shortcuts|focus|two-window|window'` passed (4 tests). The run used `KATOR_E2E_SHOTS` and a temporary config with Vite's `--bypass-lock` flag.
- `pnpm --filter @kator/web exec vitest run --config ../../vitest.config.ts --root . src/editor/agent-panel.test.tsx src/editor/workspace-store.test.ts src/editor/space-play.test.tsx src/editor/optimistic-app.test.tsx src/editor/context-menu.test.tsx src/editor/editor-shell.test.tsx src/ui/ui-sdk-integration.test.tsx` passed (46 tests).
- Web typecheck, build, targeted Prettier, and the 31-file baseline manifest check passed. Full screenshot comparisons and additional sidebar capture sizes were outside this run.

The sidebar motion follow-up uses the same working-tree base and Chromium fixture. With reduced motion the pane has no transition. With motion enabled the browser test samples intermediate widths on both collapse and expansion and confirms the fully collapsed and restored widths.

- `pnpm --filter @kator/web exec playwright test interaction.e2e.ts --grep 'collapses the sidebar|editing shortcuts|focus'` passed (3 tests), using the same temporary Vite lock override.
- `pnpm --filter @kator/web exec vitest run --config ../../vitest.config.ts --root . src/editor/agent-panel.test.tsx src/editor/editor-shell.test.tsx src/editor/space-play.test.tsx src/ui/ui-sdk-integration.test.tsx` passed (21 tests). Web typecheck, build, and touched-file formatting passed. Motion was verified with browser geometry rather than a screenshot baseline.

## Known gaps

- **Missing media.** The server reports a missing original when the project opens, so the media card, the timeline clip and the preview are marked "Missing". An original that is changed but still present is detected only when the project is reopened, not while it is open.
- **Clip-level locks.** No editor control sets a per-clip lock, so the locked fixture uses the track lock, which marks every clip on the track as locked.
- **Video thumbnails and filmstrips.** These come from the server frame routes added in PR C (#27). The approved baselines were captured with PR A, B and C combined, so the visual fixtures fail on PR B without PR C. Merge PR C before PR B.
- **Timeline ruler.** The ruler has no role or keyboard equivalent, so tests seek by clicking it with a class locator. Trim handles are `aria-hidden`, so the trim test also finds them with `[data-trim-edge]`.
- **Two-window UI tools.** [two-window.e2e.ts](two-window.e2e.ts) drives the `ui_*` tools through the mock provider only. Real Codex and Claude view commands are not verified here (Gate 5).
- **Agent states.** The Agent fixtures cover idle, running and error. Proposal and conflict states are not captured (Gate 5).
- **Server shutdown with an open page.** `startLocalServer().close()` waits for open connections. While an editor page holds a request, for example a media stream, `SIGTERM` does not stop the server. `pnpm kator` has the same behaviour on Ctrl+C. The harness sends `SIGKILL` after 3 s. The server itself is unchanged here; this is a follow-up.

## Matroska spec (`matroska.e2e.ts`)

Generates its own `.mkv` in the test run directory with ffmpeg (H.264 video, two AAC audio streams with no default flag, no checked-in media), so provenance is the command in the spec. It asserts that the proxy is requested and the original never is, that a multi-audio file shows the choice-required state, that choosing a track makes exactly one revision, and that undo restores the unselected state. Evidence screenshots are written only when `KATOR_E2E_EVIDENCE_DIR` is set (see `docs/evidence/m1-mkv/`); they are not baselines and are not in `baselines.json`.

## Long-source spec (`long-source.e2e.ts`)

Generates a 15-minute 1280×720 `.mkv` with ffmpeg in the test run directory (no checked-in media) and checks asynchronous proxy preparation (ADR-M1-03): the monitor shows a real progress bar with no `<video>` while the proxy builds, the editor stays usable, Stop and Start again work, and the finished proxy plays without the original being requested. It takes about three minutes. Evidence screenshots are written only when `KATOR_E2E_EVIDENCE_DIR` is set; they are not baselines and are not in `baselines.json`.
