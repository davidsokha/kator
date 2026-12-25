# Split updates — design proposal

**Status:** layout and spike approved by the owner 2026-12-20. The spike passed and slice 1 is implemented. Slice 2 has workflows that build, sign and publish release files, but they have not run on GitHub and nothing has been released. Slice 3, the in-app updater, is implemented, including going back to the previous version. [ADR-D01](adr-d01-native-desktop.md) does not authorize an automatic updater or a release, and Gate 6 stays open.

## Problem

Tauri's official [updater](https://v2.tauri.app/plugin/updater/) downloads and runs a complete installer for each release. Most of Kator's installer is third-party tools that rarely change.

| Component | Compressed | Changes |
| --- | --- | --- |
| `app`: server, web UI, packages, sandbox helper, voice presets | 1.8 MB | Every release |
| `shell`: `kator-desktop.exe` | 2.8 MB | Every release |
| `ffmpeg` | 57.5 MB | Rarely |
| `node` | 22.5 MB | Security updates |
| `workers-onnx`: OCR, speech, separation and their libraries | 7.3 MB | Sometimes |
| `workers-voxpocket`: CPU and Vulkan | 6.0 MB | Sometimes |
| `workers-whisper`: CPU and Vulkan | 5.0 MB | Rarely |
| `git`: trimmed MinGit | 3.1 MB | Rarely |

Measured 2026-12-20 on the Windows x64 runtime without CUDA, using `xz -6` on each component. NSIS results will differ slightly.

**Target:** a release that changes only Kator's code downloads about 5 MB. Changing one tool adds only that tool.

## Proposal

Each release publishes:

1. **Full installer**, for new users and recovery. It works offline, as today.
2. **Update installer**, containing only `shell`, `app` and the runtime manifest.
3. **Component archives**, one for each component version. Releases reuse an archive until its contents change.
4. **Update feed** (`latest.json`), in Tauri's format plus the URL, size and SHA-256 of each component archive. It lives on a fixed `updater` release, because GitHub's `/releases/latest` skips pre-releases.

### Installed layout

```text
<install dir>/
  kator-desktop.exe
  runtime/                     app files and runtime-manifest.json
  kator-components/
    ffmpeg-<sha256>/
    node-<sha256>/
    ...
```

`runtime-manifest.json` maps each component to one exact digest of its file names and contents. There are no version ranges, so a release runs only with the tools it was tested with. Component folders are never modified after installation, so old and new versions can sit side by side.

The server resolves bundled paths in `runtime-tools.ts` and `local-tasks.ts`, and the shell resolves Node in `supervisor.rs`. All of them read the component map. When a runtime has no map, they keep today's single-folder layout, which Desktop Dev still uses. Directory junctions would avoid that change, but they complicate path containment checks and make uninstalling riskier, so this design does not use them.

**The `kator` command.** `runtime/bin/kator.cmd` starts the bundled Node with the app's state folder, so commands find a project that is open in the app. Packaging writes it with the exact Node folder, and every update replaces it together with the app. The last page of the full installer has a checkbox, selected by default, that adds `runtime/bin` to the user's `PATH`. `kator-desktop.exe --command-path add|remove` makes the edit, because NSIS cuts off long values. Updates and silent installs leave `PATH` as it is, and uninstalling removes the entry.

### Update flow

1. Kator checks the feed with Tauri's updater plugin, which offers only newer versions.
2. The user sees the version, release notes and actual download size, then chooses **Download**.
3. Kator downloads only the missing components and the update installer, checks each component's size and SHA-256, and unpacks each component into a staging folder. It renames the folder into place only when complete. An interrupted download can resume.
4. The user chooses **Restart to update**. Kator refuses while an export, agent session, dubbing, voice, transcription or model job is running, and names the job.
5. The server stops cleanly, then the plugin verifies the update installer again. The installer stops if a component it needs is missing. Otherwise it replaces `shell` and `app` and restarts Kator.
6. After the new server reports ready, Kator removes components that neither the current nor the previous version uses.

Cancelling or failing before step 5 leaves the installed version untouched.

### In the app

`apps/desktop/src-tauri/src/updater.rs` owns the state and `update_files.rs` handles the tools. **Settings → About → Updates** shows them. A header button appears once a check finds an update: **Download update** starts the download, then the button shows its progress and becomes **Restart to update**. If the download fails or running work blocks the restart, it leads to Settings, which explains why. Before restarting, the shell asks the local server for running work (`GET /api/activity`) and refuses if there is any, or if the server does not answer.

Testers turn on **Get test versions early** in Settings → About → Updates to use the test feed. Kator remembers the choice in its update folder, and the environment variable `KATOR_UPDATE_CHANNEL=test` also selects it. A channel with no release yet makes GitHub answer 404, which Kator reports as no update for that channel instead of a connection problem. Debug builds also accept a local feed and key, which `node tools/benchmarks/split-update/update-e2e.mjs` uses to update a throwaway installation from start to finish.

