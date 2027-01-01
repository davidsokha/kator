# Kator Agent Provider Specification — OpenCode & Antigravity (ACP + Compliance)

| Metadata Attribute | Specification Detail |
| :--- | :--- |
| **Status** | Revised Draft (pending [ADR-P1-ACP](adr-p1-acp-providers.md) & feasibility spikes) |
| **Date** | December 23, 2026 |
| **Scope** | Node.js 22 sidecar (`apps/server/src/agent/`) + Job-Object process supervision + Settings UI (`apps/web/`) |
| **Track** | Post-Phase 0 / parallel experimental track (does not alter Gate 6) |

---

## 1. Overview & Goals

Kator (កាត់ត) is an open-source (MIT), local-first, human-controlled agentic video editor. The Node.js 22 (`>=22.18.0 <23`) TypeScript server remains the sole authoritative writer of `project.json`, `film.html`, Git revision history, project SQLite databases, and recovery journals. Kator currently supports Codex App Server and Claude Code CLI behind `ProviderAdapter`.

This specification defines how to add **OpenCode** (`opencode`) and **Google Antigravity** (`agy`) as optional, user-installed agent providers:

- **Unified ACP Transport:** Implement a single turn-based Agent Client Protocol (ACP) adapter (`AcpAgentProvider`) over stdio JSON-RPC 2.0 for both CLIs.
- **Fail-Closed Containment:** Run CLIs in Kator's isolated per-session `sandboxRuntimeDir` with zero filesystem write access to the canonical `.kator` project, no advertised ACP `fs`/`terminal` capabilities, and verified denial of built-in tools.
- **Canonical Mutation Boundary:** Route all project edits exclusively through Kator's scoped MCP tools (`propose_revision`, `assemble_rough_cut`) into `ProposalRecord` human review.
- **Terms of Service & Privacy Compliance:** Respect vendor ToS, disable optional telemetry where supported, audit outbound egress, and never bundle or patch third-party binaries.
- **Zero-Dependency Binary Footprint:** Rely solely on user-installed `opencode` and `agy` executables.

---

## 2. Explicit Non-Goals & Prohibited Behaviors

