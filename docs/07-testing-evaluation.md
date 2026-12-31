# 07 — Testing and evaluation

## Strategy

Tests are a product asset, not a post-release task. Adopt proven testing patterns: deterministic simulator, pinned visual baselines, reproducible network/process failure tests and explicit release evidence. Test the editor independently of model behavior first. Use a mock agent in routine CI; real provider tests are opt-in, authenticated, budgeted and not required on every commit.
| Test level | Coverage |
| --- | --- |
| Unit | Rational timing, interval boundaries, source bounds, plan compilation, schema validation, overrides, lint rules |
| Property-based | Long edit sequences, random split/trim/move, round-trip invariants, time conversion drift, idempotency |
| Integration | Project I/O, SQLite sessions, Git checkpointing, crash recovery, provider event normalization, job cancellation |
| Browser E2E | Import, play/seek, manual edit, agent tools, proposal review, stale rejection, restore, export |
| Visual regression | Independent workspace screenshots and template frames at multiple times/aspect ratios; pinned environments and explicit baseline approval |
| Security | Agent staging containment, RPC origin/auth, cross-project isolation, renderer restrictions, symlink/junction and traversal attempts |
| Media correctness | Decode, frame count/duration, A/V sync fixtures, VFR and rational fps, source integrity |
| Real agent evaluation | Identical editing tasks across compatible models, cost/latency and blind creative evaluation |

## Reference media corpus

Create a reproducible, rights-cleared fixture set. Synthetic fixtures support exact assertions; real clips support performance and creative quality. No private material in public CI or external model requests without consent.

| Fixture | Purpose |
| --- | --- |
| Three short 1080p30 architectural clips | First end-to-end showcase; clips total at least 30 seconds of usable footage |
| 29.97 fps clip with timecode markers | Rational timing, round-trip and trim correctness |
| VFR phone clip | Source PTS mapping and explicit support/rejection |
| A/V flash + impulse/tone fixture | Measure synchronization and drift, including near beginning and end |
| Two overlapping video tracks + audio | Preview performance and compositing correctness |
| 4K H.264 or HEVC fixture (codec noted) | Decode, memory, proxy and export benchmark |
| 30-minute real footage collection | Scale evaluation for indexing, seeking and context retrieval |
| Intentional black/silence/overlap cases | Avoid destructive false-positive lint behavior |
| Procedural titles with long text and multiple aspect ratios | Layout, deterministic frames, font and override preservation |
| Missing file, corrupt media, unsafe shot, stale base | Negative and security cases |

Record fixture origin/license, hashes, codec, size, duration, dimensions, frame rate, audio streams and known ground truth. Keep small reproducible fixtures in repo where permitted; large media external by manifest. Benchmarks specify actual CPU/GPU/RAM/storage, OS, versions, hardware acceleration, cache state and proxy settings. Record cold and warm runs separately.

## Proposed performance gates

These are initial evaluation targets, not measured claims. Phase 0 benchmarks may demonstrate that an upstream component needs replacement or that a target requires an explicit scope revision.

| Metric | Proposed target / method |
| --- | --- |
| 1080p30 preview | Two overlapping video tracks + audio; sustained 30 fps target; record dropped frames, p95 frame time and A/V behavior over 60 seconds |
| Proxy seek | p95 below 150 ms for 100 seeded seeks across a reference timeline; measure request to correct visible frame; report cold/warm separately |
| 4K workload | Record native and proxy preview, peak memory, decode/seek, render speed; no initial absolute target without reference machine |
| Export | 1080p MP4, valid video/audio streams when expected, full decode, expected frame count/duration within specified rounding tolerance |
| A/V sync | Synthetic markers align within one output frame at sampled start/end positions; no accumulating drift beyond that tolerance |
| Frame determinism | Compare out-of-order repeated frames in pinned renderer; zero unexpected differences under documented tolerance |
| Asset integrity | All source hashes unchanged after import, editing, failed jobs, cancellation and restore |
| Scaling | Record index/analysis time, cache disk use and context size for 30-minute collection; do not upload the full corpus |
| UI responsiveness | Record input-to-feedback latency during scrubbing and agent streaming; target 60 Hz interactions where practical, not guaranteed video playback rate |

