# Gate 5 Exit Evaluation Plan

Status: **Accepted by the owner on 2026-12-11 (`6/6` passed at `f3f8347`)**. All seven Gate 5 implementation workstreams (PRs A–G: `#33`, `#35`, `#40`, `#41`, `#42`, `#43`, `#44`) and the frozen evaluation harness (`#45`, `#46`) are merged on `main`. The owner-authorized six-turn live economy evaluation passed `6/6` (`0` retries, `<= 25 s` per turn) and is recorded in [gate-5-evidence.md](gate-5-evidence.md) ([codex-live-eval.json](evidence/gate-5/codex-live-eval.json), [claude-live-eval.json](evidence/gate-5/claude-live-eval.json)). David Sokha explicitly accepted PR #47 at `52e8ff8`; closure evidence merged at `eec5f10`. Gate 5 is accepted; the six-turn budget is exhausted and no additional live calls are authorized. Gate 6 and production release acceptance remain open.

## 1. Executable Evaluation Harness & Budget Controls

The Gate 5 evaluation harness lives at [tests/gate-5-harness/run-live-economy-eval.mjs](../tests/gate-5-harness/run-live-economy-eval.mjs) and reuses `@kator/server` (`ProjectManager`, `SessionManager`, `launcherProviderOptions`, `DiagnosticsStore`, `startLocalServer`) and `@kator/core` (`parseFilmComposition`, `compareRationalTime`, `createRationalTime`).

### Fail-closed authorization and budget bounds

- **Preflight mode (default, no `--execute`):** Validates `KATOR_LIVE_ECONOMY_CONSENT=1`, `KATOR_LIVE_EVAL_PROVIDER` (`codex` | `claude`), `KATOR_LIVE_EVAL_MODEL`, `KATOR_LIVE_EVAL_EFFORT`, `KATOR_LIVE_EVAL_MAX_TURNS` (`1..2`, default `1`), `KATOR_LIVE_EVAL_TIMEOUT_MS` (`10000..25000`, default `25000`), `KATOR_LIVE_EVAL_REPETITIONS` (`1..5`, default `3`), `KATOR_LIVE_EVAL_MAX_TOTAL_TURNS` (`1..10`, default `min(10, maxTurns * repetitions)`), and native sign-in `KATOR_PROVIDER_PROFILE_VOLUMES` (no standalone API keys). Never executes provider sessions.
- **Execution mode (`--execute`):** Additionally requires `KATOR_LIVE_EVAL_EXECUTE=1`, `KATOR_LIVE_PROVIDER_CONSENT=1`, matching `KATOR_CODEX_EFFORT` / `KATOR_CLAUDE_EFFORT`, and verified Gate 3 restricted gateway variables (`KATOR_PROVIDER_NETWORK_ID`, `KATOR_PROVIDER_GATEWAY_IPV4`, `KATOR_PROVIDER_IMAGE_ID`). `validateEffectiveProviderPolicy` verifies the effective launcher policy effort and `<= 25000` ms timeout match the authorized config before invoking any provider.
- **Pre-invocation budget reservation, incremental persistence & no retries:** Reserves each repetition's turn cap (`totalTurnsReserved += repTurnCap`) **before** invoking the provider, persists incremental `kator.gate5-eval.v1` evidence after each reservation and trial (preserving evidence on infrastructure failure and exiting non-zero on failed evaluation), enforces `automaticRetries: 0`, and refuses further repetitions with `TOTAL_TURN_BUDGET_EXHAUSTED` once `totalTurnsReserved >= maxTotalTurns`.

## 2. Blind Synthetic Media Fixture & Hidden Ground Truth

To prevent filename or metadata leakage, `generateBlindEvalMediaFixtures` generates three neutrally named 4-second 320×180 30fps H.264 clips per repetition with opaque IDs and identical duration, codec, and dimensions:

- `asset-01` (`assets/originals/clip_01.mp4`)
- `asset-02` (`assets/originals/clip_02.mp4`)
- `asset-03` (`assets/originals/clip_03.mp4`)

Each repetition uses a distinct deterministic color permutation (`red`, `blue`, `green`) held only in the evaluator's `hiddenGroundTruth` (never exposed in `ProjectMetadata`, filenames, or the prompt). The prompt instructs the provider to inspect all three clips with `find_shots` and `get_contact_sheet`, then assemble a rough cut on `v1` in visual order (`red` → `blue` → `green`) with an `editorial_title` overlay via `assemble_rough_cut`.

### Separated Report Measurements (`kator.gate5-eval.v1`)

Each repetition records three distinct measurement groups and passes **only** when all checks succeed:

