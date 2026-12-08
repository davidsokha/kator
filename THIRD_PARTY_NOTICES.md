# Third-party notices and provenance

The Phase 0 workspace currently includes only the baseline TypeScript, React, Vite, Vitest, and Prettier toolchain (`pnpm-lock.yaml`, 46 resolved packages; `react` and `react-dom` are the only runtime dependencies in `@kator/web`). Upstream candidates below were statically audited at pinned commits during Gate 1 ([Gate 1 audit](docs/gate-1-audit.md)) and are **not** installed into the production workspace yet.

| Candidate | Audited pin (2026-12-08) | License and notices | Audit status and obligations |
| --- | --- | --- | --- |
| `@phosphor-icons/react` | `2.1.10` (Phosphor Icons) | MIT (`Copyright (c) 2020–2026 Phosphor Icons`) | Installed runtime dependency in `@kator/web`; preserve MIT license notice |
| T3 Code | [`pingdotgg/t3code@d6af543d8fe027daae8034d1edc6daa10ba3768b`](https://github.com/pingdotgg/t3code/commit/d6af543d8fe027daae8034d1edc6daa10ba3768b) (`v0.1.15`) | MIT (`Copyright (c) 2026 T3 Tools Inc.`); strict `TRADEMARK.md` | Pattern reference only; cloud, auth, and telemetry infrastructure are excluded. Strip T3 branding and preserve MIT notices for any adapted files |
| OpenFilm | [`openfilm/openfilm@c856eb855f1bf31e8184e32a2bbcd857985f645a`](https://github.com/openfilm/openfilm/commit/c856eb855f1bf31e8184e32a2bbcd857985f645a) (`0.5.4`) | MIT (`Copyright (c) 2026 OpenFilm contributors`); `TRADEMARK.md`; upstream notices for `Inter` (`@fontsource-variable/inter`, OFL-1.1), `React`/`React DOM` (MIT), `lucide-react` (ISC), `playwright-core` (Apache-2.0) | Published npm candidate (`openfilm@0.5.4`, deps `playwright-core`, `onnxruntime-web`, `@mediapipe/tasks-vision`); evaluate in isolated Gate 2 harness first and exclude hosted `account`/`community` endpoints |
| UI SDK | [`vercel-labs/ui@39a8b845ddf903300d40c63c343e7658cd5d6a15`](https://github.com/vercel-labs/ui/commit/39a8b845ddf903300d40c63c343e7658cd5d6a15) (`0.1.0-beta.24`) | Apache-2.0 (no root `NOTICE` file at audited commit) | Published npm candidates (`@ui-sdk/core`, `@ui-sdk/react`) with zero extra runtime dependencies; deferred until Gate 4 |
| FFmpeg (system dev build) | https://ffmpeg.org/legal.html | Local `8.0.1-3ubuntu2` is `--enable-gpl` (`libx264`, `libx265`, etc.) | External local dev CLI only; cannot be bundled into MIT application releases without GPL compliance or switching to a verified `--disable-gpl` LGPL build |
| FFmpeg (Playwright cache) | `n7.0.1-playwright-build-1011` | LGPLv2.1 (`COPYING.LGPLv2.1`) | VP8/WebM/PNG only (`--disable-everything`); lacks H.264/AAC MP4 encoders |
| Inter | https://rsms.me/inter/ | SIL Open Font License 1.1 | Wordmark outlines; verify font licensing and notices if font binaries are bundled later |

Kator's own MIT license is separate from upstream obligations. For each pinned dependency added during Gates 2–6 or packaging, record source and binary redistribution terms, required notices, license texts, modifications, patent or attribution requirements where applicable, and the actual shipped configuration. FFmpeg's build flags, optional codecs and packaging require specific review. Do not treat this table as a complete software bill of materials.

No upstream license is certified here. Preserve applicable notices and obtain review before shipping. Brand rights and ownership of the approved reference require separate review before public distribution.
