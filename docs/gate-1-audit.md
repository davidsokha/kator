# Gate 1 — Upstream audit and Phase 0 readiness baseline

**Status:** Gate 1 static audit, workspace toolchain, local-server boundary, and isolated Gate 2 harness prepared (`2026-12-08`); Gate 1 PR CI verification and owner sign-off on Gate 2 start remain open.

This document records the verified repository state, upstream commits, licenses, security/timing readiness checks, outbound-network egress inventory, FFmpeg licensing findings, and runtime capture plan for [Gate 1](06-phase-0.md#gate-by-gate-work-items) and [Issue #2](https://github.com/davidsokha/kator/issues/2). Static findings do not establish runtime compatibility or OS sandbox isolation; runtime execution tests in Gates 2–6 remain required.

## 1. Repository and GitHub readiness check

- **Baseline script:** `python3 scripts/check-baseline.py` verifies all 12 numbered specifications, policy files, issue templates, 11 SVG brand masters, raster brand icons (when present), `assets/brand/tokens.css`, `assets/brand/tokens.json`, markdown relative links, and forbidden leftover identifiers.
- **GitHub state (`davidsokha/kator`):** PR #1 (`Establish Kator project baseline`, commit `ec4d352`) merged into `main`; Issues #2–#8 are open; governance follow-ups tracked in [Issue #8](https://github.com/davidsokha/kator/issues/8) and [launch checklist](launch-checklist.md).

## 2. Reproducible toolchain and four-package boundary

- **Workspace packages (4 only):** `packages/contracts` (`@kator/contracts`), `packages/kator-core` (`@kator/core`), `apps/server` (`@kator/server`), and `apps/web` (`@kator/web`).
- **Exact toolchain pins:**
  - Node.js pinned in [`.node-version`](../.node-version) (`22.23.2`), [`package.json`](../package.json) (`engines.node: ">=22.18.0 <23.0.0"`), and [`.npmrc`](../.npmrc) (`engine-strict=true`).
  - Package manager pinned via `packageManager: "pnpm@11.20.0"`, `pnpm-workspace.yaml` (`blockExoticSubdeps: true`), and committed `pnpm-lock.yaml` (46 resolved packages, zero build scripts).
  - Exact dev/UI toolchain versions: `typescript@5.9.3`, `vitest@5.1.2`, `prettier@3.10.2`, `vite@8.4.1`, `@vitejs/plugin-react@6.3.1`, `react@19.3.1`, `react-dom@19.3.1`, `@types/node@22.20.7`, `@types/react@19.3.3`, `@types/react-dom@19.3.0`.
- **Clean-checkout invariance:** Workspace packages expose `development` + `types` source entry points alongside `default` compiled `./dist/index.js`, so `pnpm typecheck` and `pnpm test` succeed from a fresh checkout prior to `pnpm build` (validated with `rm -rf packages/*/dist apps/*/dist`).
- **Local workstation snapshot (2026-12-08):** `Node v22.23.2` (`node:sqlite` experimental present), `pnpm 11.20.0`, `npm 10.9.8`, `bun 1.3.14` (`corepack` absent), `ffmpeg`/`ffprobe 8.0.1-3ubuntu2`, Playwright Chromium `153.0.8010.12` (`chromium-1243`), `codex-cli 0.174.0`, and `claude 2.1.339` (both locally authenticated). `whisper-cli` and `electron` are absent (deferred past Phase 0).

## 3. Gate 1 local-server security & rational timing readiness

- **Local-server security (`apps/server`):**
  - Enforces loopback-only bind hosts (`127.0.0.1`, `localhost`, `::1`, rejecting `0.0.0.0`, `::`, LAN IPs, and malformed hosts).
  - Requires per-session 256-bit capability tokens (`createLoopbackCapabilityToken`, SHA-256 constant-time `timingSafeEqual` verification), loopback `Host` header validation against DNS rebinding, loopback `Origin` checks for browser requests, and strict security headers (`X-Content-Type-Options: nosniff`, `Cache-Control: no-store`, `X-Frame-Options: DENY`).
  - Enforces canonical containment (`resolveContainedPath`) walking path segments with `lstatSync`/`readlinkSync` and cycle bounds to reject `..` traversal, NUL bytes, and symlink escapes for both existing and dangling/nonexistent targets outside `approvedRoot`.
  - *TOCTOU limitation:* User-space path validation before a separate open/write call has a time-of-check-to-time-of-use window if an untrusted process can mutate intermediate directories concurrently. Gates 3 and 6 require OS-level isolation (`O_NOFOLLOW`/read-only source mounts/unprivileged subprocess boundaries) alongside path validation.
  - *Remaining boundary work (Gates 3 & 6):* OS/process confinement for agent CLI subprocesses and cross-project authorization checks once project state persistence lands.
- **Rational timing (`packages/kator-core`):**
  - Uses integer `BigInt` ticks with positive safe-integer `rateNumerator` / `rateDenominator` (`ticks * rateDenominator / rateNumerator` seconds) and half-open `[start, end)` interval semantics.
  - Implements exact `BigInt` comparison (`compareRationalTime`), reduced `BigInt` addition/subtraction (`addRationalTime`, `subtractRationalTime`), explicit conversion with `'exact' | 'floor' | 'ceil' | 'round'` rounding modes (`convertRationalTime`), cross-rate overlap/adjacency predicates (`intervalsOverlap`, `intervalsAdjacent`), deterministic media-fragment formatting (`formatMediaFragmentSeconds`), and source-bounds enforcement (`assertWithinSourceBounds`).
  - *Remaining Gate 2 verification:* round-trip testing against OpenFilm `film.html` decimal-second `#t=in,out` syntax at `30000/1001` fps and VFR source handling/refusal.

## 4. Immutable upstream audit

| Candidate | Pinned commit (2026-12-08) | License and brand rules | Packaging & engine constraints | Coupling & integration boundary | Proposed Gate 1 direction |
| --- | --- | --- | --- | --- | --- |
| **T3 Code** (`pingdotgg/t3code`) | [`d6af543d8fe027daae8034d1edc6daa10ba3768b`](https://github.com/pingdotgg/t3code/commit/d6af543d8fe027daae8034d1edc6daa10ba3768b) (`v0.1.15`) | MIT (`Copyright (c) 2026 T3 Tools Inc.`); strict `TRADEMARK.md` forbids T3 branding and requires explicit unofficial attribution if adapted | Monorepo uses `pnpm@12.26.0`, root `node: 26.14.0` (`apps/server` `^22.16 \|\| ^23.11 \|\| >=24.10`); `@t3tools/*` packages are `"private": true` and unpublished | Coupled to `effect@4.2.0`, `@t3tools/shared` (`ffi-rs`, `gt-i18n`), Cloud/Relay, Clerk, Tailscale, SSH, and optional OTLP export | **Adapt provider protocol patterns only** via narrow Kator-owned adapter in `apps/server/src/agent/`; do NOT adopt T3 Code cloud, auth, or telemetry infrastructure |
| **OpenFilm** (`openfilm/openfilm`) | [`c856eb855f1bf31e8184e32a2bbcd857985f645a`](https://github.com/openfilm/openfilm/commit/c856eb855f1bf31e8184e32a2bbcd857985f645a) (`0.5.4`) | MIT (`Copyright (c) 2026 OpenFilm contributors`); `TRADEMARK.md`; bundled notices for `Inter` (OFL-1.1), `React` (MIT), `lucide-react` (ISC), `playwright-core` (Apache-2.0) | Published on npm (`openfilm@0.5.4`, `engines.node >=22.2`, monorepo `pnpm@9.15.9`); runtime deps: `playwright-core@1.64.1`, `onnxruntime-web@1.31.1`, `@mediapipe/tasks-vision@1.2.2` | `plugins/film/SPEC.md` uses decimal seconds (`#t=in,out`) and `<section>` track-level `locked`; `studio/server/` includes `account.mjs` and `community-*` | **Evaluate in isolated Gate 2 harness first** ([Gate 2 feasibility](gate-2-feasibility.md)); do not install into production workspace until timing/render/isolation gates pass |
| **UI SDK** (`vercel-labs/ui`) | [`39a8b845ddf903300d40c63c343e7658cd5d6a15`](https://github.com/vercel-labs/ui/commit/39a8b845ddf903300d40c63c343e7658cd5d6a15) (`0.1.0-beta.24`) | Apache-2.0; no root `NOTICE` file present at pinned commit | Published on npm: `@ui-sdk/core@0.1.0-beta.24` (zero runtime deps) and `@ui-sdk/react@0.1.0-beta.24` (`peerDependencies`: `@ui-sdk/core`, `react >=19`, `react-dom >=19`, `@types/react >=19.2.10`) | Repo `.nvmrc` is `24`, `pnpm@10.34.5`; beta churn risk | **Defer installation until Gate 4**; evaluate direct pinned dependency wrapped behind `apps/web/src/ui/` |

## 5. Telemetry and network egress inventory (`docs/10-telemetry-diagnostics.md`)

### Current production workspace (`pnpm-lock.yaml`)
- **Resolved footprint:** 46 packages total; only `react@19.3.1` and `react-dom@19.3.1` are runtime dependencies (`@kator/web` only). `@kator/contracts`, `@kator/core`, and `@kator/server` have zero third-party runtime dependencies.
- **Lifecycle scripts & SDKs:** Zero package `postinstall` scripts (`allowBuilds` unneeded); zero analytics, error-reporting, telemetry, or fingerprinting SDKs.
- **Runtime network behavior:** `@kator/server` listens on loopback only (`127.0.0.1`) and performs zero outbound network requests.

### Upstream candidate outbound network inventory (static audit)

| Source / module | Destination & trigger | Data category | Purpose | Consent & Phase 0 mitigation |
| --- | --- | --- | --- | --- |
| T3 Code `apps/server/src/cloud/*`, `observability/Observability.ts`, `@clerk/*` | Cloud relay, Clerk auth endpoints, configured OTLP endpoints (`otlpTracesUrl` / `otlpMetricsUrl`) | Auth tokens, host enrollment, telemetry traces/metrics | Remote relay, user accounts, observability | **Excluded:** Kator will not adopt T3 Code cloud, auth, or telemetry infrastructure |
| OpenFilm `studio/server/account.mjs`, `providers/openfilm.mjs` | `https://openfilm.dev/v1/agent/models` when provider credential key exists | Bearer credential, model catalog request | Hosted OpenFilm service validation | **Excluded:** Do not import or run `openfilm/server` or `openfilm/desktop-account` |
| OpenFilm `studio/server/community-*`, `fetch-hosted.mjs`, `fetch-github.mjs`, `fetch-repo.mjs` | OpenFilm community/hosted URLs or GitHub repo URLs on user action | Fetch URL / downloaded templates or assets | Community library & remote project clone | **Excluded:** Disable hosted/community fetch modules; local file import only in Phase 0 |
| OpenFilm `bin/openfilm.mjs` (`newerOpenfilm`) | npm registry lookup on bare `openfilm` or `openfilm open` | Package version check | Update notice | Subprocess CLI checks (`film look`, `film render`) pass `network: false`; pass `OPENFILM_NO_BROWSER=1` in automation |
| OpenFilm `playwright-core@1.64.1` (`ENGINE_CHROMIUM = 156`) | Playwright CDN on explicit browser binary install (one-time dev/setup) | Browser binary download | Headless Chromium for rendering/export | Developer setup step only; pre-cache browser and forbid runtime downloads during offline runs |
| Local AI CLIs (`codex-cli`, `claude`) | Provider API endpoints during explicit Gate 3+ agent sessions | Approved prompt + bounded project context | Remote AI inference | Explicit user provider consent required; mock provider only in CI; never transmit full media by default |
| Custom HTML/templates (`film.html` / `shots/*.html`) | Any `<link>` / `fetch` / external font URL inside untrusted HTML | Potential document/asset egress | Web rendering | Enforce offline/CSP/sandbox rules (`default-src 'none'` / local origin only) in isolated renderer |

### Runtime network capture plan (Gates 2, 3, and 6)
1. **Gate 2 offline render/export check:** Run the isolated OpenFilm/Chromium render and FFmpeg export inside a network-isolated Linux namespace (`unshare --net`) or capture loopback/socket syscalls (`strace -f -e trace=network`) to verify zero non-loopback network attempts succeed or are attempted during offline editing and export.
2. **Gate 3 opt-in provider check:** Run provider subprocesses behind a local audit proxy or `strace` socket filter with synthetic canary payloads, verifying only the explicitly consented provider host receives requests and no credentials or raw file paths leak into diagnostic logs.
3. **Gate 6 full privacy & redaction suite:** Re-run offline capture across server, web client, renderer subprocess, and export jobs, plus secret/private-content canary tests on diagnostic export bundles.

## 6. FFmpeg distribution licensing assessment

| FFmpeg binary observed | Version & configuration | License implication | Phase 0 & release decision |
| --- | --- | --- | --- |
| System FFmpeg (`ffmpeg` / `ffprobe` in `PATH`) | `8.0.1-3ubuntu2` (`--enable-gpl`, `--enable-libx264`, `--enable-libx265`, `--enable-libxvid`, `--enable-frei0r`, `--enable-libvidstab`, `--enable-aac` / `libopus`) | **GPL-encumbered build.** Cannot be bundled unmodified inside a proprietary or MIT-only distribution without satisfying GPL obligations across the combined work/distribution | **Local Phase 0 dev only:** invoke user/system `ffmpeg` and `ffprobe` externally as separate subprocesses; never bundle this GPL binary into the repo or future installers |
| Playwright cached FFmpeg (`~/.cache/ms-playwright/ffmpeg-1011/ffmpeg-linux`) | `n7.0.1-playwright-build-1011` (`COPYING.LGPLv2.1`, `--disable-everything --enable-libvpx --enable-encoder=libvpx_vp8 --enable-encoder=png --enable-muxer=webm`) | **LGPLv2.1 minimal build**, stripped to VP8/WebM/PNG/MJPEG only | **Insufficient for MP4 export:** lacks H.264/AAC encoders and `mp4` muxer; do not rely on Playwright's FFmpeg for 1080p MP4 export |

**Distribution action before post-Phase 0 packaging:** Either keep FFmpeg as an external user-installed dependency, or build/pin a dedicated `--disable-gpl` LGPL FFmpeg configuration (e.g., OpenH264 / OS MediaFoundation H.264 + AAC) with full LGPL notice, source offer, and dynamic/relinking verification recorded in `THIRD_PARTY_NOTICES.md`.

## 7. Remaining Gate 1 items and Gate 2 handoff

- Complete GitHub governance and raster icon follow-ups tracked in [Issue #8](https://github.com/davidsokha/kator/issues/8).
- Verify clean-install CI on the Gate 1 PR head commit.
- Run the isolated Gate 2 rendering feasibility harness ([Gate 2 feasibility](gate-2-feasibility.md)) in a temporary directory outside the production workspace before adding `openfilm` as a workspace dependency.
