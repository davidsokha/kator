# Kator desktop shell (PR B, experimental)

Tauri 2 native window and Rust supervisor for the staged Kator production runtime (ADR-D01). This is experimental packaging infrastructure, not a release or installer; Gate 6 remains open.

## What it does

1. Resolves the staged runtime (`KATOR_RUNTIME_ROOT`, then `resources/runtime` or `runtime` beside the executable, then the debug workspace `build/runtime`).
2. Reserves a loopback port and spawns the bundled Node.js server with `--editor --no-connection-bootstrap`.
3. Assigns the sidecar to a Windows Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`; assignment failure kills the child and fails startup.
4. Reads the user-only connection file written by the server, validates that it is a loopback URL with a capability token, and injects it into the WebView via `__KATOR_BOOTSTRAP__` before page scripts run. The unauthenticated HTTP bootstrap stays disabled in desktop mode.
5. Opens the Kator window at the local server origin, restricts navigation to that origin, and stops the sidecar (closing its Job Object) when the window closes or the shell exits.

The TypeScript server remains the only project and runtime-state authority; Rust supervises process lifecycle and hands the authenticated connection to the trusted WebView.

## Commands

From the repository root (requires Rust 1.92+ with the MSVC toolchain, WebView2, and the staged runtime):

```sh
pnpm package:runtime
pnpm desktop:build
pnpm desktop:test
pnpm verify:desktop
```

`pnpm verify:desktop` launches the built shell, checks the authenticated sidecar endpoints and disabled HTTP bootstrap, closes the window normally and verifies the Node sidecar exits, then repeats with a forced shell termination to verify Job Object cleanup.

Development runtime override:

```powershell
$env:KATOR_RUNTIME_ROOT = (Resolve-Path build/runtime).Path
apps/desktop/src-tauri/target/debug/kator-desktop.exe
```

If `KATOR_STATE_DIR` is not set, the server uses the existing per-user Kator state location. FFmpeg/FFprobe bundling and native dialogs/drop/application data directories remain PR C; installer generation remains PR D.
