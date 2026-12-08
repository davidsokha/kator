# Gate 3 — Claude Code native integration

**Status:** All nine acceptance checks passed with live authenticated inference on 2026-12-08 (`claude-opus-5-5`, medium effort, the owner's own claude.ai sign-in, contained). Claude Code is Kator's first validated provider. Commercial Terms acceptance remains a **release requirement** (section 8).

Installed runtime: Claude Code `2.1.339`, an unmodified native ELF. Selected model and effort: `claude-opus-5-5` at `medium`.

## 1. Permitted authentication and integration path

Source: [Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) and [authentication](https://code.claude.com/docs/en/authentication). This is a record of the published conditions, not a legal opinion.

| Route | Finding |
| --- | --- |
| User signs in to the unmodified Claude Code binary with their own subscription | Permitted. The documentation states that nothing prevents "an end user from signing in to the unmodified Claude Code binary with their own Claude subscription." Sign-in "must complete through Anthropic's own flow". Developers "may not collect, store, or intermediate Claude.ai credentials or session tokens." |
| Running Claude Code in a product | Requires "agreeing to our Commercial Terms of Service" and meeting these conditions: the binary is not modified, there is no payment, resale or intermediation of usage, and each end user authenticates with their own credentials. Product naming must not use the Claude Code or Anthropic names or logos. **Owner decision pending.** |
| Agent SDK with subscription login | **Not permitted for third-party products.** Products "including those using the Agent SDK, should use API key authentication." Anthropic does not permit routing requests "through Free, Pro, Max, or Ultra plan credentials on behalf of their users." |
| `--bare` | Never reads OAuth credentials or the keychain, so it cannot use a subscription. The Gate 3 Claude test configuration no longer uses it (see section 4). The application adapter no longer uses it either (section 9). |

Conclusion: use the **unmodified streaming CLI**. Do not use the Agent SDK. Kator preserves the CLI's own sign-in methods. Users can choose a claude.ai subscription or a Console account through `claude auth login`. Kator does not require an API key and never falls back to API billing.

## 2. Reference: pinned T3 Code adapter

`ClaudeAdapterV2.ts` at `t3code@d6af543` uses the Agent SDK `query()` with `pathToClaudeCodeExecutable` set to the installed binary. Thread identity comes from `sessionId` for new threads and `resume` for existing threads. Cancellation uses `interrupt()`. Tools arrive through `mcpServers`, with `tools`, `canUseTool` and `effort` options. The SDK drives the CLI over an internal stdio control channel. Kator uses no SDK package and none of that internal channel.

## 3. Protocol choice: documented MCP, not the SDK control channel

Both routes were tested offline against the same fixture and checks.

| | SDK stdio control channel | Documented `--mcp-config` stdio server |
| --- | --- | --- |
| Interface status | Agent SDK wire contract, not documented for direct use | Documented CLI flags and standard MCP |
| Tool round trip, multi-turn, resume | Passed | Passed |
| Cancellation | `interrupt` control request | `SIGINT` to the CLI produces `result.subtype = error_during_execution`, exit 0 |
| Extra pieces | None | `kator-mcp-relay.mjs`, about 10 lines with no tool logic, plus a Kator Unix socket |
| Upgrade risk | Higher | Lower |

No functional limitation was found on the documented route, so **Kator uses it**. The control-channel probe was replaced, and the final evidence records zero control frames.

## 4. Mapping onto Kator's existing adapter contract

| Kator contract (`provider-adapter.ts`) | Claude Code, documented interfaces |
| --- | --- |
| `threadId` / `providerSessionRef` | `--session-id <uuid>` assigned by Kator. Every `result` frame returns the same `session_id`. |
| `runTurn` / multi-turn | One `-p --input-format stream-json --output-format stream-json` process per session. Each turn is a `{"type":"user"}` line, and the turn ends at the next `{"type":"result"}`. |
| `emitEvent` streaming | `--include-partial-messages` emits `stream_event` deltas, plus `assistant`, `user` and `result` frames. |
| `callTool` (Kator authority) | `--mcp-config` starts `node kator-mcp-relay.mjs <socket>`. The relay forwards JSON-RPC to Kator's socket (`apps/server/src/agent/claude-mcp-socket.ts`, mode `0600`). Kator answers `initialize`, `tools/list` and `tools/call` and dispatches to `ScopedProjectToolRouter`. The provider receives no project path. |
| Tool surface | `--tools ""`, `--strict-mcp-config`, `--allowedTools mcp__kator__get_project_summary,mcp__kator__propose_revision`, `--permission-mode dontAsk`, and `ENABLE_TOOL_SEARCH=false` to remove `DeferredToolPlaceholder`. |
| Approval | `propose_revision` only stages a proposal. Approval stays in Kator (`approveProposal`). |
| `signal` (cancellation) | `SIGINT` to the CLI, sent with `docker kill --signal INT` in the harness. |
| `resumeTurn` / `supportsNativeResume` | A new process with `--resume <session_id>`. MCP reconnects through the relay. |
| Model and effort | `--model claude-opus-5-5 --effort medium`. Observed in every outgoing request as `model` and `output_config.effort`. |

**Contained live configuration** (`provider-entrypoint.sh` `claude-profile` mode):

- The unmodified binary runs read-only behind the existing restricted gateway, with no `--bare`.
- The `kator-gate3-claude-native` volume serves as `CLAUDE_CONFIG_DIR`. Claude Code owns the credentials there, and Kator never reads them.
- The entrypoint runs `env -i`, so no API-key variables reach Claude. It also sets `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`.
- The container runs as the host uid so the relay can reach the `0600` socket.
- Before sign-in, the contained status check reported `loggedIn: false` and `authMethod: none`. This confirms there is no inherited credential and no silent API fallback.

### What is validated and what is not

The nine checks validate the **native acceptance path**: `claude-native-acceptance.test.ts`, `claude-mcp-socket.ts`, `kator-mcp-relay.mjs` and the harness container. They prove that the documented interfaces support Kator's contract end to end.

They did not validate the application adapter, which was then still the legacy one-shot route. Section 9 records its replacement by the native route, with offline evidence. The live application path passed for both providers on 2026-12-08.

## 5. Offline evidence

- **Probe** (`tests/gate-3-harness/probe-claude-stream.mjs`) ran with `--network none`, a read-only root, uid 10001 and no capabilities. Every request declared exactly one tool, `mcp__kator__get_project_summary`. Kator received one `tools/call` through the relay, and its result reached the model. A second turn, `SIGINT` cancellation with no tool calls, and `--resume` with history intact all passed. The run had zero control frames and no leftover containers. See [evidence](evidence/gate-3/claude-stream-preflight.json).
- **Acceptance test with a real synthetic composition** (`apps/server/src/claude-native-acceptance.test.ts`, `KATOR_CLAUDE_OFFLINE=1`): each CLI process ran in its own network-disabled container with a loopback fixture. The fixture called only tools that the request declared. See [evidence](evidence/gate-3/claude-native-offline-acceptance.json).
  - Turn 1 called `get_project_summary`, then `propose_revision`, through `ScopedProjectToolRouter`. The proposal was `reviewable`, and the composition was byte-identical before approval.
  - Explicit approval produced exactly the reference composition, computed by applying the same trim through the same validated path.
  - The project was reopened, and `--resume` continued the same session in a new container, which called `get_project_summary`.
  - `SIGINT` during the next turn produced `error_during_execution` and exit 0. No proposal was made and the composition was unchanged.
  - The original media hash was unchanged, the session ID stayed stable, and no containers remained.
  - The read-only mode made one `get_project_summary` call and left the composition unchanged.
- **MCP socket unit tests:** six tests cover correlated replies, rejecting undeclared tools and malformed arguments without dispatching them, notifications, parse errors, request ordering, `0600` permissions and oversized lines.

`total_cost_usd` in the offline evidence is the CLI's estimate from fixture token counts, not a charge.

## 6. The nine acceptance checks for Claude

Live runs used the contained profile after the owner's native sign-in, with no retries. See [live evidence](evidence/gate-3/claude-native-live-acceptance.json).

| Check | Offline (fixture model) | Live |
| --- | --- | --- |
| Detect existing provider-managed authentication without extracting credentials | Passed | **Passed**: `loggedIn: true`, `authMethod: claude.ai`, and Kator read status fields only |
| Start a native conversation | Passed | **Passed**: Kator-assigned session ID, stable across all turns |
| Stream conversation events into Kator | Passed | **Passed**: 149 `stream_event` frames in the editing run |
| Invoke a real Kator read-only tool during the turn | Passed | **Passed**: `get_project_summary` through `ScopedProjectToolRouter` |
| Invoke a tool that stages an editing proposal | Passed | **Passed**: `propose_revision` staged a `reviewable` trim of 0–90 at 30 fps |
| Apply changes only after explicit user approval | Passed | **Passed**: composition byte-identical before approval, and the approved result exactly matches the reference |
| Continue the same native conversation across multiple turns | Passed | **Passed**: the resumed turn continued the same session |
| Resume the conversation after reopening the project | Passed | **Passed**: project reopened, then `--resume` in a new container |
| Handle cancellation and runtime failure without unintended changes | Passed | **Passed**: `SIGINT` produced `error_during_execution` and exit 0, with no tool call and the composition unchanged |

In both live runs the original media hash was unchanged and no containers remained. The read-only turn took 3.1 s. The three-turn editing run took 13.8 s, with 424, 335 and 0 output tokens. Most input came from the prompt cache. The CLI's `total_cost_usd` is its own estimate. The runs used the owner's subscription, so Kator incurred no API charge. Model and effort are the requested values. The CLI does not report its effective settings separately.

## 7. Reproducing the live runs

From the repository root, in an interactive terminal for the login step:

```sh
node tests/gate-3-harness/verify-restricted-egress.mjs --claude-native-login
node tests/gate-3-harness/verify-restricted-egress.mjs --claude-native-status
node tests/gate-3-harness/verify-restricted-egress.mjs --claude-native-read
node tests/gate-3-harness/verify-restricted-egress.mjs --claude-native-edit
```

Kator makes no automatic retries, model changes or effort escalation. A usage-limit error is recorded as a failed turn and never triggers API billing.

## 8. Release requirement: Anthropic Commercial Terms

Anthropic states that "preinstalling or running Claude Code in your products or services … requires agreeing to our Commercial Terms of Service". The owner treated the Gate 3 runs as personal use of their own installed Claude Code and subscription on their own machine. That is the same user-facing model T3 Code documents ("drives your Claude Code installation, login"), and T3 Code does not ask its users to accept Commercial Terms. Before Kator ships Claude support, the owner must accept the Commercial Terms or obtain clarification from Anthropic. This is not legal advice.

## 9. Application integration

Both application adapters now use the validated native routes. They run through `ProviderAdapter` and `AgentSessionManager`, with no new provider infrastructure.

- **`ClaudeCliAdapter`:**
  - Runs one stream-json process per turn. Kator assigns the session with `--session-id <uuid>` and continues it with `--resume`.
  - Kator's tools (`get_project_summary`, `find_shots`, `propose_revision`) are served over `--mcp-config` through a relay that Kator writes read-only for each turn.
  - Built-in tools are off (`--tools ""`) and the permission mode is `dontAsk`. There is no `--bare` and no `--json-schema`.
- **`CodexCliAdapter`:**
  - Runs `codex app-server --stdio` with shell, unified exec and apps disabled.
  - Threads are read-only with approvals off. Kator's tools are dynamic tools, dispatched to Kator through `item/tool/call`.
  - Threads continue with `thread/resume`. The code-mode host binary is mounted when present.
- **Staging:** `propose_revision` goes through the session's permission prompt, then the scoped router. At most one proposal is staged per turn. Approval stays in `approveProposal`.
- **Sign-in policy:** with a provider profile volume (`ProviderDockerRuntime.profileVolumes`), live execution needs no API key, and Kator refuses to forward one. Codex additionally refuses any account that is not ChatGPT. API-key mode remains an explicit opt-in.
- **Resume:** the adapters claim resumability only when the conversation store persists: the profile volume in Docker, or a Kator-owned per-session directory outside Docker. Fixture and API-key Docker runs report resume as unsupported.
- **Cancellation:** stops the process group, which is the existing tested path.
- **Usage:** Codex reports thread totals, which on a resumed thread include earlier turns.

**Evidence ([native app offline](evidence/gate-3/native-app-offline.json)):** `verify-offline-app.mjs` ran with the real `codex-cli 0.174.0` and `2.1.339 (Claude Code)` binaries against the offline fixture on an internal bridge:

- Each provider called `get_project_summary`, then staged `propose_revision` through the permission prompt.
- The proposal was reviewable, and approval produced the expected trim.
- The failure, cancellation and timeout cases ended cleanly with no proposal and no remaining container.
- Resume was correctly refused, and the originals were unchanged after reopening.

Hermetic tests cover native resume through `AgentSessionManager`, a declined permission, a refused undeclared tool, blocked Codex item types, cancellation of child processes, and output and time bounds.

**Live application path ([evidence](evidence/gate-3/native-app-live.json)):** with owner approval, `verify-restricted-egress.mjs --native-app=codex,claude` ran once on 2026-12-08 (commit `eb4852b`). It ran `SessionManager` with the real adapters against each provider's signed-in profile volume behind the gateway, with no API key. Codex (`gpt-6.2-sol`, low) and Claude (`claude-opus-5-5`, medium) each staged a reviewable proposal behind the permission prompt. Approval applied it, and each conversation then resumed natively. Originals were unchanged, and reopening the project found the final revision. Claude's input-token figure in that run omitted cached tokens, so the evidence records it as unavailable (`null`); the adapter now counts them. Production containment and the editor UI remain separate work.
