# Gate 3 — Claude Code native integration preflight

**Status:** Offline preflight passed. Authenticated inference has not run. Claude compatibility remains a separately tracked Gate 3 outcome and does not block the Codex path in PR #10.

Installed runtime: Claude Code `2.1.339`, an unmodified native ELF. Selected model and effort: `claude-opus-5-5` at `medium`.

## 1. Permitted authentication and integration path

Source: [Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) and [authentication](https://code.claude.com/docs/en/authentication). This is a record of the published conditions, not a legal opinion.

| Route | Finding |
| --- | --- |
| User signs in to the unmodified Claude Code binary with their own subscription | Permitted. The documentation states that nothing prevents "an end user from signing in to the unmodified Claude Code binary with their own Claude subscription." Sign-in "must complete through Anthropic's own flow". Developers "may not collect, store, or intermediate Claude.ai credentials or session tokens." |
| Running Claude Code in a product | Requires "agreeing to our Commercial Terms of Service" and meeting these conditions: the binary is not modified, there is no payment, resale or intermediation of usage, and each end user authenticates with their own credentials. Product naming must not use the Claude Code or Anthropic names or logos. **Owner decision pending.** |
| Agent SDK with subscription login | **Not permitted for third-party products.** Products "including those using the Agent SDK, should use API key authentication." Anthropic does not permit routing requests "through Free, Pro, Max, or Ultra plan credentials on behalf of their users." |
| `--bare` | Never reads OAuth credentials or the keychain, so it cannot use a subscription. The current `claude-adapter.ts` one-shot path passes `--bare` under the Docker runtime, so that path is API-key-only. |

Conclusion: use the **unmodified streaming CLI** with the user's own native sign-in. Do not use the Agent SDK. API-key mode remains an optional, explicit choice and is never a fallback.

## 2. Reference: pinned T3 Code adapter

`ClaudeAdapterV2.ts` at `t3code@d6af543` uses the Agent SDK `query()` with `pathToClaudeCodeExecutable` set to the installed binary. Thread identity comes from `sessionId` for new threads and `resume` for existing threads. Cancellation uses `interrupt()`. Tools arrive through `mcpServers`, with `tools`, `canUseTool` and `effort` options. The SDK runs the CLI with `--output-format stream-json --verbose --input-format stream-json` and exchanges `control_request` and `control_response` frames over the same stdio.

Kator reproduces only the subset it needs and imports no SDK package. This keeps the binary unmodified and avoids the SDK subscription restriction.

## 3. Mapping onto Kator's existing adapter contract

| Kator contract (`provider-adapter.ts`) | Claude Code stream-json |
| --- | --- |
| `threadId` / `providerSessionRef` | `--session-id <uuid>` assigned by Kator. Every `result` frame returns the same `session_id`. |
| `runTurn` / multi-turn | One long-lived `-p --input-format stream-json` process per session. Each turn is a `{"type":"user"}` line, and the turn ends at the next `{"type":"result"}`. |
| `emitEvent` streaming | `--include-partial-messages` emits `stream_event` deltas, plus `assistant`, `user` and `result` frames. |
| `callTool` (Kator authority) | Kator declares `sdkMcpServers: ["kator"]` in the `initialize` control request. The CLI sends MCP `initialize`, `tools/list` and `tools/call` as `mcp_message` control requests, and Kator answers with `{ mcp_response }`. No extra process, socket or gateway is involved. |
| Tool surface | `--tools ""` removes the built-in tools, `--strict-mcp-config` ignores user MCP configuration, `--allowedTools mcp__kator__<tool>` allows only Kator tools, and `--permission-mode dontAsk` denies anything unlisted. `ENABLE_TOOL_SEARCH=false` removes the CLI's `DeferredToolPlaceholder`. |
| `requestPermission` | Unlisted tool use arrives as a `can_use_tool` control request, and Kator denies it. Proposal approval stays in Kator. |
| `signal` (cancellation) | An `{"subtype":"interrupt"}` control request ends the turn with `result.subtype = error_during_execution`. |
| `resumeTurn` / `supportsNativeResume` | Start a new process with `--resume <session_id>`, then repeat `initialize` to reattach the Kator tools. |
| Model and effort | `--model claude-opus-5-5 --effort medium`. Observed in every outgoing request as `model` and `output_config.effort`. |

**Risk:** the stdio control protocol is the Agent SDK's wire contract and is not separately documented for direct use. Pin the CLI version and keep the offline probe as a regression check on each upgrade. The documented alternative, a stdio MCP server through `--mcp-config`, would need a second process plus a relay channel back to Kator. Prefer it only if the control channel becomes unsupported.

## 4. Offline evidence

`tests/gate-3-harness/probe-claude-stream.mjs` ran the unmodified binary in a container with `--network none`, a read-only root, uid 10001, no capabilities and `no-new-privileges`. The model backend was a loopback fixture, and the only credential was a placeholder accepted only by that fixture. See [evidence](evidence/gate-3/claude-stream-preflight.json).

- Every outgoing request declared exactly one tool, `mcp__kator__get_project_summary`. The fixture called only that tool, and only because the request declared it.
- Kator received one MCP `tools/call` over the control channel. Its correlated result reached the model, which returned `fixture-project`.
- A second turn in the same process succeeded on the same session ID.
- An interrupt during a held model stream produced `error_during_execution`, with zero tool calls.
- A new process resumed with `--resume` and reattached the tools. Its request carried the earlier tool result in history.
- No permission prompts occurred and no Claude built-in tools were declared. No containers remained.

The probe's tool reply is fixed. Connecting the same `mcp_message` handler to `ScopedProjectToolRouter` belongs in the authenticated acceptance test, as it does for Codex.

## 5. The nine acceptance checks for Claude

| Check | Offline preflight | Authenticated |
| --- | --- | --- |
| Detect existing provider-managed authentication without extracting credentials | `claude auth status` on the host reports a first-party `claude.ai` sign-in. Kator reads only the status fields. | Pending |
| Start a native conversation | Passed (Kator-assigned session ID) | Pending |
| Stream conversation events into Kator | Passed | Pending |
| Invoke a real Kator read-only tool during the turn | Passed (fixed fixture reply) | Pending |
| Invoke a tool that stages an editing proposal | Not exercised | Pending |
| Apply changes only after explicit user approval | Not exercised (Kator approval path unchanged) | Pending |
| Continue the same native conversation across multiple turns | Passed | Pending |
| Resume the conversation after reopening | Passed (`--resume` in a new process) | Pending |
| Handle cancellation and runtime failure without unintended changes | Cancellation passed | Pending |

## 6. Blockers before authenticated inference

1. **Commercial Terms acceptance:** the owner must confirm Kator meets the published conditions for running Claude Code in a product. No authenticated Claude run until then.
2. **Contained sign-in:** the containment boundary does not inherit the host sign-in. The test option is a dedicated contained profile, signed in by the user through `claude auth login`, Anthropic's own flow. Kator would never read or copy credentials. The CLI's token exchange uses `platform.claude.com` and inference uses `api.anthropic.com`, and the existing gateway already allows both. Browser authorization happens on the user's machine. This remains unverified until a sign-in completes.
3. **Wiring:** connect the `mcp_message` handler to `ScopedProjectToolRouter` and add `propose_revision` to the acceptance test. Then run one read-only turn before any editing turn, as with Codex.
4. **Subscription usage limits** apply per user plan. A limit error must surface as a failed turn and must never trigger fallback to API billing.
