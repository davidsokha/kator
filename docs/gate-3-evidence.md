# Gate 3 — Agent runtime, persistence, and CLI isolation evidence

**Status:** Hermetic Gate 3 workspace suite passed (**`25/25`** Vitest tests across all four packages plus **`7/7`** Gate 2 fail-closed tests on `2026-12-08`, `Node v22.23.2`). Offline CLI capability probing confirmed hardened sandbox/restricted flags on installed `codex-cli 0.174.0` and `2.1.339 (Claude Code)` binaries. Routine CI and Gate 3 harness verification execute provider adapters via detached hermetic subprocesses; live external API calls remain explicitly consent-gated (`"skipped_consent_required"` unless `KATOR_LIVE_PROVIDER_CONSENT=1` / `consentGranted: true` is supplied by the user). Workspace package scope remains locked to the four Phase 0 packages (`package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml` unchanged from `origin/main` commit `a000209`).

Machine-readable summary evidence is preserved in [gate-3-summary.json](evidence/gate-3/gate-3-summary.json) against [Gate 3 readiness](gate-3-readiness.md).

## 1. Workspace verification summary (`docs/evidence/gate-3/gate-3-summary.json`)

| Package / suite | Outcome | Verified scope |
| --- | --- | --- |
| `@kator/contracts` (`packages/contracts`) | `1/1` passed | Shared Gate 3 typed error codes (`ASSET_FINGERPRINT_MISMATCH`, `UNRECONCILED_RECOVERY_STATE`, `PERMISSION_DENIED`, `PROVIDER_UNAVAILABLE`, `PROVIDER_CONSENT_REQUIRED`, `IDEMPOTENCY_MISMATCH`, `SESSION_CANCELLED`), command/proposal/session/permission/checkpoint/recovery interfaces |
| `@kator/core` (`packages/kator-core`) | `11/11` passed | `8` rational `BigInt` timing/boundary tests (`timing.test.ts`) + `3` composition/compiler tests (`commands.test.ts`): `12` consecutive `29.97` (`30000/1001`) save/reopen cycles reconstructing exact rational frame ticks from `film.html`, atomic batch compilation, stale/locked/OOB rejection, split & override edits, and XSS-safe parameterized templates (`editorial_title`, `lower_third`, `callout`) |
| `@kator/server` (`apps/server`) | `11/11` passed | `index.test.ts` (loopback IPv4/IPv6 binding, bearer token, `Host`/`Origin`, external/dangling symlink containment), `gate3-mock.test.ts` (HTTP proposal review, idempotency, permission prompt gating, mid-turn cancellation, fault-injected SQLite/Git crash recovery, checkpoint restore), `gate3-providers.test.ts` (`CodexCliAdapter` & `ClaudeCliAdapter` parity, secret scrubbing, detached `-pgid` grandchild termination, disallowed tool blocking) |
| `@kator/web` (`apps/web`) | `2/2` passed | Minimal Inspector/Agent proposal review UI (`agent-client.ts`, `App.tsx`, `shell.css`), fail-closed unavailable usage labeling, stale/unreconciled approval blocking (`workspace.test.ts`), and `vite build` output |
| Gate 2 fail-closed suite (`tests/gate-2-harness/test-fail-closed.mjs`) | `7/7` passed | Re-verified host isolation gating and path sanitization alongside baseline checks (`pnpm check:baseline`, `pnpm fmt:check`, `pnpm typecheck`, `pnpm build`) |

Note: `docs/evidence/gate-3/gate-3-summary.json` records `gitCommit: "a000209"` (the `origin/main` parent commit at harness execution time prior to committing Gate 3 changes and documentation).

## 2. Single canonical composition & crash-recovery verification

- **Canonical truth preserved:** `@kator/core` (`parseFilmComposition`, `serializeFilmComposition`, `reconstructRationalSeconds`, `validateAndCompileEditBatch`) reads and updates `film.html` as the sole persistent timeline without introducing a parallel writable timeline file or database.
- **Coordinated SQLite + Git persistence (`apps/server/src/project/project-manager.ts`, `apps/server/src/store/sqlite-store.ts`):** Every `applyHumanEdit`, `approveProposal`, and `restoreCheckpoint` mutation persists through built-in `node:sqlite` (`KatorSqliteStore` in WAL mode) paired with backup staging, atomic rename, Git commit tracking (`film.html`, `project.json`, `shots/`), and durable recovery journal commits.
- **Fault-injected crash recovery (`apps/server/src/gate3-mock.test.ts`):** Simulated crashes across `before_rename`, `after_rename_before_git`, and `after_git_before_journal_commit` refuse further writes on project reopen with `UNRECONCILED_RECOVERY_STATE` until an explicit `reconcileRecovery('rollback' | 'complete_commit')` call resolves state cleanly.
- **Safety invariants:** Stale `baseRevision` edits reject atomically; `locked` tracks/properties refuse modification; read-only originals keep `0444`/original SHA-256 byte integrity; restored checkpoints advance forward as audited revisions rather than rewriting history destructively.

## 3. Provider parity, OS/process containment & CLI capability probe

| Provider / adapter | Offline CLI verification | Enforced isolation & parity controls |
| --- | --- | --- |
| `MockProviderAdapter` | Hermetic in-process deterministic adapter | Permission prompt lifecycle, staged proposal generation, stale/lock enforcement, abort handling |
| `CodexCliAdapter` | `codex-cli 0.174.0` (`supportsReadOnlySandbox`, `supportsJsonOutput`, `supportsIgnoreUserConfig`, `supportsOutputSchema` = `true`) | `buildScrubbedProviderEnv` strips GitHub/cloud secrets; `codex exec --json --sandbox read-only --ephemeral --ignore-user-config --ignore-rules --output-schema` over `ScopedProjectToolRouter`; disallowed tools fail with `PERMISSION_DENIED`; detached `-pgid` process group kills child and grandchildren on cancellation; unavailable metrics reported as `available: false` (`null`) |
| `ClaudeCliAdapter` | `2.1.339 (Claude Code)` (`supportsRestrictedMode`, `supportsStrictMcpConfig`, `supportsStreamJson`, `supportsNoSessionPersistence`, `supportsJsonSchema` = `true`) | Same `buildScrubbedProviderEnv`, `ScopedProjectToolRouter`, `-pgid` group kill, strict schema validation, unavailable metric reporting, and `claude --print --output-format stream-json --verbose --restricted --tools "" --permission-mode manual --permission-prompts none --strict-mcp-config --no-session-persistence --json-schema` |

## 4. Explicit live-provider boundary

- Live network provider execution (`CodexCliAdapter` / `ClaudeCliAdapter` against upstream model endpoints) fails closed with `PROVIDER_CONSENT_REQUIRED` unless both session consent (`consentGranted: true`) and runtime authorization (`allowLiveExecution: true` or `KATOR_LIVE_PROVIDER_CONSENT=1`) are explicitly enabled.
- Live API evaluation runs on real configured user accounts/quotas remain opt-in and are not executed automatically in CI (`"skipped_consent_required"` in [gate-3-summary.json](evidence/gate-3/gate-3-summary.json)).
