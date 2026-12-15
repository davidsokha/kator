# Gate 6 qualification hardening, 2026-12-15

The [original preflight](qualification-preflight-2026-12-15.md) records application SHA `d8c9786a1b1da429a25c9c55d1e35eadf4d5e9e4`. PR [#104](https://github.com/davidsokha/kator/pull/104) preserves that run and the production connection repair at `63c09995cfab6d8d209a13b062373cda1444a99b`. The follow-up diagnostics use that production application with changed test and benchmark harnesses, saved at `a7e35a72ce84c4b8716dd30cdd3a82e444f9a992`. Runs with earlier working-tree variants are identified below. The host and Node/pnpm versions match the original preflight.

## Proxy and fixture lifecycle

Independent FFmpeg/ffprobe reproduction on Ubuntu WSL2 with FFmpeg `6.1.1-3ubuntu5` confirmed that the old shifted-timestamp fixture encoded **31 frames** from a 30-frame source. Its intermediate offset jumped back to zero at the final frame while default output synchronization was active. The decoded first, middle (frame 16) and last timestamps were 0.000000, 0.500000 and 1.000000 s. The replacement uses a smooth offset, a 90 kHz time base and passthrough output timing. It decodes to **30 frames** at 0.000000, 0.549922 and 0.966667 s at the same positions, and the existing drift assertion passes with the corrected fixture. No production FFmpeg or PTS validation code changed.

The proxy test now observes the real `ffprobe` child-process calls through Vitest, preserving the checks that the proxy uses decoded frame PTS and the source uses packet PTS. The media grant, mock undo and sandbox-only provider fixtures close their project managers before temporary SQLite files are removed.

| Environment | Command | Result |
| --- | --- | --- |
| Windows 11, FFmpeg 8.1.1 | `pnpm --filter @kator/server exec vitest run --config ../../vitest.config.ts src/media-proxy.test.ts src/media-access.test.ts src/gate3-mock.test.ts` | 18 passed. No proxy timeout occurred. |
| WSL2, FFmpeg 6.1.1 | Same command with `src/gate3-providers.test.ts src/gate6-reliability-security.test.ts src/diagnostics/diagnostics-store.test.ts` appended | 38 passed, 1 skipped. The Bubblewrap mount namespace case skipped. No proxy timeout occurred. |
| Windows 11 | `pnpm --filter @kator/server exec vitest run --config ../../vitest.config.ts src/gate6-reliability-security.test.ts src/gate6-perf09-evaluator.test.ts src/diagnostics/diagnostics-store.test.ts src/gate5-offline-eval.test.ts src/gate3-providers.test.ts src/agent/launcher-providers.test.ts` | 35 passed, 5 failed, 1 skipped. The provider suite still hit symlink `EPERM`, a UI command poll timeout, a failed permission-decline session, and two unexpected provider outcome codes. The earlier SQLite cleanup failures did not recur. |

The 18 Windows tests passed again after the media route fixture gained cleanup for server startup and shutdown failures. The earlier WSL2 run used the first cleanup variant. Workspace `pnpm typecheck`, Prettier checks for edited files and `node --check tests/gate-6-harness/run-perf09-acceptance.mjs` passed. The previously reported five-second proxy timeout stays open as an intermittent diagnostic.

## Cold startup

Command: `node tests/gate-6-harness/run-perf09-acceptance.mjs --mode quick --headless --startup-runs 3 --idle-stabilize-sec 1 --idle-sample-sec 2 --drag-sec 3 --playback-sec 3 --seeks 20 --out-dir <temporary-directory>` with an isolated `KATOR_STATE_DIR`. Windows 11, Chrome `158.0.8127.108`. This shortened diagnostic ran while other tests were active.

The first attempt collected all three startup profiles (7,837 / 3,388 / 3,652 ms) and aborted after a reload. The harness now waits for the main frame's loader ID to change before testing editor readiness after reload. The retry completed all quick workloads, with these startup timings rounded to ms:

| Run | Server ready | Browser to CDP | CDP to app mount | Mount to Connect | Connect to editor | Snapshot request duration | Total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 325 | 562 | 392 | 329 | 4,039 | 23 | 5,647 |
| 2 | 456 | 611 | 447 | 347 | 542 | 29 | 2,402 |
| 3 | 505 | 656 | 490 | 343 | 739 | 27 | 2,734 |

Median startup was **2,734 ms**, above the 2,000 ms threshold. The largest first-run delay was from form submission to editor readiness. The snapshot request accounted for 23 ms of that interval. The measurements include automation polling and do not yet identify which readiness event accounts for the remainder. No startup optimization was applied. The evaluator also failed idle (309.1 MB with only one second of stabilization) and frame identity (one undispatched commit, with zero timestamp error across 32 observed frames). Raw partial and completed reports remain local.

## Secondary audio synchronization

On the Ubuntu WSL2 checkout, `KATOR_SYNC_TRACE=1 pnpm --filter @kator/web exec playwright test reliability-drift.e2e.ts --repeat-each=12 --reporter=json` returned **6 passed, 5 failed on the drift assertion, 1 timed out**. The timed-out run also collected a 102.744 ms drift observation. Other failures measured 67.741, 70.366, 100.603, 106.037 and 60.425 ms. The replay overlapped with other host diagnostic work. It was a short playback test, and no sustained-load acceptance was attempted.

The trace captures master and follower clocks, playback rates, play/wait/seek events, animation-frame gaps and preview DOM mutation counts. On repeat 9, the secondary-audio rate returned from 1.25× to 1× at master time 0.6075 s while secondary audio was still at 0.5073 s. The largest sampled deficit reached 106.037 ms at master time 0.776533 s. The trace also captured 50–117 ms animation-frame gaps. Repeat 5 recorded secondary audio at 0.9127 s and the master at 0.9199 s when the rate-change event reported 0.8×. The measured deficit grew to 70.366 ms before settling. These observations narrow the investigation to clock sampling and correction scheduling. A rate-change event is delivered asynchronously, so its clocks do not by themselves prove the target values at the correction decision. All trace attachments contain synthetic media clock data and remain local.

A disposable WSL2 copy added an event immediately before the extra audio layer's moderate-drift rate change to capture the correction target, the live master and the follower clocks. Four unrestricted repeats passed, with maxima of 29.896, 24.559, 37.968 and 18.946 ms. The probe changed no correction rules.

Restricting the same test and its child processes to two logical CPUs with `taskset -c 0,1` yielded four passes, with maxima of 29.748, 35.320, 37.349 and 39.435 ms. CPU affinity alone did not reproduce the failure.

Four more temporary-copy repeats injected 75 ms renderer busy periods on a 130 ms interval for the first second of playback. The traces recorded animation-frame gaps up to 66.7 ms and all four runs passed, with maxima of 28.864, 10.171, 34.023 and 29.773 ms. None of the 12 direct-target probe runs captured a slowdown command while the secondary audio clock was behind the live master. The initiating cause in the original failing runs remains unconfirmed. No synchronization code or threshold changed in the repository.

## Egress, privacy and recovery

`node tests/gate-3-harness/verify-restricted-egress.mjs` on Windows with Docker Desktop Engine `29.9.3` initially failed before network assertions with `Docker did not report gateway addresses`. The gateway container had exited with code 2 during the shell `set` command. Inspection found CRLF in all three Linux entrypoint scripts in both the checkout and the first Windows-generated archive. The same archive with LF entrypoints completed the probe. Commit `2a1d2383d281e78b089480041b9275ac2b61bea4` makes LF checkout behavior explicit for those scripts.

The same command also passed from the Windows worktree after checkout normalization at `2a1d238`. The gateway and probe client installed default-deny IPv4/IPv6 rules and ran the probe with capabilities dropped. The allowlisted provider hosts returned unauthenticated HTTP 401. An unlisted proxy destination returned 403, direct public IPv4 and IPv6 connections were refused, and the host gateway probe timed out. No provider inference calls ran and no credentials were mounted. This covers the disposable gateway. Application and worker runtime egress capture, full containment and recovery acceptance, the consent-gated canonical live demo, physical Windows reference hardware, and owner GO remain open. The 10,000-seek and two-hour qualification stages were deferred.
