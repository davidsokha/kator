# Isolated Gate 2 Feasibility Harness

This directory is **not** a pnpm workspace package and adds zero dependencies to the production workspace.

- `generate-fixtures.mjs` — generates synthetic rights-cleared media fixtures (`1080p30`, `29.97 fps`, `VFR`, `A/V sync flash+impulse`), `manifest.json`, `title.html`, and `film.html` using local `ffmpeg`/`ffprobe`.
- `verify-media.mjs` — verifies unchanged SHA-256 source hashes, `ffprobe` stream/duration invariants, full `ffmpeg` decode cleanliness, and quantitative A/V flash-to-impulse synchronization (`--verify-sync`).
- `run-isolated-openfilm-probe.mjs` — opt-in Gate 2 runner (requires `--allow-install`) using an isolated `HOME`, sanitized env without host credentials, read-only source fixtures, `unshare --net` offline verification, provenance auditing, cancellation check, and Go/No-Go JSON evidence output.

See [Gate 2 feasibility criteria](../../docs/gate-2-feasibility.md) before running.
