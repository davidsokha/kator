# Kator — Low-Spec Performance & Stability

| Field | Value |
| --- | --- |
| Revision | 1.1 — review amendments |
| Date | 2026-12-09 |
| Status | Adopted implementation specification; PRs #22, #28 and #29 merged, physical PERF-09 and remaining Gate 6 acceptance open. See [launch checklist](launch-checklist.md) |
| Tracking | [Gate 6 / issue #7](https://github.com/davidsokha/kator/issues/7) |
| Intended repository path | `docs/gate-6-performance-spec.md` |
| Historical candidate integration base | `main` at `b1defdc722367a54288b1330a9ce1140bbfe33b1` (original proposal; pin actual acceptance SHA anew) |

## 1. Decision and scope

A user-reported browser crash during scrubbing is a P0 release blocker. Make reliable editing on affordable PCs a Phase 0 requirement. Bring performance work forward under Gate 6; do not wait for unrelated features or start desktop packaging before browser performance acceptance. Continue only the essential editing work necessary for the canonical demonstration.

Eliminate work before accelerating it: isolate transient playhead feedback, bound preview requests, use lightweight short-GOP proxies, reuse existing derived media, initialize optional services on demand and use hardware acceleration when measured to help. A 100× gain is an aspiration for individual operations, not a whole-application target or measured result.

Retain TypeScript, the current HTML video preview, FFmpeg, the Kator-owned exporter (ADR-G6-01), existing project/revision contracts and existing Codex/Claude sign-in. Preserve original files, rational timing, A/V alignment, permissions, provider containment, recovery and local-only diagnostics. Do not introduce a native NLE, a general backend rewrite, hosted telemetry or another framework.

Reference hardware: Windows 11, Intel Core i5-8250U-class four-core processor, Intel UHD 620-class integrated GPU, 8 GB RAM, SSD. Record actual hardware, drivers, OS and browser versions. No dedicated GPU is required.

## 2. Provenance gate: pin before measuring

The review reported local `vivid_zenith_leaps_16h26` and `main` at `711ca3e`, `origin/main` at `a000209` and `origin/track-b/gate-3-integration` at `0c67d5d`. These are reviewer-reported snapshots, not verified local state in this revision. The earlier specification's `82d96279` inspection is historical and must not be used as the execution baseline.

Remote reads on 2026-12-09 returned:

- [`main` — b1defdc722367a54288b1330a9ce1140bbfe33b1](https://github.com/davidsokha/kator/commit/b1defdc722367a54288b1330a9ce1140bbfe33b1), including PR #21's rendering, waveform, filmstrip and playback work.
- [`track-b/gate-3-integration` — f794fdf53358982dbc22704cc0475ad67759adbc](https://github.com/davidsokha/kator/commit/f794fdf53358982dbc22704cc0475ad67759adbc).

The candidate main contains [`PreviewMonitor.tsx`](https://github.com/davidsokha/kator/blob/b1defdc722367a54288b1330a9ce1140bbfe33b1/apps/web/src/editor/PreviewMonitor.tsx) with current/next video elements and `preload="auto"`, and [`media-access.ts`](https://github.com/davidsokha/kator/blob/b1defdc722367a54288b1330a9ce1140bbfe33b1/apps/server/src/media-access.ts) with streaming byte-range response cleanup on close. Those paths are confirmed only at this remote commit; their availability on other branches is not assumed. The crash cause remains unknown.

Before Track A, the implementer must:

1. Inspect `git status --short --branch`, fetch remote refs, and record `git rev-parse HEAD`, `origin/main` and the relevant integration ref. Preserve uncommitted work; do not reset, force-push or silently discard another track's changes.
2. Compare branch ancestry and reconcile overlapping PRs. Prefer the latest integrated main if it contains the required editor and backend; otherwise explicitly document and approve the integration ref. Create the performance work branch from the selected full SHA.
3. Record the full baseline SHA, integration branch, clean/dirty status, dependency lockfile and build commands in the evidence manifest. Confirm the actual preview, asset URL and media-serving implementation on that SHA. Inspect existing performance fixes before creating new ones.
4. Reproduce and benchmark the pinned baseline before applying patches. If the base changes, rerun the affected baseline measurements; never compare an unrelated development build against an optimized production build.

**Blocker:** the exact local execution base has not yet been pinned. Remote observations are not a substitute for this gate.

## 3. Execution plan

Four implementation tracks and one hardware acceptance gate. Track B is split into B1 and B2 solely to resolve its dependency on Track C.

`Pin base → A → B1 → C → B2 → D → PERF-09`

D's lazy-startup and resource-budget work may proceed in parallel after A if it does not change the B/C measurement baseline or duplicate their work. Media job limits must be active before full proxy stress/acceptance runs. Keep individual patches reviewable, and record exact-head evidence at each milestone.

### Track A — Diagnose and measure (PERF-01)

- Reproduce the user-reported crash with the actual project or a sanitized equivalent. Record codec, dimensions, rate, GOP, source size, storage, hardware decode status, driver, browser version, exact steps and whether the tab, GPU process or entire browser exited.
- Establish a repeatable harness: seeded random seeks, real pointer drags, same-source and different-source boundaries, canceled seeks, repeated project open/close, media failures and background-job contention. Add procedural/raster switching only when procedural preview exists. Use production build for acceptance; development profiling is diagnostic only.
- Capture UI latency, frame presentation, dropped frames, CPU, process memory, GPU memory/decode/encode utilization where available, process exits and network request lifecycle. Include `chrome://gpu` and media/crash diagnostics as applicable. Mark unavailable measurements as unavailable, not zero.
- Deliver a reproducible baseline report and root-cause finding, or an explicit unresolved hypothesis and reproduction blocker. A non-reproduction is not proof of a fix.

### Track B1 — Stabilize existing raster preview (PERF-02)

- Isolate transient playhead feedback from canonical project state and unrelated React panels; preserve existing memoization and rational timing. Pointer movement does not create revisions. Keep playback clock updates from feeding back into seek requests.
- Use one scheduling policy with at most one active seek and one replaceable pending target. Use source generation/operation IDs, deduplicate identical frame targets, handle timeout/error and ignore stale events. Rate-limit decode requests during drag; final release always submits the exact rational target. Preserve source in-points, split/trim boundaries and VFR mapping.
- On the low profile disable speculative next-clip video preloading initially. Reuse one active video element where safe; prefer metadata preload on newly selected sources. A different source may invalidate its decoder, but no stale result may be presented as the new frame. Do not blindly remove React keys without lifecycle tests.
- On source replacement, project close, error recovery and unmount, invalidate queued work, cancel callbacks/timers, pause old media, detach source (`removeAttribute('src')`, remove child source elements if present), call `load()` to reset media state, and release owned object URLs, audio connections and listeners. Revoke object URLs only when no consumer needs them. Confirm old range requests close; client media reset is not a guarantee of synchronous network/decoder destruction.
- On the server, verify aborted or disconnected requests destroy streams, close file descriptors and stop sending bytes. Preserve the existing response-close handling if present; add only missing cleanup and regression tests. Do not revoke a valid grant merely because a seek was canceled. Avoid buffering entire files.
- Measure B1 before adding proxy or contact-sheet features. If a minimal change eliminates the crash, retain it and still verify proxy behavior on reference hardware.

### Track C — Lightweight media pipeline (PERF-03 / PERF-04)

- Inspect and reuse existing filmstrip, thumbnail, waveform, media-grant and cache paths. PR #21 includes development filmstrips and server waveform peaks; verify production-project coverage instead of assuming it or creating a second pipeline.
- Generate 540p H.264 editing proxies, maintaining aspect ratio, display rotation, source-to-proxy time mapping and A/V alignment. Use approximately 0.5-second keyframe intervals (e.g. `-g 15` at 30 fps) and `-bf 0` where supported. Derive GOP from output rate and verify actual keyframes/PTS. If VFR is normalized, validate mapping against original presentation timestamps; do not silently shift edits.
- Probe available FFmpeg hardware paths (QSV, AMF, NVENC/NVDEC or platform equivalents) with a real short encode/decode test and verify output quality/timing. Capability listings are not proof. Use a known software fallback, do not retry endlessly, and avoid unnecessary CPU/GPU transfers. Browser hardware decode is separately verified; FFmpeg encoder success does not imply browser decode success.
- Generate/reuse low-resolution contact sheets via the same bounded derived-media infrastructure. Include asset fingerprint, sampling interval, dimensions and time mapping in cache identity. Define an explicit bounded disk budget and active-sheet memory limit; do not use full-resolution images for scrub feedback.
- Use fingerprint + algorithm/version/profile cache keys, atomic publication, cancellation, active leases, disk headroom and cleanup of only Kator-owned derived files. Serve authorized range streams; never modify originals. Proxies are optional derived assets and must not become export sources.
- If a proxy is unavailable, display a clear pending/error state and an explicitly controlled original-media fallback; avoid repeatedly initiating failing decoders. Do not block all editing while proxies generate.

### Track B2 — Fast-drag contact-sheet feedback (PERF-02, after C)

- During fast drag, move the playhead immediately and show a labeled nearest available contact-sheet image. Limit image decoding and retain only active/recent bounded sheets. Do not create a decoded-video frame cache, canvas renderer or second video decoder for this feature.
- As drag slows or ends, submit the latest target to the single-in-flight proxy seek controller. Contact-sheet imagery is approximate, never presented as a confirmed exact frame; preserve an explicit loading/error state until correct presentation is observed. If no sheet exists, use the bounded raster seek path.
- Acceptance: correct final frame, no stale result after source changes, no unbounded work/memory, and measurable drag responsiveness relative to B1. Reuse an existing filmstrip implementation if suitable.

### Procedural preview — conditional integration constraint, not new Phase 0 feature scope

The historical candidate main had no procedural iframe in `PreviewMonitor.tsx`. Under ADR-G6-01, the three approved declarative templates are the Phase 0 scope; do not introduce an OpenFilm or arbitrary procedural runtime. The following conditional safeguards remain applicable if an approved template implementation needs a procedural host; otherwise verify equivalent deterministic rendering, resource bounds and cleanup in the chosen implementation.

- One sandboxed host at a time; safely replace shot execution context when required. Do not mount one iframe per clip. Stop timers, animations, workers and WebGL resources on switch/unmount; preserve isolation and permission boundaries.
- Cap actual backing-buffer size to the low-profile 540p-equivalent pixel budget (preserve aspect ratio) and effective DPR ≤ 1; CSS scaling alone is insufficient. Lazy-load Three.js/GSAP or other optional runtime only for shots that need it. No offscreen evaluation.
- Share the latest-request-wins scheduling policy for `frame(t)`, with bounded cadence, generation IDs, timeout and deterministic final evaluation. If a hung sandbox cannot cancel, tear it down safely rather than start unbounded concurrent evaluations.
- Test raster/procedural switching and GPU/resource cleanup when the feature exists. Until then mark those cases NOT APPLICABLE / not implemented, not passed. If procedural preview is required by a canonical Gate 6 demonstration, its absence remains a separate Gate 6 blocker; it cannot be waived by the raster performance pass.

### Track D — Resource management and startup (PERF-08)

- At most one background media job on the low profile; cap queue size and resources. Prefer deferring new work during active drag/playback, reducing priority or safely pausing supported work instead of repeatedly killing/restarting FFmpeg. Measure responsiveness with software and hardware jobs; the media engine must not starve preview. Cancel managed process trees and never publish partial output.
- Launch zero provider/agent/MCP/FFmpeg/Whisper processes merely to open the editor. Initialize Codex, Claude, optional MCP, provider sandbox checks and nonessential procedural libraries on demand. Existing auth and sandbox checks must still pass before the relevant operation; essential project recovery remains a startup requirement.
- Do not weaken the isolation model, silently bypass checks or add API-key onboarding to meet performance budgets. Report agent and export resources separately from interactive editing, and still stress editing with background work active.

## 4. Low-profile budgets

Initial engineering limits, subject to measured evidence and explicit review if changed.

| Resource | Initial policy |
| --- | --- |
| Video decoder | One active video element for single-track preview; no speculative next-video preload on low profile |
| Procedural host | One, only when implemented; no inactive shot evaluation |
| Preview work | One in flight + one replaceable latest target; no unbounded backlog |
| Drag decode/evaluation cadence | Up to 15 Hz; immediate playhead feedback independent of decoded frames |
| Proxy | 540p-equivalent, H.264, approximately 0.5-second GOP |
| Procedural backing buffer | 540p-equivalent and effective DPR ≤ 1, when supported |
| Media jobs | One concurrently; bounded queue, interactive work first |
| Startup agent processes | Zero |
| Decoded-frame cache | None; bounded contact sheets only |

Multi-track composition is not covered by the single-track decoder limit: only implement additional active sources when required by the existing editing contract, and measure them under a separately recorded workload rather than silently disabling compositing.

## 5. Canonical fixtures and acceptance (PERF-09)

[`docs/06-phase-0.md` at candidate main](https://github.com/davidsokha/kator/blob/b1defdc722367a54288b1330a9ce1140bbfe33b1/docs/06-phase-0.md) requires a **30-second showcase**. This specification follows that duration, not the earlier proposed 60-second requirement. Use the Kbach Studio footage if approved and available, or a permitted equivalent with the same representative media workload. Pin a fixture manifest (asset IDs/hashes, media attributes, project revision, expected timeline duration, source in-points and frame ground truth). The exact fixture identity is pending; the 60-second showcase may remain an optional extended stress test, not a replacement gate.

Use deterministic synthetic or licensed media for CI; run the canonical real-world fixture on physical low-end Windows hardware. CPU throttling and headless browser runs do not substitute for the physical GPU and memory acceptance. All numerical targets below are proposed, not measured results.

| Metric | Proposed pass target |
| --- | --- |
| Canonical showcase | Complete 30-second Phase 0 edit, review and original-quality export on reference hardware |
| Random seeks | 10,000 seeded seeks; zero browser/renderer/GPU crashes or unrecovered stuck seeks; latest final target correct |
| Continuous scrub | 5 minutes; zero crashes, no growing pending queue; correct final frame |
| Endurance | 2 hours; bounded memory after warm-up and resource release on project close |
| Playhead feedback | p95 ≤ 33 ms from input to visible playhead update; 60 Hz target |
| Warm intra-clip seek | p95 ≤ 250 ms, final target to correct displayed proxy frame |
| Warm cross-clip seek | p95 ≤ 500 ms for a different asset with an existing proxy; report same-asset clip switches separately |
| Cold media seek | Report separately; no silent warm/cold mixing or stuck preview |
| Playback | 540p, single 30 fps video track; proposed ≥ 29 displayed fps on average and ≤ 1% dropped frames over a representative 60-second test; record both |
| Full browser-editor cold start | ≤ 2 s from launch initiation (including local server) to usable editor; report hydration and backend readiness separately |
| Idle app memory | ≤ 300 MB attributable private resident memory after stabilization; report GPU shared/dedicated separately |
| Proxy editing memory | ≤ 1 GB attributable private resident memory for representative single-track proxy editing, excluding active AI/export; report system and GPU pressure too |
| Background jobs | Remain within playhead feedback budget; no orphaned managed processes after cancel; report seek/playback impact |
| Source/project lifecycle | Repeated cross-source seeks, open/close, cancellations and failures release old resources; procedural switches when applicable |
| Integrity / security | Original hashes, rational timing, source in-points, A/V sync and permission/isolation regressions all pass |

### Measurement definitions

- **Warm seek:** proxy fully generated, valid grant, project already open, cache state declared; no assumption that the target frame is decoded. For intra-clip, same active asset and source; for cross-clip, switch to different asset with proxy available. Report same-asset discontinuities separately. Cold starts and first uncached asset access are separate cohorts. Measure at least 100 completed targets in each warm cohort across ≥ 3 comparable runs; report sample count, median, p95, maximum, timeout/failure count. Failed final seeks are failures, not excluded samples.
- **Correct frame latency:** from final seek submission (pointer release or explicit jump) to the actual presented frame of the correct generation and expected source PTS, verified by `requestVideoFrameCallback` where supported plus fixture frame/PTS checks. `seeked` alone is not sufficient; unsupported presentation observability must be reported. Obsolete drag targets may be dropped by design; report drop counts separately. Include individual seeks with completion waits as well as burst/drag stress so coalescing cannot hide a broken decoder.
- **Playback:** record `getVideoPlaybackQuality()` or equivalent, actual frame presentation and dropped frames; exclude startup/seek transitions only by predeclared test window. Preserve 30 fps playback timing and verify A/V sync independently.
- **Cold startup:** start from stopped Kator server and closed dedicated browser profile/process tree, using the production build and a pre-existing small fixture; no install, build, import, proxy generation or provider launch in timing. Measure external monotonic launch-to-usable-editor, including server ready, browser load and hydration. Usable means project metadata/timeline visible and a basic editor input handled. Record OS-cache condition, run ≥ 3 times and report median/range and p95 if sample count supports it. Initial ≤ 2 s target applies to median; retain all measurements. Separately report editor-only navigation with server already ready. Revalidate packaged desktop startup later.
- **Memory attribution (Windows):** launch a dedicated Chromium profile with no unrelated tabs or extensions, plus local backend and owned subprocesses. Sample unique PIDs' private working set (private resident bytes); sum once across browser, renderer, GPU, utility processes and server/children. This is the primary 300 MB/1 GB metric (decimal MB/GB). Report total working set and clean blank-browser baseline separately; do not silently subtract it from the primary target. Report dedicated/shared GPU allocations and system RAM/commit separately, not add shared GPU memory to process totals and double count it. Track per-process peak and post-close retained memory; JS heap alone is not sufficient. For idle, use the same open small project, paused, no active jobs, 60-second stabilization then 30-second sample window; report median and peak, use median for budget. For editing, report peak across the defined workload and steady-state range, use peak for the budget. Report active provider/export and unrelated OS overhead separately. If a metric is unavailable, mark it explicitly and do not claim acceptance of that metric.
- **Endurance:** use a fixed cyclic workload with idle recovery checkpoints. Record at least every 5 seconds; after the first 10-minute warm-up compare equivalent workload-phase medians during minutes 10–20 and 110–120. Initial proposed retained private-memory growth threshold: ≤ 10% or 50 MB (whichever is larger), no sustained monotonic resource growth across cycles, and no growing live media elements, requests, handles or job queues. Repeat open/close cycles and record post-close stabilization. Any reproducible leak fails regardless of threshold.
- **Evidence:** record full SHA, branch, clean/dirty state, fixture manifest, lockfile/runtime/browser/driver, exact commands, hardware acceleration and cache state, raw measurements and crash/exit logs. Redact private paths/content and retain locally under existing diagnostics rules. Compare equivalent build modes and workloads. Mark blocked/unrun checks as not passed; never substitute raster success for procedural validation.

The performance harness is a subset of Gate 6: all existing security, privacy, recovery, determinism, provider and Phase 0 demonstration requirements remain intact. Paid provider use requires existing explicit consent and is not part of automated seek tests.

## 6. Scope guard and exit decision

| Deferred | Reopen only if evidence demonstrates |
| --- | --- |
| PERF-05: custom decoded-frame cache | Contact sheets plus stabilized proxy seeking cannot meet latency targets |
| PERF-06: timeline virtualization | Representative large-project profiling identifies rendering bottleneck |
| PERF-07: WebCodecs | HTML video + proxies fail verified seek latency, accuracy or stability targets |
| WebGL/WebGPU expansion | Existing compositing cannot meet validated editing requirements |
| Rust native media services | Production infrastructure follows post-Phase 0 ADR-D01; playback changes require measured evidence under ADR-D02 |
| Desktop packaging | Browser performance acceptance passes; Tauri packaging evaluated separately under [ADR-D01](adr-d01-native-desktop.md) |
| Custom media engine | Existing Kator preview/FFmpeg pipeline proven insufficient |

**GO:** Track A baseline is pinned, mandatory performance tests pass on exact candidate head, original quality and security are preserved, and the real low-end machine completes the canonical showcase. Procedural checks are required when the feature is present or required by the canonical demonstration. Gate 6 itself cannot pass until its other mandatory requirements pass.

**NO-GO:** crashes, unrecovered stuck seeks, reproducible leaks, wrong final frames, original/timing/security regressions or missing mandatory hardware evidence remain. If a numeric budget is missed, classify the bottleneck and obtain explicit owner approval for a revised target or scope decision; do not silently waive a target or call an unrun check a pass.

Update issue #7 with before/after results, commit IDs, unresolved blockers and next decisions. The objective is a reliable editor on ordinary hardware, not a benchmark multiplier.

## 7. References and amendment record

- Existing policy documents: `docs/02-architecture.md`, `docs/06-phase-0.md`, `docs/07-testing-evaluation.md`, `docs/08-roadmap-decisions.md`, `docs/10-telemetry-diagnostics.md`, `docs/11-project-lifecycle.md`.
- Revision 1.1 resolves reviewer findings: unverified historical source baseline; Track B/C contact-sheet dependency; conditional procedural integration; separate seek cohorts and startup/memory definitions; canonical 30-second duration; explicit client/server media teardown.
- New decisions proposed in this revision: 500 ms cross-asset warm seek target, startup/idle statistics and endurance threshold, disabling speculative next-video preload in low profile pending measurements. These are engineering proposals, not prior owner-approved targets.
- The original draft did not imply repository changes or acceptance. PRs #22, #28 and #29 subsequently implemented the performance foundations; PR #34 introduced Kator-owned export under ADR-G6-01. This documentation reconciliation changes no thresholds, acceptance workloads or historical measurements. Pin the actual candidate SHA and canonical fixture before acceptance execution.
