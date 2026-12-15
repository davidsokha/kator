# Desktop packaging PR B — native shell evidence

Date: 2026-12-16. Branch: `t3/desktop-native-shell`, based on `main` after PR A (`2c4b668`). This records the experimental PR B slice and its review corrections under the [2026-12-16 ADR-D01 amendment](../adr-d01-native-desktop.md#amendment--experimental-desktop-packaging-2026-12-16). Record the merged commit when the PR closes. This is not Gate 6 acceptance or release approval.

## Implemented scope

- Added the Tauri 2 Rust shell in `apps/desktop/src-tauri` (`tauri 2.13.1`, `tauri-build 2.8.1`, tracked `Cargo.lock`, MSVC target). It loads the existing built React editor from the supervised local server; no renderer or frontend rewrite.
- `SidecarSupervisor` starts bundled Node.js with `--port 0 --editor --no-connection-bootstrap --desktop-control`. The process is created suspended, assigned to a Windows Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, and only then resumed; Job Object creation/assignment/resume failures kill the child and fail closed.
- Node binds OS-assigned port `0` and reports the actual loopback URL in its private parent-child handoff line (`KATOR_DESKTOP_READY` JSON on stdout). Desktop mode does not write a shared `connection.json`, so multiple desktop instances cannot overwrite or delete each other's credentials. The shell validates the authenticated loopback endpoint and injects `window.__KATOR_BOOTSTRAP__` through the WebView initialization script before page scripts run. The unauthenticated HTTP bootstrap stays disabled; navigation is restricted to the local server origin.
- On normal window close/destroy or shell exit, the shell writes `shutdown\n` to the sidecar stdin; the server runs its existing shutdown callback (HTTP close, runtime stop, project manager close), and the shell waits up to five seconds before force-killing. Closing the Job Object reaps any remaining descendant processes.
- Forced shell termination closes the Job Object handle (and stdin pipe), reaping the sidecar process tree. Rust also exposes `KATOR_DESKTOP_CONTROL` stdin parsing (`shutdown` or EOF) in the server launcher.
- The built editor reads the injected connection first (`apps/web/src/desktop-connection.ts`) and only fetches the same-origin HTTP bootstrap when no injection is present.

## Environment

- Windows NT `10.0.26300.0` (Windows 11), x64; WebView2 runtime `159.0.4402.55`.
- Rust `1.100.0`, Cargo `1.100.0`; Node.js `v22.21.1` on the development host for build/test tooling.
- Staged runtime: bundled Node.js `22.23.2` and MinGit `2.56.1.2` under `build/runtime`; host Node/npm/npx are not used by the running shell.
- Verification used Chrome `158.0.8127.108` for the browser production smoke tests and WebView2 for the actual Tauri launch check.

## Commands and outcomes after review corrections

| Command | Outcome |
| --- | --- |
| `pnpm --filter @kator/web test` | Passed: `45` test files, `306` tests and baseline manifest check. |
| `pnpm --filter @kator/server exec vitest run --config ../../vitest.config.ts --root . src/web-assets.test.ts src/project-launch.test.ts` | `2` files passed, `8` tests passed, `1` skipped (connection-file mode check skipped on Windows). |
| `pnpm --filter @kator/web exec vitest run --config ../../vitest.config.ts --root . src/desktop-connection.test.ts src/editor/optimistic-app.test.tsx` | `2` files passed, `13` tests passed. |
| `KATOR_E2E_BROWSER_CHANNEL=chrome pnpm --filter @kator/web test:e2e:production` | `2` Playwright tests passed: production-served editor manual edit and injected-connection mode with `--no-connection-bootstrap`. |
| `cd apps/desktop/src-tauri && cargo fmt -- --check` | Passed. |
| `cd apps/desktop/src-tauri && cargo clippy --all-targets -- -D warnings` | Passed (including pedantic/all lints configured in the crate). |
| `cd apps/desktop/src-tauri && cargo test` | Passed: `4` Rust tests (connection script escaping, runtime manifest validation, fail-closed missing binaries, and the Windows Job Object descendant-process cleanup test). |
| `cd apps/desktop/src-tauri && cargo build` | Passed; produced `apps/desktop/src-tauri/target/debug/kator-desktop.exe`. |
| `pnpm package:runtime` + `node scripts/verify-runtime.mjs build/runtime` | Passed; refreshed PR A staged runtime with `--no-connection-bootstrap`, port `0` and desktop-control stdin support. |
| `node scripts/verify-desktop.mjs` | Passed: launched the real Tauri shell; read connection through the injected private handoff in WebView2 with HTTP bootstrap `404` and no shared `connection.json`; verified health/static editor; closed the window normally and confirmed the sidecar process tree was reaped; forced shell termination confirmed Job Object cleanup. |
| `pnpm check:baseline` | Passed after documentation updates. |
| `pnpm fmt:check` on changed non-Markdown files | Passed; repository-wide Windows CRLF formatter issue in untouched files remains as recorded in PR A evidence. |

## Open items for later slices

- Tauri installer generation, Start menu/icon artifact and CI build artifacts remain PR D; bundle remains inactive in PR B.
- Native file dialogs/drop, application data directory policy and bundled FFmpeg/FFprobe remain PR C. PR B keeps the existing default per-user Kator state location.
- Linux CI full-suite result and PR CI status are recorded on the opened PR; local Windows-only failures are the documented environment limitations from PR A.
- Gate 6 remains open; no performance, security, integrity or release threshold is relaxed.
