# Kator desktop shell (PR B, experimental)

Tauri 2 native window and Rust supervisor for the staged Kator production runtime (ADR-D01). This is experimental packaging infrastructure, not a release or installer; Gate 6 remains open.

## What it does

1. Resolves the staged runtime (`KATOR_RUNTIME_ROOT`, then `resources/runtime` or `runtime` beside the executable, then the debug workspace `build/runtime`).
2. Starts the bundled Node.js server suspended (`CREATE_SUSPENDED`) with `--port 0 --editor --no-connection-bootstrap --desktop-control`, assigns it to a Windows Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, and only then resumes its thread. Job Object assignment fails closed. Node binds port `0` and reports the assigned port, removing the reserve/release port race.
3. Reads the private parent-child handoff line (`KATOR_DESKTOP_READY` JSON) from the sidecar's stdout pipe. No `connection.json` file is written in desktop mode, so multiple instances cannot overwrite or delete each other's credentials. The shell injects the validated connection into the WebView via `__KATOR_BOOTSTRAP__` before page scripts run; the unauthenticated HTTP bootstrap stays disabled.
4. Opens the Kator window at the local server origin and restricts navigation to that origin.
5. On normal window close/exit, sends `shutdown` over the sidecar's stdin so Node runs its orderly shutdown callback, waits up to five seconds, force-kills only if that deadline expires, and closes the Job Object (reaping any descendant processes). A shell crash closes the job handle and the stdin pipe, reaping the sidecar tree.

The TypeScript server remains the only project and runtime-state authority; Rust supervises process lifecycle and hands the authenticated connection to the trusted WebView.

## Commands

From the repository root (requires Rust 1.92+ with the MSVC toolchain, WebView2, and the staged runtime):

```sh
pnpm package:runtime
pnpm desktop:build
pnpm desktop:test
pnpm verify:desktop
```

`pnpm verify:desktop` launches the built shell, reads the private handoff through WebView2, checks the authenticated sidecar endpoints, disabled HTTP bootstrap and absence of a shared `connection.json`, closes the window normally and verifies the Node sidecar exits, then repeats with a forced shell termination to verify Job Object cleanup.

Development runtime override:

```powershell
$env:KATOR_RUNTIME_ROOT = (Resolve-Path build/runtime).Path
apps/desktop/src-tauri/target/debug/kator-desktop.exe
```

If `KATOR_STATE_DIR` is not set, the server uses the existing per-user Kator state location. FFmpeg/FFprobe bundling and native dialogs/drop/application data directories remain PR C; installer generation remains PR D.
