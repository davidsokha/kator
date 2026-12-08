# Gate 3 — Claude Code native integration preflight

**Status:** Offline acceptance passed on a real synthetic composition through documented interfaces only. Authenticated inference has not run. Claude compatibility remains a separately tracked Gate 3 outcome and does not block the Codex path in PR #10.

Installed runtime: Claude Code `2.1.339`, an unmodified native ELF. Selected model and effort: `claude-opus-5-5` at `medium`.

## 1. Permitted authentication and integration path

Source: [Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) and [authentication](https://code.claude.com/docs/en/authentication). This is a record of the published conditions, not a legal opinion.

| Route | Finding |
| --- | --- |
| User signs in to the unmodified Claude Code binary with their own subscription | Permitted. The documentation states that nothing prevents "an end user from signing in to the unmodified Claude Code binary with their own Claude subscription." Sign-in "must complete through Anthropic's own flow". Developers "may not collect, store, or intermediate Claude.ai credentials or session tokens." |
| Running Claude Code in a product | Requires "agreeing to our Commercial Terms of Service" and meeting these conditions: the binary is not modified, there is no payment, resale or intermediation of usage, and each end user authenticates with their own credentials. Product naming must not use the Claude Code or Anthropic names or logos. **Owner decision pending.** |
| Agent SDK with subscription login | **Not permitted for third-party products.** Products "including those using the Agent SDK, should use API key authentication." Anthropic does not permit routing requests "through Free, Pro, Max, or Ultra plan credentials on behalf of their users." |
| `--bare` | Never reads OAuth credentials or the keychain, so it cannot use a subscription. The Gate 3 Claude test configuration no longer uses it (see section 4). `--bare` remains only in the legacy one-shot `claude-adapter.ts` path. That path is the optional API-key mode, and the scope review has already marked it for removal. |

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

| Check | Offline (fixture model, real Kator tools) | Authenticated |
| --- | --- | --- |
| Detect existing provider-managed authentication without extracting credentials | The contained `auth status` reports sanitized fields only. Host: first-party `claude.ai`. | **Passed:** after the owner's native sign-in, the contained profile reports `loggedIn: true`, `authMethod: claude.ai`, `apiProvider: firstParty`. The existing gateway allowlist was enough. |
| Start a native conversation | Passed | Pending |
| Stream conversation events into Kator | Passed | Pending |
| Invoke a real Kator read-only tool during the turn | Passed | Pending |
| Invoke a tool that stages an editing proposal | Passed | Pending |
| Apply changes only after explicit user approval | Passed (exact reference match) | Pending |
| Continue the same native conversation across multiple turns | Passed | Pending |
| Resume the conversation after reopening the project | Passed | Pending |
| Handle cancellation and runtime failure without unintended changes | Passed (`SIGINT`) | Pending |

## 7. Owner steps before authenticated inference

1. **Review and accept Anthropic's Commercial Terms** and confirm the integration conditions. Kator cannot accept them on the owner's behalf.
2. **Native sign-in** in the contained test profile, from an interactive terminal in the repository root:

   ```sh
   node tests/gate-3-harness/verify-restricted-egress.mjs --claude-native-login
   ```

   Follow Claude Code's own prompts and choose any sign-in method it offers. Then confirm with `--claude-native-status`, which prints only `loggedIn`, `authMethod` and `apiProvider`. The gateway currently allows `api.anthropic.com` and `platform.claude.com`. If the CLI needs another sign-in host, the denial will name it, and it will be recorded before any change.

3. **One bounded read-only turn** (`claude-opus-5-5`, medium) runs after both steps and owner approval:

   ```sh
   node tests/gate-3-harness/verify-restricted-egress.mjs --claude-native-read
   ```

   The remaining checks run with `--claude-native-edit` only if the read-only turn passes. Kator makes no automatic retries, model changes or effort escalation. A usage-limit error is recorded as a failed turn and never triggers API billing.
