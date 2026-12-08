# Gate 3 provider network acceptance harness

## Boundary

The app's current provider launcher uses bubblewrap for filesystem and process containment, but it shares the host network namespace. `prepareProviderSandbox` now rejects every live launch until the app runtime itself is placed inside the Docker gateway topology below. The opt-in live acceptance test also fails closed. Never set an unrestricted-host-network acknowledgment to make a provider test run.

The restricted-egress harness reuses the Gate 2 Docker image and verifies network controls independently. It creates a Docker `--internal` client network, a gateway attached to that network and a separate egress network, and a disposable client. The client installs IPv4 and IPv6 default-deny firewall policies, permits only the gateway's TCP/3128 endpoint plus loopback and established replies, then drops all Linux capabilities before running probes. There are no host binds, published ports, credentials, project mounts, or Docker socket mounts. The gateway accepts CONNECT only for `api.openai.com:443` and `api.anthropic.com:443`; its own IPv4/IPv6 firewall defaults to DROP and allows outbound TCP/443 only to public provider A records resolved for that run. The gateway process has no network-administration capability after installing the firewall.

Run the no-credential network controls on a Linux Docker Engine:

```sh
node tests/gate-3-harness/verify-restricted-egress.mjs
```

The positive controls establish TLS to the provider API hosts and make unauthenticated `GET /v1/models` requests, which must receive an authentication denial. These are endpoint reachability checks, not model calls. Negative controls require the gateway to return 403 for `example.com` and require direct public-IP and Docker host-gateway connections to fail. Sanitized results are written under `tests/gate-3-harness/.out/`.

This harness does **not** yet launch the Codex or Claude CLI inside the restricted container. So the gateway tests establish routing controls, but they do not establish contained provider execution or live provider integration. Both remain blocked pending wiring the app runtime into this topology and passing its own containment tests. Bubblewrap remains required for filesystem/process containment on its current host execution path.

## Model and authentication proposal (no authorization implied)

Official vendor documentation recommends `gpt-6.2-astra` for reasoning workloads including Codex CLI and lists `claude-sonnet-5` as an active Claude API model. Local CLI versions are Codex CLI `0.174.0` and Claude Code `2.1.339`. Account entitlement, organization policy, and whether those installed CLI builds accept those exact IDs have not been checked with authenticated calls.

For a future owner-authorized run, use provider API-key authentication only: `OPENAI_API_KEY` to `api.openai.com:443` and `ANTHROPIC_API_KEY` to `api.anthropic.com:443`. Do not mount general CLI auth files, cookies, or OAuth state. The test should run the same one-trim task through each model using only the four-second synthetic clip and a sanitized project summary; no real footage or unrelated project data. Expected activity is two provider sessions, one per model, one staged proposal and one approval per session. Token usage and charge are currently unavailable; the harness must record returned usage metrics without inventing costs, and the owner must set an explicit spend limit before calls.

No provider call may be made until all of the following are true: the CLI subprocess is launched inside the tested Docker topology; the positive and negative network controls pass; a human explicitly authorizes the exact model IDs, test task, authentication method, and spend limit. Hermetic tests and unauthenticated endpoint probes are not Gate 3 live acceptance evidence.

Model references: [OpenAI reasoning model guidance](https://developers.openai.com/api/docs/guides/reasoning), [Anthropic model deprecations and active IDs](https://docs.anthropic.com/en/docs/about-claude/model-deprecations), [Codex CLI](https://developers.openai.com/codex/cli), [Claude Code authentication](https://docs.anthropic.com/en/docs/claude-code/iam).
