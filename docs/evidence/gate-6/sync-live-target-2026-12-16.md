# Gate 6 synchronization correction, 2026-12-16

This record covers the fix for the stale correction target identified in the [targeted experiments](qualification-targeted-2026-12-15.md#correction-target-staleness-in-recorded-runs). It used synthetic fixtures and no provider inference. The 60 ms synchronization budget, the 40 ms resync threshold, the 15 ms settle threshold, the 250 ms hard-seek threshold, the 400 ms cooldown and the 1.25x/0.8x correction rates are unchanged.

## Change

`resolvePlaybackTarget` in `apps/web/src/editor/PreviewLayers.tsx` maps the live master timeline position onto the follower's clip-relative offset when a drift decision runs. The follower target is resolved at decision time from `video.currentTime` through the active video clip's start and source-in, clamped to the clip window. The captured playhead offset remains the fallback when no media clock is usable: no video master, a paused or seeking master, a position before the clip, or audio-only playback. `PreviewMonitor` exposes the reader through a stable callback built on refs, and the secondary video and extra-audio layers pass their clip timing into the existing `useSecondaryMediaSync` hook.

No new service, scheduler or playback abstraction was added; the existing correction policy in `syncPlayingFollowerDrift` is untouched.

## Deterministic regression

`apps/web/src/editor/playback-target.test.ts` (9 tests, Windows, `pnpm --filter @kator/web exec vitest run --config ../../vitest.config.ts src/editor/playback-target.test.ts`):

- Stale decision: captured target 0.480 s, follower 0.579444 s, live master 0.613440 s. The captured target produces drift of +99.4 ms and the previous code slows the follower to 0.8x while it is 33.996 ms behind the master.
- Live decision: the resolved target 0.613440 s produces drift of −33.996 ms, inside the resync band, so the follower keeps its 1.25x catch-up rate.
- A live deficit beyond 40 ms still selects 1.25x.
- Clip-relative mapping, trimmed clips (`sourceIn` offset), clip-end clamping, a live position before the clip, and non-finite or missing live clocks.

Existing preview and seek suites: `preview-composition-parity.test.tsx` and `preview-seek-scheduler.test.ts` returned 23 passes. `apps/web` typecheck passed.

## Repeated uninstrumented runs under controlled load

Disposable Ubuntu WSL2 copy of the branch, built with `pnpm install --frozen-lockfile` and `pnpm -r --if-present build`. Node 22.21.1, pnpm 11.20.0, Playwright Chromium, FFmpeg 6.1.1, four-vCPU WSL2 instance constrained with `taskset -c 0,1`. Command:

```
cd apps/web
taskset -c 0,1 pnpm exec playwright test reliability-drift.e2e.ts --repeat-each=30 --reporter=json
```

`KATOR_SYNC_TRACE` was not set. All 30 scheduled repetitions ran; none were skipped and none were rerun selectively.

| Build | Repetitions | Passed | Failed | Wall time |
| --- | ---: | ---: | ---: | ---: |
| Fix branch `178fbec` | 30 | 30 | 0 | 418.9 s |
| Baseline `origin/main` at `eeaab1f` | 30 | 24 | 6 | 423.3 s |

The baseline failures all occurred in the early window after the settling boundary and all named `a2`, the extra audio layer, between 62.8 and 80.7 ms behind the master:

| Sample | Failing follower | Peak drift |
| --- | --- | ---: |
| 1 | a2 | 76.1 ms |
| 2 | a2 | 80.7 ms |
| 3 | a2 | 62.8 ms |

Both blocks used the same test file, assertions, fixture, host, WSL2 instance and two-CPU constraint. The only difference was the target resolution. This is the fail-before/pass-after comparison at the workload level; the 60 ms threshold and all assertions are unchanged.

The threshold and assertions are unchanged; the same test asserts maximum sampled drift below 60 ms across v2, a1 and a2 after the settling window.

## Limitations

- The E2E workload reproduced the defect on the baseline (6 of 30) and not on the fix (0 of 30) under the same constraint. A zero-failure block does not prove absence at other loads; with 0 failures in 30 runs the exact binomial upper bound is about 11.4% at 95% confidence, and the recorded uncontrolled A/B block failed 2 of 16 traced repeats.
- The target offset is now read from the master element at decision time, but no production telemetry records the resolved target; verification is by the unit tests, the E2E drift assertion and the unchanged correction policy.
- Audio-only playback still uses the captured playhead offset because no media master clock exists in that path.
- Physical reference-hardware qualification, the 10,000-seek block, two-hour endurance, sustained-load synchronization acceptance and the consent-gated live demonstration remain open.

## Environment

- Windows 11 host, Ryzen 9 5900HS, RTX 3080 Laptop GPU (non-reference hardware) for unit tests and typecheck.
- Ubuntu WSL2, four vCPUs, two pinned by `taskset`, for the E2E blocks.
