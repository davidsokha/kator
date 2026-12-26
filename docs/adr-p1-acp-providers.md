# ADR-P1-ACP — Optional ACP Agent Providers (OpenCode & Google Antigravity)

- **Status:** Proposed (2026-12-23) — owner review and isolated feasibility spikes required before implementation.
- **Scope:** Post-Phase 0 / parallel experimental track. Does **not** alter Gate 6 acceptance criteria, Phase 0's four-package workspace boundary, or [ADR-G3-02](08-roadmap-decisions.md#adr-g3-02--first-validated-provider-and-gate-3-feasibility)'s Phase 0 provider boundary.
- **Related:** [ACP Agent Provider Specification](acp-agent-providers.md), [ADR-D01](adr-d01-native-desktop.md), [04 — Agent and model efficiency](04-agent-intelligence.md), [05 — Security and reliability](05-security-reliability.md), [PRIVACY.md](../PRIVACY.md).

## Context

Kator currently supports Codex App Server and Claude Code CLI behind `ProviderAdapter` (`apps/server/src/agent/`). Users want optional support for user-installed OpenCode (`opencode`) and Google Antigravity (`agy`) CLIs via the Agent Client Protocol (ACP) over stdio JSON-RPC, without bundling third-party binaries or violating vendor Terms of Service.

Isolated Windows spikes on 2026-12-23 ([acp-spikes-2026-12-23.md](evidence/acp-spikes-2026-12-23.md)) proved that wrapping user-installed ACP CLIs in Kator's outer Windows AppContainer breaks both providers:
1. **Google Antigravity (`agy v1.6.3`):** `initialize` succeeds inside AppContainer, but `session/new` fails with `-32000: Authentication required` because AppContainer blocks Windows Credential Manager (the OS keyring `agy` uses for sign-in). Outside AppContainer (with isolated scratch `cwd`), `agy acp --disable-telemetry` authenticates natively and succeeds.
2. **OpenCode (`opencode v2.6.7`):** Bun's global shim fails to remap inside AppContainer, and even with the resolved binary (`@opencode/cli/bin/opencode.exe`), `session/new` fails with `-32603: ClientError` under AppContainer's `internetClient`-only capability. Outside AppContainer (with `OPENCODE_CONFIG` deny-all policy and isolated `cwd`), `opencode acp` succeeds cleanly.

Following T3 Code's established local-CLI model ([gate-3-evidence.md](gate-3-evidence.md)), user-installed ACP CLIs are launched directly under the user's own account with subprocess supervision rather than wrapped in an outer AppContainer.

## Decision

1. **Shared turn-based `AcpAgentProvider` (v1):**
   - Implement a single ACP-over-stdio JSON-RPC 2.0 adapter (`AcpAgentProvider`) conforming to Kator's existing turn-based `ProviderAdapter` (`runTurn` / `resumeTurn`).
   - One isolated subprocess per turn in v1: `initialize` → `session/new` or `session/resume` → `session/prompt` → graceful `session/cancel`/shutdown → process-tree termination. Persistent warm subprocesses are deferred until startup latency is measured.
   - Defer secondary headless CLI modes, `opencode serve`, and `@opencode/sdk` (which runs in-process and bypasses OS containment) out of v1.

2. **Strict write and tool containment (fail-closed):**
   - Spawn the CLI in Kator's isolated per-session `sandboxRuntimeDir` and pass that same scratch directory as ACP `session/new.cwd`. Never pass the canonical `.kator` project directory or `additionalDirectories`.
   - Advertise **no** ACP `fs` or `terminal` client capabilities.
   - Generate isolated provider configuration that denies all built-in file, shell, web, subagent, plugin, hook, and external MCP tools by default. Verify at startup/preflight that built-in tool attempts are refused; refuse to register the provider if any built-in tool succeeds.
   - Pass Kator's scoped MCP server exclusively via `session/new.mcpServers` (never mutate user config with `opencode mcp add` or `agy mcp`). All project mutations must flow through Kator's existing MCP tools (`propose_revision`, `assemble_rough_cut`) into `ProposalRecord` review.
   - Approve only Kator's own MCP tools, one call at a time, and refuse every other permission request, including shell and file tools. There is no auto-approve option (changed 2026-12-25, see item 7). Never select `allow_always`. All canonical project edits still flow through `ProposalRecord` human review.

3. **Direct supervised local-CLI execution & zero credential touching (T3 Code model):**
   - Launch user-installed `opencode` and `agy` directly under the user's own account (no outer Windows AppContainer) inside a kill-on-close Windows Job Object / POSIX process group so cancel/crash leaves zero orphan processes.
   - Kator **never** reads, copies, stages, or inspects provider credentials or OS keyring entries. `agy` uses Windows Credential Manager natively; `opencode` uses its own sign-in directly.
   - Disclose the containment trade-off transparently in Settings: user-installed ACP CLIs run under the user's normal OS account with Kator's isolated scratch `cwd`, protocol/config tool restrictions, and `ProposalRecord` review—not an OS-level AppContainer filesystem sandbox.