### Recovery

**Going back to the previous version (implemented, `apps/desktop/src-tauri/src/rollback.rs`):**

- The update installer moves the old `runtime/` to `kator-previous/` and copies the old program and uninstaller there. Cleanup keeps that version's tools. The next update replaces this copy, so Kator can go back one version.
- **Settings → About → Updates → Go back** asks for confirmation and refuses while work is running, like an update. It then stops the server, swaps the files and restarts. It needs no download. If a file cannot be moved, the earlier moves are undone and Kator restarts on the same version with an error.
- If the server of the new version does not start, a Windows message offers to go back.
- Kator refuses when the new version has a higher `DATA_FORMAT_VERSION` (`packages/contracts`), because the old one might not read its data. `apps/server/src/data-format.test.ts` fails when the project database changes, so that each change gets a decision. Other saved formats need the same decision in review.
- A full installer replaces every tool, so it keeps no previous version. Releases made before this feature cannot be restored either.
- If the desktop program itself does not open, Kator cannot ask. The user then installs a full installer again.

Not built yet:

- **Missing or damaged component at startup:** Kator fails closed and offers to download it again or open the full installer page. It never falls back to a tool on PATH.

The update installer already stops on a PC without Kator and points to the full installer.

## Security

- The updater will use `requireSignedVersion`. The signature then covers both the installer and its version, so a tampered feed cannot offer an old signed installer as a new one (checked in `tauri-plugin-updater` 2.14.1).
- The feed itself is not signed. Its component hashes only guide the download. The signed update installer contains the exact digests the app will use, so a substituted component is never run.
- The private key stays outside source, CI logs and artifacts. Losing it means existing installs cannot accept updates, so it needs an offline backup and a documented replacement process.
- Updater signatures do not replace Windows code signing. Unsigned installers can still trigger SmartScreen. Per the [release policy](12-release-maintenance.md), updates stay user-started until code signing is available.
- Archives are unpacked with path containment checks and limits on file count and unpacked size.

## Privacy

Update checks contact only the release host. That host sees the IP address and request headers. Kator sends no project data, installation ID or analytics.

No automatic checks by default. **Settings → Check for updates** starts one. The optional **Download updates automatically** setting checks at startup and downloads a found version by itself, so the user only selects **Restart to update**. A failed or cancelled automatic download is not retried until the next start. `PRIVACY.md` describes both.

## Build rules

- Component digests must not change when their inputs do not. Native workers are not guaranteed to rebuild byte for byte, so a release reuses the published archive for the same pins and build inputs instead of rebuilding it. Otherwise every update would download the workers again.
- The feed records what each component was built from. With the same inputs, `build-release.mjs` downloads the published archive, verifies it and packages that instead of the new build. If the file list differs, it stops until `COMPONENT_REVISIONS` is raised.
- A component archive (`.pack.zst`) is a zstd stream of a file list with hashes, then the file contents. It cannot hold links or unsafe paths.
- The script reports the download size from the previous release, and which tools changed.
- The optional NVIDIA package remains separate. It is tied to the worker version, so updating `workers-voxpocket` means downloading it again. The update prompt must say so.
- Component archives contain their own licenses and notices.

## Build time

The first release builds took about 24 minutes. Most of that repeated work whose inputs had not changed, so:

- **The full installer carries the component archives** that updates download, instead of the loose files. Nothing is compressed twice. Before changing the installed version, the installer unpacks them with the app's own verified unpacker (`kator-desktop.exe --install-tools`). A damaged archive or full disk stops the installation and leaves the old version working.
- **Archives are kept while a tool is the same.** Each one is checked against the tool's contents before it is used again.
- **The app and the desktop program build at the same time** (`scripts/stage-installer.mjs`).
- **Voice programs, the four Rust helper programs, the desktop program's libraries and archives are reused** from earlier release runs (`scripts/release-cache.mjs`).

Releases do not use GitHub's shared cache, because other workflows can write to it. They accept only an artifact from a successful, manually started run of `release-windows.yml` on `main`. These expire after 90 days, which forces a full rebuild. A helper program is compiled again when any file in its crate or its compiler version changes. The app and the desktop program are compiled for every release.

## Publishing a release

Each release still needs the owner's authorization under the [release policy](12-release-maintenance.md).

