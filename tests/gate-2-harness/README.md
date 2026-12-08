# Isolated Gate 2 Feasibility Harness

This directory is **not** a pnpm workspace package and adds zero dependencies to the production workspace.

- `Dockerfile` — builds a reproducible `node:22.23.2-bookworm-slim` image with `openfilm@0.5.4`, matching headless Chromium, `ffmpeg`/`ffprobe`, fonts, and non-root user `10001:10001`.
- `run-docker-gate2.mjs` — detects Docker Desktop / Docker VMM vs Docker Engine, builds the test image, generates synthetic fixtures (or full `30s` showcase with `--full`; preserves sanitized evidence with `--preserve-evidence`), executes the container under `--network none --cap-drop=ALL --security-opt=no-new-privileges:true --read-only`, fails closed if any container posture/evidence/host media check fails, and removes the stopped container.
- `docker-gate2-inner.mjs` — runs inside the hardened `--network none` container to verify network controls, Chromium sandboxing, OpenFilm `film.html` round-trip, repeated fractional-frame multi-clip regression checks, `film look`, `film render` (`30` fps, `29.97` fps, `VFR` PTS mapping, `A/V sync`), missing-asset/out-of-bounds refusals, SHA-256 fingerprint relinking, `SIGTERM` cancellation, and source SHA-256 integrity.
- `generate-fixtures.mjs` — generates synthetic rights-cleared media fixtures (`1080p30`, `29.97 fps`, multi-rate `VFR` with 8-bit frame tags, `A/V sync flash+impulse`), `manifest.json`, `title.html`, and `film.html`.
- `verify-media.mjs` — verifies unchanged SHA-256 source hashes, `ffprobe` stream/duration/fps invariants, full `ffmpeg` decode cleanliness, VFR PTS variance and frame-by-frame timestamp mapping (`-fps_mode passthrough`), and quantitative A/V flash-to-impulse synchronization.
- `test-fail-closed.mjs` — offline `node --test` regression suite verifying host orchestrator fail-closed behavior (`node --test tests/gate-2-harness/test-fail-closed.mjs`).
- `run-isolated-openfilm-probe.mjs` — fallback host-temp sandbox script when Docker is unavailable.

See [Gate 2 feasibility criteria](../../docs/gate-2-feasibility.md) and [Gate 2 evidence](../../docs/gate-2-evidence.md).
