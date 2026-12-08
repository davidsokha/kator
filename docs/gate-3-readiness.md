# Gate 3 — Preparation and implementation specification (Local agent runtime)

**Status:** Execution-ready specification prepared following [Gate 2 acceptance (`GO`)](gate-2-evidence.md) for [Issue #4](https://github.com/davidsokha/kator/issues/4). No Gate 3 production code or third-party upstream runtime dependency is merged into the baseline PR prematurely.

This specification translates [architecture](02-architecture.md), [editing contract](03-editing-contract.md), [agent efficiency](04-agent-intelligence.md), [security and reliability](05-security-reliability.md), and [project lifecycle](11-project-lifecycle.md) into the narrowest safe implementation slice across Kator's existing four workspace packages (`packages/contracts`, `packages/kator-core`, `apps/server`, `apps/web`), building directly on [Gate 1 audit](gate-1-audit.md) (`t3code@d6af543`) and [ADR-G2-01](gate-2-evidence.md#4-narrow-architecture-decision-adr-g2-01-openfilm-findings-and-gate-2-acceptance).

## 1. Non-negotiable boundaries for Gate 3

1. **Four workspace packages only:** Place provider adapters, SQLite/Git runtime state, and permission enforcement inside `apps/server`; shared typed schemas/DTOs in `packages/contracts`; pure rational editing/proposal/lock validation inside `packages/kator-core`; and thin review/session wiring inside `apps/web`.
2. **Narrow provider extraction from `t3code@d6af543`:** Adapt protocol patterns (session lifecycle, streamed event normalization, permission modes, cancellation) behind Kator-owned interfaces in `apps/server/src/agent/`. Do **not** pull in T3 Code cloud relay, Clerk auth, OTLP telemetry, or workspace monorepo coupling.
3. **Single canonical `film.html`:** Staged proposals hold typed `EditCommand[]` + content hashes bound to `baseRevision`; never introduce a second writable `timeline.json`. Apply ADR-G2-01 timing rules (`@kator/core` `BigInt` rational `Time` authoritative across edits, converted cleanly at the `formatMediaFragmentSeconds` boundary).
4. **Tool-mediated mutations only:** Running Codex or Claude CLI subprocesses must never receive direct unmediated write permission over canonical project files (`film.html`, linked read-only originals) or credential env inheritance; all mutations route through staged proposals and server-enforced base-revision + lock revalidation.
5. **CI vs opt-in real providers:** Use a deterministic mock provider adapter inside routine PR CI; require explicit opt-in consent/configuration for live Codex CLI (`codex-cli 0.174.0` snapshot) and Claude Code (`claude 2.1.339` snapshot) tests. Do not claim provider independence unless both adapters execute the shared tool contract.

## 2. Package-level scope (smallest vertical slice)

| Package | Planned additions for Gate 3 | Invariants verified |
| --- | --- | --- |
| `packages/contracts` | `ASSET_FINGERPRINT_MISMATCH` error code (extending `KATOR_ERROR_CODES`); typed `EditRequest`, `EditCommand` union (`trim`, `split`, `move`, `applyTemplate`, `setOverride`), `ProposalState` (`draft` / `invalid` / `reviewable` / `applied` / `rejected` / `stale`), `AgentSessionRecord`, `PermissionRequest`, and `CheckpointRecord` DTOs | Zero runtime I/O; strict TypeScript discriminated unions and explicit revision/idempotency fields |
| `packages/kator-core` | Pure command validator + atomic transaction compiler against parsed `film.html`, lock conflict checks (`LOCKED_PROPERTY`), `SOURCE_RANGE_OUT_OF_BOUNDS` enforcement, idempotency hash helper, and structural diagnostics | Core remains 100% pure/headless (zero browser, SQLite, or subprocess deps); regression tests cover stale base, lock rejection, and batch rollback |
| `apps/server` | Kator-owned `ProviderAdapter` interface + `MockProviderAdapter` (CI) + `CodexCliAdapter` + `ClaudeCliAdapter` under `src/agent/`; scrubbed child environment; scoped MCP/tool router (read tools first, staged write tools requiring approval); `SIGTERM` cancellation + orphan cleanup; local SQLite (`node:sqlite` experimental on Node 22) session/proposal/journal persistence + Git lightweight creative checkpointing & startup reconciliation | Loopback capability auth (`security.ts`), no leaked env secrets in logs or child processes, persistent session reconnect across server restart, unreconciled crash journal refuses writes until reconciled |
| `apps/web` | Minimal session transcript, pending permission/proposal review state, and accept/reject action triggers routed solely through typed loopback RPC | Zero direct filesystem access or credentials in browser bundle |

## 3. Provider adapter contract (`Codex` + `Claude` over shared tools)

Both provider adapters implement one Kator-owned lifecycle interface:

- **Start / resume:** Validates explicit local provider consent before spawning subprocess with `env` scrubbed of unrelated host secrets; binds session to `{ projectId, baseRevision, providerId, model }`; persists session + thread identity in SQLite so reconnect restores event cursor ordering without duplicate replay.
- **Event normalization:** Maps heterogeneous CLI JSON/NDJSON events into typed Kator events (`session.started`, `assistant.delta`, `tool.called`, `permission.requested`, `proposal.updated`, `session.completed`, `session.failed`, `session.cancelled`, `usage.recorded`), explicitly marking metrics `unavailable` rather than `0` when omitted by a subscription CLI.
- **Permission & isolation enforcement:** Read tools (`get_project_summary`, `get_revision`, `find_shots`, `get_contact_sheet`) execute read-only inside contained roots (`resolveContainedPath`). Mutating tool (`propose_revision` / `assemble_rough_cut`) produces a staged `Proposal` only. Arbitrary shell/filesystem write flags on provider CLIs are disabled or rejected by server policy; if OS-level process confinement for a provider mode cannot be enforced, disable unsafe write execution in that mode cleanly.
- **Cancellation:** Issuing cancel transitions job/session state cleanly (`SIGTERM` -> grace timeout -> process-group `SIGKILL`), leaves canonical `film.html`, accepted exports, and linked originals untouched, and persists cancellation state to SQLite.

## 4. Checkpointing, permission approval, and crash recovery invariant

1. **Idempotent command & proposal application:** Every mutating RPC/tool call carries `requestId` + `baseRevision`. Duplicate `requestId` returns the recorded result if payload matches or fails explicitly on mismatch; mismatched `baseRevision` returns `STALE_REVISION` without touching disk.
2. **Coordinated persistence ordering (SQLite + Git + filesystem):**
   - Stage proposed `film.html` mutation + validation outside accepted path -> write SQLite write-ahead journal (`pending_commit`) -> atomic `rename` into canonical `film.html` -> create Git checkpoint commit (`creative docs` only, ignoring `media/`, `proxies/`, `exports/`) -> mark SQLite journal `committed` + store checkpoint SHA.
   - Restore creates a **new** accepted revision + checkpoint rather than destructively rewinding Git history.
   - On server startup, any `pending_commit` journal entry without matching checkpoint state halts mutating writes (`UNRECONCILED_RECOVERY_STATE` / actionable recovery instructions) until reconciled or explicitly rolled back.

## 5. Gate 3 acceptance & verification matrix

| Check | Mode | Required pass condition |
| --- | --- | --- |
| Contract & Core unit tests | CI (`MockProviderAdapter`) | Valid commands apply atomically; invalid batch leaves `film.html` unchanged; `STALE_REVISION`, `LOCKED_PROPERTY`, `SOURCE_RANGE_OUT_OF_BOUNDS`, and `ASSET_FINGERPRINT_MISMATCH` fail explicitly |
| Permission & isolation negative tests | CI | Provider attempt to touch unapproved paths, invoke disallowed write tools, reuse stale revision, or inherit secret env vars is blocked cleanly and redacted from logs |
| Cancellation & reconnect tests | CI | Cancelling mid-turn leaves zero partial writes; restarting local server resumes persisted session events from sequence cursor without double-applying edits |
| Crash-recovery journal injection tests | CI | Simulating crash between staging/SQLite journal/Git checkpoint causes startup reconciliation refusal or deterministic clean rollback without silently dropping accepted history |
| Opt-in real Codex & Claude sessions | Local authenticated | Both `CodexCliAdapter` and `ClaudeCliAdapter` execute the shared read + staged `propose_revision` flow, respect explicit consent + user accept/reject, and pass offline network-egress audit (`strace`/proxy verifying only consented API host contacted) |

### Subscription authentication acceptance

- Detect the installed CLI and validate its native status for the isolated profile. Use ChatGPT for Codex and Claude subscription sign-in for Claude Code. Where a fresh profile is needed, use `codex login --device-auth` or `claude auth login --claudeai` through the native CLI. The user's browser owns the interactive web flow. Kator receives only a normalized status.
- Start with the CLI egress candidates `auth.openai.com` and `chatgpt.com` for Codex, and `platform.claude.com` for Claude token exchange and refresh plus `api.anthropic.com` for inference. Claude's browser sign-in uses `claude.com` and `claude.ai` and may require SSO or CAPTCHA hosts. Keep browser traffic outside the provider sandbox; add a CLI destination only if required and verified. Verify TLS reachability and negative controls, then native sign-in and refresh under the actual policy.
- Run one synthetic session per provider at `gpt-6.2-sol` with low effort and `claude-opus-5-5` with medium effort. Require provider-reported subscription authentication for the sandbox, filesystem and network containment, explicit proposal approval, integrity on reopen, and cleanup. Omit API keys and billing authorization in subscription mode. Missing, ambiguous or unsupported subscription auth blocks the run without a paid fallback. API-key mode remains separate and explicitly authorized.
- Record usage and cost only where available. Both authenticated workflows must pass before Gate 3 acceptance.
