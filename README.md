# Kator

In **Settings → Local AI**, select **Download from Hugging Face** for PP-OCRv6 Small (31 MB), SenseVoiceSmall INT8 (240 MB), Whisper Large v3 Turbo (574 MB), VoxPocket v6.3 Q8_0 (1.03 GB) or VoxCPM2 Q8_0 (2.64 GB). SenseVoice is experimental and its redistribution review remains open. Click again after an interruption to resume. Kator verifies the SHA-256 before installation. **Install from folder** remains available offline.

For local Khmer speech recognition, download **Krama INT8** in **Settings → Local AI → Khmer transcription**. It runs on the native Krama worker (no Python); see [Krama Khmer speech](docs/research/khmer-asr/krama-preview.md) for source-build setup and evidence. Auto-detect in Accurate mode uses Whisper. Choose **Transcript → Speech → Accurate → Khmer** and check for the Krama label before transcribing.

<img src="assets/brand/logo.svg" alt="Kator icon" width="96" />

**កាត់ត · Cut. Join. Create.**

**The agent-native video editing IDE.** Local-first. Human-controlled. Agent-powered.

Kator is a desktop-oriented video editing workspace where people and locally authenticated AI agents share an editable, non-destructive project. Deterministic editing commands, compact context and reviewable revisions let the model focus on creative intent rather than frame arithmetic.

