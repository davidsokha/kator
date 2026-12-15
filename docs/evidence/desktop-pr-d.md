# Desktop packaging PR D — Windows installer evidence

Date: 2026-12-16. Branch: `t3/desktop-windows-installer`, based on `main` after merged PR C (`3985cf1`). This records experimental PR D work under the [2026-12-16 ADR-D01 amendment](../adr-d01-native-desktop.md#amendment--experimental-desktop-packaging-2026-12-16). Record the merged commit when the PR closes. This is not Gate 6 acceptance or release approval.

## Implemented scope

- Tauri bundle configuration now builds a per-user (`installMode: currentUser`) Windows x64 NSIS installer named `Kator_0.1.0-alpha.1_x64-setup.exe`.
- Bundle icons include the approved Kator raster assets (`32x32.png`, `128x128.png`, `128x128@2x.png`, `icon.ico`); Start menu/desktop application shortcut is provided by the Tauri NSIS installer; no automatic updater, hosted service, telemetry or cloud infrastructure is added.
- Bundle resources include the staged runtime under `runtime/` beside the installed executable (`bundle.resources` maps `../../../build/runtime/` to `runtime/`), so installed applications launch without Node.js, pnpm, Rust, Git or FFmpeg on the user's machine. The shell's runtime locator already checks `resources/runtime` and `runtime` beside the executable.
- Added `@tauri-apps/cli@2.13.1` as a build-only devDependency and root script `pnpm desktop:installer` (`pnpm package:runtime` followed by Tauri NSIS build in CI mode).
- Added `.github/workflows/desktop-windows.yml`: Windows runner builds the pinned runtime tools and NSIS installer, verifies the staged runtime, and uploads `Kator_0.1.0-alpha.1_x64-setup.exe` as the `kator-windows-x64-installer` workflow artifact (14-day retention). No publishing or release job is included.
- Updated baseline checker to ignore generated Rust `target/` directories; updated README, desktop README, notices and launch checklist.

## Environment

- Windows NT `10.0.26300.0` (Windows 11), x64; WebView2 runtime `159.0.4402.55`.
- Node.js `v22.21.1`, pnpm `11.20.0`, Rust/Cargo `1.100.0` on the development host for building; installed app uses its bundled Node.js `22.23.2`, MinGit `2.56.1.2` and FFmpeg/FFprobe `9.1-36-g6a99270c64`.
- Tauri CLI `2.13.1`; NSIS `3.13` and `nsis_tauri_utils` `0.6.1` fetched and hash-validated by Tauri CLI during build.

## Commands and outcomes

| Command | Outcome |
| --- | --- |
| `pnpm typecheck` | Passed all four workspace packages. |
| `pnpm desktop:installer` | Passed using the merged "package:runtime" output; release binary compiled and NSIS produced `apps/desktop/src-tauri/target/release/bundle/nsis/Kator_0.1.0-alpha.1_x64-setup.exe` at `112.26 MiB` (`117,716,383` bytes), SHA-256 `00a5d47b07a3b1f63d0e45e2fce9fe1099e7901608f5fcf64ef619fe1a4b2c84`. |
| Silent install into an isolated temporary directory (`Start-Process ... -ArgumentList '/S', '/D=<temp>\Kator' -Wait`) | Exit code `0`; installed `kator-desktop.exe`, `uninstall.exe`, `runtime/` containing Node.js, Git, FFmpeg/FFprobe shared DLLs, built server/web/workspace packages and license/notice files. |
| `node scripts/verify-desktop.mjs <installed>\kator-desktop.exe <installed>\runtime` | Passed against the **installed** files (not the repo build): WebView2 connected through private handoff with HTTP bootstrap `404` and no shared `connection.json`; bundled FFmpeg made a synthetic clip; imported/inserted/trimmed/saved `rev-0004` and exported `desktop-check.mp4` verified as MP4 with bundled ffprobe; graceful window close reaped sidecar; restart reopened the saved project/clip at `rev-0004`; forced crash had the Windows Job Object reap the sidecar tree. |
| Silent uninstall of installed copy with a sentinel file under the temp user-projects directory | Exit code `0`; install directory removed; sentinel project file `keep me` remained intact. |
| `cd apps/desktop/src-tauri && cargo fmt -- --check && cargo clippy --all-targets -- -D warnings && cargo test` | Passed: `5` Rust tests. |
| `pnpm check:baseline` | Passed after ignoring generated Rust `target/` output. |
| `pnpm fmt:check` on changed non-Markdown files | Passed; repository-wide Windows CRLF formatter issue in untouched files remains as recorded in PR A evidence. |

## Release prerequisites / gaps

- The installer is **unsigned** (no certificate in this environment) and is an experimental internal build; Windows Defender/SmartScreen behavior on exact artifacts, code signing and public distribution authorization remain pending. No automatic updater is included or authorized.
- The local install test used an isolated temporary install directory and isolated `KATOR_STATE_DIR`/`KATOR_PROJECTS_DIR` on this Windows host, not a clean separate Windows VM. A clean-machine installation with no developer tooling and WebView2 availability/missing-runtime recovery remains to be verified before release.
- The pinned FFmpeg build is GPL; public distribution requires GPL compliance or a reviewed LGPL replacement, complete codec/shared-library notices and SBOM/license review. WebView2 is expected from Windows; offline bootstrapper behavior has not been separately verified.
- The Windows CI workflow was added but not executed before this local evidence record; its artifact/result must be verified on the PR. Gate 6 remains open and is still required for release approval; no performance, security, integrity or release threshold is relaxed.
