# Gate 6 targeted experiments, 2026-12-15

See the [previous qualification evidence](qualification-follow-up-2026-12-15.md) for the clean 2,361 ms startup failure, the 123.290 ms synchronization failure, the WSL2 connection trace, and the recovery controls. All experiments here used synthetic fixtures. No provider inference ran.

## Proxy integration timeout

Test source at `26d99cc38f58bcc2ef63ea9706caa66a17bb74a3` (PR #106), copied to a disposable Ubuntu WSL2 test file with monotonic timing around each operation and child-process exit. Node 22.21.1, pnpm 11.20.0, FFmpeg 6.1.1. Command: `taskset -c 0,1 pnpm --filter @kator/server exec vitest run --config ../../vitest.config.ts src/media-proxy-timed.test.ts -t 'generates and ffprobe-validates'`. The concurrent variant ran four 1080p software FFmpeg encoders on the same two CPUs, each bounded to 20 seconds of input. The temporary instrumentation logged only stage names and durations.

| Operation | Isolated, ms | Concurrent baseline, ms |
| --- | ---: | ---: |
| Synthesize two seconds of 720p H.264/AAC | 1,268 | 3,578 |
| Hash source | 1 | 1 |
| Initial source probe inside `ensureProxy` | 137 | 325 |
| First `ensureProxy`, including the encode and validation | 788 (431 encode) | Incomplete at timeout |
| Publish verified proxy via rename | <1 | Not reached |
| Separate stream and keyframe validation | 56 + 58 | Not reached |
| Malformed fingerprint, original rehash, wrong fingerprint | 2 + <1 + 1 | Not reached |
| Encode and refuse oversized artifact | 642 | Not reached |
| Refuse oversized estimate | 59 | Not reached |
| Remove test files | 1 | 1 |

The isolated case passed. The concurrent baseline failed at 5,000 ms during the first proxy build. A disposable faster fixture generator reduced concurrent synthesis to 2,055 ms, but the compound test still hit the timeout. That run logged 1,390 ms for the first encode, followed by several validation probes before and around timeout. This identified CPU contention across fixture synthesis, two encode attempts and their probes within one test budget. Hashing and observed cleanup were small.

Commit `e379330c5579fb5107bc353981fb704520ebda21` on [PR #106](https://github.com/davidsokha/kator/pull/106) generates the same source once as suite setup and separates the successful proxy/integrity path from the oversized-output path. Both cases still use real FFmpeg and the existing five-second test timeout. All assertions and production code are retained. Both split tests passed in isolation and under the four-encoder load (`src/media-proxy-split.test.ts -t 'real 720p source'`, nine unrelated tests filtered). The Windows focused run of `src/media-proxy.test.ts src/media-access.test.ts src/gate3-mock.test.ts` passed 19 tests.

## Startup observation overhead

On the non-reference Windows 11 host (Ryzen 9 5900HS and RTX 3080 Laptop GPU, Chrome 158), a disposable startup-only copy of the `d9e985d` harness alternated the 150 ms and 16 ms observation intervals while keeping server launch, a new dedicated Chrome profile, the same small project with a prepared proxy, and the same verified timeline selection endpoint. Eight launches completed. The experiment wrote a startup-only summary with no qualification verdict.

| Observation interval | Launch to verified editor input, ms | Median, ms | App mount to Connect, ms |
| --- | --- | ---: | --- |
| 150 ms | 2,813 / 2,051 / 1,879 / 2,738 | 2,394.5 | 350 / 327 / 337 / 330 |
| 16 ms | 1,566 / 1,524 / 1,588 / 1,605 | 1,577 | 60 / 61 / 77 / 54 |

The difference occurred largely in the automated connection and confirmation stages. The faster observations retained the actual form submission, visible metadata and timeline, and the input-handled assertion. Commit `b45c75717f20c8bd867f5a50f42a74091b86c968` uses the shorter startup observation interval with the same elapsed observation deadline and keeps non-startup polling unchanged. A separate three-run startup-only replay of that code, without Chrome tracing, returned **1,694 / 1,730 / 1,554 ms**, median **1,694 ms**. These runs measured the launcher and harness on this host. Application code did not get faster as a result of this change. The earlier 2,361 ms run remains recorded. No physical PERF-09 acceptance run was attempted.

## Controlled synchronization delay

Two disposable WSL2 variants used the existing short multi-track Chromium E2E fixture. Both inserted a one-shot delay after the extra audio correction received its first target at or beyond 0.48 s. Command for each: `KATOR_SYNC_TRACE=1 pnpm --filter @kator/web exec playwright test reliability-drift.e2e.ts --repeat-each=8 --reporter=json`. The delay sequence was `0, 40, 80, 133` ms repeated twice. All original assertions stayed active. Both variants captured the target, live master and follower clocks, execution time, rate and predicted correction branch, plus subsequent clock observations. No playback source changes were made in the repository.

| Requested delay | Synchronous stall, peak sampled drift in both runs, ms | Deferred callback, peak sampled drift in both runs, ms |
| ---: | --- | --- |
| 0 ms | 29.286 / 31.142 | 32.009 / 20.214 |
| 40 ms | 43.211 / 56.431 | 42.921 / 28.863 |
| 80 ms | 40.509 / 42.794 | 19.082 / 30.689 |
| 133 ms | 54.934 / 42.456 | 41.255 / 19.853 |

The synchronous stalls held JavaScript-visible media clocks constant within the running task. The deferred variant yielded to the browser and temporarily held subsequent extra-audio corrections until the delayed decision ran. At 133.5 ms actual delay in repeat 4, the stale target was 0.480 s, the live master was at 0.613440 s, and the follower was at 0.579444 s. The algorithm selected 0.8× using the stale target while the follower was already 33.996 ms behind the master. About 230 ms later the observed deficit was 34.4 ms. This reproduces a wrong-direction correction under a controlled stale-target condition. Neither variant reproduced the prior 123.290 ms divergence or established that the same initiating decision occurred in that uncontrolled failure. All 16 tests passed their unchanged post-settle assertions. Raw clock attachments remain local.

After rebasing the harness onto `789fcb6`, a three-run startup-only replay with the same readiness endpoint and no Chrome tracing returned **1,601 / 1,289 / 1,281 ms**, median **1,289 ms**, against the **2,000 ms** budget on this non-reference host. The phase split for those launches:

| Run | Server readiness | Browser launch to CDP | CDP to app mount | App mount to Connect | Connect to verified editor input | Snapshot request |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 306 | 371 | 515 | 76 | 335 | 19 |
| 2 | 308 | 391 | 288 | 61 | 240 | 18 |
| 3 | 306 | 380 | 290 | 66 | 239 | 16 |

No single phase dominates, the snapshot request is 16–19 ms, and the first launch carries the extra app-mount cost. This remains a non-reference measurement; physical PERF-09 acceptance is unchanged and pending.

## Correction-target staleness in recorded runs

The paired run that produced the tracing on/off comparison also recorded per-event clock samples for eight traced repeats (six passed, two failed the 60 ms assertion). Those samples were re-read after the fact to compare each rate change with the live master clock at the same instant. The playback correction decides from the playhead-derived target offset, so a correction that is wrong for the live clocks implies a stale target. This analysis did not run instrumented app code; it used the clock samples already attached to the test results.

Three signals separate the failing repeats from the passing ones:

| Repeat | Outcome | Peak sampled drift | Animation-frame gaps over 80 ms | Discriminating event |
| --- | --- | ---: | ---: | --- |
| 4 | failed | 84.2 ms | 2 | a1 slowed to 0.8x at 40.0 ms behind the master; later 0.8x at 59.0 ms behind, then 1.25x at 65.6 ms behind |
| 6 | failed | 123.3 ms | 6 | a1 reset to 1x at 141.9 ms behind the master; a1 then reached 188.6 ms behind |
| 2, 8, 10, 12, 14, 16 | passed | 16.8–35.1 ms | 0 | corrections converged, e.g. a2 1.25x at 51.0 ms behind then 1x at 1.6 ms |

Every traced passing repeat had no animation-frame gap above 80 ms. Both traced failing repeats did, and the first large audio lag appeared in the same early window as those gaps.

The settle path provides the quantitative link. A follower is reset to 1x only when its drift against the target is at or below 15 ms. In repeat 6 at 445 ms the a1 element was 141.9 ms behind the master while being reset to 1x, so the target used for that decision was 127–157 ms behind the master clock. In repeat 4 at 340 ms the same reset happened at 39.9 ms of real lag, implying a 25–55 ms stale target. The catch-up therefore stopped early in both failing repeats, and the lag continued to grow after the reset.

This is the first recorded decision-time evidence of the stale-target mechanism that the controlled delay experiment reproduced: a correction decision taken against a target captured before a long frame, while the master and followers kept advancing. The fixture places every clip at timeline zero with a zero source-in, so the expected audio target equals the master clock; that assumption holds only for this fixture, not for general clips.

Limitations: the raw Playwright report was written to the WSL2 instance's `/tmp` and is no longer present after the instance restarted, so the derived tables above are the retained result; the target offset itself is inferred from the settle threshold rather than logged. No production playback code was changed. The next step is a separate synchronization change that derives the audio correction target from the live master clock at decision time, with a unit-tested helper and a load-repeated validation run that keeps the 60 ms threshold.

## Windows process loss and egress scope

The [WSL2 offline connection trace](qualification-follow-up-2026-12-15.md#offline-application-workers-and-process-loss) remains scoped to the application and worker paths exercised. It distinguishes eight blocked Chromium TCP/443 attempts from successful loopback traffic and makes no claim that those requests never occurred. This Windows host is non-reference hardware and the current account has no administrator token for packet capture. Full Windows application and worker egress acceptance remains open.

The three existing persistence-boundary process-loss probes also passed on this Windows host (three passes, five cases filtered). The disposable Vitest test at the `e379330` fixture checkout used the unchanged built `ProjectManager`, wrote a local stage marker at the injected exception, then terminated the child before it could close SQLite. On each reopen it verified that the unresolved journal blocked writes, rollback or commit completion recovered the expected revision and trim, locks and the original SHA-256 were intact, and a new edit could be committed. This extends recovery evidence to Windows. Resource retention, reference hardware and owner GO remain pending.
