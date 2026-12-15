# Gate 6 acceptance candidate, 2026-12-16

This record freezes the source, fixtures, toolchain and procedure for formal Gate 6 qualification.
It contains no acceptance result. The physical reference hardware is not available, so `PERF-09` has
not been executed and no threshold is claimed.

## Frozen candidate

| Field | Value |
| --- | --- |
| Repository | `davidsokha/kator` |
| Branch | `main` |
| Commit | `3615870409c913b0a1ea2dd3876f929d1abf72d6` |
| Commit tree | `69542b47f8ea5b5aa5293f03240c844a57681da2` |
| Commit time | 2026-12-16 00:39:01 +0700 |
| Subject | Resolve follower correction targets from the live master clock (#110) |
| `pnpm-lock.yaml` canonical blob SHA-256 (LF) | `4d953182a242759b5297f7a7c25d6cacc3b0575e68c5de7cd3be22cfc9bc092a` |
| `pnpm-lock.yaml` working-tree SHA-256 on this Windows checkout (`core.autocrlf=true`) | `c40ca0a18947b2081125fd64732d1fceac0002c1b70aaa2077444bc683c6e4ee` |
| CI at the commit | [Documentation baseline](https://github.com/davidsokha/kator/actions/runs/49604318171) and [Phase 0 checks](https://github.com/davidsokha/kator/actions/runs/49604318166) both succeeded |

The candidate is the current `main` head; no later reviewed SHA exists. If a later commit becomes the
candidate, record it in a new document rather than editing this one.

### Tested playback code

The synchronization comparison ran at `178fbec` and the merge landed as `3615870`.
`git diff 178fbec 3615870 -- apps/web/src` is empty, so the shipped preview and playback source is
identical to the tested source. The only differing paths are
`apps/server/src/media-proxy.test.ts` (test-only, from the #107 rebase), the synchronization evidence
document and `docs/launch-checklist.md`.

## Fixture manifest

The harness generates nine synthetic fixtures in `--media-dir` from the recipes in
`tests/gate-6-harness/run-perf09-acceptance.mjs`:

| File | Source | Duration | Video | Rate |
| --- | --- | ---: | --- | ---: |
| `clip-1.mp4` | `testsrc2` + 440 Hz | 10 s | 960×540 | 25 fps |
| `clip-2.mp4` | `smptebars` + 554 Hz | 10 s | 960×540 | 25 fps |
| `clip-3.mp4` | `testsrc` + 659 Hz | 10 s | 960×540 | 25 fps |
| `clip-long-65s.mp4` | `testsrc2` + 440 Hz | 65 s | 960×540 | 30 fps |
| `clip-long-v2-65s.mp4` | `smptebars` + 554 Hz | 65 s | 960×540 | 30 fps |
| `tone-440.wav` | 440 Hz sine | 10 s | — | — |
| `tone-880.wav` | 880 Hz sine | 10 s | — | — |
| `tone-440-65s.wav` | 440 Hz sine | 65 s | — | — |
| `tone-880-65s.wav` | 880 Hz sine | 65 s | — | — |

Video uses `libx264 -preset veryfast -g 60 -pix_fmt yuv420p` with AAC audio; audio uses FFmpeg's
default WAV encoding. The exact commands are in `ensureFixtures` in `run-perf09-acceptance.mjs`.

Provenance rules:

- The harness records the SHA-256 of every fixture in `provenance.fixtureHashes` and reuses an
  existing file larger than 10 KB. The three stages on the acceptance host must therefore report
  identical hashes; a change invalidates cross-stage comparability and requires restarting at Stage 1.
- Encoder builds can produce different bytes, so this document freezes the recipes, not cross-host
  expected hashes. The acceptance host's own Stage 1 hashes are authoritative for Stages 2 and 3.
- Generated fixtures stay outside the repository. Do not commit media.

## Toolchain and hardware to record

The harness captures OS caption/build, CPU, core count, RAM, GPU adapter and driver, Node version,
FFmpeg version, Chrome version, Chrome flags, `gitSha`, `gitDirty`, lockfile hash and fixture hashes in
every report. The acceptance host must additionally satisfy:

| Item | Requirement |
| --- | --- |
| OS | Windows 11 |
| CPU | Intel Core i5-8250U-class, four cores |
| GPU | Intel UHD 620-class integrated graphics |
| RAM | 8 GB |
| Storage | SSD with at least 10 GB free |
| Power | AC power, no throttling, no heavy background work |
| Node / pnpm | Same versions as the candidate record (22.21.1 / 11.20.0), or record the actual versions |
| Browser | Recorded Chrome version, hardware video decode confirmed in `chrome://gpu` |
| FFmpeg | Recorded version and build; it generates the fixtures |

`gitDirty` must be `false`. Write reports to a directory outside the checkout; an untracked output
directory inside the repository makes the tree dirty and weakens the provenance record.

`lockfileSha256` in the report is computed from the working-tree file. On a Windows checkout with
`core.autocrlf=true` it will show the CRLF hash above; compare it with the canonical LF blob hash by
normalizing line endings, or verify the blob with `git rev-parse HEAD:pnpm-lock.yaml`.

## Staged runbook

Run all commands from a clean checkout at the frozen commit.

```bash
git status --porcelain          # must print nothing
git rev-parse HEAD              # must print 3615870...
pnpm install --frozen-lockfile
pnpm build
```

**Stage 1 — preflight.** Uses the adopted 60 s stabilization and 30 s sampling windows for idle
memory. It must pass before Stage 2:

```bash
node tests/gate-6-harness/run-perf09-acceptance.mjs --mode quick \
  --idle-stabilize-sec 60 --idle-sample-sec 30 \
  --out-dir "%TEMP%\kator-perf09-out"
```

Allow at least 45 minutes, keep the Chrome window in the foreground and the session unlocked, and do
not interrupt a stage. A run that aborts with an error writes a `-partial` report; a hard kill or a
closed console does not.

**Stage 2 — full interactive benchmark without endurance.** Three comparable startup and cohort runs,
at least 100 warm intra-clip and 100 warm cross-clip seeks, 10,000 seeded seeks, a five-minute drag,
separate 60 s single-track and multi-track playback, and three lifecycle reopen cycles:

```bash
node tests/gate-6-harness/run-perf09-acceptance.mjs --mode full \
  --endurance-sec 0 --out-dir "%TEMP%\kator-perf09-out"
```

**Stage 3 — full acceptance with two-hour endurance.** Only after Stage 2 passes:

```bash
node tests/gate-6-harness/run-perf09-acceptance.mjs --mode full \
  --out-dir "%TEMP%\kator-perf09-out"
```

**Artifact retention.** Preserve `perf09-<mode>-report.json` and `.md` for every stage, any
`perf09-<mode>-report-partial.json` from an aborted run with an explanation, the `chrome://gpu`
capture, and the OS power/thermal state. Record the SHA-256 of each artifact. Never rerun a failed
stage selectively; rerun the whole stage and keep both results.

If a stage aborts, preserve the partial report and diagnose the failure before retrying. If a
threshold is missed, classify the bottleneck and request an owner decision; do not edit a threshold
or a workload.

## Verification performed at freeze time

- `pnpm install --frozen-lockfile` and `pnpm build` completed successfully on the frozen commit.
- Both required CI workflows passed at the frozen commit (links above).
- The harness was rehearsed in `quick` mode on the development host; the two attempts and their outcomes
  are recorded below. They are **not** acceptance evidence: the host cannot satisfy the reference
  profile.

## Freeze-time rehearsal (non-reference, not acceptance evidence)

| Field | Value |
| --- | --- |
| Host | Windows 11 Home 26300, Ryzen 9 5900HS (8 cores / 16 threads), 16 GB RAM, RTX 3080 Laptop GPU + Radeon iGPU |
| Browser | Google Chrome 158.0.8127.108 |
| Node / pnpm | 22.21.1 / 11.20.0 |
| FFmpeg | 8.1.1-full_build (gyan.dev) |
| Command | `node tests/gate-6-harness/run-perf09-acceptance.mjs --mode quick --idle-stabilize-sec 60 --idle-sample-sec 30 --out-dir <temporary-directory> --repo .` |

Result: the first attempt with the Stage 1 settings was terminated by a 15-minute operator timeout and
produced no report; no result is claimed from it. A shortened diagnostic rerun with 2 s idle windows,
20 seeks, 3 s drag and playback and one lifecycle cycle completed in under two minutes on the same
host and candidate:

| Measurement | Result | Budget |
| --- | ---: | ---: |
| Cold startup, one run | 2,314 ms | ≤ 2,000 ms |
| Idle private working set, 2 s stabilization and 2 s sampling | 398.4 MB | ≤ 300 MB |
| Warm intra-clip seek p95 | 31.5 ms | ≤ 250 ms |
| Warm cross-clip seek p95 | 76.8 ms | ≤ 500 ms |
| Playhead feedback p95 | 12.0 ms | ≤ 33 ms |
| Single-track playback | 29.99 fps, 0% dropped | ≥ 29 fps, ≤ 1% |
| Multi-track playback and sync | 30.05 fps, 0% dropped, max drift 12.36 ms over 21 samples | ≥ 29 fps, ≤ 60 ms |
| Unrecovered stuck seeks | 0 | 0 |
| Undispatched commits | 1 of 20 seeks | 0 |
| Lifecycle reopen | 1 of 1 cycles, 0 failures | 1 |
| Evaluator verdict | `FAIL` (startup, idle memory, frame identity) | `PASS` |

The 2 s idle window is not the adopted 60 s / 30 s window, so the 398.4 MB figure is not comparable to
a preflight idle result, and every number above is from a host that cannot satisfy the reference
profile. The report recorded `gitDirty: true` because the freeze documents and the diagnostic harness
copy were untracked when provenance was captured; acceptance runs must start from a clean tree and
report `gitDirty: false`.

The single undispatched commit is the same pattern recorded on 2026-12-15. It is not established as a
product defect from a 20-seek diagnostic on a non-reference host; the reference Stage 1 and Stage 2
runs must reproduce or clear it. It is not waived.

**Timing and interruption.** The first attempt shows that the full quick workload can exceed a
15-minute operator timeout on this host, so allow at least 45 minutes per stage, keep the Chrome window
in the foreground and the session unlocked, and do not interrupt a running stage. The harness writes a
partial report when a run aborts with an error, but a hard kill or a closed console loses the in-memory
samples.

## Blockers

1. **Reference hardware.** No Windows 11 / i5-8250U / UHD 620 / 8 GB machine is available, so Stage 1
   cannot run. This is the only blocker for Stages 1–3.
2. **Egress capture.** Physical Windows application and worker egress capture needs an administrator
   token that is not available; only scoped WSL2 network-namespace evidence exists.
3. **Live demonstration.** The canonical 30-second provider run needs separate owner authorization.

No provider inference ran for this record, and none is authorized by it.
