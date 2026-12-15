# Desktop packaging PR A — production runtime evidence

Date: 2026-12-16. Branch: `t3/desktop-production-runtime`, based on `3615870`. This records the working-tree implementation of the experimental PR A slice under the [2026-12-16 ADR-D01 amendment](../adr-d01-native-desktop.md#amendment--experimental-desktop-packaging-2026-12-16); record the merged commit when the PR closes. This is not Gate 6 acceptance or release approval.

## Implemented scope

- The local server serves the built React assets from `apps/web/dist` (`apps/server/src/web-assets.ts`) with symlink-aware path containment, MIME/cache headers and a same-origin connection bootstrap route. `/api/*` and `/health` still require the bearer capability token.
- The built editor fetches the same-origin connection bootstrap in production as well as development (`apps/web/src/App.tsx`). Vite remains a development/browser-test tool only.
- `apps/server/src/kator.ts` no longer spawns Vite or requires pnpm at runtime. `pnpm start` and `pnpm kator` build the workspace and serve the editor locally; `--web-port` is accepted only as a compatibility option.
- Central runtime tool resolution (`apps/server/src/runtime-tools.ts`) prefers explicit absolute overrides, then the staged runtime layout (`node/`, `git/cmd/`, `ffmpeg/bin/`), and fails closed in a packaged runtime instead of silently using host tools. Git project history and all FFmpeg/ffprobe call sites use it.
- `scripts/prepare-runtime-tools.mjs` downloads and checksum-verifies pinned Node.js `22.23.2` and MinGit `2.56.1.2` archives (pins in `scripts/runtime-pins.mjs`). `scripts/package-runtime.mjs` stages server, web, workspace packages and resolved `node_modules/@kator/*` copies under `build/runtime` with normalized dependency versions and no pnpm symlinks. `scripts/verify-runtime.mjs` launches the staged runtime with a minimal `PATH`.

## Environment

- Windows NT `10.0.26300.0` (Windows 11), x64.
- Node.js `v22.21.1`, pnpm `11.20.0`, Git `2.51.2.windows.1`, FFmpeg `8.1.1-full_build-www.gyan.dev` on the development host.
- Staged runtime uses its own Node.js `22.23.2` and MinGit `2.56.1.2`; the development host versions are not used by `verify:runtime`.

## Commands and outcomes

| Command | Outcome |
| --- | --- |
| `pnpm typecheck` | Passed all four workspace packages. |
| `pnpm build` | Passed; static web assets emitted to `apps/web/dist` (Vite reported the existing large-chunk advisory for the main bundle). |
| `pnpm --filter @kator/server exec vitest run --config ../../vitest.config.ts --root . src/runtime-tools.test.ts src/web-assets.test.ts src/project-launch.test.ts` | `3` files passed, `12` tests passed, `1` skipped (connection-file mode check skipped on Windows). Covers tool resolution/fail-closed behavior, static serving/traversal/bootstrap auth, and real project creation/reopen with Git. |
| `pnpm --filter @kator/web exec vitest run --config ../../vitest.config.ts --root . src/editor/optimistic-app.test.tsx` | `11` tests passed; production connection bootstrap change did not regress optimistic editing. |
| `pnpm --filter @kator/web test` | Passed: `44` test files, `304` tests, and baseline manifest check (`40` screenshot files) passed. |
| `pnpm runtime:tools` | Passed; downloaded Node.js and MinGit archives and verified SHA-256 `1177b4137ba5adaa56354ae40f1080c7450e8ae09cecb47da459d1c52ac99f97` and `e9a9cad9be796c049d2bf709aadb728d85615011675b8e0c67548bda66f30d28`. |
| `node scripts/package-runtime.mjs` | Passed; staged `build/runtime` for `win32-x64` with bundled Node.js and Git, resolved `@kator/contracts`/`@kator/core` copies, and no `workspace:*` dependency references. FFmpeg is not bundled in PR A (`ffmpeg: null`). |
| `node scripts/verify-runtime.mjs build/runtime` | Passed with `PATH` set to an empty directory. Verified the bundled Node.js runs the server, `GET /` and the built JS entry return `200`, missing static asset returns `404`, the same-origin connection bootstrap supplies the token, authenticated `/health` and `/api/library` return `200`, and bundled Git initializes a repository and creates a commit. Runtime contains no `node_modules/vite` and no symlinked workspace packages. |
| Targeted Prettier check on changed non-Markdown files | Passed. Repository-wide `pnpm fmt:check` fails on this Windows checkout because 277 untouched files fail the existing line-ending formatting check; no untouched files were reformatted. |
| `pnpm check:baseline` | Passed after this evidence file was added. |
| Existing `apps/server/src/index.test.ts` symlink containment test | Failed on Windows `fs.symlinkSync` with `EPERM`; existing environment limitation, unrelated to PR A. |

## Not yet verified / open for later slices

- Full workspace test suite, Playwright browser suite and Gate 6 qualification were not rerun for this slice.
- FFmpeg/ffprobe are resolved through the same staged-tool interface but are not bundled until PR C; a packaged runtime without FFmpeg fails closed on media operations. Import/edit/save/export on a clean Windows machine remains for PR B–D.
- Tauri 2 shell/Rust supervision (B), native dialogs/drop/app data directories/media binaries (C), installer/icon/Start menu/CI artifacts (D), and the final binary license/SBOM/Defender/signing review remain open.
- Gate 6 remains open; this evidence does not relax any performance, security, integrity or release threshold.
