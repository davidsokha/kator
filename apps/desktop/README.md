# Kator desktop shell (PR B, experimental)

Tauri 2 native window and Rust supervisor for the staged Kator production runtime (ADR-D01). This is experimental packaging infrastructure, not a release or installer; Gate 6 remains open.

## What it does

1. Resolves the staged runtime (`KATOR_RUNTIME_ROOT`, then `resources/runtime` or `runtime` beside the executable, then the debug workspace `build/runtime`).
2. Starts the bundled Node.js server suspended (`CREATE_SUSPENDED`) with `--port 0 --editor --no-connection-bootstrap --desktop-control`, assigns it to a Windows Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, and only then resumes its thread. Job Object assignment fails closed. Node binds port `0` and reports the assigned port, removing the reserve/release port race.
3. Reads the private parent-child handoff line (`KATOR_DESKTOP_READY` JSON) from the sidecar's stdout pipe. No `connection.json` file is written in desktop mode, so multiple instances cannot overwrite or delete each other's credentials. The shell injects the validated connection into the WebView via `__KATOR_BOOTSTRAP__` before page scripts run; the unauthenticated HTTP bootstrap stays disabled.
4. Opens the Kator window at the local server origin and restricts navigation to that origin.
5. On normal window close/exit, sends `shutdown` over the sidecar's stdin so Node runs its orderly shutdown callback, waits up to five seconds, force-kills only if that deadline expires, and closes the Job Object (reaping any descendant processes). A shell crash closes the job handle and the stdin pipe, reaping the sidecar tree.

### Native media integration (PR C)

- The staged runtime bundles pinned FFmpeg/FFprobe (`ffmpeg-9.1-55-g7b14643730-win64-gpl-shared-9.1`, with its shared DLLs and license notices) alongside Node.js and a trimmed MinGit (only the files local project history needs; see `GIT_RUNTIME_PATHS` in `scripts/runtime-cache.mjs`); `KATOR_PACKAGED_RUNTIME=1` resolves all bundled tools from the runtime layout and fails closed if one is missing.
- Native dialogs (`pick_media_files`, `pick_subtitle_file`, `pick_project_folder`) run in Rust through `tauri-plugin-dialog`. Selected paths are registered with the local server through the authenticated `/api/library/native-grants` route using a per-launch secret that is passed only to Rust over the private stdout handoff and never exposed to the WebView. The existing browser folder browser remains available in the browser runtime.
- Native drag-and-drop registers dropped paths through the same secret-protected grant route and emits `kator://native-drop`; the editor imports them into the open project, or creates one from the home page. `kator://native-drag` says only whether files are over the window. The WebView can only request grants for paths the user chose through a native dialog/drop.
- On first run, runtime state uses Tauri's `app_local_data_dir()` (overridable with `KATOR_STATE_DIR`). User projects remain in the existing `~/Kator Projects` location (`KATOR_PROJECTS_DIR` overrides it), with finished videos in its `Exports` folder; FFmpeg/FFprobe, Git and Node are resolved from the staged runtime rather than developer PATH.

The TypeScript server remains the only project and runtime-state authority; Rust supervises process lifecycle, native dialog/drop grants and hands the authenticated connection to the trusted WebView.

## Commands

Run `pnpm desktop:dev` for live UI changes. On Windows x64, missing Whisper and VoxPocket engines build in the background with pinned downloads and Visual Studio C++ tools. Select **Retry** in Transcript or Speak when the terminal reports readiness. Installer staging and runtime verification require both engines. The first run stages a missing runtime and builds Rust dependencies. Linked worktrees reuse Cargo intermediates under the user cache while keeping their own executables and runtimes. Explicit Cargo build or target directory environment variables take precedence. Run `pnpm package:runtime` after changing the server or workers.

From the repository root (requires Rust 1.94+ with the MSVC toolchain, WebView2, and the staged runtime):

```sh
pnpm package:runtime
pnpm desktop:build
pnpm desktop:test
pnpm verify:desktop
```

`pnpm verify:desktop` launches the built shell, reads the private handoff through WebView2, checks the authenticated sidecar endpoints, disabled HTTP bootstrap and absence of a shared `connection.json`, generates a synthetic clip with the bundled FFmpeg, imports/inserts/trims/exports an MP4 through the desktop sidecar using bundled tools, reopens the saved project after restart, closes the window normally and verifies the Node sidecar exits, then repeats with a forced shell termination to verify Job Object cleanup.

`pnpm desktop:release --previous <latest.json>` (or `--first-release`) builds every file of a release into `build/release/<version>`: the full installer, the signed update installer, archives of new or changed tools, and the update feed `latest.json`. It needs an update signing key and a clean checkout, and uploads nothing. Releases are made by the **Draft Windows release** workflow ([steps](../../docs/split-update-design.md#publishing-a-release)).

`pnpm desktop:installer` builds the per-user NSIS installer. Beside the executable it installs the app in `runtime/` and each third-party tool in `kator-components/<name>-<digest>/`, so later updates can keep unchanged tools ([design](../../docs/split-update-design.md)). It leaves out the CUDA voice worker, which users can add in **Settings → Local AI → NVIDIA acceleration**. It stages into `build/runtime-installer` and `build/desktop`, and leaves the `build/runtime` used for desktop development alone. The installer is unsigned and experimental. Uninstalling leaves user project folders untouched. The Windows CI workflow (`.github/workflows/desktop-windows.yml`) builds and uploads the installer artifact on pushes, tags and relevant pull requests.

Development runtime override:

```powershell
$env:KATOR_RUNTIME_ROOT = (Resolve-Path build/runtime).Path
apps/desktop/src-tauri/target/debug/kator-desktop.exe
```

If `KATOR_STATE_DIR` is not set, the shell uses Tauri's `app_local_data_dir()`. Installer generation remains PR D.
