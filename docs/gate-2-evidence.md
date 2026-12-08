# Gate 2 — Docker-isolated verification evidence and ADR-G2-01

**Status:** Full Gate 2 Docker verification matrix passed (**`GO`** on `2026-12-08`, `--full` `30s` run with VFR PTS verification, repeated fractional-frame multi-clip regression tests, missing-media fingerprint relinking, and fail-closed host checks); production dependencies remain unchanged prior to implementation PRs.

Machine-readable non-media evidence is preserved in [gate-2-summary.json](evidence/gate-2/gate-2-summary.json), [container-inspect.json](evidence/gate-2/container-inspect.json), [container-log.txt](evidence/gate-2/container-log.txt), and [fail-closed-test.txt](evidence/gate-2/fail-closed-test.txt) (workstation path prefixes sanitized to `<repo>`; generated `.mp4` binaries stay out of Git in gitignored `tests/gate-2-harness/.out/`).

## 1. Execution environment & fail-closed isolation verification

| Property | Verified value |
| --- | --- |
| Preferred backend check | `Docker Desktop with Docker VMM` checked (`dockerDesktopDetected: false`, `vmmStatus: "not_applicable_docker_engine"`) |
| Active container backend | `Docker Engine - Community` `29.10.1`, context `default` (`unix:///var/run/docker.sock`), runtime `runc` |
| Host kernel & OS | `Ubuntu 26.04.1 LTS`, Linux `7.0.0-44-generic` (`x86_64`), AppArmor `default`, seccomp `builtin`, `cgroupns` |
| Test image | `kator-gate2-harness:phase0` (`node:22.23.2-bookworm-slim`, `ffmpeg version 5.1.9-0+deb12u1`) |
| Runtime flags (`container-inspect.json`) | `--network none`, `--user 1000:1000`, `--cap-drop=ALL`, `--security-opt=no-new-privileges:true`, `--read-only`, tmpfs `/tmp`, `/dev/shm`, `/work/run` |
| Bind mounts & credentials | Only `/work/originals` (`RW: false`) and `/work/exports` (`RW: true`); zero host credential or Docker socket mounts; `sensitiveEnvVars: []` |
| Containment probe | Non-root `uid=1000`, `gid=1000`; writes to `/work/originals` and `/` fail with `EROFS` |
| Network isolation controls | `tcpBlocked: ENETUNREACH`, `fetchBlocked: fetch failed`, `dnsBlocked: EAI_AGAIN`, `loopbackOk: HTTP 200 ("loopback-ok")` |
| Host orchestrator gating | `evaluateHostGate2Result` enforces container exit `0`, hardened inspect posture, full check schema, and independent host `verify-media.mjs` runs (`7/7` tests passed in [fail-closed-test.txt](evidence/gate-2/fail-closed-test.txt)) |
| Lifecycle cleanup | Container `kator-gate2-2026-12-08t05-30-43-637z` exited `0`, logs & evidence extracted, stopped container removed |

Note: Docker is solely a Gate 2 feasibility isolation boundary and is **not** an end-user dependency of Kator. Host `unshare --net` was unavailable because `kernel.apparmor_restrict_unprivileged_userns=1` restricts unprivileged user namespaces on this host; Docker `--network none` provides kernel network namespace isolation without privileged flags (`--privileged`, `SYS_ADMIN`, and `unconfined` were not used).

## 2. Package provenance & Chromium sandbox

| Package / runtime | Verified version & license | Integrity / detail |
| --- | --- | --- |
| `openfilm` | `0.5.4` (`MIT`) | `sha512-/85awThlvK7i2lUbILBEVklhvr4FhrLm3fbMo0DHNGLLM3BFPj0xOsAAP3jGfjlKGtCyT05WwmzQpesIdxShjg==` |
| `playwright-core` | `1.64.1` (`Apache-2.0`) | `sha512-BC4s8y6SEVA6Q1rSxZTto8hI1KUI3xXlHGZgvGqP4IqPdI/a6FX9H29IDNz7vKo9l21b6LfYosScPL6M3xxyDQ==` |
| `onnxruntime-web` | `1.31.1` (`MIT`) | `sha512-5GeH+bWQ+HxM10z7erGlsWqryrwMbSvm/1tkIsKTT48g0fI19VXVVC435t4t7VsPdSQeS7NmuZPXrQ73k82URw==` |
| `@mediapipe/tasks-vision` | `1.2.2` (`Apache-2.0`) | `sha512-Z7BikxnTvlKgc3d/Nw+LV6B0xyAACxYeAHHUu/xUhm1SV7jlExa9M37beiF/wZFoy0H+cs1PlIT2Z4km02UEHQ==` |
| `chromium-headless-shell` | `Google Chrome for Testing 156.0.8078.4` (`ENGINE_CHROMIUM: 156`) | Launched cleanly via `openfilm/src/browser.mjs` **with sandbox preserved** (`sandboxPreserved: true`, no `--no-sandbox`) |

## 3. Verification matrix results (`--full`, `2026-12-08T05:31:07.423Z`)

