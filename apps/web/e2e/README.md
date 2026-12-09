# Browser regression suite (`apps/web/e2e`)

Gate 4 workspace fixtures and browser interaction tests. They run in Chromium through Playwright, against the real Kator server and the Vite dev server. Routine `pnpm test` does not need a browser. It runs only the baseline manifest check described below.

## Setup

- Node and pnpm as pinned in the repository root.
- `@playwright/test` is pinned to `1.63.0` as an `apps/web` devDependency. Install its Chromium build once with `pnpm --filter @kator/web exec playwright install chromium`, which downloads Chromium revision 1243 to `~/.cache/ms-playwright`. On a fresh Linux machine, `playwright install --with-deps chromium` also installs the system libraries.
- `ffmpeg` and `ffprobe` on `PATH`. The suite generates its media and the server probes it.
- Fonts `DejaVu Sans` and `DejaVu Sans Mono` (Debian/Ubuntu package `fonts-dejavu-core`). Screenshots pin these two fonts, so they don't depend on system fallbacks. Global setup fails if either font is missing.

## Commands

| Command | What it does |
| --- | --- |
| `pnpm --filter @kator/web test:e2e` | Runs every spec, then checks the baseline manifest. It never writes a baseline, because `updateSnapshots: 'none'` makes a missing or changed baseline fail. |
| `pnpm --filter @kator/web test:e2e:update-baselines` | Regenerates screenshot candidates for `visual.e2e.ts` and records new or changed files in `baselines.json` as `pending-owner-review`. Run it only for an intended UI change, then ask the owner to review. |
| `pnpm --filter @kator/web baselines:check` | Checks the manifest without a browser. `pnpm test` runs the same check. |
| `node e2e/check-baselines.mjs --require-approved` | Also fails while any baseline is still pending review. |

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

[`baselines.json`](baselines.json) lists every screenshot with its SHA-256 and a status. Tooling only ever writes `pending-owner-review`. To approve a file, the owner edits its entry to `"status": "approved"` and adds `approvedBy` and `approvedAt`. The check fails if a PNG is unlisted, a listed PNG is missing, or a file no longer matches its recorded hash.

## Known gaps

- **Missing media.** If you remove an original and reopen the project, the editor shows "Media unavailable" in the preview while the playhead is on that clip. The timeline does not mark the clip "Missing". That badge only appears for a clip whose asset is not registered at all, which import cannot produce. The fixture captures the preview state that actually appears.
- **Clip-level locks.** No editor control sets a per-clip lock, so the locked fixture uses the track lock, which marks every clip on the track as locked.
- **Video thumbnails and filmstrips.** These come only from the Vite dev media route (`KATOR_DEV_MEDIA_DIR`), which `pnpm kator` does not set. Video cards and clips in these fixtures therefore show no frames; image thumbnails do show.
- **Timeline ruler.** The ruler has no role or keyboard equivalent, so tests seek by clicking it with a class locator. Trim handles are `aria-hidden`, so the trim test also finds them with `[data-trim-edge]`.
- **Two-window UI tools.** [two-window.e2e.ts](two-window.e2e.ts) is `fixme` until PR A adds the UI-client registry and the `ui_*` agent tools.
- **Server shutdown with an open page.** `startLocalServer().close()` waits for open connections. While an editor page holds a request, for example a media stream, `SIGTERM` does not stop the server. `pnpm kator` has the same behaviour on Ctrl+C. The harness sends `SIGKILL` after 3 s. The server itself is unchanged here; this is a follow-up.
