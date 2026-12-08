# Gate 3 — Agent runtime, persistence, and CLI isolation evidence

**Status (2026-12-08):** Gate 3 was accepted (`GO`) by the owner on 2026-12-08, and merging PRs #10, #12 and #14 was approved. Production release is not approved: production containment and acceptance of Anthropic's Commercial Terms are release blockers, and unverified execution modes stay disabled. Both providers passed the nine authenticated acceptance checks and the live application path ([evidence](evidence/gate-3/native-app-live.json)). Claude Code passed first and is Kator's first validated provider; see [Claude Code native integration](gate-3-claude-preflight.md) and [ADR-G3-02](08-roadmap-decisions.md#adr-g3-02--first-validated-provider-and-gate-3-feasibility). Codex results are in the final section. Statements below that Claude "remains deferred" record the Codex-first plan when they were written. Offline and gateway evidence below is historical. The [Gate 3 scope review](gate-3-scope-review.md) sets the acceptance path.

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

Follow-up containment tests confirm the canonical project directory is absent from the provider mount namespace and credentials are limited to a single regular provider auth source. Bubblewrap does **not** isolate the network namespace. The app's live provider sandbox now refuses execution until the app runtime is launched inside the restricted Docker topology. Filesystem/process containment remains provided by bubblewrap on the existing host execution path.

## 4. Restricted egress controls (2026-12-08)

`node tests/gate-3-harness/verify-restricted-egress.mjs` passed against the Gate 2 Docker image. The isolated client network was Docker-internal; the gateway had only that network and a separate egress network. The client had no host binds, published ports, credentials, or Docker socket; it enforced IPv4/IPv6 INPUT/OUTPUT default-deny rules, allowed only the gateway TCP port, then dropped all capabilities before probes. The gateway had no host mounts or published ports. Its IPv4/IPv6 INPUT/OUTPUT policies defaulted to DROP; outbound TCP/443 was allowed only to public provider A records resolved for that run. The gateway process dropped network-administration capability after installing those rules.

The sanitized run record is preserved in [egress-controls.json](evidence/gate-3/egress-controls.json).

Positive unauthenticated provider endpoint probes reached TLS and returned `401 Unauthorized` for both `api.openai.com` and `api.anthropic.com`. Negative controls returned `403 Forbidden` for `example.com`; direct public IPv4, public IPv6 and Docker host-gateway connection attempts were blocked. Zero model calls were made. Sanitized evidence is written under the ignored `tests/gate-3-harness/.out/` directory when the script runs.

These tests verify the gateway and client routing controls only. The app/CLI runtime has not yet been wired into this topology, so no claim is made that a live provider process is contained by the gateway.

## 5. Explicit live-provider boundary

- The former host-launched opt-in path now fails closed. Do not set `KATOR_LIVE_PROVIDER_CONSENT` to run it: the app runtime is not yet inside the restricted network container.
- Proposed model IDs for a later owner-authorized run are `gpt-6.2-astra` and `claude-sonnet-5`; the installed Codex CLI `0.174.0` and Claude Code `2.1.339` versions and account entitlements have not been authenticated against these IDs. Proposed API-key-only endpoints are `api.openai.com:443` and `api.anthropic.com:443`.
- The proposed scope is two sessions, one shared synthetic four-second trim task per model, one staged proposal and approval per session, no real media, and an owner-set spend limit. No call or spend is authorized by this proposal. Exact token use, cost, account capability, latency and CLI compatibility remain unverified.

## Application Docker verification

The earlier entries describe historical runs. The application now launches the provider subprocess through the restricted Docker client boundary, with per-provider credentials, a pinned image, and a private read-only filesystem outside its temporary home. The existing gateway remains the live egress path. The offline test substitutes a loopback-free fixture on an internal Docker bridge.

Both installed CLIs completed an offline proposal, passed Kator's permission and approval flow, and preserved the originals on reopen. The fixture separately exercised HTTP failure, cancellation during execution, timeout, and container cleanup for both CLIs. The fixture's usage values and CLI cost estimate are synthetic. See [application fixture evidence](evidence/gate-3/offline-app-runtime.json) and [serialized model and effort evidence](evidence/gate-3/offline-cli-requests.json).

Kator does not retry sessions or escalate to another model. Claude Code issued three provider-internal requests after a terminal HTTP 400 in the direct request probe. A hard combined $5 ceiling is unverified. Live acceptance and Gate 3 approval remain pending revised owner authorization and both live workflows.

## Subscription authentication preflight