Official identity: `kator.app` · [GitHub organization](https://github.com/kator-app) · npm scope `@kator-app/*`. The current development repository and private workspace package names are unchanged pending the [identity migration](https://github.com/davidsokha/kator/issues/53). Domain registration does not mean a website or npm packages are published.

## Project status

Experimental Phase 0 source-runnable prototype; experimental desktop packaging development is permitted by the 2026-12-16 amendment to [ADR-D01](docs/adr-d01-native-desktop.md), but no installer or supported release exists. Gates 1–5 are accepted; Gate 6 integrated acceptance remains open and is still required for release approval. See the [current gate status and evidence](docs/launch-checklist.md) for acceptance and outstanding blockers. The first milestone is an integrated import, agent proposal, manual refinement and verified MP4 export workflow; that complete editor workflow is not yet accepted.

## What works today

- Create and reopen local projects; link original video, image and audio files without copying or modifying them. Detect missing or changed originals on reopen.
- React editing workspace with an Asset Library sidebar (Media, Voices, Templates, Sounds, Music, Text, Stickers, Filters, Effects and Transitions categories with Import/Favorites/Library scopes, compact search/filter/sort/view controls, local favorites and a wide-layout scope rail), preview, DOM timeline, inspector, agent chat and proposal review. The timeline scrolls horizontally to keep the playhead in view while playing, seeking or stepping frames. Categories other than Media show explicit not-available states until built-in packs exist, and no mock library assets are shown.
- Insert registered media, remove selected clips without ripple, move, trim, split and nudge clips; revision-aware undo/redo; optimistic manual edits with ordered server validation and rollback on refusal.
- Change stage dimensions, resize track rows, lock, mute or hide tracks. The MP4 export foundation implements mute/hide; full preview/export composition parity remains under acceptance.
- In the browser, drop video, audio or images on the start screen or the editor, or choose **Import media → Upload from this computer**. Because a web page cannot see file paths, Kator saves a copy in its local state directory (`uploads/`) and imports that copy; nothing leaves the computer, uploads show progress and can be cancelled, and **Settings → General** can remove copies no project uses. The desktop app links dropped files in place instead. See [managed uploads](docs/11-project-lifecycle.md#managed-browser-uploads).
- Create, open and switch projects, browse for media (including Matroska `.mkv`, previewed through a proxy; pick an audio track in the inspector when the file has several) and import it from the editor. Browsing is limited to your home folder and mounted drives, and originals stay where they are.
- Multi-language UI localization with Khmer (`ភាសាខ្មែរ`, `km`) alongside English (`en`) in Settings (`System`, `English`, `ខ្មែរ (Khmer)`), bundled `Noto Sans Khmer` UI font fallback, Western `0-9` numerals (`km-KH-u-nu-latn`), and physical key-code fallback for Khmer keyboard shortcuts; see [ADR-L10N-01](docs/08-roadmap-decisions.md#adr-l10n-01--multi-language-ui-localization-with-khmer-first-2026-12-16).
- Short-drama reel editing: reframe each clip (fit or fill, zoom, position) with sliders or by dragging the preview; cover burned-in subtitles with blur or black; write, time, style, import (`.srt`) and save Khmer or English subtitles, in a side list or a wide script table with speakers, per-line playback, reading-speed flags and find and replace; place a voiceover that lowers other tracks; export the whole timeline or a part of it to a chosen folder and open that folder from the dialog. Experimental; see [ADR-P1-01](docs/08-roadmap-decisions.md#adr-p1-01--short-drama-reel-editing-in-the-existing-composition-and-export-path). Not included: transcription, translation, generated voices and saved export ranges.
- Settings → Local AI manages the seven verified local model packages and an optional NVIDIA acceleration package: install a verified copy from a package folder on the computer (native desktop folder picker in the desktop app, folder browser otherwise; sizes and SHA-256 checked before publication), re-verify installed files, inspect storage/free space and remove copied files after confirmation. Voice generation with VoxPocket and VoxCPM2 remains experimental. The existing Transcript panel can read burned-in subtitles with installed PP-OCRv6 Small through the supervised native OCR worker, showing live progress and cancel while it waits; review of the resulting lines is optional, with lines added as read unless skipped. Drag or resize the subtitle area on the preview, test one sample frame at the playhead, then read the chosen area with an optional language tag and review before adding. The experimental runtime packager bundles the pinned native worker and ONNX Runtime library alongside the existing tools, while users install model files separately. See [local model management](docs/local-ai-model-management.md) and [local OCR integration](docs/local-ai-ocr.md). This does not change Gate 6 or Stage C3 status.
- Server-generated waveform peaks, thumbnails, filmstrips, 540p editing proxies and contact-sheet scrub previews, using per-asset media grants. Unsupported proxy timing falls back to originals. Proxy and export checks get time in proportion to the footage, so a full phone-shaped HEVC episode previews and exports; the monitor says when a first preview is being prepared. Physical low-end hardware acceptance is pending.
- Agent media context: `find_shots` lists deterministic, sampled shot candidates with stable IDs and exact source ranges, and `get_contact_sheet` returns a cached contact-sheet image of one asset, with a text legend mapping each tile to its candidate (labels are not drawn on the image). These are time samples, not scene detection. Sheets are refused for sources whose frames cannot be matched to exact times (variable frame rate, dropped frames or a video stream shorter than its file); each tile's decoded timestamp is checked against its legend time. With consent, the image goes to the selected provider. Both native providers passed all six authorized blind synthetic visual-selection trials at `f3f8347`; this is not general scene-understanding validation.
- Server-side proposal staging, review, checkpoint/restore and native Codex/Claude adapters. Both providers passed controlled application-path acceptance using their own sign-in. The source launcher can register them through the optional, restricted Gate 3 gateway, and a bounded authenticated run through it passed (see [Gate 5 evidence](docs/gate-5-evidence.md)).
- Rough-cut assembly (`assemble_rough_cut`, PR E under [ADR-G5-04](docs/08-roadmap-decisions.md#adr-g5-04--rough-cut-deterministic-lint-and-bounded-repair), merged in #42, accepted in Gate 5): translates ordered `(assetId, shotId)` candidates or explicit source ranges and optional D12 template overlays on the primary picture track into `EditCommand[]`, runs exact rational lint on the round-tripped composition with at most one bounded repair pass, refuses without persisting a proposal on failure, and shares a concurrency-safe one-proposal-per-turn guard with `propose_revision`.
- Proposal review (PR F under [ADR-G5-05](docs/08-roadmap-decisions.md#adr-g5-05--revision-derived-proposal-review-and-non-destructive-beforeafter-preview), merged in #43, accepted in Gate 5): derives clip/template diffs, duration delta, lock conflicts, warnings, and automatic repair disclosures from the base and compiled proposed compositions, with a non-destructive Before/After preview in the Review tab and whole-proposal approve/reject.
- Bounded local diagnostics and economy evaluation (PR G under [ADR-G5-06](docs/08-roadmap-decisions.md#adr-g5-06--bounded-local-diagnostics-metrics-and-separated-offlinelive-economy-evaluation-pr-g), merged in #44; frozen exit harness in #45/#46; Gate 5 accepted on 2026-12-11): allowlist-only append-based local diagnostic store (30-day / 50 MiB retention, separate from project/recovery state), authenticated loopback export/clear/toggle endpoints (`GET /api/diagnostics`, `POST /api/diagnostics/clear`, `POST /api/diagnostics/settings`), deterministic offline evaluation suite, and the consent-gated blind-permutation evaluation harness (`tests/gate-5-harness/run-live-economy-eval.mjs`, which passed `6/6` authorized live trials at `f3f8347`; see [Gate 5 evidence](docs/gate-5-evidence.md)).

- Three templates (editorial title, lower third, callout) with validated, stage-adaptive layouts. The server draws each one with FFmpeg into a transparent PNG using one bundled, pinned font (Inter SemiBold). The preview and the exporter both show that PNG with the same fade. Latin text only; text that does not fit the stage is refused. All six template screenshots are owner-approved.
- Scoped provider-to-UI routing; 31 owner-approved visual baselines in total (24 from Gate 4, seven from Gate 5).
- Kator-owned, revision-bound FFmpeg MP4 export from registered originals and templates, with progress, cancellation and no-overwrite publication. Basic real-media and template export tests pass; exact frame counts, full composition parity and integrated acceptance remain outstanding.

The isolated OpenFilm harness is historical feasibility evidence, not the active exporter. The bounded Gate 5 economy workflow is accepted; the complete integrated editor demonstration, provider use outside the restricted test gateway, physical hardware and security/privacy/recovery acceptance remain open. See the [launch checklist](docs/launch-checklist.md). Experimental desktop packaging now proceeds in parallel with open Gate 6 work under the [2026-12-16 amendment to ADR-D01](docs/adr-d01-native-desktop.md#amendment--experimental-desktop-packaging-2026-12-16): Tauri 2 with Rust infrastructure and a Node.js 22 sidecar remains the target; Gate 6 is still required for release approval. [Playback feasibility](docs/adr-d02-playback-feasibility.md) remains open.

## Run from source

Building and developing from source require Node.js 22 (at least 22.18.0), pnpm 11.20.0, Git, and FFmpeg with ffprobe on PATH. Subtitle preview and export require an FFmpeg build with libass. From the repository root:

```sh
pnpm install
pnpm start
```

`pnpm start` builds the workspace and runs the local server serving the production React assets; the editor is served by Kator at the printed address, with no Vite dev server or pnpm needed by the running application. Open that address, then create a project and import media there. New projects are saved in `~/Kator Projects` (`KATOR_PROJECTS_DIR` overrides it).

To create a project from a whole folder instead:

```sh
pnpm kator "path/to/My Film.kator" --media path/to/footage
```

Use a new or empty project folder. Kator creates the project and serves the editor itself; open the printed editor address. Keep that process running. To reopen later:

```sh
pnpm kator "path/to/My Film.kator"
```

### Experimental desktop runtime staging (Windows x64 first)

The production runtime stages under `build/runtime` without Vite, pnpm workspace links or an installer. This is experimental packaging development permitted by the [ADR-D01 amendment](docs/adr-d01-native-desktop.md#amendment--experimental-desktop-packaging-2026-12-16); Gate 6 remains required for release approval. Pinned Node.js `22.24.0`, MinGit `2.56.1.2` and FFmpeg/FFprobe `9.1-55-g7b14643730` archives are downloaded and checksum-verified by `pnpm runtime:tools`; the staged runtime is started with only its bundled tools on a minimal `PATH`. The Tauri shell (PR B) and native media integration (PR C: native dialogs, drag-and-drop, application data directories and bundled media tools) are implemented; the Windows installer remains PR D.

```sh
pnpm runtime:tools     # verify and cache pinned Node.js + MinGit archives for win32-x64
pnpm runtime:voxpocket # build the Khmer voice runtime (CPU) from pinned source; needs VS 2022 C++ and Git
pnpm runtime:whisper   # build the Whisper transcription runtime (CPU and Vulkan) from pinned source
pnpm package:runtime   # build and stage build/runtime with resolved workspace dependencies
pnpm verify:runtime    # launch the staged runtime and check static editor + authenticated API
```

`pnpm runtime:voxpocket` builds VoxCPM.cpp `voxcpm_tts` from its pinned commit and reviewed patch with checksum-verified CMake, Ninja and nlohmann/json. It builds AVX2 CPU, Vulkan and CUDA workers, and `pnpm package:runtime` bundles all of them. CUDA needs the NVIDIA CUDA Toolkit 13.x at build time only. Pass `--without-cuda` to build without it; NVIDIA GPUs then use Vulkan. `node scripts/package-runtime.mjs --without-cuda` leaves an already built CUDA worker out of the package. `node scripts/export-cuda-voice-package.mjs` writes it to a folder. Users of such a build can download it (516 MB) or add that folder in **Settings → Local AI → NVIDIA acceleration** (RTX and GTX 16 GPUs with at least 4 GiB). Experimental voice generation reuses the loaded model for 60 seconds after each request. Kator tries a discrete Vulkan GPU with at least 4 GiB of local memory, then CPU on backend failure. Both Dub and Speak show the active speech backend. In Voice → Speak, generation shows the current stage and elapsed time. Cancel stops the current request and keeps your previous preview. After a worker failure or probe timeout, Kator retries GPU acceleration on the next line requested after one minute. A missing stop token fails the request instead of saving a partial line. Download the [Khmer voice model](https://huggingface.co/kator-app/VoxPocket-Khmer-GGUF) separately in **Settings → Local AI**. Original model credit — VoxPocket, Ing Muyleang. In Speak, Fast and Balanced use VoxPocket at five and ten steps. Quality and Dub prefer VoxCPM2 at ten steps with reference-only conditioning and pause compression. Studio compares two takes. In Settings → Local AI → VoxCPM2, confirm the 2.64 GB download from [Kator on Hugging Face](https://huggingface.co/kator-app/VoxCPM2-GGUF) or install voxcpm2-Q8_0.gguf from a local folder. Without it, Quality and Dub use VoxPocket at five steps and Studio uses eight. Audio checks flag silence, clipping, sustained tones and exact repeated audio blocks. They cannot verify pronunciation or transcript accuracy. Unchanged sentences from the last Speak request can be reused in memory for five minutes when editing. Regenerating the same full script runs synthesis again. Speak and Dub use a locally cleaned copy of each My Voices recording to reduce background noise during cloning. Preview retains the original recording. Only clone voices with permission. Do not impersonate anyone or create deceptive audio.

`pnpm runtime:whisper` builds whisper.cpp `whisper-cli` (`b5907`) twice from its pinned commit: a portable CPU build and a Vulkan build. The Vulkan build compiles its shaders with checksum-pinned conda-forge build tools (shaderc, glslang, SPIRV-Tools, Vulkan headers and loader import library); none of those tools are bundled. `pnpm package:runtime` stages both builds under `workers/whisper/{cpu,vulkan}/`. Accurate transcription picks its backend automatically: it probes Vulkan devices once, prefers a discrete GPU with at least 2 GiB of memory, then an integrated GPU, and otherwise runs on the CPU. If the Vulkan build fails to start or produces no valid output, the same job is retried on the CPU and Vulkan stays off until the app restarts. There is no backend setting. The Vulkan build loads the GPU driver's `vulkan-1.dll`, so machines without a Vulkan driver use the CPU build.

`node apps/server/dist/kator.js --editor` also serves the built `apps/web/dist` assets directly after `pnpm build`. The Vite dev server remains available only for browser development and the Playwright regression suite; it is not started by the `kator` runtime. The browser connection bootstrap is explicitly opted into by the local launcher and disabled by default for headless or agent-only server use. The Tauri shell in [apps/desktop](apps/desktop/README.md) additionally passes `--no-connection-bootstrap` and hands the sidecar connection to the WebView through its initialization script.

The experimental native shell builds and verifies on Windows with Rust 1.94+ and WebView2:

```sh
pnpm desktop:build
pnpm desktop:test
pnpm verify:desktop
```

To build the experimental Windows x64 NSIS installer (`apps/desktop/src-tauri/target/release/bundle/nsis/Kator_0.1.0-alpha.3_x64-setup.exe`):

```sh
pnpm desktop:installer
```

Windows installer CI runs on desktop, native runtime, packaging and build configuration changes. Editor styling, component tests and ordinary server logic use the normal workspace checks. The workflow caches the pinned tools and slow build results (Whisper, VoxPocket, Rust helper programs, desktop libraries and tool archives) and verifies restored outputs. Use **Desktop Windows installer → Run workflow** for an installer from any revision. Leave **Bypass native caches** enabled for clean qualification. Version tags always bypass native caches.

The installer places the app in `runtime/` and its third-party tools in `kator-components/` beside the executable, and installs per-user without requiring Node.js, pnpm, Rust, Git or FFmpeg on the machine. It is an experimental, unsigned internal build: Gate 6, signing, Defender behavior and the final license/SBOM review remain release prerequisites. Test versions are published as pre-releases and offered only on the test update channel. The installed app can check for updates in **Settings → About → Updates**; it never checks or downloads on its own unless the user turns on **Download updates automatically**, and it installs only when the user selects **Restart to update**. Testers turn on **Get test versions early** there to receive the test channel. Uninstalling removes installed application files and leaves user project folders untouched.

Run the production-served browser smoke test against the built editor with:

```sh
pnpm --filter @kator/web test:e2e:production
```

Set `KATOR_E2E_BROWSER_CHANNEL=chrome` to use an installed Chrome instead of Playwright's bundled Chromium.

Files directly inside the media folder are linked in place. Video and image clips are placed end to end at the first video's frame rate; audio files are registered but not placed automatically. Settings → Providers → Default models saves separate Agent and Translation choices on this device. Changes in Agent and Voice → Dub also carry over to other projects. Generate sends subtitle text to the selected provider. Audio and video remain local. The panel shows the current processing step and lets you cancel. Dubbing saves local checkpoints after each step and generated line. Reopen the project and choose Voice → Dub → Resume Khmer dub to continue interrupted work. The interrupted operation starts again. Completed steps and available voice clips are reused. Review the audio preview before staging. On desktop, Import opens the native multi-file picker directly. Selected media goes on the timeline when it is empty and into the media library otherwise. Desktop Export opens the native Save As dialog after range selection. Existing files are preserved with a unique output name. The browser editor keeps its in-app file browser. Runtime and recovery state live outside the project folder (`KATOR_STATE_DIR` overrides the location). Preview proxies for long or Matroska sources are built in the background with visible progress. They are kept in a 512 MiB cache in the operating system temporary folder by default. Set `KATOR_MEDIA_CACHE_PROFILE=extended` to use a 2 GiB cache on physical storage under the runtime folder (or `KATOR_MEDIA_CACHE_DIR` for another root outside the project; each project gets its own folder under it). A RAM-backed or in-project location is refused and the default is used. The launcher registers any Claude Code or Codex CLI already installed and signed in on this computer (on Linux inside a bubblewrap sandbox that mounts the CLI's own profile; on Windows inside an AppContainer that receives only a per-session copy of the CLI's sign-in file; no API key is forwarded on either). From a Windows source checkout, build the launcher once with `cargo build --release --locked` in `tools/windows-provider-sandbox`; the packaged runtime includes it. The editor lists only the providers the server found. Codex reports its models and reasoning levels through its App Server `model/list`; Claude Code lists the current models supported by the installed CLI and its effort levels, with a custom-model field for anything else. The composer shows the selected model and reasoning level, and the picker applies both from the next message. Sending a prompt is the opt-in; the destination provider is named in the picker and Settings, with no separate Allow step. If no signed-in CLI is found, manual editing is unaffected. For a controlled acceptance run through the restricted Docker gateway, use the [native provider launcher instructions](tests/gate-3-harness/README.md#launch-kator-with-native-provider-profiles); `KATOR_LOCAL_PROVIDERS=0` or `KATOR_LIVE_PROVIDER_CONSENT=0` turns local providers off.

Drag clips or their edges to move or trim. Drag a media item onto a compatible unlocked timeline track to place its source range, or select one media item and press I to insert it at the playhead on the first compatible unlocked track. Delete/Backspace removes selected timeline clips and leaves gaps; originals stay registered and unchanged. Use S to split, Q/W to trim to the playhead, comma/period to nudge, Space to play/pause and Ctrl/Cmd+Z to undo. Insertion undo removes the inserted clip. Deletion undo restores the checkpoint immediately before the deletion when the active revision matches the expected state, including after a verified local undo returns to that state. If a newer edit still changes the state, Undo refuses and explicit checkpoint restoration remains available in Review. Other manual undo reverses the affected edit; checkpoint restore and proposal-approval undo use checkpoint restoration. The server owns accepted creative revisions.

## Architecture

Four TypeScript workspace packages: `apps/web` (React workspace), `apps/server` (local authority and provider sessions), `packages/contracts` (typed contracts), and `packages/kator-core` (deterministic editing). `film.html` is the canonical composition; Git tracks lightweight creative history and SQLite holds runtime/recovery state.

Kator owns its editor UI, using pinned UI SDK wrappers and Phosphor icons. Kator owns composition interpretation and FFmpeg export under ADR-G6-01; OpenFilm remains a format reference and historical feasibility study, not a runtime dependency. T3 Code informs the native provider adapters. Existing provider-managed sign-in is preferred, API keys are optional, and Docker/gateway controls are test infrastructure rather than a production prerequisite. Production containment and applicable provider terms remain release requirements. See [architecture](docs/02-architecture.md), [Gate 3 scope review](docs/gate-3-scope-review.md), and [native application evidence](docs/evidence/gate-3/native-app-live.json).

## Read in this order

| Document | Purpose |
| --- | --- |
| [01 — Product brief](docs/01-product.md) | Vision, workflows, boundaries and user experience |
| [02 — Architecture](docs/02-architecture.md) | Four-package prototype, ownership, upstream reuse and evolution |
| [03 — Editing and data contracts](docs/03-editing-contract.md) | Canonical project, timing, commands, revisions and overrides |
| [04 — Agent and model efficiency](docs/04-agent-intelligence.md) | Provider runtime, semantic tools, analysis, templates and budgets |
| [05 — Security and reliability](docs/05-security-reliability.md) | Threat model, isolation, persistence, linting and render verification |
| [06 — Phase 0 implementation plan](docs/06-phase-0.md) | Sequencing, deliverables, gates, reference corpus and exit decision |
| [07 — Testing and evaluation](docs/07-testing-evaluation.md) | Test matrix, model benchmark, performance and visual regression |
| [08 — Roadmap and decision register](docs/08-roadmap-decisions.md) | Scope, decisions, risks, unresolved questions and upstream references |
| [09 — UX/UI guidelines](docs/09-ux-ui-guidelines.md) | Workspace design, interaction patterns, component rules, accessibility and visual acceptance |
| [10 — Telemetry and diagnostics](docs/10-telemetry-diagnostics.md) | Local metrics, consent, retention, egress and support exports |
| [11 — Project lifecycle](docs/11-project-lifecycle.md) | Portability, relinking, migration, recovery and resources |
| [12 — Release and maintenance](docs/12-release-maintenance.md) | Upstream governance, packaging, updates and support |
| [AGENTS.md](AGENTS.md) | Working rules for coding agents implementing this specification |

## Local AI UX prototype (development only)

A development-only interactive prototype for the Local AI editor experience is available in Vite
development mode at `/?local-ai=1` (`&scene=media|dialogue|audio|voices|settings`). It uses
representative synthetic data and shared design tokens; it connects no worker, model or provider
and is not part of the production editor. Start `pnpm --filter @kator/web dev` from the repository
root and open the printed address with `?local-ai=1`. See
[Local AI UX prototype](docs/local-ai-ux-prototype.md) for the five scenes, decisions and known
gaps.

## Development checks

For routine changes, start with the affected test file and package typecheck. For example, from the repository root

```sh
pnpm --filter @kator/web exec vitest run --config ../../vitest.config.ts --root . transcript-panel.test.tsx
pnpm --filter @kator/web typecheck
```

For browser-specific changes, use [focused browser checks](apps/web/e2e/README.md#focused-browser-checks). Routine PRs need no Docker run, full browser suite or screenshot refresh. Record what ran and any gaps. Keep release qualification and visual approval separate.

Full workspace checks

```sh
pnpm check:baseline
pnpm fmt:check
pnpm typecheck
pnpm test
pnpm build
```

The baseline check requires Python 3. Routine CI uses mock providers; real model calls are separately consent-gated. See [contributing](CONTRIBUTING.md) and [testing and evaluation](docs/07-testing-evaluation.md).

## Privacy and community

Local editing and rendering must not require a Kator account or analytics service. Phase 0 prohibits remote product analytics and automatic crash reporting. Remote AI providers may receive explicitly approved context; local authentication does not mean local inference. These are requirements, not a claim that the prototype has passed all privacy/security tests. See [privacy commitments](PRIVACY.md), [security](SECURITY.md), and [community code of conduct](CODE_OF_CONDUCT.md).

## License and branding

Kator's original software, documentation and editing templates are available under the [MIT License](LICENSE), unless otherwise noted. Commercial use, modification and redistribution are welcome. Third-party materials retain their applicable licenses; see [third-party notices](THIRD_PARTY_NOTICES.md).

The Kator name, logo and wordmark identify the official project. See [trademark and brand usage policy](TRADEMARK.md) and [brand guidelines](BRAND.md) for accurate attribution and independent fork branding. MIT copyright permissions are unchanged; no trademark registration or clearance is claimed.

## Status vocabulary

- **Baseline:** agreed direction from the product discussions; change only with a documented decision.
- **Proposed:** a concrete engineering default to evaluate, not a commitment or measured fact.
- **Gate:** acceptance condition to verify with reproducible evidence.
- **Deferred:** deliberately outside the Phase 0 scope.

If a feasibility gate contradicts a baseline assumption, record evidence and amend the decision before expanding implementation. Favor a smaller working integration over a new abstraction or a permanent upstream fork.