- **No Credential Extraction or Scraping:** Never extract, parse, log, or forward OAuth tokens, cookies, or keyring secrets belonging to Antigravity or OpenCode. Never integrate unofficial token-scraping plugins (e.g., `opencode-antigravity-auth`).
- **No Binary Forking or Bundling:** Never distribute modified, patched, repackaged, or wrapped `agy` or `opencode` binaries inside Kator's bundle or installer.
- **No Raw Inference Proxies:** Never use `agy` as a tool-free LLM proxy (including excluding `agy` from Kator's `runTextTranslationTurn` / dubbing translation path unless Google explicitly permits it).
- **No Multi-Account Relays:** Never implement account cycling, credential pooling, or multi-tenant credential brokers.
- **No Approval Bypasses (No UI Toggle):** Permanently block `--dangerously-skip-permissions`, OpenCode `--auto`, `agy --mode accept-edits` / `auto`, ACP mode escalations, and `allow_always` responses. Never expose an advanced toggle to re-enable them.
- **No v1 Headless/Daemon/SDK Transports:** Secondary headless CLI modes, `opencode serve`, and `@opencode/sdk` (in-process, uncontained) are out of scope for v1.

---

## 3. Compliance, Privacy & Account-Safety

### 3.1 Google Antigravity (`agy`)
- **Permitted:** Running unmodified `agy acp` over stdio JSON-RPC, configuring Kator's MCP server via ACP session setup, and passing `--disable-telemetry`.
- **Prohibited:** Consuming Antigravity tokens outside the official runtime, binary modification, raw LLM proxying, or seat multiplexing.
- **Enforcement & Region:** Violations can suspend Antigravity access (with an appeal path, without affecting broader Google account services). Cambodia is on Google's supported-region list.
- **Models:** Discover available models dynamically from ACP session configuration options rather than hardcoding model lists or assuming partner-model restrictions.

### 3.2 OpenCode
- **Standard Authentication:** Provider API keys or official sign-in inside OpenCode.
- **Google AI Ultra Pilot Notice:** OpenCode's Google AI Ultra sign-in is a Google pilot governed by Unpaid Services Terms (Google may log and review prompts, code, and responses). Kator must surface this clearly rather than presenting it as standard paid-tier privacy.
- **Upstream Provider Visibility:** Because "OpenCode" is a multi-provider harness, Kator's UI must display the active upstream model/provider so users know where approved context is sent.
- **Ban Trap:** Unofficial Antigravity OAuth plugins violate Google and OpenCode terms and are explicitly warned against.

### 3.3 Egress Audit Requirement
Because Windows AppContainer does not restrict outbound internet destinations, an egress audit (telemetry, update checks, session sharing, and model-catalog requests) is required under [PRIVACY.md](../PRIVACY.md) before enabling either provider outside an experimental flag.

---

## 4. Architecture & Provider Design

### 4.1 Exhaustive Provider Descriptors (Prerequisite)
Before adding `opencode` or `antigravity` to `ProviderKind`, refactor existing binary-branch assumptions (`sandbox.ts`, `launcher-providers.ts`, `cli-runner.ts`, `provider-catalog.ts`, `provider-adapter.ts`) into exhaustive per-provider descriptors so new providers never inherit Claude defaults (e.g., `ANTHROPIC_API_KEY`, `.claude` mounts, or Claude install paths).

### 4.2 Turn-Based `AcpAgentProvider`
`AcpAgentProvider` implements Kator's existing `ProviderAdapter` (`runTurn` / `resumeTurn`) with one isolated subprocess per turn in v1:

1. **Isolated Spawn & ACP `cwd`:** Spawn the unmodified executable inside `sandboxRuntimeDir` and pass that same isolated directory as ACP `session/new.cwd`. Never pass the canonical `.kator` project directory or `additionalDirectories`.
2. **Capabilities & MCP Injection:**
   - Advertise **no** ACP `fs` or `terminal` client capabilities.
   - Pass Kator's scoped MCP server via `session/new.mcpServers` (stdio transport). Never mutate user configuration with `opencode mcp add` or `agy mcp`.
   - Ensure the Windows AppContainer named-pipe MCP bridge supports reconnects (or per-turn fresh pipes) and grants Node access for the MCP relay to the new providers as well as `claude`.
3. **Turn Flow:** `initialize` → `session/new` (or `session/resume`) → `session/prompt` → stream normalized Kator UI delta events → exit cleanly.
4. **Tool & Permission Gating:**
   - Approve **only** Kator's own MCP tools, by whole name, with the offered `allow_once` option. Refuse every other request with `reject_once`, or `cancelled` when no suitable option is offered. There is no auto-approve setting ([ADR item 7](adr-p1-acp-providers.md#decision)).
   - Never send `allow_always`. All persistent project edits still end in `propose_revision` or `assemble_rough_cut`, producing a `ProposalRecord` for Kator's human Before/After review.
5. **Resource Bounds & Cancellation:**
   - Enforce `ProviderRuntimePolicy` bounds (`executionTimeoutMs`, `maxStdoutBytes`, `maxStderrBytes`, `maxLineBytes`). A turn may run for 15 minutes by default, or 30 when it starts on an empty timeline.
   - On cancel or shutdown: send ACP `session/cancel`, wait briefly, close `stdin`, and kill the full process tree (Windows Job Object / POSIX `-pgid`) so zero orphan processes remain.
6. **Usage:** Tokens come from the optional `usage` of the `session/prompt` response, and cost from `usage_update`. That cost is for the whole conversation, so it is recorded for the first turn only. Zero counts as unavailable, because subscriptions report it too. Kator does not read the agent's own database or credentials for usage.
7. **Diagnostics & Redaction:**
   - Never pipe raw `stderr` into persistent logs or store/display chain-of-thought. Keep a bounded in-memory `stderr` tail and record only allowlisted error codes per [docs/10-telemetry-diagnostics.md](10-telemetry-diagnostics.md).

---

## 5. Built-In Tool Denial & Preflight Probes

### 5.1 Fail-Closed Built-In Tool Denial
Because ACP permission prompts are optional and OpenCode defaults to `* -> allow` (dropping invalid policy statements with only a warning), Kator must:
- Generate an isolated provider config per session that denies built-in file, shell, web, subagent, plugin, hook, and external MCP tools by default.
- Run a startup/preflight self-check verifying that built-in read, write, shell, web, subagent, and plugin attempts are actually refused. If any succeeds, refuse to register the provider. Exception: Antigravity's web search and subagents are allowed ([ADR-P1-ACP](adr-p1-acp-providers.md), decision 8).

### 5.2 Preflight Diagnostics
- **Binary Resolution:** Resolve from `PATH` or an environment-variable override (with Windows shim-to-`.exe` resolution). Do **not** accept arbitrary executable paths over HTTP from Settings in v1 (native file-picker grants may be added later under ADR-D01).
- **Protocol & Auth Probe:** Verify ACP support, protocol version, capabilities, and authentication state separately (do not treat `acp --help` alone as readiness). Use a cold-start-safe timeout consistent with Kator's existing 4–6 s probes rather than 2.5 s.
- **Non-Interactive Auth Remediation:** Never hang waiting for interactive terminal input. On unauthenticated exit, terminate and show actionable terminal instructions (`agy acp --login` or `opencode auth login`).
- **Model Discovery:** Read available models from ACP session configuration options (handling unauthenticated/pre-session states honestly as unavailable).

---

## 6. Execution Model, Process Supervision & Credential Handling

Following T3 Code's local-CLI model ([ADR-P1-ACP](adr-p1-acp-providers.md), [acp-spikes-2026-12-23.md](evidence/acp-spikes-2026-12-23.md)):

- **Direct Supervised Spawn (No Outer AppContainer):** User-installed `opencode` and `agy` run directly under the user's normal OS account—never wrapped in an outer Windows AppContainer—inside a kill-on-close Windows Job Object (or POSIX `-pgid` process group) so turn cancellation or crashes leave zero orphan processes.
- **Zero Credential Touching:** Kator never reads, copies, stages, or logs provider credentials. `agy` authenticates natively via Windows Credential Manager; `opencode` uses its own sign-in directly.
- **Protocol & Config Containment:**
  - Spawn in an isolated per-session scratch `cwd` (never `.kator` or original media) and pass that same scratch path as ACP `session/new.cwd`.
  - Advertise no ACP `fs` or `terminal` client capabilities.
  - Pass deny-all built-in tool configuration (`OPENCODE_CONFIG` with `permission: { '*': 'deny' }` and `ask` for each Kator tool by name, as OpenCode hides denied tools from the model; `autoupdate: false`, `share: 'disabled'`; `agy acp --disable-telemetry --include-default-customizations=false`).
  - Auto-approve only exact Kator MCP tools (`allow_once`) and reject all other permission requests.
- **Windows Temp Cleanup:** Because Bun-compiled `opencode.exe` extracts a `.bun-*.node` addon into `TEMP` whose handle can linger briefly on exit, Kator uses retry/backoff cleanup (`maxRetries` + `retryDelay`) and startup orphan cleanup.
- **Transparent UI Disclosure:** Settings clearly notes that user-installed ACP CLIs run under the user's normal account with Kator's tool/config restrictions rather than an OS-level AppContainer filesystem sandbox.

---

## 7. Settings UI & Localization

Follow [BRAND.md](../BRAND.md) and [docs/09-ux-ui-guidelines.md](09-ux-ui-guidelines.md):

- **Layout:** Add OpenCode and Antigravity as rows inside the existing **Settings → Providers** section (not separate decorative cards). Record third-party provider logo provenance in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).
- **Status Badges:** Use Kator's shared `StatusBadge` / `Chip` primitives with semantic status tokens (`success`, `warning`, `danger`, `info`) plus icons/labels. **Never use Lime `#D3EF8D`** (reserved strictly for the Export action and brand mark).
  - `Not Installed` (neutral/subtle)
  - `Installed — ACP Ready` (semantic `success`)
  - `ACP Unsupported` (semantic `warning`)
  - `Auth Required` (semantic `danger`)
