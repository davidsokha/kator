# Gate 6 exit assessment, 2026-12-16

| Field | Value |
| --- | --- |
| Recommendation | **NO-GO** for Phase 0 exit on 2026-12-16 |
| Acceptance candidate | [`3615870`](https://github.com/davidsokha/kator/commit/3615870409c913b0a1ea2dd3876f929d1abf72d6), frozen in the [acceptance candidate record](acceptance-candidate-2026-12-16.md) |
| Basis | Track B is engineering-complete; formal qualification evidence has not been produced |
| Status | Provisional. Replace this document, do not edit history, when the reference-hardware runs are recorded |

## Recommendation

**NO-GO.** No engineering defect is known to be open; the single undispatched commit seen in the
20-seek non-reference diagnostic is unresolved but not classified as a product defect. The blockers
are acceptance evidence, not implementation: physical reference-hardware `PERF-09`, the seeded-seek
and endurance workloads, physical Windows egress and recovery acceptance, and the consent-gated
canonical demonstration. Until those are executed on the frozen candidate, Gate 6 cannot close and
Phase 0 cannot exit.

This matches the specification's own rule: missing mandatory hardware evidence is a `NO-GO`, and an
unrun check is never a pass ([performance specification, section 6](../../gate-6-performance-spec.md#6-scope-guard-and-exit-decision)).

## Engineering state

| Change | Commit | State |
| --- | --- | --- |
| `PERF-09` harness connection and reload repair | `8c2b093` (#104) | Merged; checks passed |
| Cross-platform fixture corrections | `3a11c22` (#106) | Merged; checks passed |
| Qualification harness, startup tracing and evidence | `7e9cd57` (#109) | Merged; checks passed |
| Stale synchronization target | `3615870` (#110) | Merged; 9 unit tests, 23 preview/seek tests, typecheck, workspace check passed |

The synchronization correction was tested at `178fbec` and merged at `3615870`. `git diff 178fbec 3615870
-- apps/web/src` is empty; the only differing paths are `apps/server/src/media-proxy.test.ts` (a
test-only rebase onto #107) and documentation. The controlled comparison was 24/30 passes before the
fix and 30/30 after under the same two-CPU constraint and fixture
([evidence](sync-live-target-2026-12-16.md)).

## Requirement status

| Requirement | State | Evidence or blocker |
| --- | --- | --- |
| Integrated project / agent / manual edit / export demonstration | **Offline variant passed; live variant not run** | Mock-provider demonstration passed in a WSL2 network namespace ([follow-up](qualification-follow-up-2026-12-15.md)); live provider execution needs separate authorization |
| Cold startup median ≤ 2,000 ms | **Non-reference only** | 2,361 ms clean failure and 1,289 ms startup-only replay, both on the development host ([follow-up](qualification-follow-up-2026-12-15.md), [targeted](qualification-targeted-2026-12-15.md)); reference host not measured |
| Idle private memory ≤ 300 MB | **Non-reference only** | 240.4 MB under the 300 MB limit in one preflight, and a 306 MB shortened-idle failure, both on the development host ([preflight](qualification-preflight-2026-12-15.md)); reference host not measured |
| Proxy editing peak memory ≤ 1 GB | **No accepted run** | Shortened non-reference diagnostic only ([candidate record](acceptance-candidate-2026-12-16.md)) |
| Warm intra-clip seek p95 ≤ 250 ms | **No accepted run** | 31.5 ms in a 20-seek non-reference diagnostic; no accepted cohort ([candidate record](acceptance-candidate-2026-12-16.md)) |
| Warm cross-clip seek p95 ≤ 500 ms | **No accepted run** | 76.8 ms in a 20-seek non-reference diagnostic; no accepted cohort ([candidate record](acceptance-candidate-2026-12-16.md)) |
| Playback ≥ 29 fps and ≤ 1% dropped frames | **Non-reference only** | Development-host smoke measurements only; reference host not measured |
| A/V drift ≤ 60 ms | **Fixed, acceptance pending** | 24/30 → 30/30 controlled comparison; sustained-load acceptance not run ([evidence](sync-live-target-2026-12-16.md)) |
| 10,000 seeded seeks | **Not run** | Full-mode workload only |
| Five-minute continuous scrub | **Not run** | Full-mode workload only |
| Two-hour endurance and resource retention | **Not run** | Full-mode workload only |
| Zero browser / renderer / GPU crashes | **Not established** | No crash in the runs performed; not a reference-hardware result |
| Zero unrecovered stuck seeks | **Not established** | Quick-mode runs reported zero stuck seeks; a 20-seek non-reference diagnostic recorded one undispatched commit, and acceptance scale has not been measured |
| Physical Windows egress and containment | **Partial** | Scoped WSL2 network-namespace evidence only; Windows capture needs an administrator token that is not available |
| Recovery | **Partial** | Mutation-boundary probes and process-loss probes exist; physical Windows crash and resource-retention acceptance not run |
| Playhead feedback p95 ≤ 33 ms | **Not measured at acceptance scale** | Quick-mode observations only; no qualifying run |
| Background media jobs and orphan processes | **Not measured at acceptance scale** | Job limits are implemented; no accepted contention or cancel run |
| Source/project lifecycle resource release | **Non-reference only** | One lifecycle cycle in quick mode; three-cycle acceptance not run |
| Original preservation and integrity | **Covered by earlier gates, not re-run** | End-to-end acceptance on the frozen candidate not repeated |
| Canonical 30-second demonstration | **Offline variant passed; live variant not run** | Offline import/agent/manual edit/export/restore passed with a mock provider; live run needs separate authorization |

## Non-reference measurements are not acceptance evidence

The development host is Windows 11 on a Ryzen 9 5900HS with 16 GB RAM and an RTX 3080 Laptop GPU. It
cannot satisfy the reference profile (Windows 11, four-core i5-8250U-class CPU, UHD 620-class
integrated graphics, 8 GB RAM, SSD). The 1,289 ms startup replay used a shortened observation interval
and a dedicated startup-only copy of the harness; it is a diagnostic result, not an application
speedup or a passing preflight. The 240.4 MB idle figure came from a headless smoke run with different
fixture conditions from the historical 355.7 MB result. None of these numbers may substitute for the
reference-hardware preflight.

The synchronization result is bounded, not absolute. Zero failures in 30 runs gives an exact binomial
upper bound of about 11.4% at 95% confidence, the target is not recorded by production telemetry, and
audio-only playback still falls back to the captured playhead offset.

## Conditions for a GO recommendation

All of the following, on the frozen candidate or a reviewed successor with the same production code:

1. Stage 1 reference-hardware preflight passes startup, idle memory, warm seeks, playback, frame
   accuracy and synchronization.
2. Stage 2 passes 10,000 seeded seeks, the five-minute scrub, the `>= 100` warm intra- and cross-clip
   cohorts across three comparable runs, and the lifecycle reopen cycles.
3. Stage 3 passes the two-hour endurance, resource-retention and equivalent-phase memory-growth
   checks.
4. Physical Windows application and worker egress, containment, integrity and recovery acceptance is
   recorded.
5. The canonical 30-second demonstration passes under separate provider consent, with original media
   preserved and a verified MP4 export.
6. The owner records acceptance and closes issue #7.

## Owner decisions requested

1. Provide or authorize the physical reference machine; it is the only blocker for items 1–3.
2. Authorize the live canonical demonstration separately; this assessment does not authorize
   provider inference.
3. After items 1–5 are recorded, review the consolidated evidence and record the Gate 6 decision.
