# Gate 3 live-provider acceptance harness

`apps/server/src/live-provider-acceptance.test.ts` is an opt-in acceptance test for real Codex and Claude CLI sessions. Routine CI skips it. It generates a four-second synthetic H.264/AAC clip locally, presents the same trim task to each provider, asks for permission to stage each proposal, inspects and accepts each proposal, then reopens the project and verifies the canonical `film.html` hash and original-media SHA-256.

## Current isolation boundary

Provider subprocesses use bubblewrap filesystem and PID isolation, a private temporary `HOME`, a read-only sanitized project summary, no canonical project-directory mount, and a single provider's explicitly selected auth source. The current bubblewrap launch **shares the host network namespace**. It does not restrict destination hosts or guarantee that a CLI contacts only its provider API. The harness records this as `shared-host-network-unrestricted`; it must not be reported as an egress allowlist or a passed egress audit. This limitation requires explicit acknowledgment before a live run.

Provider auth is read from the provider's standard environment variable or regular auth file (`OPENAI_API_KEY` / Codex `auth.json`; `ANTHROPIC_API_KEY` / Claude `.credentials.json`). Auth files are copied into a private per-turn sandbox and removed after the subprocess exits. Symlink credential files are ignored. No credential values are written to the evidence file.

## Opt-in run

Use a Linux host where `bwrap`, `ffmpeg`, and both provider CLIs are installed and provider authentication is configured. Select the model IDs explicitly; this test may incur provider charges and transfers the prompt and synthetic project summary to both providers.

```sh
KATOR_LIVE_PROVIDER_CONSENT=1 \
KATOR_LIVE_PROVIDER_EGRESS_ACK=shared-host-network-unrestricted \
KATOR_CODEX_MODEL='<codex-model-id>' \
KATOR_CLAUDE_MODEL='<claude-model-id>' \
KATOR_LIVE_PROVIDER_EVIDENCE_PATH='<private-evidence-path>' \
pnpm --filter @kator/server exec vitest run src/live-provider-acceptance.test.ts --config ../../vitest.config.ts
```

Do not put API keys in command arguments. The test requires explicit live consent, explicit acknowledgment of unrestricted host-network egress, and model selection for both providers. It sets `allowLiveExecution: true`, `passProviderAuthEnv: true`, and `osSandboxMode: 'required'` internally; missing bubblewrap containment fails closed. It never imports or uses real footage.

The optional JSON evidence includes provider CLI versions, selected model IDs, session/proposal outcomes, available usage metrics and latency, egress limitation, final project revision/hash, and original-media integrity. It excludes prompts, raw provider output, auth values, and local filesystem paths. Review and sanitize the evidence destination before sharing it.

## What this does not establish

- CLI flag support or stub adapter tests do not establish successful live provider integration.
- This harness does not restrict provider egress to an allowlist; destination-host restriction remains unverified and is reported as unavailable.
- Provider-native session resumption is unsupported by both adapters. Persisted event replay and interrupted-session recovery are separate behaviors.
