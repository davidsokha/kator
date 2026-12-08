# Gate 3 provider acceptance

The application launches each provider in a disposable Docker container on a dedicated internal IPv4 bridge. It checks the gateway and the pinned local image before launch. The provider container mounts only its native executable and the sandbox's read-only summaries and schema files. Its root filesystem is read-only, its home is temporary, and it has a private PID namespace. The startup script installs default-deny IPv4 and IPv6 rules, blocks Docker DNS, and drops capabilities before starting the provider. The only external connection permitted from the container is to the gateway. The gateway allows TLS connections to the public IPv4 destinations for the two official provider API hosts.

## Offline checks

1. Run `node tests/gate-3-harness/verify-restricted-egress.mjs`. This builds the images and tests unauthenticated provider reachability and blocked destinations.
2. Set the six variables below, then run `node tests/gate-3-harness/verify-offline-app.mjs`. The runner creates a separate internal bridge and a fixture using synthetic credentials. It uses the application adapters and the same container startup and cleanup path. The fixture emits structured editing proposals, rejects requests or holds them open for cancellation and timeout checks.

| Provider | Native Linux ELF executable | Model | Effort |
| --- | --- | --- | --- |
| Codex | `KATOR_CODEX_BINARY` | `KATOR_CODEX_MODEL` | `KATOR_CODEX_EFFORT` |
| Claude Code | `KATOR_CLAUDE_BINARY` | `KATOR_CLAUDE_MODEL` | `KATOR_CLAUDE_EFFORT` |

Use the native Codex binary behind its npm launcher. Owner selections are `gpt-6.2-sol` at `low` and `claude-opus-5-5` at `medium`. The direct CLI request probe `run-offline-provider-runtime.mjs` uses the same model and effort variables and accepts binary paths through `KATOR_CODEX_NATIVE_BIN` and `KATOR_CLAUDE_NATIVE_BIN`.

Kator launches one CLI subprocess for each session and never retries failed sessions or selects a fallback model or higher effort. Its custom Codex provider disables request and stream retries. Claude Code can issue multiple internal requests within one CLI invocation. The terminal HTTP 400 probe observed three, all with the requested model and effort. The existing gateway restricts destinations at the TLS tunnel level and leaves vendor HTTP handling intact.

## Live acceptance

The live route is `verify-restricted-egress.mjs --live-provider-app` with the six variables above and dedicated `OPENAI_API_KEY` and `ANTHROPIC_API_KEY` credentials. Each CLI container receives only its own key. The runner requires `KATOR_LIVE_PROVIDER_CONSENT=1` and `KATOR_ACCEPT_PROVIDER_BILLING_RISK=1` after the owner specifically approves the revised billing terms. Those flags represent authorization and do not enforce a dollar limit. The live test runs one synthetic editing session per provider with a 25-second subprocess limit.

OpenAI documents an optional project hard limit that stops future requests after tracked spend reaches the budget. Anthropic documents organization and workspace monthly spend limits. Those controls are provider-specific and do not establish a combined, exact $5 charge ceiling for two in-flight CLI sessions. The owner must approve the revised terms before any paid run. See [OpenAI project limits](https://help.openai.com/en/articles/9186755-managing-your-work-in-the-api-platform) and [Anthropic API limits](https://platform.claude.com/docs/en/api/rate-limits).

## Subscription preflight

Run `node tests/gate-3-harness/detect-provider-auth.mjs` to check the installed CLIs' native status. The probe emits only version and authentication classification. It does not read credential files. Host results do not establish that the isolated provider is signed in.

Run `node tests/gate-3-harness/verify-restricted-egress.mjs --subscription-network-check` for unauthenticated TLS reachability to the candidate CLI authentication and session hosts. This profile does not start an editing session. See [Gate 3 readiness](../../docs/gate-3-readiness.md) for the isolated native sign-in acceptance criteria. The subscription experiment is pending the isolated profile and execution path. Live API acceptance requires explicitly setting `KATOR_PROVIDER_AUTH_MODE=api-key` in addition to the separate billing opt-in above.
