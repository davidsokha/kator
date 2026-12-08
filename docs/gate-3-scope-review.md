# Gate 3 scope review for PR #10

Reviewed Kator at `eb0702cf2a1170f1856b01bdcad7009b91e259d2` against the original [architecture](02-architecture.md), [agent specification](04-agent-intelligence.md), [Phase 0 plan](06-phase-0.md), and [Gate 1 audit](gate-1-audit.md). The inventory covers the implementation diff against main at that revision. Dispositions describe the next implementation pass.

## Where the implementation drifted

| Original requirement | PR #10 behavior | Correction |
| --- | --- | --- |
| Local server owns providers; agents call scoped tools (02) | Adapters prefetch summary and shots, send a compact prompt to an ephemeral CLI, and parse a final JSON proposal. Kator invokes the proposal tool on the CLI's behalf. | Preserve the router and move tool invocation into the provider conversation. |
| Retain provider conversation identity and session lifecycle (04) | Both real adapters capture a native ID and declare native resumption unsupported. SQLite replay restores Kator events, while CLI persistence is disabled. | Store native ID separately from Kator session and turn IDs. Prove a second turn, native resume, and cancellation on the chosen transport. |
| Prove one real provider before generalizing (06) | The test harness reached offline parity across two CLIs, and the live runner expects both dedicated keys. No authenticated edit has been demonstrated. | Prove Codex first. Evaluate Claude against the same contract only after the Codex slice is stable. |
| Adapt protocol patterns and audit egress (Gate 1) | The test container launch, gateway inspection, staged environment, auth preflight and evidence machinery became entangled with application launch. | Preserve negative-control evidence. Keep Docker and the gateway as optional testing infrastructure until an independent production requirement justifies either. Any live test still requires verified containment and approved egress. |

## Pinned upstream findings and extraction cost