1. Raise the version in `tauri.conf.json` and `Cargo.toml`, and merge to `main`.
2. Run **Draft Windows release** on `main`. It builds, signs, installs and updates on the runner, then saves a draft. [Slow build results](#build-time) come from earlier release runs; select **clean** to build everything again. The files are also a workflow artifact for 3 days, which signed-in GitHub users can download.
3. Review the draft and publish it as a pre-release. **Offer update** then downloads and verifies every file and updates the `updater-test` feed.
4. Test the update on a PC with **Get test versions early** turned on.
5. Run **Offer update** on `main` with the tag. It verifies again and updates the `updater` feed for everyone, using the same files that were tested.

Only the signing command can read the key. Both channels refuse an older version. Keep published releases, because later feeds point to their component archives.

## Options not chosen

| Option | Reason |
| --- | --- |
| Full installer for every update | Simplest, but downloads about 105 MB each time. It is the fallback if the spike fails. |
| Binary patches between installers | Smallest downloads. One [third-party Tauri plugin](https://github.com/Chahdane/tauri-updater) does this, but it is pre-release and turns off installer compression, which would make the first download much larger. |
| Tiny installer that downloads everything | Same total download, no offline install, and setup fails if the connection drops. |

## Work plan

| Step | Result |
| --- | --- |
| **Spike** (done) | On a test install, prove that the update installer keeps `kator-components/`, removes obsolete `app` files, and that uninstalling removes only Kator's files |
| 1. Component layout (done) | Packager, server and shell support the component map. Full installer only, with no network access |
| 2. Release files (implemented, not run on GitHub) | Archives, signed update installer, feed, digest reuse check and size report |
| 3. Updater (implemented) | Check, download, verify, restart, go back, Settings UI in English and Khmer, privacy text |

The spike matters because the generated NSIS script removes a fixed list of files on uninstall. It would not know about components downloaded later, or delete files that a new version dropped. The [spike](#spike-results-2026-12-20) handles both with an [installer hook](https://v2.tauri.app/distribute/windows-installer/) limited to Kator's own folders.

### Required tests

- App-only update, one changed tool, several skipped versions, and no change.
- Wrong signature, hash, channel, target or size; replayed older manifest; unsafe archive paths.
- Connection loss, full disk, and the process being killed at each step.
- Restart refused during each type of active job.
- Failed first start followed by going back, including a project schema change.
- Uninstall after updates leaves projects, originals and user settings in place.
- Clean Windows PC without developer tools, and Defender behavior on the exact files.

## Owner decisions (2026-12-20)

- The split layout and the spike are approved.
- Update checks are manual, with an optional automatic check and download at startup that is off by default. Installing always waits for **Restart to update**.
- Updates are hosted on public GitHub Releases.
- Kator will not buy a Windows code signing certificate before the first public release. Windows may warn users when they install it, and updates stay user-started.

**Update signing key (decided 2026-12-20):** Kator has its own key. The private key and its password are secrets of the GitHub `release` environment, which only workflows on `main` can use. The owner keeps an offline backup. This free key is separate from a Windows certificate. The updater must be built with this public key, also stored in `apps/desktop/src-tauri/update-key.pub`:

```text
dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDE4Mzc2MzY3MDMwRUI3NzMKUldSenR3NERaMk0zR0hGdDhaM1hTb0kzWXVYd3Q0VElJTTNvaVhRMW5ZU0NGU0hCRzhzUEN6QVIK
```

## Reference: Gaming Hub

The owner's Gaming Hub app already ships Tauri updates from a separate public release repository, with a signing key stored as a GitHub Actions secret. Kator should reuse these parts:

- Tauri's updater plugin and signing, instead of a custom signed manifest.
- A fixed `updater` release for the feed and a separate `updater-test` channel for testing real updates.
- Download first, then install only when the user chooses **Restart to update**.

Kator does not need a separate release repository, because its source repository is already public. Kator also differs in three ways. It does not check or download automatically by default. It refuses to restart during active jobs. It splits the download, because Gaming Hub's full installer is only 13 MB and Kator's is 105 MB. Kator also needs its own signing key.

## Spike results (2026-12-20)

`node tools/benchmarks/split-update/spike.mjs` passed 14 of 14 checks on one Windows 11 PC. With the production hooks and a full upgrade added, it passed 16 of 16. A later check that the same version can be installed again makes 17 of 17. It builds real NSIS installers for a throwaway product, with the real shell and app files and small stand-in components. The update installer was **4.8 MB**.

- An update keeps bundled and downloaded components and removes files the new version dropped.
- A missing component, a locked file or an older version stops the update and leaves the installed version working.
- Uninstalling removes all Kator files, including components downloaded later.
- The update installer refuses to run on a PC without Kator, or when opened by hand.

Findings that slices 1 and 3 must keep:

1. **The install folder can contain user data.** The default is `%LOCALAPPDATA%\Kator`, which source runs also use for state, including projects. Cleanup must remove only the named Kator folders. This is why the component folder is called `kator-components`.
2. **NSIS `RMDir /r` follows directory links.** The first run deleted a file outside the install folder through a test junction. The hooks now use `rd /s /q`, which removes only the link.
3. **Opened by hand, Tauri's installer offers to uninstall first.** That would remove components the small installer cannot restore, so it stops unless Kator started it with `/UPDATE`.
4. The template closes the running app after the pre-install hook, so the hook must do it before moving files.

Not tested: closing and restarting a running Kator, a process kill or power loss during installation, and a clean Windows PC. These remain in the required tests. The full installer now uses these hooks. The update installer does not ship yet.
