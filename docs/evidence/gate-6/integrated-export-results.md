# Gate 6 — Integrated OpenFilm MP4 Export Evidence Report

- **Branch:** `gate-6/integrated-mp4-export` (PR #34)
- **Architecture:** Reuses the Gate 2 OpenFilm CLI render path (`openfilm film render --out <tmpPath> --fps <fps>`) per D05 and ADR-G4-01.

## 1. Implemented & Verified Controls

1. **Immutable revision-bound render workspace (`apps/server/src/media-export.ts`):**
   - Each export creates an isolated `.render-stage-<jobId>` directory containing the captured `film.html`, `.openfilm/opened`, and `.openfilm/media-links.json` pointing to registered originals (never copying original media, never reading from the live mutable `projectDir`).
   - Stage directory and `.tmp` files are cleaned up in `finally` on completion, cancellation, or failure.
2. **Scrubbed renderer environment (`buildScrubbedRendererEnv()`):**
   - Strips provider API keys, tokens, and non-allowlisted environment variables before spawning `openfilm`.
3. **Output validation & publication safety:**
   - Mandatory `baseRevision` (`400 BASE_REVISION_REQUIRED` / `409 STALE_REVISION`), single concurrent export (`409 EXPORT_ALREADY_RUNNING`), no-overwrite check before and after render (`409 EXPORT_FILE_EXISTS`), pre/post original SHA-256 verification, and `validateExportedMp4()` (`ffprobe` video stream + duration check) before atomic `renameSync`.
4. **Editor UI integration (`apps/web/src/App.tsx`, `agent-client.ts`, `EditorShell.tsx`):**
   - Connected Export button to `POST /export`, 400 ms progress polling (`GET /export/:jobId`) with error surfacing, and server-confirmed cancellation (`POST /export/:jobId/cancel`). Blocked while disconnected, unreconciled, or `pendingEdits > 0`.

## 2. Automated Verification

| Check | Result |
| --- | --- |
| `pnpm typecheck` (all 4 packages) | Passed |
| `pnpm --filter @kator/server test -- src/media-export.test.ts` | Passed (`3/3` orchestration, immutable stage, cancel, and HTTP `400`/`409` tests using mock renderer) |

## 3. Explicit Blocker / Pending Real-Renderer Acceptance

- **OpenFilm CLI provisioning (`openfilm@0.5.4`):** `openfilm` is not currently declared in `apps/server/package.json` or installed in the local/CI host environment (it was previously installed only inside the Gate 2 Docker image).
- **Pending real OpenFilm acceptance:** Running an actual `openfilm@0.5.4` render through Kator's HTTP `/export` route (verifying 1080p MP4 output, timeline gaps/overlaps, mute/hide decoded pixels/audio, 29.97/VFR timing, and Gate 5 templates) remains **not yet executed** until `openfilm@0.5.4` is pinned/provisioned in the workspace or CI runner.