- **Codex.** The pinned [CodexAdapterV2.ts](https://github.com/pingdotgg/t3code/blob/d6af543d8fe027daae8034d1edc6daa10ba3768b/apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts#L8374) uses `effect-codex-app-server`, resumes by native thread ID, starts streamed turns through `turn/start`, and interrupts using `turn/interrupt` with native thread and turn IDs. It applies effort at turn start. The 10,302-line adapter also depends on private T3 provider-core/shared packages and managed runtime, MCP session, attachment and event-log services. Reusing the whole file would require those interfaces and their runtime assumptions. Reuse the documented stdio JSON-RPC subset with Node subprocess primitives already in Kator. Generate or inspect protocol schemas with the installed binary before choosing types. Keep initialization, account-mode status, thread start/resume, turn start/interrupt, bounded notification handling and a restricted tool bridge. Prefer a single local scoped MCP bridge if supported under the chosen account and sandbox. App Server dynamic tool calls are experimental and require a version-specific feasibility check. [Official App Server protocol](https://learn.chatgpt.com/docs/app-server)
- **Claude.** The pinned [ClaudeAdapterV2.ts](https://github.com/pingdotgg/t3code/blob/d6af543d8fe027daae8034d1edc6daa10ba3768b/apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts#L2759) uses the official Agent SDK query interface, explicitly supports an installed executable, supplies effort, `canUseTool` and MCP servers, resumes by native ID and calls `query.interrupt`. The 17,087-line adapter also couples to T3 process workers, providers, telemetry, MCP sessions and UI/event infrastructure. Evaluate direct SDK query with those narrow options against official CLI streaming input/output, strict MCP config, explicit session-ID resume and provider-supported interruption. Prefer the smallest supported path that preserves those controls and the same scoped tools. An SDK dependency adds package/version and subprocess-launch review. A CLI bridge avoids that package and must own its stream and capability handling. Neither requires importing T3.
- **Authentication policy.** Codex App Server documents native account support. Use a provider-managed existing account only if the isolated process can access it through an officially supported boundary and confirm the intended billing mode. Do not copy auth files, mount host HOME or keyring, or add a token broker. Anthropic's legal guidance restricts third-party Claude.ai login and routing through consumer plans on behalf of users. Its Help Center describes current subscription metering for SDK and CLI use. Metering capability does not establish authorization for Kator's intended integration. Treat the Claude subscription path as blocked until supported for the exact use case. A user-operated official CLI plus scoped tool interoperability is a candidate to verify, not an exemption. API-key mode remains separately opt-in. [Anthropic legal guidance](https://code.claude.com/docs/en/legal-and-compliance) · [Claude plan usage guidance](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)
- **Provenance.** This review references upstream behavior without copying code. Any future extraction must record the exact source, preserve MIT notices and follow the pinned trademark rules. Keep the four existing packages and omit T3 cloud, accounts, telemetry, relay and unrelated features.

## Bounded corrective plan

1. **Codex preflight.** Inspect the installed App Server version/schema and native account status without inference or credential access. Identify a supported local process configuration that preserves account ownership, disables unrelated tools and config, and gives the process neither canonical project access nor real originals. Prove explicit provider consent, OS containment, and restricted egress with synthetic no-credential controls. Stop if the existing sign-in cannot be used within those controls.
2. **One Codex synthetic conversation.** Use `gpt-6.2-sol` at low effort. Expose `get_project_summary` first, then `propose_revision` through the same scoped router. Stage against the base revision. Show pending approval with canonical bytes unchanged, apply through the existing validation path, reopen and verify accepted state and original hashes. Exercise a second turn on the same native thread, interrupt in progress, and resume only if supported under the same permissions. Preserve redacted model, effort, usage where available, latency and cleanup evidence. No Kator retries or escalation.
3. **Claude feasibility after Codex.** Confirm the officially permitted authentication mode first. Use `claude-opus-5-5` at medium effort, the same synthetic project and the same scoped tools and checks. Report unsupported authentication or resume explicitly. Re-run CI and retain the PR for owner review.

No runtime refactor, sign-in change or inference was performed for this review.

## File-level inventory

**KEEP** preserves current behavior or historical evidence. **REUSE** adapts an existing useful piece. **SIMPLIFY** narrows or replaces the current implementation. **DEFER** keeps work outside the production path. **REMOVE** retires redundant mechanics after replacement evidence exists.

| File | Disposition | Follow-up |
| --- | --- | --- |
| `.gitignore` | KEEP | Keep generated harness outputs out of Git. |
| `apps/server/src/agent/claude-adapter.ts` | DEFER | Keep offline evidence. Choose SDK or streaming CLI after Codex and provider authorization. |
| `apps/server/src/agent/cli-runner.ts` | SIMPLIFY | Keep subprocess bounds and cleanup. Retire final-JSON staging as the provider interface. |
| `apps/server/src/agent/codex-adapter.ts` | REUSE | Keep model/effort and event parity fixtures. Replace one-shot execution with the bounded App Server slice. |
| `apps/server/src/agent/docker-provider.ts` | DEFER | Move Docker launch policy out of production coupling after an equivalent boundary passes. |
| `apps/server/src/agent/mock-adapter.ts` | KEEP | Retain validated server behavior, local permissions, and persistence. |
| `apps/server/src/agent/provider-adapter.ts` | SIMPLIFY | Represent native thread/turn IDs and capabilities explicitly. Decouple transport and auth policy. |
| `apps/server/src/agent/sandbox.ts` | KEEP | Preserve path isolation, environment scrubbing and symlink-safe cleanup. Validate any successor before switching. |
| `apps/server/src/agent/session-manager.ts` | REUSE | Retain replay, recovery, cancellation and idempotency. Wire native lifecycle independently. |
| `apps/server/src/agent/tool-router.ts` | REUSE | Expose narrow typed read and staged proposal tools through the selected provider transport. |
| `apps/server/src/gate3-mock.test.ts` | KEEP | Retain deterministic regression coverage. |
| `apps/server/src/gate3-providers.test.ts` | KEEP | Retain deterministic regression coverage. |
| `apps/server/src/index.ts` | KEEP | Retain validated server behavior, local permissions, and persistence. |
| `apps/server/src/live-provider-acceptance.test.ts` | SIMPLIFY | Split Codex-first proof from Claude parity; remove mandatory dual-key assumptions. |
| `apps/server/src/project/project-manager.ts` | KEEP | Retain validated server behavior, local permissions, and persistence. |
| `apps/server/src/security.ts` | KEEP | Retain validated server behavior, local permissions, and persistence. |
| `apps/server/src/store/sqlite-store.ts` | KEEP | Retain validated server behavior, local permissions, and persistence. |
| `apps/web/src/App.tsx` | KEEP | Retain the minimal review surface; no Gate 4 expansion. |
| `apps/web/src/agent-client.ts` | KEEP | Retain typed access and explicit approval. |
| `apps/web/src/ui/shell.css` | KEEP | Retain existing minimal UI styling. |
| `apps/web/src/workspace.test.ts` | KEEP | Retain deterministic regression coverage. |
| `docs/08-roadmap-decisions.md` | KEEP | Record the corrected decision and acceptance blockers. |
| `docs/evidence/gate-3/egress-controls.json` | KEEP | Preserve historical evidence and distinguish offline from live acceptance. |
| `docs/evidence/gate-3/gate-3-summary.json` | KEEP | Preserve historical evidence and distinguish offline from live acceptance. |
| `docs/evidence/gate-3/offline-app-runtime.json` | KEEP | Preserve historical evidence and distinguish offline from live acceptance. |
| `docs/evidence/gate-3/offline-cli-requests.json` | KEEP | Preserve historical evidence and distinguish offline from live acceptance. |
| `docs/gate-3-evidence.md` | KEEP | Preserve historical evidence and distinguish offline from live acceptance. |
| `docs/gate-3-readiness.md` | SIMPLIFY | Make Codex first and condition Claude on officially supported authentication. |
| `docs/launch-checklist.md` | KEEP | Keep public launch governance outside the Gate 3 transport change. |
| `packages/contracts/src/gate3.ts` | KEEP | Preserve command contracts, rational timing and canonical composition behavior. |
| `packages/contracts/src/index.test.ts` | KEEP | Retain deterministic regression coverage. |
| `packages/contracts/src/index.ts` | KEEP | Preserve command contracts, rational timing and canonical composition behavior. |
| `packages/kator-core/src/commands.test.ts` | KEEP | Retain deterministic regression coverage. |
| `packages/kator-core/src/commands.ts` | KEEP | Preserve command contracts, rational timing and canonical composition behavior. |
| `packages/kator-core/src/film.ts` | KEEP | Preserve command contracts, rational timing and canonical composition behavior. |
| `packages/kator-core/src/index.ts` | KEEP | Preserve command contracts, rational timing and canonical composition behavior. |
| `tests/gate-3-harness/Dockerfile` | KEEP | Keep as optional Docker test infrastructure and egress evidence. |
| `tests/gate-3-harness/README.md` | SIMPLIFY | Describe Docker and existing runners as test infrastructure. |
| `tests/gate-3-harness/address-policy.mjs` | KEEP | Keep as optional Docker test infrastructure and egress evidence. |
| `tests/gate-3-harness/detect-provider-auth.mjs` | REUSE | Retain minimized native status probes; host status is not sandbox or policy authorization. |
| `tests/gate-3-harness/egress-gateway.mjs` | KEEP | Keep as optional Docker test infrastructure and egress evidence. |
| `tests/gate-3-harness/gateway-entrypoint.sh` | KEEP | Keep as optional Docker test infrastructure and egress evidence. |
| `tests/gate-3-harness/network-controls.mjs` | KEEP | Keep as optional Docker test infrastructure and egress evidence. |
| `tests/gate-3-harness/probe-provider-runtime.mjs` | KEEP | Offline model/effort and vendor internal-request evidence only. |
| `tests/gate-3-harness/provider-entrypoint.sh` | KEEP | Keep as optional Docker test infrastructure and egress evidence. |
| `tests/gate-3-harness/provider-firewall.sh` | KEEP | Keep as optional Docker test infrastructure and egress evidence. |
| `tests/gate-3-harness/provider-fixture.mjs` | REUSE | Preserve protocol fixtures; add focused App Server fixtures in implementation. |
| `tests/gate-3-harness/run-offline-provider-runtime.mjs` | REMOVE | Retire the separate one-shot launcher after equivalent offline wire coverage moves to the retained provider harness. Preserve the captured evidence. |
| `tests/gate-3-harness/verify-gate3.mjs` | SIMPLIFY | Keep reproducible evidence checks; remove obsolete live CLI switches after replacement. |
| `tests/gate-3-harness/verify-offline-app.mjs` | KEEP | Reproduce historical offline application parity and negative controls. |
| `tests/gate-3-harness/verify-restricted-egress.mjs` | SIMPLIFY | Keep denied and allowed path probes. Retire paid dual-provider orchestration once replaced. |

**REMOVE candidates within files:** the one-shot-only proposal extraction path in both real adapters and `cli-runner.ts`, and the dual-provider paid runner in `verify-restricted-egress.mjs`, once the replacement workflow and historical fixture coverage are preserved. Remove no files solely to reduce line count.
