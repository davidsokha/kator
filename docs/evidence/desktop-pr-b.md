# Desktop packaging PR B — native shell evidence

Date: 2026-12-16. Branch: `t3/desktop-native-shell`, based on `main` after PR A (`2c4b668`). This records the experimental PR B slice under the [2026-12-16 ADR-D01 amendment](../adr-d01-native-desktop.md#amendment--experimental-desktop-packaging-2026-12-16). Record the merged commit when the PR closes. This is not Gate 6 acceptance or release approval.

## Implemented scope

- Added the Tauri 2 Rust shell in `apps/desktop/src-tauri` (`tauri 2.13.1`, `tauri-build 2.8.1`, tracked `Cargo.lock`, MSVC target). It loads the existing built React editor from the supervised local server; no renderer or frontend rewrite.
- `SidecarSupervisor` starts the bundled Node.js server with `--editor --no-connection-bootstrap`, assigns it immediately to a Windows Job Object configured with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, and fails closed if Job Object creation/assignment fails.
- The native shell reads the user-only connection file written by the sidecar, validates that it is an authenticated loopback endpoint with a capability token, and injects `window.__KATOR_BOOTSTRAP__` via the WebView initialization script before page scripts run. Navigation is restricted to that local server origin.
- The built editor reads the injected connection first (`apps/web/src/desktop-connection.ts`) and only fetches the same-origin HTTP bootstrap when no injection is present. The native sidecar keeps the HTTP bootstrap disabled.
- Window close/destroy and shell exit stop the child and close its Job Object, removing the connection file; forced shell crash/termination still closes the Job Object and reaps the sidecar process tree.

## Environment

- Windows NT `10.0.26300.0` (Windows 11), x64; WebView2 runtime `159.0.4402.55`.
- Rust `1.100.0`, Cargo `1.100.0`; Node.js `v22.21.1` on the development host for build/test tooling.
- Staged runtime: bundled Node.js `22.23.2` and MinGit `2.56.1.2` under `build/runtime`; host Node/npm/npx are not used by the running shell.
- Verification used Chrome `158.0.8127.108` for the browser production smoke tests and WebView2 for the actual Tauri launch check.

## Commands and outcomes

| Command | Outcome |
| --- | --- |
| `pnpm --filter @kator/web test` | Passed: `45` test files, `306` tests and baseline manifest check. Existing production tests plus new `desktop-connection` tests passed; see targeted run below. |
| `pnpm --filter @kator/server exec vitest run --config ../../vitest.config.ts --root . src/web-assets.test.ts src/project-launch.test.ts` | `2` files passed, `8` tests passed, `1` skipped (connection-file mode check skipped on Windows). |
| `pnpm --filter @kator/web exec vitest run --config ../../vitest.config.ts --root . src/desktop-connection.test.ts src/editor/optimistic-app.test.tsx` | `2` files passed, `13` tests passed; includes injected desktop connection parsing and optimistic editing with the new loader. |
| `KATOR_E2E_BROWSER_CHANNEL=chrome pnpm --filter @kator/web test:e2e:production` | `2` Playwright tests passed: production-served editor manual edit, and injected-connection mode with `--no-connection-bootstrap` (HTTP bootstrap returns `404`, editor still connects via `__KATOR_BOOTSTRAP__`). |
| `cd apps/desktop/src-tauri && cargo fmt -- --check` | Passed. |
| `cd apps/desktop/src-tauri && cargo clippy --all-targets -- -D warnings` | Passed (including pedantic/all lints configured in the crate). |
| `cd apps/desktop/src-tauri && cargo test` | Passed: `3` Rust unit tests (connection script serialization/escaping, runtime manifest validation, fail-closed missing runtime binaries). |
| `cd apps/desktop/src-tauri && cargo build` | Passed; produced `apps/desktop/src-tauri/target/debug/kator-desktop.exe` embedding the built editor assets. |
| `pnpm package:runtime` + `node scripts/verify-runtime.mjs build/runtime` | Passed; refreshed PR A staged runtime with the new `--no-connection-bootstrap` server and injected-connection frontend support. |
| `node scripts/verify-desktop.mjs` | Passed: launched the real Tauri shell, verified health/static editor, verified HTTP bootstrap is `404`, connected WebView2 through the injected bootstrap (`Create project` UI appeared), verified bundled Node sidecar PID and graceful window close removed the connection file and reaped the sidecar, then simulated a forced shell crash and verified the Job Object killed the sidecar. |
| `pnpm check:baseline` | Passed after documentation updates. |
| `pnpm fmt:check` on changed non-Markdown files | Passed; repository-wide Windows CRLF formatter issue in untouched files remains as recorded in PR A evidence. |

## Open items for later slices

- Tauri installer generation, Start menu/icon artifact and CI build artifacts remain PR D; bundle remains inactive in PR B.
- Native file dialogs/drop, application data directory policy and bundled FFmpeg/FFprobe remain PR C. PR B keeps the existing default per-user Kator state location.
- Full server suite Linux result and PR CI status are recorded on the opened PR; local Windows-only failures are the documented environment limitations from PR A.
- Gate 6 remains open; no performance, security, integrity or release threshold is relaxed.