1. **`visualSelection`:** `orderMatches` (against `hiddenGroundTruth.expectedAssetOrder`), `allSelectedSheetsDeliveredBeforeAssembly` (contact sheet succeeded for every selected asset before `assemble_rough_cut`), `shotIdsAndRangesValid` (selected `shotId` and compiled `sourceIn`/`sourceOut` match deterministic `find_shots` ground truth), `actualAssetOrder`, `expectedAssetOrder`, and `permutation`.
2. **`editingCorrectness`:** `compiledRoughCutValid`, `noMutationBeforeApproval` (canonical `film.html`, `metadata`, Git `HEAD`, and `shots/` unchanged before `approveProposal`), `proposalApproved`, `editorialTitleRequested` + `templateRendered` (verified `200 image/png` PNG header via `/api/projects/:id/templates/:clipId`), `originalsIntact` (all SHA-256 hashes unchanged), and `repairAttempts` / `repairSuccesses` / `repairUnknownCount`.
3. **`economy`:** `turnsReserved`, `turnsObserved`, `toolAttempts`, `toolSuccesses`, `toolFailures`, `contactSheetCount`, `contactSheetBytes`, `providerTokensAvailable`, `inputTokens`, `outputTokens`, `estimatedCostUsd`, `costProvenance`, `totalTurnElapsedMs`, and `avgTurnDurationMs` (computed as `round(totalTurnElapsedMs / turnCount)` or `null`).

> **Note:** These bounded trials establish real-provider feasibility and an initial economy baseline; they do not claim unmeasured token savings relative to alternative context strategies.

## 3. Offline Verification (No Live Provider Calls)

[apps/server/src/gate5-eval-harness.test.ts](../apps/server/src/gate5-eval-harness.test.ts) verifies the harness offline using synthetic FFmpeg media and a scripted `ProviderAdapter`:

- Fail-closed rejection of missing consent, invalid budget bounds, and missing Gate 3 gateway variables.
- End-to-end 3-repetition blind permutation evaluation confirming zero color leakage in asset metadata, distinct permutations per repetition, `visualSelection.passed`, `editingCorrectness.templateRendered`, `noMutationBeforeApproval`, and `originalsIntact`.
- Negative tests proving wrong visual selections (`asset-01 -> asset-02 -> asset-03`), skipped contact-sheet inspection (`usedContactSheets: false`), exhausted turn budgets (`TOTAL_TURN_BUDGET_EXHAUSTED`), and failed/throwing trials all yield `summary.passed === false`.

## 4. Historical Authorized Live Evaluation Budget (Consumed)

The owner authorized the budget below for the completed run only. Do **not** execute any additional live calls without fresh explicit authorization.

| Parameter | Codex | Claude |
| --- | --- | --- |
| Model | `gpt-6.2-sol` | `claude-opus-5-5` |
| Effort | `low` | `medium` |
| Repetitions | `3` | `3` |
| Turns per repetition | `1` | `1` |
| Maximum turn timeout | `25000` ms (25 s) | `25000` ms (25 s) |
| Automatic retries | `0` | `0` |
| Authentication | Existing native sign-in | Existing native sign-in |

Total authorized and consumed Kator-initiated turns across both providers: **6** (3 per provider). Do not restart the launcher to reset an exhausted turn budget.

### Historical preflight & execution commands (do not rerun)

1. **Preflight check (safe, no provider calls):**
   ```bash
   KATOR_LIVE_ECONOMY_CONSENT=1 \
   KATOR_LIVE_EVAL_PROVIDER=codex \
   KATOR_LIVE_EVAL_MODEL=gpt-6.2-sol \
   KATOR_LIVE_EVAL_EFFORT=low \
   KATOR_LIVE_EVAL_MAX_TURNS=1 \
   KATOR_LIVE_EVAL_TIMEOUT_MS=25000 \
   KATOR_LIVE_EVAL_REPETITIONS=3 \
   KATOR_LIVE_EVAL_MAX_TOTAL_TURNS=3 \
   KATOR_PROVIDER_PROFILE_VOLUMES='{"codex":"<verified-codex-volume>"}' \
   node tests/gate-5-harness/run-live-economy-eval.mjs
   ```
2. **Authorized live execution (through verified Gate 3 restricted gateway only):**
   Run with `KATOR_LIVE_EVAL_EXECUTE=1`, `KATOR_LIVE_PROVIDER_CONSENT=1`, the verified Gate 3 gateway environment (`KATOR_PROVIDER_NETWORK_ID`, `KATOR_PROVIDER_GATEWAY_IPV4`, `KATOR_PROVIDER_IMAGE_ID`), `KATOR_LIVE_EVAL_OUTPUT=<evidence-path>.json`, and `--execute`.

## 5. Gate 5 Closure Criteria

1. Routine CI passes with all 31 approved visual baselines, D12 template freeze, and Gate 6 thresholds preserved.
2. Owner-authorized live evaluation completes within the approved 6-turn budget (`0` retries), demonstrates blind contact-sheet visual selection in both native provider protocols, and preserves original media.
3. Results are recorded in [gate-5-evidence.md](gate-5-evidence.md) and the owner explicitly approves closing Gate 5 ([#6](https://github.com/davidsokha/kator/issues/6)) in [launch-checklist.md](launch-checklist.md).