| Check | Outcome | Measured evidence |
| --- | --- | --- |
| `film.html` round-trip | Passed | `3` tracks preserved, `track-overlay` `locked` preserved, `clip-disabled` preserved, `clip-01` trimmed to `[0.25, 1.75]`, `[0, 1.001]` round-tripped exact; single `29.97` frame `0.033367s -> 0.033s` (`0.367 ms` drift) |
| Fractional-frame & multi-clip regression | Passed | `35` repeated steps at `30000/1001` & `28` steps at `24000/1001` stayed bounded (`maxStepErrorMs: 0.5`, exact `1.001` cycle) while naive float accumulation drifted (`12.833 ms` / `8.167 ms`); 4-clip adjacent edit preserved sibling tags verbatim (`untouchedKeptVerbatim: true`, `adjacentGapMs: 0`); `8/8` `@kator/core` tests passed |
| Procedural frame determinism | Passed | Repeated `window.film.frame(2.5)` screenshots produced identical SHA-256 (`0989aab6...`) distinct from `t=0` (`e474a175...`) |
| `openfilm film look` | Passed | `1920x1080 · 30s · 3 sounds`, SwiftShader software WebGL, 3 frames drawn twice out of order matched (`1` look image emitted) |
| `showcase.mp4` (`30s` 1080p30) | Passed | `900` frames, `30s`, `30/1` fps (`r_frame_rate` & `avg_frame_rate`), `1920x1080`, `h264`/`aac`, `4` workers, `165.0 s` software render time, host decode clean |
| `ntsc-2997.mp4` (`29.97` fps) | Passed | `30` frames (`nbFrames: 30`), `1.001 s`, `30000/1001` (`r_frame_rate` & `avg_frame_rate`), `h264`/`aac`, `8.3 s` |
| `vfr-export.mp4` (VFR PTS mapping) | Passed | Multi-rate input (`79` frames across `15/30/10/24` fps, `minDeltaMs: 33.33`, `maxDeltaMs: 100`) rendered `117` frames (`3.9 s`, `30/1` fps); 8-bit frame-index verification matched `117/117` (`exactHoldMatches: 117`, `outOfToleranceCount: 0`, `divergentLinearCount: 86`, `maxTimestampErrorMs: 66.67`) |
| `sync-export.mp4` (A/V sync) | Passed | `180` frames (`6s`, `9.1 s`); markers at `0.5s` & `5.0s` matched audio onsets `0.5000625s` & `5.0000625s` (**`deltaMs: 0.06`**, limit `34.33 ms`) |
| Negative: missing asset & out-of-bounds trim | Passed | Missing asset exited `1` (`404`); `#t=0,99` exited `1` (`ends past the file's length of 10 s`); zero partial files written |
| Relink & SHA-256 fingerprint validation | Passed | Unresolved `assets/relocated/clip-moved.mp4` failed (`404`, no export); wrong-hash candidate (`clip-02.mp4`) refused (`ASSET_FINGERPRINT_MISMATCH`); matching SHA-256 + H.264 metadata relink via `media-links` rendered `relinked.mp4` (`1.5s`, `30/1`, decode clean) |
| Mid-render `SIGTERM` cancellation | Passed | Process killed by `SIGTERM`, `partialPublished: false`, existing showcase export and `film.html` preserved |
| Source integrity (`verify-media.mjs`) | Passed | All `6` source fixtures matched original SHA-256 digests (`mismatches: []`) |

## 4. Narrow architecture decision: ADR-G2-01 (OpenFilm findings & Gate 2 acceptance)

OpenFilm `0.5.4` is **accepted (`GO`)** for Phase 0 vertical-slice integration under Gate 2 criteria, subject to four verified engineering invariants rather than speculative engine rewrites:

1. **Rational `Time` ownership vs `film.html` millisecond (`toFixed(3)`) boundary:** OpenFilm's `clipTag()` formats `#t=` and `at=` to 3 decimal places (`PAST_END_EPS = 0.001 + 1e-6`), causing up to `0.5 ms` single-boundary quantization (`0.367 ms` on a single `29.97` frame) while exact frame-cycle multiples (`1.001 s` = `30` frames @ `29.97`, `24` frames @ `23.976`) round-trip exact. Repeated incremental arithmetic on serialized `film.html` floats accumulated `12.833 ms` drift at `35` `29.97` steps and `8.167 ms` at `28` `23.976` steps. **Decision:** Keep `film.html` as the single canonical persisted composition (`D06`) and keep exact `BigInt` rational `Time` authoritative inside `@kator/core` command execution; format `film.html` timestamps once per validated transaction at the serialization boundary (`formatMediaFragmentSeconds`), preserving byte-identical markup on untouched sibling clips and exact adjacent clip alignment without introducing any parallel writable timeline.
2. **External asset linking & SHA-256 relink gating (`openfilm/src/media-links.mjs`):** `folder-server.mjs` rejects `..` traversal and external symlinks with `404` unless registered through `media-links` under `assets/`. **Decision:** `@kator/server` project open/import/relink handlers will manage `assets/originals` links through `media-links`, resolve missing media only after SHA-256 fingerprint + stream metadata validation (`ASSET_FINGERPRINT_MISMATCH` on altered content unless explicitly approved), and preserve read-only originals (accepting OpenFilm's benign `drawn as it is` fallback notice when linked pools are `:ro`).
3. **Verified VFR PTS fidelity:** OpenFilm + Chromium respects variable presentation timestamps (`117/117` output frames matching source VFR hold timestamps across `86` linear-divergent frames). When verifying VFR streams via external FFmpeg probes, decode scripts must use `-fps_mode passthrough` so FFmpeg does not resample VFR source frames to 30 fps prior to inspection.
4. **Fail-closed host verification & CPU render baseline:** All isolated Gate 2 and future server-managed render verification jobs must fail closed unless container/process exit code, boundary posture (`containerSecurityOk`), evidence integrity, and independent FFprobe/FFmpeg output checks all succeed. Software SwiftShader rendering measured `165.0 s` for a full `30s` 1080p30 multi-clip showcase (`4` workers) vs `8.3–9.1 s` for pure FFmpeg-composited streams (`ntsc-2997.mp4`, `sync-export.mp4`); keep this as the Gate 6 reference baseline without premature Canvas or Rust rewrites.
