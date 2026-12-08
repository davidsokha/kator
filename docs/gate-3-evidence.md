# Gate 3 — Agent runtime, persistence, and CLI isolation evidence

**Status:** Original Gate 3 implementation checks passed, and follow-up hardening is in progress. Final acceptance remains pending exact-head CI and owner-authorized live provider runs. Routine CI uses deterministic mocks and hermetic CLI stubs; neither establishes successful real Codex or Claude provider integration. Workspace package scope remains locked to the four Phase 0 packages (`package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml` unchanged from `origin/main` commit `a000209`).

Machine-readable summary evidence is preserved in [gate-3-summary.json](evidence/gate-3/gate-3-summary.json) against [Gate 3 readiness](gate-3-readiness.md).

## 1. Workspace verification summary (`docs/evidence/gate-3/gate-3-summary.json`)

| Package / suite | Outcome | Verified scope |
| --- | --- | --- |
| `@kator/contracts` (`packages/contracts`) | `1/1` passed | Shared Gate 3 typed error codes (`ASSET_FINGERPRINT_MISMATCH`, `UNRECONCILED_RECOVERY_STATE`, `PERMISSION_DENIED`, `PROVIDER_UNAVAILABLE`, `PROVIDER_CONSENT_REQUIRED`, `IDEMPOTENCY_MISMATCH`, `SESSION_CANCELLED`), command/proposal/session/permission/checkpoint/recovery interfaces |
| `@kator/core` (`packages/kator-core`) | `12/12` passed | Rational `BigInt` timing/boundary tests plus composition/compiler coverage, including strict runtime discriminated command validation, bounded rational tick payloads, atomic batch compilation, stale/locked/OOB rejection, round-trip timing, and XSS-safe templates |
| `@kator/server` (`apps/server`) | `15/15` passed; `1` live-provider test skipped | Bubblewrap filesystem/PID isolation and no canonical project mount, symlink credential rejection, duplicate session identity, event replay vs interrupted recovery vs unsupported native resumption, subprocess timeout/output ceilings and cancellation/error races; real provider acceptance test remains opt-in |
| `@kator/web` (`apps/web`) | `2/2` passed | Minimal Inspector/Agent proposal review UI (`agent-client.ts`, `App.tsx`, `shell.css`), fail-closed unavailable usage labeling, stale/unreconciled approval blocking (`workspace.test.ts`), and `vite build` output |
| Gate 2 fail-closed suite (`tests/gate-2-harness/test-fail-closed.mjs`) | `7/7` passed | Re-verified host isolation gating and path sanitization alongside baseline checks (`pnpm check:baseline`, `pnpm fmt:check`, `pnpm typecheck`, `pnpm build`) |

Note: `docs/evidence/gate-3/gate-3-summary.json` records source commit `324c16d` after the hardening implementation was committed. The evidence refresh is a separate documentation-only commit; required CI still needs to confirm the resulting PR head.

## 2. Single canonical composition & crash-recovery verification

- **Canonical truth preserved:** `@kator/core` (`parseFilmComposition`, `serializeFilmComposition`, `reconstructRationalSeconds`, `validateAndCompileEditBatch`) reads and updates `film.html` as the sole persistent timeline without introducing a parallel writable timeline file or database.
- **Coordinated SQLite + Git persistence (`apps/server/src/project/project-manager.ts`, `apps/server/src/store/sqlite-store.ts`):** Every `applyHumanEdit`, `approveProposal`, and `restoreCheckpoint` mutation persists through built-in `node:sqlite` (`KatorSqliteStore` in WAL mode) paired with backup staging, atomic rename, Git commit tracking (`film.html`, `project.json`, `shots/`), and durable recovery journal commits.
- **Fault-injected crash recovery (`apps/server/src/gate3-mock.test.ts`):** Simulated crashes across `before_rename`, `after_rename_before_git`, and `after_git_before_journal_commit` refuse further writes on project reopen with `UNRECONCILED_RECOVERY_STATE` until an explicit `reconcileRecovery('rollback' | 'complete_commit')` call resolves state cleanly.
- **Safety invariants:** Stale `baseRevision` edits reject atomically; `locked` tracks/properties refuse modification; read-only originals keep `0444`/original SHA-256 byte integrity; restored checkpoints advance forward as audited revisions rather than rewriting history destructively.

## 3. Provider parity, OS/process containment & CLI capability probe

| Provider / adapter | Offline CLI verification | Enforced isolation & parity controls |
| --- | --- | --- |
| `MockProviderAdapter` | Hermetic in-process deterministic adapter | Permission prompt lifecycle, staged proposal generation, stale/lock enforcement, abort handling |
| `CodexCliAdapter` | Historical offline capability probe: `codex-cli 0.174.0` and selected flags reported present; this is not a live integration result | Per-turn private `HOME`, sanitized workspace snapshot, no canonical project or originals mounted, bubblewrap filesystem/PID isolation required for live mode, `--sandbox read-only`, shell/exec tools disabled and invocation preflighted, bounded process/output, process-group cancellation, runtime command validation, explicit staged-proposal approval |
| `ClaudeCliAdapter` | Historical offline capability probe: `2.1.339 (Claude Code)` and selected flags reported present; this is not a live integration result | Same isolated workspace/process controls, empty built-in tool set, strict empty MCP configuration, shell/filesystem/web/agent tools disallowed before execution, bounded process/output, process-group cancellation, runtime command validation, explicit staged-proposal approval |

Follow-up containment tests confirm the canonical project directory is absent from the provider mount namespace and credentials are limited to a single regular provider auth source. Bubblewrap does **not** isolate the network namespace: current live-mode egress is unrestricted host-network egress, and destination-host restriction is unavailable. The implementation reports this limitation explicitly and does not claim an egress allowlist.

## 4. Explicit live-provider boundary

- The isolated synthetic-footage live harness is [documented here](../tests/gate-3-harness/README.md) and requires both `KATOR_LIVE_PROVIDER_CONSENT=1` and an explicit `KATOR_LIVE_PROVIDER_EGRESS_ACK=shared-host-network-unrestricted`, plus explicit model IDs. It drives the same task through both CLIs, waits for proposal permission, approves each staged proposal, reopens the project, and verifies original/project integrity.
- No live provider calls were run during this hardening work. Real provider behavior, actual account authentication, model selection acceptance, usage availability and latency remain unverified until owner authorization and execution.
- The egress acknowledgment is a disclosure gate, not an egress control. Neither host allowlisting nor syscall-level live egress auditing is in place; if policy requires destination-restricted egress, live execution must remain disabled until that control is implemented and verified.
