# Gate 3 provider acceptance

For the controlled acceptance experiment, the harness launches each provider in a disposable Docker container on a dedicated internal IPv4 bridge. It checks the gateway and the pinned local image before launch. The provider container mounts only its native executable and the sandbox's read-only summaries and schema files. Its root filesystem is read-only, its home is temporary, and it has a private PID namespace. The startup script installs default-deny IPv4 and IPv6 rules, blocks Docker DNS, and drops capabilities before starting the provider. The only external connection permitted from the container is to the gateway. The gateway allows TLS connections to the public IPv4 destinations for the two official provider API hosts.

## Offline checks

1. Run `node tests/gate-3-harness/verify-restricted-egress.mjs`. This builds the images and tests unauthenticated provider reachability and blocked destinations.
2. Set the six variables below, then run `node tests/gate-3-harness/verify-offline-app.mjs`. The runner creates a separate internal bridge and a fixture using synthetic credentials. It uses the application adapters and the same container startup and cleanup path. The fixture emits structured editing proposals, rejects requests or holds them open for cancellation and timeout checks.

| Provider | Native Linux ELF executable | Model | Effort |
| --- | --- | --- | --- |
| Codex | `KATOR_CODEX_BINARY` | `KATOR_CODEX_MODEL` | `KATOR_CODEX_EFFORT` |
| Claude Code | `KATOR_CLAUDE_BINARY` | `KATOR_CLAUDE_MODEL` | `KATOR_CLAUDE_EFFORT` |

Use the native Codex binary behind its npm launcher. Owner selections are `gpt-6.2-sol` at `low` and `claude-opus-5-5` at `medium`. The direct CLI request probe `run-offline-provider-runtime.mjs` uses the same model and effort variables and accepts binary paths through `KATOR_CODEX_NATIVE_BIN` and `KATOR_CLAUDE_NATIVE_BIN`.

Kator launches one CLI subprocess for each session and never retries failed sessions or selects a fallback model or higher effort. Its custom Codex provider disables request and stream retries. Claude Code can issue multiple internal requests within one CLI invocation. The terminal HTTP 400 probe observed three, all with the requested model and effort. The existing gateway restricts destinations at the TLS tunnel level and leaves vendor HTTP handling intact.

## Live acceptance direction

The [scope review](../../docs/gate-3-scope-review.md) supersedes the dual-provider API experiment as a Gate 3 prerequisite. The paid API-key dual-provider entry point (`--live-provider-app`) has been removed. Its captured evidence is preserved, and the application's offline fixture parity still runs through `verify-offline-app.mjs`. Prove the Codex App Server slice first and then verify a supported Claude integration. Docker and this gateway remain test infrastructure. Live runs require verified containment and explicit provider consent.

## Subscription preflight

Run `node tests/gate-3-harness/detect-provider-auth.mjs` to check the installed CLIs' native status. The probe emits only version and authentication classification. It does not read credential files. Host results do not establish that the isolated provider is signed in.

Run `node tests/gate-3-harness/verify-restricted-egress.mjs --subscription-network-check` for unauthenticated TLS reachability to the candidate CLI authentication and session hosts. This profile does not start an editing session. See [Gate 3 readiness](../../docs/gate-3-readiness.md) for the isolated native sign-in acceptance criteria. Host status and gateway reachability do not establish that the product can use those subscriptions. See the scope review for provider-specific requirements and blockers.

## Codex App Server preflight

With the Gate 2 image built, set `KATOR_CODEX_NATIVE_BIN` to the absolute path of the installed native Codex binary. Run the following from the repository root:

```sh
docker run --rm --network none --read-only --user 10001:10001 \
  --cap-drop ALL --security-opt no-new-privileges:true --pids-limit 128 \
  --tmpfs /tmp:rw,nosuid,nodev,size=128m,uid=10001,gid=10001 \
  --mount "type=bind,src=$KATOR_CODEX_NATIVE_BIN,dst=/opt/kator-codex,readonly" \
  --mount "type=bind,src=$PWD/tests/gate-3-harness/probe-codex-app-server.mjs,dst=/opt/probe.mjs,readonly" \
  --entrypoint node kator-gate2-harness:phase0 /opt/probe.mjs
```

The probe generates the installed binary's schema and checks initialization, signed-out account state and ephemeral thread allocation. It sends no prompt or provider credentials.

### Codex native login fallback

Use this controlled test only when the existing sign-in cannot be reused inside a verified boundary. Run the following in your own interactive terminal. The harness resolves a native Codex executable from PATH, including the standard npm launcher. If your installation uses a different layout, set `KATOR_CODEX_NATIVE_BIN` to the absolute path of its native executable.

```sh
node tests/gate-3-harness/verify-restricted-egress.mjs --codex-native-login
```

Follow Codex's device sign-in instructions in your browser. Device sign-in may require enabling it in ChatGPT security settings. Codex writes its own state to the local `kator-gate3-codex-native` Docker volume. Kator does not inspect or copy that state. Use `--codex-native-status` with the same binary to check the profile afterward. The login and status commands run behind the existing restricted gateway and do not start inference. This profile is test infrastructure, not a production requirement.

After sign-in, `--codex-native-edit` is the opt-in synthetic inference test. It starts an App Server conversation and expects native calls to Kator's two scoped editing tools. The test checks the expected trim before its explicit approval step. The first authenticated attempt completed a turn without a successful Kator tool call and stopped. Diagnose tool registration and dispatch before repeating the live test.

