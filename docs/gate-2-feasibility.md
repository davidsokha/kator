# Gate 2 — Creative runtime feasibility harness and acceptance criteria

**Status:** Docker-isolated harness executed cleanly with verdict **`GO`** (`2026-12-08`, full `30s` matrix); see verified runtime outputs and narrow ADR in [Gate 2 evidence](gate-2-evidence.md). Production workspace remains untouched until dependency integration starts.

This document defines the isolation boundaries, runtime verification matrix, and non-negotiable Go/No-Go acceptance criteria for [Gate 2](06-phase-0.md#gate-by-gate-work-items) and [Issue #3](https://github.com/davidsokha/kator/issues/3) prior to adding `openfilm` (`0.5.4`) to the production workspace.

## 1. Isolation and credential-safety constraints

- **Zero production coupling:** [`tests/gate-2-harness/`](../tests/gate-2-harness/) is **not** a pnpm workspace package. Production `package.json` and `pnpm-lock.yaml` must **not** depend on `openfilm` or `@ui-sdk/*` until Gate 2 passes completely.
- **Preferred container environment:** Prefer **Docker Desktop with Docker VMM** (`desktop-linux` context) where available, falling back to hardened Linux containers on **Docker Engine** when Docker Desktop/VMM is absent, and recording the exact detected Docker platform/backend in test evidence. Docker is solely a Gate 2 test isolation mechanism and is **never** an end-user dependency of Kator.
- **Separate online build from offline runtime:**
  - `docker build` (`tests/gate-2-harness/Dockerfile`) installs pinned `node:22.23.2-bookworm-slim`, `openfilm@0.5.4`, matching Playwright `chromium-headless-shell`, `ffmpeg`, `ffprobe`, and system dependencies, and records `package-lock.json` provenance.
  - Runtime execution runs in an ephemeral container with `--network none`, non-root user (`10001:10001`), `--cap-drop=ALL`, `--security-opt=no-new-privileges:true`, `--read-only` root filesystem, scoped writable `/work/run` & `/work/exports` directories, read-only `/work/originals`, and **zero** host credential (`~/.codex`, `~/.claude`, `~/.config/gh`, `~/.ssh`) or `/var/run/docker.sock` mounts.
- **Equivalent offline network isolation:** Docker-enforced `--network none` isolation (verified inside the container with both negative external egress controls and a positive loopback socket control) is recognized as an equivalent alternative to host-level `unshare --net`.
- **Chromium sandboxing:** Preserve Chromium sandboxing where supported by the container runtime without weakening host security (`--privileged`, `SYS_ADMIN`, and `unconfined` profiles are forbidden). Record exact Chromium sandbox capability and whether OpenFilm `chromium-headless-shell` launches sandboxed or falls back.

## 2. Synthetic rights-cleared test corpus

`node tests/gate-2-harness/generate-fixtures.mjs` generates deterministic FFmpeg synthetic media (zero private or copyrighted footage) in gitignored `tests/gate-2-harness/.out/`:

| Fixture | Specification | Purpose |
| --- | --- | --- |
| `clip-01.mp4`, `clip-02.mp4`, `clip-03.mp4` | Three `1920x1080`, `30/1` fps, `10s` each (`30s` total; `2s` each in `--quick` mode), H.264 + AAC 48 kHz | Showcase timeline assembly, trim, and export |
| `clip-2997.mp4` | `1920x1080`, `30000/1001` (`29.97`) fps, `5s`, H.264 + AAC | Rational timing, `#t=in,out` round-trip, and non-integer fps export |
| `clip-vfr.mp4` | Synthetic variable frame rate (`fps_mode vfr`, verified variable PTS deltas) | Verify VFR source PTS support or explicit deterministic rejection |
| `sync-flash.mp4` | `1920x1080`, `30/1` fps, white visual flash + `1 kHz` audio impulse at `0.5s` and `duration - 1.0s` | Quantitative A/V sync measurement within `±1` output frame |
| `title.html` | Deterministic page implementing `window.film.frame(t)` | Out-of-order sampled frame hash determinism check |
| `film.html` | Canonical composition referencing local clips + `title.html` | Load, edit round-trip, `<section locked>`, `<video disabled>`, and `data-*` preservation |

## 3. Non-negotiable Gate 2 acceptance criteria

All criteria below must pass **without** relaxing rules to accommodate upstream limitations:

1. **Docker & package provenance + Chromium compatibility:**
   - Detect and record exact Docker platform, active context, virtualization/container runtime (`Docker VMM` vs native `runc`), and OS kernel.
   - Record resolved `openfilm@0.5.4` tarball URL, SHA-512 `integrity` hash, resolved dependency tree (`playwright-core`, `onnxruntime-web`, `@mediapipe/tasks-vision`), license files, `ENGINE_CHROMIUM`, installed Chromium `--version`, and `ffmpeg` version.
   - Verify `--network none` with negative external fetch/TCP controls (must fail) and positive loopback socket control (must succeed).
2. **Actual OpenFilm pipeline & `film.html` round-trip:**
   - Exercise OpenFilm's real project parser/pipeline (`parseFilm`/`readFilm`, `openfilm film look`, `openfilm film render`), not merely direct Playwright screenshots.
   - Load `film.html`, perform clip trim/selection round-trips, preserve stable clip/track IDs, preserve `<section locked>`, `<video disabled>`, and `data-*` attributes.
   - Verify round-trip quantization of `30000/1001` (`29.97` fps) intervals (`1.001s` = `30` frames) through `#t=in,out` and `--fps 29.97` export without drift.
   - Verify `clip-vfr.mp4` (trimmed within its measured VFR duration) either preserves accurate source presentation-timestamp frame mapping (verified frame-by-frame via `-fps_mode passthrough` against burned frame indices) or fails with an explicit structured error (no silent A/V drift or linear-index frame skew).
   - Verify repeated fractional-frame (`30000/1001`, `24000/1001`) trims and multi-clip adjacency across `film.html` (`toFixed(3)`) stay strictly bounded (`<= 0.5 ms` per boundary, exact cycle boundaries, zero cumulative drift).
   - Verify unresolved missing media, mismatched-fingerprint relink candidates (`ASSET_FINGERPRINT_MISMATCH`), verified SHA-256 relink recovery, and out-of-bounds trims (`#t=0,99`) behave deterministically without touching read-only originals.
   - Verify the host orchestrator fails closed whenever container exit status, hardened inspect configuration, evidence schema/completeness, or independent host media checks fail.
3. **Export correctness & A/V synchronization (`verify-media.mjs`):**
   - Rendered `1080p` MP4 passes `ffprobe` stream validation (1 H.264 video stream `1920x1080`, 1 AAC audio stream), frame rate check, duration tolerance (`±1` frame), and full decode (`ffmpeg -v error -i <export.mp4> -f null -`).
   - Quantitative flash-to-impulse A/V sync verification (`--verify-sync`) passes within `±1` output frame (`<= 34.33 ms` at `30 fps`) with exact matched pulse counts at both start and end markers.
4. **Source integrity, missing-asset handling & cancellation safety:**
   - All source SHA-256 digests in read-only `/work/originals` match `manifest.json` after import, editing, failed/cancelled jobs, and completed export.
   - Mid-export cancellation (`SIGTERM`) inside the same `--network none` container isolation boundary leaves originals, canonical `film.html`, and completed exports intact, with no partial file promoted as a completed export.
   - Missing asset path triggers an explicit error without silent fallback.
5. **Determinism & offline operation:**
   - Out-of-order `window.film.frame(t)` rendering via `openfilm film look` yields identical frame outputs for repeated timestamps (`0.5`, `1.5`, `0.5`).
   - Editing, preview rendering, and MP4 export succeed completely offline inside `--network none` with zero calls to `openfilm.dev`.

## 4. Running the Docker Gate 2 runner & recording Go/No-Go evidence

```sh
node tests/gate-2-harness/run-docker-gate2.mjs --full --preserve-evidence
node --test tests/gate-2-harness/test-fail-closed.mjs
```

The runner creates a hardened container, executes the entire matrix under `--network none`, extracts `gate-2-evidence.json` and full container logs from the stopped container, removes the container, fails closed on any incomplete/invalid/compromised verification state, and records a binary `GO` or `NO_GO` architecture verdict (conditional passes are **not** accepted). Latest verified results and preserved JSON evidence are summarized in [Gate 2 evidence](gate-2-evidence.md).
