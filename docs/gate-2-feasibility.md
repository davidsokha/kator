# Gate 2 — Creative runtime feasibility harness and acceptance criteria

**Status:** Isolated harness and strict acceptance criteria prepared (`2026-12-08`); Gate 2 live execution awaits explicit owner approval.

This document defines the strict isolation boundaries, runtime verification checks, and non-negotiable Go/No-Go acceptance criteria for [Gate 2](06-phase-0.md#gate-by-gate-work-items) and [Issue #3](https://github.com/davidsokha/kator/issues/3) prior to adding `openfilm` (`0.5.4`) to the production workspace.

## 1. Isolation and credential-safety constraints

- **Zero production coupling:** [`tests/gate-2-harness/`](../tests/gate-2-harness/) is **not** a pnpm workspace package. Production `package.json` and `pnpm-lock.yaml` must **not** depend on `openfilm` or `@ui-sdk/*` until Gate 2 passes completely.
- **Isolated home & sanitized environment:** `run-isolated-openfilm-probe.mjs` builds a strict allowlist environment (`PATH`, `LANG`, `LC_ALL`, `TERM`, `TZ`, `TMPDIR`) with `HOME`, `XDG_CONFIG_HOME`, `XDG_CACHE_HOME`, `XDG_DATA_HOME`, and `npm_config_cache` scoped exclusively to a fresh OS temp directory (`os.tmpdir()`). Existing Codex, Claude, GitHub, SSH, and provider credentials are never inherited.
- **Read-only source originals:** Source media fixtures are placed in `originals/` and locked read-only (`0444` files / `0555` directory) before running OpenFilm editing or render subprocesses; writable project files live in `work/` and outputs in `exports/`.
- **Controlled network permissions:** Package installation (`--allow-install`) is isolated to an external temp directory and records tarball integrity/provenance; editing, frame verification, and MP4 rendering execute in an offline network namespace (`unshare --net` / `unshare -rn`). Note: on this host workstation kernel (`2026-12-08`), `unshare --net` and `unshare -rn` return `Operation not permitted`; running `--allow-strace-audit` records syscall-level `connect()` audits via `strace` as a diagnostic fallback, while a hard offline namespace pass (`GO`) requires an environment permitting network namespaces (or equivalent firewall/sandbox isolation) without relaxing acceptance rules.

## 2. Synthetic rights-cleared test corpus

`node tests/gate-2-harness/generate-fixtures.mjs` generates deterministic FFmpeg synthetic media (zero private or copyrighted footage) in gitignored `tests/gate-2-harness/.out/`:

| Fixture | Specification | Purpose |
| --- | --- | --- |
| `clip-01.mp4`, `clip-02.mp4`, `clip-03.mp4` | Three `1920x1080`, `30/1` fps, `10s` each (`30s` total), H.264 + AAC 48 kHz | 30-second vertical slice timeline assembly, trim, and export |
| `clip-2997.mp4` | `1920x1080`, `30000/1001` (`29.97`) fps, `5s`, H.264 + AAC | Rational timing, `#t=in,out` round-trip, and non-integer fps bounds |
| `clip-vfr.mp4` | Synthetic variable frame rate (`fps_mode vfr`, non-uniform PTS) | Verify VFR source PTS support or explicit deterministic rejection |
| `sync-flash.mp4` | `1920x1080`, `30/1` fps, white visual flash + `1 kHz` audio impulse at `0.5s` and `duration - 1.0s` | Quantitative A/V sync measurement within `±1` output frame |
| `title.html` | Deterministic page implementing `window.film.frame(t)` | Out-of-order sampled frame hash determinism check |
| `film.html` | Canonical composition referencing local clips + `title.html` | Load, edit round-trip, `<section locked>`, `<video disabled>` preservation |

## 3. Non-negotiable Gate 2 acceptance criteria

All criteria below must pass **without** relaxing rules to accommodate upstream limitations:

1. **Package provenance & Chromium compatibility:**
   - Record resolved `openfilm@0.5.4` tarball URL, SHA-512 `integrity` hash, resolved dependency tree (`playwright-core`, `onnxruntime-web`, `@mediapipe/tasks-vision`), and license files from the isolated sandbox `package-lock.json`.
   - Record `openfilm` `ENGINE_CHROMIUM` vs local/installed Chromium binary version; incompatible browser versions fail unless resolved in the isolated cache without degrading render fidelity.
2. **Actual OpenFilm pipeline & `film.html` round-trip:**
   - Exercise OpenFilm's real project validation (`openfilm/problems` / CLI `film look` / `film render`), not merely direct Playwright screenshots.
   - Load `film.html`, perform clip trim/selection round-trips, preserve stable clip/track IDs, preserve `<section locked>` and `<video disabled>`, and preserve unknown `data-*` attributes or reject explicitly.
   - Verify round-trip quantization of `30000/1001` (`29.97` fps) intervals (`1.001s` = `30` frames) through `#t=in,out` without drift.
   - Verify `clip-vfr.mp4` either preserves accurate source PTS timing or fails with an explicit structured error (no silent A/V drift).
3. **Export correctness & A/V synchronization (`verify-media.mjs`):**
   - Rendered `1080p` MP4 passes `ffprobe` stream validation (1 H.264 video stream `1920x1080`, 1 AAC audio stream), duration tolerance (`±1` frame), and full decode (`ffmpeg -v error -i <export.mp4> -f null -`).
   - Quantitative flash-to-impulse A/V sync verification (`--verify-sync`) passes within `±1` output frame (`<= 34 ms` at `30 fps`) at both start and end markers.
4. **Source integrity & cancellation safety:**
   - All source SHA-256 digests match `manifest.json` after import, editing, failed/cancelled jobs, and completed export.
   - Mid-export cancellation (`SIGTERM`) leaves original files, canonical `film.html`, and any prior completed export intact, with no partial file promoted as a completed export.
   - Missing asset path triggers an explicit error; relinking checks metadata/fingerprint.
5. **Determinism & offline operation:**
   - Out-of-order `window.film.frame(t)` rendering through OpenFilm yields identical frame hashes for repeated timestamps (`t = 2.5` before and after other seeks).
   - Editing, preview rendering, and MP4 export succeed inside `unshare --net` with zero `openfilm.dev` (`account`, `community`, `fetch-hosted`) requests.

## 4. Reproducible evidence & Go/No-Go architecture decision

Every Gate 2 run writes a timestamped evidence artifact (`gate-2-evidence.json`) capturing commit SHA, environment versions, resolved dependency provenance, command outputs, sync deltas, determinism hashes, offline verification status, and an explicit binary verdict (`GO` or `NO_GO` — conditional passes are **not** accepted).

If any criterion fails:

- Record the exact blocker and evidence in a narrow ADR under `docs/`.
- Do **not** install `openfilm` into production `package.json` or weaken timing, sync, security, or offline gates.