For dynamic-tool diagnosis, `--codex-native-history` reads only item types and turn statuses from the dedicated synthetic profile. `--codex-native-read` makes one authenticated inference turn and exposes only `get_project_summary`. Both write sanitized evidence to `codex-probe.json` in their run directory. Append `--fixture-turn` to the no-network App Server probe command to exercise a loopback Responses fixture. `gpt-6.2-sol` is `code_mode_only` in Codex 0.174.0, so dynamic tools are declared inside the `exec` tool and run through `codex-code-mode-host`. Mount that binary from the same package read-only at `/opt/codex-code-mode-host`, beside `/opt/kator-codex`. The fixture calls the tool through `exec` only when the outgoing declaration contains it. The default run uses the namespaced Kator tool; `--upstream-control` uses the upstream `lookup` test tool. Edit and read runs mount the host automatically and fail before Docker starts if it is missing.

### Claude Code stream-json preflight

This offline probe runs the unmodified Claude Code binary with `--network none` and a loopback model fixture. Claude loads Kator's tool through the documented `--mcp-config` route: `kator-mcp-relay.mjs` relays MCP to Kator's socket. Run it from the repository root:

```sh
docker run --rm --network none --read-only --user 10001:10001 \
  --cap-drop ALL --security-opt no-new-privileges:true --pids-limit 128 \
  --tmpfs /tmp:rw,nosuid,nodev,size=256m,uid=10001,gid=10001 \
  --mount "type=bind,src=$(readlink -f "$(command -v claude)"),dst=/opt/kator-provider,readonly" \
  --mount "type=bind,src=$PWD/tests/gate-3-harness/probe-claude-stream.mjs,dst=/opt/probe.mjs,readonly" \
  --mount "type=bind,src=$PWD/tests/gate-3-harness/kator-mcp-relay.mjs,dst=/opt/kator-mcp-relay.mjs,readonly" \
  --entrypoint node kator-gate2-harness:phase0 /opt/probe.mjs
```

To run the acceptance test offline against a real synthetic composition, run this from `apps/server`: `KATOR_CLAUDE_OFFLINE=1 KATOR_CLAUDE_BINARY="$(readlink -f "$(command -v claude)")" pnpm exec vitest run src/claude-native-acceptance.test.ts --config ../../vitest.config.ts`. Add `KATOR_CLAUDE_READ_ONLY=1` for the read-only turn.

The contained native profile uses `--claude-native-login`, `--claude-native-status`, `--claude-native-read` and `--claude-native-edit` on `verify-restricted-egress.mjs`. It uses no `--bare` and no API-key variables. See [the preflight](../../docs/gate-3-claude-preflight.md).

### Launch Kator with native provider profiles

This controlled Linux source run uses the same internal bridge and gateway as the Gate 3 acceptance tests. First create and sign in to the desired provider's dedicated profile using the native login procedure above. Set the chosen provider's `KATOR_CODEX_BINARY` or `KATOR_CLAUDE_BINARY` to the absolute native Linux binary and set its corresponding `KATOR_*_EFFORT` to an explicit value.

```sh
KATOR_LIVE_PROVIDER_CONSENT=1 node tests/gate-3-harness/verify-restricted-egress.mjs \
  --native-app=codex,claude --launch-kator -- "path/to/My Film.kator" --media "path/to/footage"
```

Use `--native-app=codex` or `--native-app=claude` to configure one provider. Omit `--media` for an existing project and keep the harness terminal running. Follow the printed editor launch command, select a configured provider and model, and review the consent message before sending a prompt. The selected provider can receive the prompt and project tool results, including project metadata and media names. Keep prompts and project contents within the access and usage you are prepared to authorize.

The harness supplies the verified bridge, gateway, image and provider volume names to the same application entry point as `pnpm kator`. If you already manage a verified Gate 3 gateway, the launcher also accepts `KATOR_PROVIDER_NETWORK_ID`, `KATOR_PROVIDER_GATEWAY_IPV4`, `KATOR_PROVIDER_IMAGE_ID` and `KATOR_PROVIDER_PROFILE_VOLUMES` (a JSON object keyed by `codex` and/or `claude`) alongside the same consent, binary and effort settings. It verifies the gateway and volumes before enabling the providers and again when a turn starts. The normal launcher uses no provider API-key fallback. This path does not establish production containment or provider terms acceptance.

### Bounded authenticated acceptance

Live acceptance requires separate authorization. Use synthetic media only and select `gpt-6.2-sol` with low effort for Codex, and `claude-opus-5-5` with medium effort for Claude. The launcher permits two Kator-initiated turns per provider per process, including native resume, with a 25-second execution timeout per turn. Kator makes zero automatic retries or model fallbacks. The turn budget resets when the launcher restarts and does not cap vendor billing or internal requests.

For the interactive launcher run, bind the session to the editor and start with a prompt that requests `get_revision`, `ui_seek` to 1 second, then stages a trim of the synthetic clip. Check that the playhead moves and the project revision stays the same through staging. Inspect and explicitly approve the trim, then send one read-only follow-up in the same native conversation. Check the original file hash, reject a third turn, and close the launcher cleanly.

The `--native-app` acceptance test uses the same launcher policy with a synthetic HTTP editor client. It verifies delivery and acknowledgement of the seek without a revision, checks the exact trim before approval, confirms native resume and turn-limit refusal, and checks original bytes and clean shutdown. Use the interactive launcher run to verify the browser playhead itself. Offline fixture tests do not count as authenticated acceptance.
