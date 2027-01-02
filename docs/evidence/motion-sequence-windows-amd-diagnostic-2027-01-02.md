# Baked mannequin motion sequence - Windows AMD diagnostic

Date: 2027-01-02. Branch: `t3/motion-sequence-slice`, based on `bba8e426` plus the uncommitted slice. Under the [2027-01-02 study-machine amendment](../adr-p1-motion-sequence.md#amendment--study-machine-2027-01-02), this is the first baseline on the available Windows laptop. It is not Gate 6 reference-hardware evidence, Gate 6 acceptance or release approval.

## Environment

- Windows 11 Home `10.0.26300` x64 on a ROG Zephyrus G15 GA503QS: AMD Ryzen 9 5900HS (8 cores / 16 threads), AMD Radeon integrated graphics, 16 GB RAM. This is the motion study machine, not the unavailable Intel UHD 620 / 8 GB Gate 6 reference profile.
- Node.js `v22.21.1`, pnpm `11.20.0`.
- Pinned `chrome-headless-shell` `159.0.8154.112`.
- FFmpeg `8.1.1-full_build-www.gyan.dev` from `PATH` (source-checkout fallback, not the bundled runtime FFmpeg).

## Fixture

- Sequence: `kator-mannequin@1`, background `studio_dark`, `jab (1x, 500 ms pause) -> jab (1x, 500 ms pause) -> cross (1x, 500 ms pause) -> slip (1x, 500 ms pause) -> cross (1x, 0 ms pause)`.
- Project timebase 30 fps, 132 frames (4.4 s), stage `1080x1920`.
- The baked mannequin picture is opaque H.264 (`yuv420p`); the exported fixture adds the editable free-text progression HUD and bundled SFX clips.

## Commands and outcomes

| Command | Outcome |
| --- | --- |
| `pnpm typecheck` | Passed all workspace packages. |
| `pnpm build` | Passed, including the server bundle carrying Three.js. |
| Core motion tests (`vitest run src/motion-sequence.test.ts`) | **27 passed**. |
| Server motion tests (`motion-sequence-bake.test.ts`, `motion-sequence-fixture.test.ts` with `KATOR_CLIP_BROWSER` set) | **10 passed**, including real-browser bake, cache reuse, random-seek equivalence, and the 9:16 reel fixture before and after reorder/retime. |
| Generated-clips tests (`generated-clips.test.ts` with `KATOR_CLIP_BROWSER` set) | **17 passed**. |
| Runtime packaging tests (`node --test scripts/runtime-packaging.test.mjs`) | **19 passed**. |
| Prettier check on changed files with `--end-of-line crlf` | Passed; the Windows checkout uses CRLF, and the repo default LF check also flags untouched files. |
| 1080x1920 bake, clean run | `23,980 ms`; `132` frames; cache file `819,328` bytes (about `0.8 MiB`); cache hit on repeat call `2 ms`. A sampled repeat took `23,642 ms` with a `6 ms` cache hit. |
| 1080x1920 full reel fixture export | `26,622 ms` including the bake; `132` frames; output `426,554` bytes with H.264 video plus AAC 48 kHz stereo audio. Output SHA-256 `6b649009f2a295a08ebe6d837bab58ad862974f3392137b853f15761dbe08238`; baked picture SHA-256 `e0ee4ac50c6a39fcfb0d0c78ac462243b11ef26a1d296251e80102e66147b70c`. |
| Peak process-tree working set sampled every 200 ms during a 1080x1920 bake | About `1,417 MB`; the sample included FFmpeg at about `845 MB` and `chrome-headless-shell` child processes at about `469 MB`. Summed working sets include shared pages and are an upper-bound diagnostic, not private or commit memory. |

## Repeat bakes

Three further clean 1080x1920 bakes of the same 132-frame fixture, each in a fresh derived-media folder:

| Run | Bake wall time | Cache file | Cache hit |
| --- | --- | --- | --- |
| 1 | `24,771 ms` | `819,328` bytes | `2 ms` |
| 2 | `22,526 ms` | `819,328` bytes | `3 ms` |
| 3 | `23,180 ms` | `819,328` bytes | `2 ms` |

Median bake time was `23,180 ms`; all runs reported the same SwiftShader renderer and `software: true`. The provisional `60 s` bake, `4 MiB` cache and `2 GB` sampled-memory limits were met.

## Kator WebView2 startup, idle memory and playback

The runtime used the installed Kator `0.1.0-alpha.16` desktop shell and bundled tool layout, with this worktree's built server, web editor, workspace packages and Three.js files staged over it in a temporary runtime and checked with `scripts/verify-runtime.mjs`. Both projects had a `1080x1920` stage: an empty baseline project, and the same project with the exported `4.4 s` fixture inserted as an ordinary clip on `v1`. Three runs of each were measured on the study machine. Memory is the summed working set of `kator-desktop.exe`, `node.exe`, `conhost.exe` and `msedgewebview2.exe` processes in the app tree, sampled after 4 s idle; shared pages are counted more than once.

| Metric | Empty baseline project | Project with baked 1080x1920 clip |
| --- | --- | --- |
| Connected (median) | `1,837 ms` (range `1,792-1,929`) | `1,827 ms` (range `1,777-1,901`) |
| Editor ready (median) | `2,245 ms` (range `2,167-2,278`) | `2,217 ms` (range `2,165-2,259`) |
| Idle working set (median) | `537.6 MiB` (range `537.5-544.2`) | `681.9 MiB` (range `675.5-687.3`) |

Startup was within run-to-run noise. The loaded `1080x1920` preview added about `144 MiB` to idle memory (mostly the WebView2 renderer process holding decoded video surfaces); this is ordinary video-preview cost, not a live 3D renderer. The isolated slice is not yet wired into the editor.

Preview playback of the baked clip was measured in the same WebView2 app with `requestVideoFrameCallback`. Playback delivered `131` callbacks spanning media time `0.033 s` to `4.367 s` over `4.326 s` wall time, with presented frame count reaching `132` at the end; the preview returned to its Play button. Sampled working set moved from `622 MiB` before play to `674 MiB` after play.

## Post-wiring startup and idle re-check

After the `make_motion_sequence` editor integration was added, the same arranged runtime was rebuilt from the worktree and verified again. Three launches of the empty `1080x1920` project gave:

| Metric | Pre-wiring baseline | After wiring |
| --- | --- | --- |
| Connected (median) | `1,837 ms` (range `1,792-1,929`) | `1,602 ms` (range `1,516-1,836`) |
| Editor ready (median) | `2,245 ms` (range `2,167-2,278`) | `2,031 ms` (range `1,851-2,402`) |
| Idle working set (median) | `537.6 MiB` (range `537.5-544.2`) | `543.3 MiB` (range `537.3-588.6`, one noisy sample) |

The server Node process stayed at `74-75 MiB`. The re-check shows no measurable idle or startup cost from the motion preset when no motion clip is present; the one higher idle sample fits normal WebView2 variance. The fixture clip in the comparative project still played with the same frame-callback behavior.

## Renderer

The new bake reported:

- vendor: `Google Inc. (Google)`
- renderer: `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)`
- `software: true`

This is expected: to keep the picture deterministic everywhere, `apps/server/src/clips/clip-page.ts` launches the sandboxed browser with `--disable-gpu` and `--enable-unsafe-swiftshader`. The baker is a CPU SwiftShader render, not a hardware-WebGL render; the renderer report confirms that configuration on this machine.

Extracted frames at 1.0 s and 2.5 s from the 1080x1920 fixture showed the active `2 JAB` and `3 CROSS` HUD rows on the left and the mannequin right of the HUD box. The automated 360x640 fixture test checks every frame's active HUD row, HUD clearance, SFX onset and retimed frame count.

## Remaining study evidence

The UHD 620 / 8 GB Gate 6 reference profile is not available and is not part of this motion study after the 2027-01-02 amendment; Gate 6 keeps its own requirement.

The study-machine baseline evidence above is recorded: deterministic browser tests, repeat 1080x1920 bakes, startup/idle memory against an empty same-stage project, and baked-clip playback in the Kator WebView2 preview. Editor integration may proceed.

Still to verify once editor integration wires the preset: a project without a motion clip must add no idle or startup cost from the preset (the current slice has no editor wiring, so only ordinary video-preview cost was measured), and failed or superseded bakes must not attach stale output.
