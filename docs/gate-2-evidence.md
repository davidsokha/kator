# Gate 2 — Docker-isolated verification evidence and narrow ADR

**Status:** Isolated OpenFilm `0.5.4` runtime feasibility passed (**`GO`** on `2026-12-08`, full `30s` matrix); production `package.json` and `pnpm-lock.yaml` remain intentionally untouched prior to Phase 0 adapter wiring.

This report records the verified container environment, provenance, runtime outputs, and narrow architectural findings from executing [Gate 2 feasibility criteria](gate-2-feasibility.md) (`tests/gate-2-harness/run-docker-gate2.mjs --full`) in an ephemeral hardened Linux container.

## 1. Execution environment & isolation verification

| Property | Verified value |
| --- | --- |
| Preferred backend check | `Docker Desktop with Docker VMM` checked (`dockerDesktopDetected: false`, `vmmStatus: "not_applicable_docker_engine"`) |
| Active container backend | `Docker Engine - Community` `29.10.1`, context `default` (`unix:///var/run/docker.sock`), runtime `runc` |
| Host kernel & OS | `Ubuntu 26.04.1 LTS`, Linux `7.0.0-44-generic` (`x86_64`), AppArmor `default`, seccomp `builtin`, `cgroupns` |
| Test image | `kator-gate2-harness:phase0` (`node:22.23.2-bookworm-slim`, `ffmpeg version 5.1.9-0+deb12u1`) |
| Runtime flags (`container-inspect.json`) | `--network none`, `--user 1000:1000`, `--cap-drop=ALL`, `--security-opt=no-new-privileges:true`, `--read-only`, tmpfs `/tmp`, `/dev/shm`, `/work/run` |
| Bind mounts & credentials | Only `/work/originals` (`readonly`) and `/work/exports` (`rw`); zero host credential or Docker socket mounts; `sensitiveEnvVars: []` |
| Containment probe | Non-root `uid=1000`, `gid=1000`; writes to `/work/originals` and `/` fail with `EROFS` |
| Network isolation controls | `tcpBlocked: ENETUNREACH`, `fetchBlocked: fetch failed`, `dnsBlocked: EAI_AGAIN`, `loopbackOk: HTTP 200 ("loopback-ok")` |
| Lifecycle cleanup | Container `kator-gate2-2026-12-08t05-03-56-152z` exited `0`, logs & evidence extracted, stopped container removed |

Note: Docker is solely a Gate 2 feasibility isolation boundary and is **not** an end-user dependency of Kator. Host `unshare --net` was skipped because `kernel.apparmor_restrict_unprivileged_userns=1` restricts unprivileged user namespaces on this host; Docker `--network none` provides kernel network namespace isolation without privileged flags (`--privileged`, `SYS_ADMIN`, and `unconfined` were not used).

## 2. Package provenance & Chromium sandbox

| Package / runtime | Verified version & license | Integrity / detail |
| --- | --- | --- |
| `openfilm` | `0.5.4` (`MIT`) | `sha512-/85awThlvK7i2lUbILBEVklhvr4FhrLm3fbMo0DHNGLLM3BFPj0xOsAAP3jGfjlKGtCyT05WwmzQpesIdxShjg==` |
| `playwright-core` | `1.64.1` (`Apache-2.0`) | `sha512-BC4s8y6SEVA6Q1rSxZTto8hI1KUI3xXlHGZgvGqP4IqPdI/a6FX9H29IDNz7vKo9l21b6LfYosScPL6M3xxyDQ==` |
| `onnxruntime-web` | `1.31.1` (`MIT`) | `sha512-5GeH+bWQ+HxM10z7erGlsWqryrwMbSvm/1tkIsKTT48g0fI19VXVVC435t4t7VsPdSQeS7NmuZPXrQ73k82URw==` |
| `@mediapipe/tasks-vision` | `1.2.2` (`Apache-2.0`) | `sha512-Z7BikxnTvlKgc3d/Nw+LV6B0xyAACxYeAHHUu/xUhm1SV7jlExa9M37beiF/wZFoy0H+cs1PlIT2Z4km02UEHQ==` |
| `chromium-headless-shell` | `Google Chrome for Testing 156.0.8078.4` (`ENGINE_CHROMIUM: 156`) | Launched cleanly via `openfilm/src/browser.mjs` **with sandbox preserved** (`sandboxPreserved: true`, no `--no-sandbox`) |

## 3. Verification matrix results (`--full`, `2026-12-08T05:04:34.385Z`)