- **Action Controls:** Manual "Test Connection" action and explicit upstream provider/model display. No arbitrary executable path text input in v1.
- **Localized Notices (EN / KM — native Khmer review required for all notices, statuses, and errors):**
  - *Antigravity (EN):* "Kator runs your installed, unmodified `agy` CLI over ACP and never reads or stores your Google credentials."
  - *Antigravity (KM):* "Kator ដំណើរការ CLI `agy` ដើមដែលបានដំឡើងតាមរយៈ ACP ហើយមិនដែលអាន ឬរក្សាទុកព័ត៌មានសម្ងាត់ Google របស់អ្នកឡើយ។"
  - *OpenCode (EN):* "Use API keys or official sign-in inside OpenCode. Note that OpenCode's Google AI Ultra sign-in is a Google pilot under Unpaid Services Terms. Avoid unofficial Antigravity OAuth plugins, which violate Google's Terms of Service."
  - *OpenCode (KM):* "ប្រើកូនសោ API ឬការចូលគណនីផ្លូវការក្នុង OpenCode។ សូមចំណាំថាការចូល Google AI Ultra ក្នុង OpenCode គឺជាកម្មវិធីសាកល្បងក្រោមលក្ខខណ្ឌសេវាកម្មមិនគិតថ្លៃរបស់ Google។ ជៀសវាងកម្មវិធីជំនួយ Antigravity OAuth ក្រៅផ្លូវការ ដែលបំពានលក្ខខណ្ឌប្រើប្រាស់របស់ Google។"

