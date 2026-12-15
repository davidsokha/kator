# Desktop packaging PR C — native media integration evidence

Date: 2026-12-16. Branch: `t3/desktop-native-media`, based on the PR B correction branch (`94e576a`) and to be rebased onto `main` after PR B merges. This records experimental PR C work under the [2026-12-16 ADR-D01 amendment](../adr-d01-native-desktop.md#amendment--experimental-desktop-packaging-2026-12-16). Record the merged commit when the PR closes. This is not Gate 6 acceptance or release approval.

## Implemented scope

- **Bundled media tools:** `scripts/runtime-pins.mjs` pins FFmpeg/FFprobe `9.1-36-g6a99270c64` (`ffmpeg-n9.1-36-g6a99270c64-win64-gpl-shared-9.1.zip`, SHA-256 `171a3a20c782dcb47131bd6c3b09398bae2ca4bbed8bc8a68bab425ea197869c`) from an immutable FFmpeg-Builds autobuild release. `prepare-runtime-tools.mjs` verifies the archive, stages `ffmpeg/bin` with shared DLLs and license/readme, and `runtime-cache.mjs` records/verifies both `ffmpeg.exe` and companion `ffprobe.exe` digests. `package-runtime.mjs` stages both and records their hashes in `runtime-manifest.json`; `verify-runtime.mjs` verifies digests, runs both binaries and checks `ass`/`drawtext` filters with a minimal `PATH`. `assertRuntimeReady` now fails closed when any of Git, FFmpeg or FFprobe is missing in packaged mode.
- **Native dialogs:** `tauri-plugin-dialog 2.9.0` commands `pick_media_files`, `pick_subtitle_file` and `pick_project_folder` return user-selected paths. Rust registers selections through the authenticated `POST /api/library/native-grants` route using a per-launch secret delivered only over the private stdout handoff (never injected into the WebView). The server grants exact selected paths for the process lifetime; the existing browser folder browser remains the fallback. The import dialog and project start page show native buttons only inside the Tauri global bridge, so browser baselines do not change.
- **Drag-and-drop:** Rust's `WindowEvent::DragDrop(Drop)` handler registers dropped paths through the same secret-gated grant route and emits `kator://native-drop`; the editor listens for that event and imports the paths through the existing revision-aware import path. No browser baseline changes.
- **Application storage:** the shell chooses `KATOR_STATE_DIR` or Tauri's `app_local_data_dir()` and creates it before starting the sidecar; user projects remain under the existing `~/Kator Projects` location (`KATOR_PROJECTS_DIR` override).
- **Build support:** `apps/desktop/src-tauri` adds dialog plugin dependencies, capabilities, and Rust 1.94 minimum; docs/notices and launch checklist updated.

## Environment

- Windows NT `10.0.26300.0` (Windows 11), x64; WebView2 runtime `159.0.4402.55`.
- Rust `1.100.0`, Cargo `1.100.0`; Node.js `v22.21.1` on the development host for build/test tooling.
- Staged runtime: bundled Node.js `22.23.2`, MinGit `2.56.1.2` and FFmpeg/FFprobe `9.1-36-g6a99270c64` under `build/runtime`.
- Verification used Chrome `158.0.8127.108` for browser production smoke tests and WebView2 for the actual Tauri launches.

## Commands and outcomes

| Command | Outcome |
| --- | --- |
| `pnpm typecheck` | Passed all four workspace packages. |
| `pnpm build` | Passed; static web assets emitted. |
| `pnpm runtime:tools` | Passed; verified Node.js/MinGit archives and downloaded/checksum-verified FFmpeg archive; keyed caches prepared and binary digests recorded. |
| `pnpm package:runtime` + `node scripts/verify-runtime.mjs build/runtime` | Passed; staged `win32-x64` runtime contains `ffmpeg/bin/{ffmpeg.exe,ffprobe.exe,DLLs,LICENSE.txt,README.txt}`, digest checks pass, FFmpeg/FFprobe execute with empty `PATH`, and `ass`/`drawtext` filters are present. |
| `cd apps/desktop/src-tauri && cargo fmt -- --check` | Passed. |
| `cd apps/desktop/src-tauri && cargo clippy --all-targets -- -D warnings` | Passed. |
| `cd apps/desktop/src-tauri && cargo test` | Passed: `5` Rust tests (connection script escaping, runtime validation, fail-closed missing binaries, Job Object descendant cleanup, native grant loopback refusal). |
| `cd apps/desktop/src-tauri && cargo build` | Passed; produced the updated debug shell with dialog plugin and native commands. |
| `node scripts/verify-desktop.mjs` | Passed: WebView2 connected through private handoff with HTTP bootstrap `404` and no shared `connection.json`; using bundled FFmpeg created a synthetic clip, created a project, imported it, inserted/trimmed the clip, saved revision `rev-0004`, exported `desktop-check.mp4` and verified it as MP4 with bundled `ffprobe` while the original clip hash stayed unchanged; graceful close reaped the sidecar; restart reopened the saved project and clip at `rev-0004`; forced crash had the Job Object reap the sidecar tree. |
| `pnpm --filter @kator/server exec vitest run --config ../../vitest.config.ts --root . src/native-grants.test.ts src/runtime-tools.test.ts src/web-assets.test.ts src/project-launch.test.ts` | `4` files passed, `14` tests passed, `1` skipped (Windows connection-file mode). Native grants require bearer token + native-shell secret and add only valid absolute paths. |
| `pnpm --filter @kator/web exec vitest run --config ../../vitest.config.ts --root . src/desktop-native.test.ts src/desktop-connection.test.ts src/editor/optimistic-app.test.tsx` | `3` files passed, `15` tests passed. |
| `KATOR_E2E_BROWSER_CHANNEL=chrome pnpm --filter @kator/web test:e2e:production` | `2` Playwright tests passed against the production-served editor. |
| `pnpm check:baseline` | Passed after documentation updates. |

## Verification gaps and later slices

- OS dialog interaction and an actual external file drag onto the WebView were not automated in this pass: Rust commands/drop handler compile and unit/route tests cover grant security; the desktop verification exercises the full media workflow through the same authorized project/runtime path. Manual interaction should be checked before public release.
- The pinned FFmpeg build is GPL (`--enable-gpl` shared build). This is experimental packaging only; public distribution requires GPL compliance or a reviewed LGPL replacement plus full codec/library notices and SBOM review. Do not treat this pin as release clearance.
- Windows installer, Start menu/icon artifact, clean-machine installation and CI artifact publishing remain PR D. Gate 6 remains open; no performance, security, integrity or release threshold is relaxed.