4. **Exhaustive provider descriptors before adding `ProviderKind` values:**
   - Refactor existing "not Codex ⇒ Claude" branches in `sandbox.ts`, `launcher-providers.ts`, `cli-runner.ts`, `provider-catalog.ts`, and `provider-adapter.ts` into exhaustive per-provider descriptors with no behavior change before registering any new `ProviderKind`.

5. **Privacy, egress, and ToS boundaries:**
   - Exclude `agy` from Kator's tool-free text translation / dubbing turns (`runTextTranslationTurn`) to avoid resembling a prohibited raw LLM proxy.
   - Pass `--disable-telemetry` to `agy acp` and perform an egress audit (telemetry, update checks, sharing, model-catalog fetches) before enabling either provider by default.
   - Disclose in UI copy that OpenCode's Google AI Ultra sign-in is a Google pilot under Unpaid Services Terms and display the actual upstream model provider rather than only "OpenCode."
   - Keep executable path overrides restricted to environment variables in v1 (never arbitrary HTTP-supplied paths from Settings; native file-picker grants may be added later under ADR-D01).

6. **Platform & CI parity:**
   - Routine Linux and Windows CI tests must run hermetically against a fake ACP agent binary with no network access or live vendor CLIs.
   - Live provider runs remain explicitly consent- and budget-gated.

7. **Permission replies and turns without a reply (2026-12-25):**
   - An Antigravity turn ended with no text, and Kator showed it as completed. The `agy` log on the owner's Windows PC gives the cause: `agy` asked permission to run a shell command, could not parse Kator's reply (`cannot unmarshal string into Go struct field RequestPermissionResult.outcome`), and cancelled the turn. Kator sent a flat `outcome` and fixed option IDs; [ACP](https://agentclientprotocol.com/protocol/tool-calls.md) nests the outcome and lets the agent choose the IDs.
   - Kator now sends the ACP form and picks the offered option by its `kind`. If no suitable option is offered, it answers `cancelled`.
   - Auto-approve was on by default. With a readable reply it would have let `agy`, which runs under the user's account and has no deny-all tool configuration, run any shell command. It is removed. Tools are matched by whole name; an unknown name is refused.
   - Every ACP turn now carries the Kator instructions that Codex and Claude get. A turn that ends normally with no text and no proposal is asked to continue once. If it stays silent, it fails, and the next message starts a new conversation. The same applies when the provider refuses to resume one.
   - `refusal`, `max_tokens`, `max_turn_requests` and an unrequested `cancelled` without a reply fail with their own explanation, which names a refused tool, and are not retried.
   - Verified on 2026-12-26 with `agy` 1.6.4 on Windows: live turns edit, and every Kator tool call asks as `call_mcp_tool` with `ServerName` and `ToolName` ([results](08-roadmap-decisions.md#findings-from-real-agent-turns-2026-12-26)).
   - Refusal depends on the CLI asking: a built-in tool that `agy` runs without asking is not stopped by Kator. Checked on 2026-12-26 with Kator's arguments and environment, Gemini Helium at low reasoning, one try each, every request refused: `read_file` outside its folders (also from a subagent), `write_file` and `run_command` asked first, and nothing was read, written or run. `search_web`, `invoke_subagent` and `read_file` on the tool descriptions in its own folder ran without asking. The owner allowed the first two (item 8). Not verified: the rest of its own folder, which also holds its earlier conversations, and a user's saved `allow` rules.

8. **Antigravity web search and subagents (owner decision, 2026-12-26):**
   - Allowed for Antigravity, which runs both without asking. This replaces the web and subagent part of item 2 for this provider. Reads outside its own folders, file writes and shell commands must still ask, also from a subagent, and Kator still refuses them.
   - Accepted risk: text in untrusted media, such as a transcript, could make the agent put project text in a search. Google already receives that text as the model provider. Settings says that Antigravity can search the web without asking.

## Delivery Sequence

1. **ADR & Spec:** This document and [ACP Agent Provider Specification](acp-agent-providers.md).
2. **Provider descriptor refactor (Done):** Exhaustive per-provider descriptors in `apps/server/src/agent/provider-descriptors.ts` (no behavior change to Codex/Claude).
3. **`AcpAgentProvider` + hermetic fake-ACP CI suite (Done):** `apps/server/src/agent/acp-provider.ts` and `acp-provider.test.ts`.
4. **Protocol & handshake spikes (Done):** Recorded in [acp-spikes-2026-12-23.md](evidence/acp-spikes-2026-12-23.md) for `opencode v2.6.7` and `agy v1.6.3`.
5. **OpenCode & Antigravity experimental integration:** Register behind an experimental flag with MCP stdio injection, dynamic model discovery (`session/new.configOptions` / `models.availableModels`), Job-Object process supervision, egress audit, and Settings UI rows.