| Check | Outcome | Measured evidence |
| --- | --- | --- |
| `film.html` round-trip | Passed | `3` tracks preserved, `track-overlay` `locked` preserved, `clip-disabled` preserved, `clip-01` trimmed to `[0.25, 1.75]`, `[0, 1.001]` round-tripped exact; single `29.97` frame `0.033367s -> 0.033s` (`0.367 ms` drift; see ADR-G2-01) |
| Procedural frame determinism | Passed | Repeated `window.film.frame(2.5)` screenshots produced identical SHA-256 (`0989aab6...`) distinct from `t=0` (`e474a175...`) |
| `openfilm film look` | Passed | `1920x1080 · 30s · 3 sounds`, SwiftShader software WebGL, 3 frames drawn twice out of order matched (`1` look image emitted) |
| `showcase.mp4` (`30s` 1080p30) | Passed | `900` frames, `30s`, `30/1` fps (`r_frame_rate` & `avg_frame_rate`), `1920x1080`, `h264`/`aac`, `4` workers, `167.5 s` software render time, `41 MB` MP4, host `ffmpeg` decode clean |
| `ntsc-2997.mp4` (`29.97` fps) | Passed | `30` frames (`nbFrames: 30`), `1.001 s`, `30000/1001` (`r_frame_rate` & `avg_frame_rate`), `h264`/`aac`, `9.0 s` |
| `vfr-export.mp4` (`clip-vfr.mp4`) | Passed | Input `61` VFR frames (`minDeltaMs: 33.33`, `maxDeltaMs: 133.33`); rendered cleanly to `3.6 s` (`108` frames, `30/1` fps) |
| `sync-export.mp4` (A/V sync) | Passed | `180` frames (`6s`, `9.1 s`); markers at `0.5s` & `5.0s` matched audio onsets `0.5000625s` & `5.0000625s` (**`deltaMs: 0.06`**, limit `34.33 ms`) |
| Negative: missing asset | Passed | Exited `1` (`404 assets/originals/does-not-exist.mp4?film-facts=1`), no export created |
| Negative: out-of-bounds trim | Passed | Exited `1` (`#t=0,99 ends past the file's length of 10 s`), no export created |
| Mid-render `SIGTERM` cancellation | Passed | Process killed by `SIGTERM`, `partialPublished: false`, existing showcase export and `film.html` preserved |
| Source integrity (`verify-media.mjs`) | Passed | All `6` source fixtures matched original SHA-256 digests (`mismatches: []`) |

## 4. Narrow architecture decision: ADR-G2-01 (OpenFilm findings)

OpenFilm `0.5.4` meets every Gate 2 safety, determinism, synchronization, and export criterion inside offline Chromium (`GO` for proceeding to Gate 3 / Phase 0 integration), subject to three verified upstream behaviors captured here rather than papered over:

1. **Millisecond serialization in `film.html` (`n.toFixed(3)`):** OpenFilm's `clipTag()` formats `#t=` and `at=` to 3 decimal places. Thirty frames at `30000/1001` fps (`1.001 s`) round-trip exact, whereas a single `29.97` frame (`1001/30000 = 0.033367 s`) serializes as `0.033 s` (`0.367 ms` drift). **Decision:** Retain `film.html` as single canonical composition (`D06`) and keep exact `BigInt` rational `Time` inside `@kator/core`, converting at explicit frame boundaries cleanly within 1 ms tolerance rather than silently repeatedly re-quantizing arbitrary floats; revisit if single-frame sub-millisecond NTSC boundaries cause audible/visual slip.
2. **External asset linking requirement (`openfilm/src/media-links.mjs`):** `folder-server.mjs` rejects `..` traversal and external symlinks with `404` unless directories are registered via `addLinkedPlaces` + `changeMediaReferences` under an `assets/` alias (`assets/originals`). **Decision:** `@kator/server` project setup will bind approved read-only originals through OpenFilm's `media-links` API without copying media into `.kator` or Git worktrees. With `:ro` originals, OpenFilm logs a non-fatal browser-copy fallback notice (`drawn as it is`) and completes rendering cleanly.
3. **CPU SwiftShader baseline latency:** Under offline container CPU SwiftShader WebGL (`4` workers), rendering `900` frames (`30s` 1080p30) took `167.5 s`, whereas pure FFmpeg-composited video clips (`sync-export.mp4`, `ntsc-2997.mp4`) took ~`9 s`. **Decision:** Record this as the Gate 6 reference baseline before deciding on hardware GPU vs proxy optimizations; do not add Rust/Canvas rewrites speculatively.