Use at least three runs for latency/render comparisons and report median, range and p95 when sample count supports it. Do not hide failures or average away dropped frames. Distinguish application time from provider/network latency. If proxy seeking is not implemented, mark proxy gate untested rather than substituting native seek numbers.

## Editing agent simulator

The simulator is a test harness, not a separate production agent. It runs scripted tasks through exactly the same tool contracts and captures reproducible fixtures/events. Mock model outputs exercise malformed calls, unknown IDs, stale revisions, lock attempts, timeout, invalid templates, repeated requests, cancelled jobs and missing UI clients. Real model runs are separate and record provider/model version or available identifier, adapter version, instruction, project hash, tool schema version, context policy, sampling settings when exposed and output revision.

| Evaluation task | Ground truth / check |
| --- | --- |
| Assemble 30-second showcase | Uses only candidate assets; target duration within one frame or declared plan tolerance; title renders |
| Trim and reorder with protected title | Requested clip changes present; locked title property unchanged |
| Reject proposal | Canonical revision and original hashes unchanged |
| Repair invalid source range | Compact error returned; no more than one automated repair attempt |
| Provider-independent edit | Same task and tool schema; normalized proposal and equivalent invariants, not necessarily identical creative cuts |
| Context efficiency | Compare default compact context vs a larger bounded context with consent; record image counts, bytes/tokens when available |
| Future transcript task | Use word-timestamp fixture; preserve speech margins, captions and A/V sync |
| Future 9:16 reframe | Crop bounds, subject visibility assessed and text safe areas checked |

A real-model benchmark should use the same footage, task instructions, tools and acceptance rules across providers; repeat representative tasks at least three times initially, acknowledging a small sample. Track success rate, tool calls, invalid calls, lint failures, repair attempts, input/output tokens, image usage, model-reported or documented estimated cost, wall time and local compute. For subscription-based providers whose marginal cost or token use is unavailable, record unavailable, not zero. Do not compare price estimates without identifying rate assumptions and date.

## Quality scorecard

Hard requirements are separate from subjective scores: valid timeline, original integrity, locks preserved, successful export and zero unresolved structural errors. For target fixtures, aim for 100% pass on these hard checks; every failure is recorded. Do not count a blocked or unattempted run as success. Maximum one repair pass in Phase 0.

For valid results, blind-review outputs using a 1–5 rubric for shot relevance, continuity, pacing, composition/framing, typography, and audio treatment where applicable. Define anchors: 1 = unusable, 3 = acceptable with refinement, 5 = publication-ready for that brief. Use the same brief and ideally more than one reviewer; if only owner review exists, label it subjective single-reviewer. Report both automated pass rate and creative scores. A model with cheaper calls but more manual rework may not be more efficient overall.

## UI regression acceptance

Follow [UX/UI guidelines](09-ux-ui-guidelines.md) for fixture cases, environment manifests, visual review, compact and standard viewport testing and keyboard/accessibility checks. Test actual components with production tokens and synthetic inputs, not static mockups. Maintain UI screenshot baselines independently of procedural media frame baselines. Fail comparison on missing cases or incompatible capture environments; document tolerance and require explicit approval for new or changed baselines. Gate 4 adds the initial fixture harness, Gate 5 adds proposal and conflict states, and Gate 6 measures responsiveness and tests applicable accessibility behavior. No screenshot or native-window test is claimed before implementation. The Gate 4 harness is in [`apps/web/e2e`](../apps/web/e2e/README.md). For release qualification, run both `pnpm --filter @kator/web test:e2e` and, after `pnpm build`, `pnpm --filter @kator/web test:e2e:production`. Its baselines stay pending until the owner approves them in `apps/web/e2e/baselines.json`. Keep expensive runs manual when justified; never mark an unrun gate passed.

## Operational and privacy acceptance

