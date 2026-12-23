# ACP Provider Feasibility Spikes — 2026-12-23

- **Related:** [ADR-P1-ACP](../adr-p1-acp-providers.md), [ACP Agent Provider Specification](../acp-agent-providers.md)
- **Host:** Windows (`Node.js v22.21.1`)
- **Scope:** Isolated, zero-spend protocol & containment probes (no `session/prompt` / LLM calls executed).

## Spike A — OpenCode (`opencode v2.6.7`)

- **Binary:** `C:\Users\David\.bun\bin\opencode.exe` (`opencode v2.6.7`)
- **CLI probe:** `opencode acp --help` succeeded (documents `--login` flag).
- **Isolated handshake probe:** Launched `opencode acp` in a fresh temporary `cwd` with `USERPROFILE`, `HOME`, `APPDATA`, `LOCALAPPDATA`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_CACHE_HOME`, `TEMP`, and `TMP` all redirected to the temp directory, and `OPENCODE_CONFIG` pointing to `{ "permission": { "*": "deny" }, "autoupdate": false, "share": "disabled" }`.
- **Observed results:**
  - `initialize` (`protocolVersion: 1`, `clientCapabilities: {}`) succeeded and returned `agentInfo: { name: "OpenCode", version: "2.6.7" }`, `sessionCapabilities.resume: {}`, `promptCapabilities.image: true`, and `authMethods: [{ id: "opencode-login", description: "Run \`opencode auth login\` in the terminal" }]`.
  - `session/new` (`cwd: <isolated-work>`, `mcpServers: []`) succeeded and returned `sessionId` plus `configOptions` (`id: "model"`, `category: "model"`, `type: "select"`), confirming that dynamic model discovery comes from `session/new.configOptions` rather than `initialize`.
  - Closing `stdin` terminated `opencode.exe` cleanly with exit code `0`.
- **Windows-specific finding:** Because `opencode.exe` is a Bun single-file executable, it extracts a `.bun-*.node` native addon into `TEMP` at startup. Immediate synchronous `fs.rmSync` on `exit` hit `EPERM` (`unlink`) on that `.node` file; sandbox cleanup on Windows must tolerate brief post-exit handle release (retry/backoff + startup orphan cleanup).
- **Windows AppContainer (`kator-provider-sandbox.exe`) probe:**
  - Granting `rx` only to `C:\Users\David\.bun\bin` caused the Bun shim `opencode.exe` to exit with code `255` (`Bun failed to remap this bin to its proper location within node_modules`).
  - Resolving the real binary (`C:\Users\David\.bun\install\global\node_modules\@opencode\cli\bin\opencode.exe`) and granting `rx` to its directory allowed `initialize` to **succeed** inside AppContainer (`protocolVersion: 1`, `agentCapabilities`, `authMethods`), with clean exit code `0`.
  - However, `session/new` inside AppContainer failed with `{"code": -32603, "message": "Internal error: Internal service failure", "data": {"errorName": "ClientError"}}` (likely internal loopback/service initialization blocked by AppContainer's `internetClient`-only capability set or missing isolated auth state).
- **Remaining before experimental registration:** Capture `--print-logs` / `--log-level debug` for the `ClientError` inside AppContainer to determine whether `opencode acp` requires loopback (`127.0.0.1`) or an isolated `auth.json`, then verify Kator's named-pipe MCP bridge and built-in tool denial.

## Spike B — Google Antigravity (`agy`)

- **Binary:** `C:\Users\David\AppData\Local\agy\bin\agy.exe` (`1.6.3`, installed via `https://antigravity.google/cli/install.ps1`)
- **Isolated handshake probe (outside AppContainer):** Launched `agy acp --disable-telemetry` in a fresh temporary `cwd` with `USERPROFILE`, `HOME`, `APPDATA`, `LOCALAPPDATA`, `TEMP`, and `TMP` all redirected to the temp directory (normal user token).
  - `initialize` (`protocolVersion: 1`, `clientCapabilities: {}`) succeeded and advertised `mcpCapabilities`, `auth.logout`, and `_meta.antigravity` (`turnUsage`, `systemPrompt.append`, `tier`).
  - `session/new` (`cwd: <isolated-work>`, `mcpServers: []`) succeeded, authenticating via the host OS keyring (Windows Credential Manager) even with redirected `USERPROFILE`, and returned `sessionId` plus `models.availableModels` (`gemini-4-neon-*`, `gemini-4-carbon-*`, `gemini-helium-*`, etc.) and an initial `usage_update` notification.
  - Closing `stdin` terminated `agy.exe` cleanly with exit code `0`, and temp cleanup succeeded without `EPERM`.
- **Windows AppContainer (`kator-provider-sandbox.exe`) probe:**
  - `initialize` (`protocolVersion: 1`, `clientCapabilities: {}`) **succeeded** inside AppContainer.
  - `session/new` **failed with `{"code": -32000, "message": "Authentication required"}`** and exited cleanly (`0`).
  - **Finding (Go/No-Go — Blocker B2 Confirmed):** Windows AppContainer blocks `agy.exe` from accessing the host Windows Credential Manager keyring. Signed-in `agy acp` **cannot** authenticate inside Kator's current AppContainer without either an explicit opt-in `GEMINI_API_KEY` path (if supported by `agy acp`) or weakening containment (prohibited by [ADR-P1-ACP](../adr-p1-acp-providers.md)).
- **Decision:** Keep Antigravity (`agy`) **held / unsupported** for Windows AppContainer sign-in per ADR-P1-ACP.