The owner replaced the paid API experiment with subscription-first acceptance. The installed CLIs reported ChatGPT sign-in (Codex 0.174.0) and first-party Claude subscription sign-in (Claude Code 2.1.339) through their native status commands. Kator did not read credential files or use those sign-ins to run inference. These are host status results. Isolated native sign-in and both authenticated editing workflows are still required. See [ADR-G3-01](08-roadmap-decisions.md#adr-g3-01--installed-provider-cli-authentication).

The restricted gateway verified TLS certificates for `auth.openai.com`, `chatgpt.com` and `platform.claude.com`. The two API requests reached their endpoints and returned unauthenticated denials. Unlisted proxy destinations, direct IPv4/IPv6, and the Docker host gateway were blocked. This run mounted no credentials and made no inference calls.

## Codex App Server preflight

The installed Codex 0.174.0 reports ChatGPT sign-in via its native host status command. A separate test using the native ELF in an unprivileged, read-only Docker container with `--network none` and a fresh temporary HOME successfully completed `initialize`, `initialized`, `account/read` with refresh disabled, and ephemeral `thread/start`. The isolated account was null, and the server issued a native thread ID. Generated version-specific schema included account, thread start/resume, turn start/interrupt, turn effort, and experimental dynamic tool types. This verified the protocol surface and thread allocation. It did not verify authenticated turns, model entitlement, tool dispatch, or history persistence. No credentials were mounted and no inference requests were made.

The host sign-in is unavailable to the clean runtime by design. An existing App Server daemon or stdio proxy would only qualify if its underlying process meets the same filesystem, configuration and egress boundaries. The next candidate is provider-native sign-in in a dedicated contained profile if the owner approves that setup. That leaves credential handling to Codex. Keep Claude compatibility separate while its exact integration conditions are evaluated.

## Reuse-first authentication check

The pinned T3 Code [App Server client factory](https://github.com/pingdotgg/t3code/blob/d6af543d8fe027daae8034d1edc6daa10ba3768b/apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts#L2113) launches the configured binary with the existing environment and optionally overrides `CODEX_HOME`. Its [spawn helper](https://github.com/pingdotgg/t3code/blob/d6af543d8fe027daae8034d1edc6daa10ba3768b/apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts#L1904) wraps and supervises the subprocess. Neither call requires Kator to read account tokens. Reusing the existing home lets Codex consume its own state, including configuration and conversation history. This launch pattern does not by itself establish Kator's filesystem and egress boundary.

This workstation's native Codex login status reports ChatGPT. Its daemon version probe found no running App Server control socket. A stdio proxy would inherit the server's containment, if any. No independently verified existing-profile launch boundary was established here. This result does not rule out existing sign-in reuse under a supported, verified boundary on another setup.

For this test only, the existing gateway runner now supports a user-operated `codex login --device-auth` in a local Docker volume dedicated to Codex. It does not import the existing profile or read the new volume's contents. Unauthenticated checks reached the allowed hosts through TLS and blocked direct and unlisted routes. Running native status inside the empty dedicated volume returned `Not logged in`; the profile container was removed afterward. The owner browser step, authenticated tool calls, staged edit and approval, multi-turn inference, cancellation and recovery are still pending. The nine authenticated acceptance checks remain open. Claude remains deferred.

## First authenticated Codex App Server edit attempt

The dedicated test profile reported ChatGPT sign-in inside the restricted container. The App Server confirmed `account.type = chatgpt`, started a native thread, accepted one synthetic turn with `gpt-6.2-sol` and `low` requested, and emitted successful turn completion. Kator observed zero successful calls to its two scoped tools. The first assertion failed before proposal approval or a second turn. The test did not establish whether the model omitted the tool calls or the experimental integration rejected a request. Requested model and effort are not independent measurements of the effective settings. Token usage and cost remain unreported for this attempt.

Relative to the nine checks, authentication detection and native conversation start passed. A native completion notification reached the harness. Full event streaming, both tool calls, approval, multi-turn, native resume and in-progress cancellation remain unverified. No approval occurred, no retry was attempted, and no Gate 3 Docker containers remained after the run. The harness now emits allowlisted counters for tool requests, rejections, text deltas and approval state even on failure. This is an opt-in synthetic test outside the production runtime.

## Dynamic-tool diagnosis

The original run's persisted history was queried using App Server `thread/list` and `thread/read`, without inference. The completed turn contained `userMessage`, `agentMessage`, `agentMessage`. It contained no dynamic tool item. The original run did not retain raw RPC frames, so history cannot independently establish what was advertised to the provider.

The installed 0.174.0 generated schema describes `thread/start.dynamicTools`, `item/tool/call` with thread, turn, call and tool identifiers and arguments, and the `contentItems` response. It permits a canonical function and a canonical namespace with a tagged function child. The pinned T3 Code adapter advertises dynamic callbacks and projects native `dynamicToolCall` items. It is a reference for lifecycle and normalization, while the installed schema governs this probe. Nine deterministic tests cover eager registration parameters, request and response ID correlation (including collisions), scoped dispatch, malformed inputs and generic error replies.

The no-network native App Server fixture observed two loopback Responses requests per run. Both canonical forms passed `thread/start`, and a forced call produced a correlated `item/tool/call` round trip. That fixture checked only top-level function declarations, so its finding that the Kator declaration was absent is **superseded** below.

### Code-mode trace (Codex 0.174.0 source)

The source trace from `thread/start` to the outgoing request established the following. See [trace evidence](evidence/gate-3/codex-code-mode-trace.json).

- The bundled model catalog sets `gpt-6.2-sol` to `tool_mode: code_mode_only`, and the model setting takes precedence over feature flags.
- Dynamic tools are registered as third-party runtimes with direct exposure when `deferLoading` is false. In `code_mode_only`, those tools are removed from the top-level tool list and declared inside the `exec` custom tool in the default `functions` namespace. The model calls them from JavaScript as `tools.get_project_summary(...)`; namespaced tools use `tools.kator__get_project_summary(...)`.
- `experimentalApi` negotiation and `thread/start.dynamicTools` acceptance were already verified. `code_mode_only_strict_3p_tools` is off by default, and no namespace override is required.
- `exec` runs in `codex-code-mode-host`, which Codex looks for beside its own executable. When the host is missing, `code_mode_only` **fails closed**: the tool is still declared, but `exec` cannot reach it. Only `code_mode` falls back to direct tools.

**Harness defect:** the Gate 3 containers mounted only the `codex` ELF, without the sibling `codex-code-mode-host` from the same installed package. The harness now mounts the host read-only at the expected sibling path. Edit and read runs fail before Docker starts if the host is missing. Authentication, gateway, network policy and the editing domain are unchanged.

The offline fixture now invokes only a tool that appears in the outgoing `exec` declaration, and it refuses the first request otherwise. It follows the upstream `core/tests/suite/code_mode_dynamic_tools_tests.rs` pattern:

| Run | Tool declared in `exec` | Callback reached Kator | Correlated result reached model |
| --- | --- | --- | --- |
| Host mounted, upstream control `lookup` | Yes | Yes | Yes |
| Host mounted, Kator `kator__get_project_summary` | Yes | Yes | Yes |
| Host missing, control | Yes | No | No |
| Host missing, Kator | Yes | No | No |

All four runs used `--network none`, and no containers remained. The fixture project has no composition.

### Authenticated read-only attempt with the host mounted

One bounded turn requested `gpt-6.2-sol` at low effort with the host mounted. App Server created a native thread, and the turn failed after about five seconds with `codexErrorInfo: usageLimitExceeded`. This means the ChatGPT plan usage limit was reached. The provider reported a reset at 12:52 UTC. The turn had no text deltas or tool requests, and the composition was unchanged. The cause came from persisted history through `thread/read`, without inference. The read harness now records turn status and bounded error text directly. No retry was attempted.

Tool invocation with the live backend therefore remains **unverified, not failed**. The next step is one read-only turn after the provider limit resets and with owner approval. Proposal staging, approval, multi-turn, resume and cancellation follow only if that turn succeeds. Claude remains deferred.

## Authenticated Codex acceptance (2026-12-08)

Both runs used `gpt-6.2-sol` at low effort and the dedicated ChatGPT-managed profile behind the restricted gateway, with the code-mode host mounted. Each ran once, with no retries. See the [Codex live evidence](evidence/gate-3/codex-native-live-acceptance.json).

**Phase A (read-only): passed.** One `get_project_summary` request was accepted and none were rejected. The turn completed and the composition was unchanged.

**Phase B (editing): every check except cancellation passed.** All of these passed:

- `get_project_summary`, then `propose_revision`, staged one reviewable trim.
- The composition was byte-identical before approval.
- Explicit approval produced exactly the reference composition.
- The project reopened and `thread/resume` continued the same native conversation.
- The second turn completed with `get_project_summary`.
- The original media hash was unchanged.

Usage was 74,881 input tokens and 259 output tokens.

The cancellation turn failed the test. The persisted thread shows that this turn started and was `interrupted` with only the user message, so no tool ran. The test sent `turn/interrupt` immediately after the `turn/start` response and recorded no acknowledgement. Codex has "no active turn" and "expected active turn id" interrupt errors, so the likely cause is that the interrupt arrived before the turn was active. This is unconfirmed: the test dropped the RPC error text and the runner output was truncated.

The test now waits for `turn/started` before interrupting and records bounded error text. `--codex-native-cancel` repeats only the cancellation turn on the same native conversation.

**Cancellation (owner-authorized single turn): passed.** On the Phase B conversation:

- `thread/resume` returned the same thread.
- The turn started, Codex acknowledged `turn/interrupt`, and the turn completed as `interrupted`.
- There were no tool requests.

With this, every authenticated Codex check has passed: read-only, staging, pre-approval integrity, exact approval, multi-turn continuation, native resume, cancellation and original media. Usage for the cancellation turn is unavailable; the cancellation-only mode does not record it.

**Scope:** like Claude, this validates the native acceptance path. The application `CodexCliAdapter` still uses the legacy route, and production containment is not established.
