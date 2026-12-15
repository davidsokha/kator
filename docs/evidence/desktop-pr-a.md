# Desktop packaging PR A — production runtime evidence

Date: 2026-12-16. Branch: `t3/desktop-production-runtime`, rebased on `main` (`204dfe7`). This records the experimental PR A slice and its review corrections under the [2026-12-16 ADR-D01 amendment](../adr-d01-native-desktop.md#amendment--experimental-desktop-packaging-2026-12-16). Record the merged commit when the PR closes. This is not Gate 6 acceptance or release approval.

## Implemented scope

- The local server serves the built React assets from `apps/web/dist` (`apps/server/src/web-assets.ts`) with symlink-aware path containment, MIME/cache headers and security headers.
- The connection bootstrap is explicitly opt-in: it requires both `webRoot` and `connectionBootstrap: true` in the server configuration (`apps/server/src/index.ts`). The local browser launcher enables it; headless server and agent runtime configurations keep both bootstrap routes disabled (`404`). Tauri's trusted credential handoff remains PR B work.
- The built editor fetches the same-origin connection bootstrap in production as well as development (`apps/web/src/App.tsx`). Vite remains a development/browser-test tool only.
- `apps/server/src/kator.ts` no longer spawns Vite or requires pnpm at runtime. `pnpm start` and `pnpm kator` build the workspace and serve the editor locally; `--web-port` is accepted only as a compatibility option.
- Central runtime tool resolution (`apps/server/src/runtime-tools.ts`) prefers explicit absolute overrides, then the staged runtime layout (`node/`, `git/cmd/`, `ffmpeg/bin/`), and fails closed in a packaged runtime instead of silently using host tools. Git project history and all FFmpeg/ffprobe call sites use it.
- Pinned runtime tool preparation (`scripts/prepare-runtime-tools.mjs`, `scripts/runtime-cache.mjs`) keys cache directories by exact tool version and archive SHA-256, records metadata with the prepared binary SHA-256, and verifies the binary before reuse and before staging. `scripts/package-runtime.mjs` verifies staged binary digests and records them in `runtime-manifest.json`; `scripts/verify-runtime.mjs` rechecks them before launch.
- Staging cleanup (`scripts/runtime-staging.mjs`) refuses symlinked paths, files, and existing directories that do not carry the Kator staging marker (or the earlier PR A manifest). Only verified Kator-owned staging directories are deleted.
- `scripts/verify-runtime.mjs` launches the staged runtime with an empty `PATH`, verifies the static editor, authenticated API, and bundled Git init/add/commit.

## Environment

- Windows NT `10.0.26300.0` (Windows 11), x64.
- Node.js `v22.21.1`, pnpm `11.20.0`, Git `2.51.2.windows.1`, FFmpeg `8.1.1-full_build-www.gyan.dev` on the development host.
- Chrome installed locally for the production-served Playwright smoke test (`KATOR_E2E_BROWSER_CHANNEL=chrome`).
- Staged runtime uses its own Node.js `22.23.2` and MinGit `2.56.1.2`; the development host versions are not used by `verify:runtime`.

## Commands and outcomes after review corrections

| Command | Outcome |
| --- | --- |
| `pnpm typecheck` | Passed all four workspace packages. |
| `pnpm build` | Passed; static web assets emitted to `apps/web/dist` (Vite reported the existing large-chunk advisory for the main bundle). |
| `pnpm --filter @kator/server exec vitest run --config ../../vitest.config.ts --root . src/runtime-tools.test.ts src/web-assets.test.ts src/project-launch.test.ts` | `3` files passed, `13` tests passed, `1` skipped (connection-file mode check skipped on Windows). Includes disabled-bootstrap negative tests and real project creation/reopen with Git. |
| `node --test scripts/runtime-packaging.test.mjs` | `3` tests passed: version/checksum cache keying and binary-digest verification, refusal to delete an unrelated directory with a surviving sentinel file, and refusal of a symlinked staging path with a surviving target sentinel. |
| `pnpm --filter @kator/web test` | Passed: `44` test files, `304` tests, and baseline manifest check (`40` screenshot files) passed. |
| `KATOR_E2E_BROWSER_CHANNEL=chrome pnpm --filter @kator/web test:e2e:production` | Passed: `1` Playwright test against the built editor served by the real local Kator server; project loaded, connected, accepted a manual delete edit, and committed the new revision. |
| `pnpm runtime:tools` | Passed; used/verified pinned archives and prepared the keyed caches for Node.js `22.23.2` and MinGit `2.56.1.2`; SHA-256 pins `1177b4137ba5adaa56354ae40f1080c7450e8ae09cecb47da459d1c52ac99f97` and `e9a9cad9be796c049d2bf709aadb728d85615011675b8e0c67548bda66f30d28`. |
| `node scripts/package-runtime.mjs` | Passed; staged `build/runtime` for `win32-x64` with verified Node.js and Git binaries, resolved workspace dependency copies, normalized package metadata, staging marker and recorded tool digests. FFmpeg is not bundled in PR A (`ffmpeg: null`). |
| `node scripts/verify-runtime.mjs build/runtime` | Passed with `PATH` set to an empty directory: bundled Node.js serves the editor, static assets return `200` and missing assets `404`, bootstrap supplies the token, authenticated `/health` and `/api/library` return `200`, recorded binary digests match, bundled Git initializes and creates a commit, no Vite or workspace symlinks are present. |
| `pnpm check:baseline` | Passed after this evidence file was updated. |
| `pnpm --filter @kator/server test` (Windows host) | Ran the full server suite: `307` passed, `59` failed, `13` skipped. Failures are the documented Windows environment limitations in this checkout (SQLite `EBUSY` cleanup, symlink `EPERM`, POSIX shell fixture `EFTYPE`, CRLF-vs-LF fixture comparisons); no failure pointed at the PR A changes. Linux CI remains the full-suite acceptance run. |
| Targeted Prettier check on changed non-Markdown files | Passed. Repository-wide `pnpm fmt:check` fails on this Windows checkout because 277 untouched files fail the existing line-ending formatting check; no untouched files were reformatted. |

## Not yet verified / open for later slices

- Linux GitHub Actions CI runs `pnpm fmt:check`, `pnpm typecheck`, `pnpm test` and `pnpm build` on the opened PR; its result is recorded on the PR.
- Full Playwright screenshot suite and Gate 6 qualification were not rerun for this slice; the production-served smoke test ran against the built editor.
- FFmpeg/ffprobe are resolved through the same staged-tool interface but are not bundled until PR C; a packaged runtime without FFmpeg fails closed on media operations. Import/edit/save/export on a clean Windows machine remains for PR B–D.
- Tauri 2 shell/Rust supervision and trusted credential handoff (B), native dialogs/drop/app data directories/media binaries (C), installer/icon/Start menu/CI artifacts (D), and the final binary license/SBOM/Defender/signing review remain open.
- Gate 6 remains open; this evidence does not relax any performance, security, integrity or release threshold.