Apply the negative tests in [telemetry and diagnostics](10-telemetry-diagnostics.md) and [project lifecycle](11-project-lifecycle.md): offline manual edit/export, observed runtime egress including subprocesses, provider consent refusal/revocation, secret and private-content canaries in diagnostic inputs/exports, rotation and size cap, logging failure isolation, safe diagnostic clear, missing/relinked media, newer schema refusal, interrupted recovery and disk/cache exhaustion. In Gate 5, `apps/server/src/gate5-offline-eval.test.ts` provides the reproducible offline evaluation matrix using synthetic fixtures and mock providers, `apps/server/src/gate5-eval-harness.test.ts` verifies the executable exit evaluation harness and its budget controls offline, and `tests/gate-5-harness/run-live-economy-eval.mjs` serves as both the consent-gated preflight validator and (`--execute` with explicit authorization and Gate 3 gateway env) the bounded live exit evaluation runner. Use synthetic fixtures and test exact versions. No private sessions or footage in CI. Release evidence later follows [release and maintenance](12-release-maintenance.md).

## CI and release evidence

Initial PR CI: formatting, typecheck, unit tests, deterministic mock-agent integration, minimal browser smoke where affordable. Add media/visual tests to a pinned runner with explicit baseline approval. Heavy 4K, provider, export and security suites may be manual/pre-release until CI cost is justified. No automatic baseline replacement on regression. Store evidence per exact commit, environment, fixture and run ID. Any change to a core contract, provider or renderer requires targeted regression coverage. Release packaging remains a separate gate after Phase 0.

### CI selection and timing

Linux server shards refresh the Ubuntu package index and share cached FFmpeg packages keyed by architecture and APT's resolved install plan. If the download fails or exceeds 60 seconds, runners with an APT mirror list retry through Ubuntu's main archive. The download timeout excludes package installation.

The Phase 0 workflow always checks formatting, types and the build. Both Linux and Windows run contracts, core, CI selection and runtime packaging tests. A PR confined to `apps/web/src/` or `apps/server/src/` adds only that app's suite. Changes to both run both. Markdown under docs or at the root adds no app suites. Other paths, missing or empty diffs and main pushes run every suite. The web job includes baseline validation. Windows server jobs use the pinned FFmpeg. The required `workspace` check waits for the plan, validation and entire selected matrix to succeed.

Each OS runs four server shards. The sequencer assigns long files first to the lightest shard. [Weights](../scripts/server-durations.json) are rounded seconds from a three-worker Linux run on the combined server suite (`1131160`, PR #315 measurement evidence; 120 files, 52 entries > 1 s). New and short files default to one. These estimates guide scheduling only. To refresh them from a successful full run, use a temporary report outside the checkout on Linux with jq installed.

```sh
report=$(mktemp)
pnpm --filter @kator/server test --maxWorkers=3 --reporter=json --outputFile="$report" &&
  jq -S '[.testResults[] | {key:(.name | split("/apps/server/") | last), value:((.endTime-.startTime)/1000 | round)} | select(.value > 1)] | from_entries' "$report" > scripts/server-durations.json
rm -f "$report"
```

Windows uses separate [Windows weights](../scripts/server-durations-win32.json) selected in `vitest.config.ts` when `process.platform === 'win32'`, because hosted Windows timings differ substantially from Linux (for example, `src/clips/generated-clips.test.ts` runs its five browser cases on Windows with `KATOR_TEST_CLIP_BROWSER=download` and skips them on Ubuntu when unset, taking `~31 s` vs `0.31 s`). Values are rounded medians (`> 1 s`, 54 entries) from six completed hosted Windows runs (`#332` `52853430478`, `#330` `52852572766`, `#303` `52816376283`, `#315` `52815323749`, `#325` `52850550253`, `#305` `52802592923`). To refresh them after major suite changes (such as `#318`/`#319`/`#322`), collect per-file millisecond timings across recent successful `windows-latest / server` shard logs, compute the rounded median per file, drop entries `<= 1`, and write keys sorted alphabetically to `scripts/server-durations-win32.json`.