---

## 8. Implementation Sequence

1. **ADR & Spec Approval:** Accept [ADR-P1-ACP](adr-p1-acp-providers.md).
2. **Isolated Spikes:** Verify OpenCode containment/credentials/pipe reconnects and Antigravity OS keyring + tool denial.
3. **Provider Descriptor Refactor:** Replace implicit "not Codex ⇒ Claude" branches with exhaustive descriptors (no behavior change).
4. **Core `AcpAgentProvider` + Fake ACP CI Suite:** Implement JSON-RPC 2.0 framing, bounds, cancellation, and hermetic Linux/Windows CI tests.
5. **OpenCode Integration:** Ship Windows first behind an experimental flag, with egress audit and Settings UI rows.
6. **Antigravity Integration:** Ship only if its keyring/containment spike passes; keep excluded from translation/dubbing.

---

## 9. Acceptance Criteria

- **Write & Tool Containment:** Built-in read, write, shell, web, subagent, and plugin attempts are refused, except Antigravity's web search and subagents (ADR-P1-ACP, decision 8); the canonical `.kator` project remains byte-identical until human approval of a `ProposalRecord`.
- **Path Isolation:** ACP `cwd` can never be, or be inside, the canonical project directory.
- **Revision & Lock Integrity:** Stale revisions and locked tracks/clips/properties are rejected through the ACP path.
- **Zero Secret Leakage:** Secret canaries never appear in logs, session events, or diagnostic exports; user CLI configs remain unchanged after a run.
- **Process & Cleanup Hygiene:** Cancel, timeout, helper crash, and server crash leave zero orphan processes; any leftover ACL grants or staged files are cleaned on next start.
- **Protocol Hardening:** Malformed, oversized, duplicate, and out-of-order JSON-RPC frames fail safely without crashing the server.
- **Zero Footprint Increase:** Installer payload size is unchanged.
- **Hermetic CI:** Routine CI passes against the fake ACP agent; live provider runs require explicit authorization and budget.
