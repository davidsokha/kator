# 08 — Roadmap and decision register

## Roadmap

For current acceptance and blockers, use the [launch checklist](launch-checklist.md). Dated implementation notes under ADRs are historical context, not a second live status register; new routine implementation details belong in the relevant specification or PR history.

Version names are proposed sequencing, not delivery dates or promised capabilities. A later milestone is gated on the earlier evidence.

| Milestone | Scope | Exit |
| --- | --- | --- |
| Phase 0 | Four-package React prototype, upstream audit, local agent, manual + agent edits, minimal analysis/templates/lint, review and MP4 export | Reproducible vertical slice and evidence-backed architecture decision |
| v0.1 | Initial Tauri 2 Windows app with Rust infrastructure and retained Node.js 22 sidecar, robust local projects and import/relink, editor, persistent Codex/Claude Code support where proven, checkpoints, basic templates and export, CI | Installable, recovery-tested alpha for owner/test group |
| v0.2 | Mature agent experience, semantic tools, stronger review, model budget controls, practical transcription/captions | Repeatable routine tasks with measurable reliability |
| v0.3 | Richer media intelligence, beat/B-roll workflows, vertical versions, template/skill library, further proxy optimizations only as needed (initial proxies are Phase 0) | Useful editing workflows validated on real footage |
| v0.4+ | Parallel proposals/branching, selective merge, advanced creative shots, optional remote review and provider routing | Only features justified by actual usage and benchmark evidence |

Owner-selected flagship launch workflows: Short-Drama → Khmer Reel and Informative / Infographic Explainer. See [shared P1 primitives and workflow sequencing](flagship-workflows.md). This selects product direction, not a new Phase 0 requirement or commitment to all advanced primitives in the first installable alpha. D12 remains the Phase 0 template set.

**Phase 0 / Gate 6 sequencing split (owner-authorized 2026-12-13):** Development readiness is separated from formal release readiness so real-media workflow validation can proceed without waiting on full physical certification:

1. **Gate 6 — Development readiness** (merged: export correctness, composition parity, reliability/security, secondary-video sync, frame-boundary seek, and frozen `PERF-09` diagnostic harness)
2. **Canonical 30-second demonstration** (offline preparation and validation first; live provider calls require separate authorization)
3. **Trial 1 — Short-Drama → Khmer Reel** (real-world workflow validation)
4. **Trial 2 — Human-agent editing workflow** (practical usability validation)
5. **Gate 6 — Release readiness (parallel track):** reference-hardware qualification, `10,000` seeded seeks, `2-hour` endurance, resource retention, and intermittent Linux synchronization remain mandatory before closing Gate 6 or certifying a release.

**Media preparation sequencing (owner-approved 2026-12-14):** Trial 1 above is refined into two readiness levels and is preceded by the media preparation workstream M1 ([ADR-M1-01](#adr-m1-01--media-preparation-and-source-transcripts-owner-approved-2026-12-14), [contract](media-preparation.md)). **Trial 1A** starts from raw video with external or embedded text subtitles; **Trial 1B** starts from video and audio alone and depends on benchmark-gated speech recognition or subtitle OCR. Both are product-validation milestones listed in the launch checklist under *Flagship workflow validation*. Neither is a Gate 6 acceptance requirement, and Gate 6 release qualification continues independently with unchanged thresholds.

Advanced color grading, native NLE, native playback/compositing engines, mobile editor, marketplace, cloud sync and AI footage generation are not committed roadmap items. Evaluate individually. Do not add features simply for parity with upstream or a conventional NLE.

**Depth presets (proposed, post-Phase 0).** Start with perspective tilt using shared preview and export geometry. Card entrances and title flips follow parity evidence. In parallel, build one isolated [baked mannequin motion sequence](adr-p1-motion-sequence.md) to verify shared timing for motion, HUD and sound; its study evidence is recorded and its agent-tool and manual editor integrations are implemented. Gate 6 closure is independent of this work. User model import is deferred and a full 3D editor is outside the roadmap. See [ADR-P1-3D](adr-p1-3d-presets.md).

## Decision register

[ADR-P1-MOTION - Baked mannequin motion sequences](adr-p1-motion-sequence.md) authorizes the isolated implementation in parallel with Gate 6. Study evidence is recorded; the agent tool and manual timeline/Inspector composer share the prepare/bake path, persist canonical `data-kator-motion` records in `film.html`, and create native HUD/sound clips through the revision-aware command path.

[ADR-P1-3D — Declarative depth presets](adr-p1-3d-presets.md) is proposed. Revisit when parity checks identify a renderer limitation or a validated editing workflow requires actual 3D.

| ID | Status | Decision and rationale | Revisit trigger |
| --- | --- | --- | --- |
| D01 | Baseline | Kator: agent-native, local-first editing IDE; editable output and human control | Product validation disproves target workflow |
| D02 | Baseline | TypeScript/React for Phase 0; hybrid Rust infrastructure and TypeScript authority after Phase 0 ([ADR-D01](adr-d01-native-desktop.md)) | Packaging/security/performance evidence |
| D03 | Baseline | Tauri 2 + Node.js 22 sidecar for initial packaging after Phase 0; supersedes Electron ([ADR-D01](adr-d01-native-desktop.md)) | Packaging/security/performance evidence |
| D04 | Baseline | Four workspace packages during Phase 0 | Demonstrated extraction boundary |
| D05 | Baseline | T3 Code orchestration patterns/adapters, OpenFilm-compatible format, Kator-owned editor (ADR-G4-01) and FFmpeg export (ADR-G6-01), a sandboxed browser only to make generated clips (ADR-GC-01), UI SDK interaction behaviors | Gate evidence on extraction, licensing or incompatibility |
| D06 | Baseline | `film.html` sole canonical composition; no second writable timeline; `@kator/core` owns exact rational `Time` across repeated edits and converts at OpenFilm's `<= 0.5 ms` `toFixed(3)` boundary ([ADR-G2-01](gate-2-evidence.md#4-narrow-architecture-decision-adr-g2-01-openfilm-findings-and-gate-2-acceptance)) | Sub-millisecond single-frame NTSC slip in real multi-clip edits; explicit migration ADR |
| D07 | Baseline | Human and agent persistent edits share server-validated commands | No bypass; contract may evolve |
| D08 | Baseline | UI tools transient; editor tools revisioned and headless-capable | No persistent mutation through an unvalidated UI path |
| D09 | Baseline | Shared read-only original media; Git tracks lightweight creative docs | Asset portability or recovery evidence |
| D10 | Baseline | Staged proposals, explicit review, stale rejection, override/lock protection | Refine merge UX, not integrity invariant |
| D11 | Baseline | Local analysis, semantic plans, parameterized templates and deterministic lint enable economy models | Benchmark tunes tools and context, not goal |
| D12 | Baseline | Three initial templates: editorial title, lower third, callout; owner confirmed the set on 2026-12-10 and approved the single-renderer design and one bundled font on 2026-12-11 ([ADR-G5-03](#adr-g5-03--three-templates-drawn-once-by-ffmpeg-shown-by-preview-and-export)); generated clips are separate from templates ([ADR-GC-01](#adr-gc-01--generated-clips-drawn-by-a-sandboxed-browser-owner-approved-2026-12-26)); owner approved the six template screenshot baselines on 2026-12-11 | Gate 5 rendering and parameter fixtures |
| D13 | Baseline | Explicit model selection, maximum one bounded repair attempt, no automatic escalation in Phase 0; owner direction 2026-12-10 | Live-run consent and budget remain separate decisions |
| D14 | Deferred | Custom Canvas timeline, native NLE, custom compositor; playback selection open under [ADR-D02](adr-d02-playback-feasibility.md); Rust infrastructure approved under ADR-D01 | Profiled performance limit and alternative comparison |
| D15 | Deferred | Parallel delegation/worktrees, remote/Tailscale and mobile editing | Stable v0.1 and clear demand |
| D16 | Baseline | Generated code and agent writes isolated; no inherited host privileges | No relaxation without threat-model review |
| D17 | Baseline | Public repository from the documentation baseline; basic CI from first commit | Owner-approved visibility change or disclosure risk |
| D18 | Proposed | MIT distribution intent; preserve upstream and dependency notices | Exact license/branding/binary audit before release |
| D19 | Baseline | No permanent fork until integration evidence | Gate 1–6 decision |
| D20 | Baseline | Product Kator (កាត់ត), `kator` CLI/repo, `.kator` project, planned `@kator/*` scope | Name clearance conflict |
| D21 | Baseline | Approved K + lime chevron mark; flat assets; see BRAND.md | Accessibility or similarity findings |

| D22 | Proposed | Bounded local diagnostics; no Phase 0 remote analytics/crash reports; separate provider consent | Runtime egress/redaction evidence; explicit approved future policy |
| D23 | Proposed | Portable versioned projects, explicit relink, backup before migration, owned-cache cleanup | Upstream format and recovery tests |
| D24 | Proposed | Pin upstream provenance and release evidence; packaging/update channels after Phase 0 | Feasibility and distribution audit |
| D25 | Baseline | Agent UI commands reach one editor window over authenticated HTTP long-polling, in memory only; no WebSocket or durable queue ([ADR-G4-02](#adr-g4-02--scoped-agent-ui-transport)) | UI command latency or frequency outgrows long-polling; packaging justifies a scoped IPC change |
| D26 | Baseline | Local AI UX stays inside the existing editor (no permanent AI sidebar, second timeline or workspace); Settings → Local AI owns model lifecycle; shared header task popover; lime remains Export-only; contextual character rail on wide screens collapsing into the Inspector on smaller screens; generation checks model availability, acceptance and reference authorization ([ADR-LA-01](#adr-la-01--local-ai-editor-ux-design-decisions-owner-approved-2026-12-16)) | New owner decision changing navigation, accent or AI surface placement; prototype visual approval |
| D26 | Baseline | Media preparation extends existing import, derived-cache, job-slot, caption-command and script-table paths. Source transcripts are derived analysis with an immutable acquired record and a separate human review overlay; they are never canonical composition ([ADR-M1-01](#adr-m1-01--media-preparation-and-source-transcripts-owner-approved-2026-12-14)) | A feature that needs writable timeline semantics in the transcript; storage lifecycle failures in M1-E |
| D27 | Baseline | M1 uses FFmpeg and TypeScript only. Local speech recognition and subtitle OCR are separate benchmark-gated research spikes with no dependency until a follow-on ADR; translation needs explicit per-use provider consent ([ADR-M1-01](#adr-m1-01--media-preparation-and-source-transcripts-owner-approved-2026-12-14)) | Research A/B evidence on license, egress, accuracy and reference-hardware cost |
| D28 | Baseline | Matroska (`.mkv`) video joins the supported media registry in a separate implementation PR before Trial 1A. Container support does not imply codec support: playback stays proxy-first, export stays on verified originals through FFmpeg, multi-audio sources need an explicit stored audio-stream choice, and AVI and MPEG-TS stay deferred ([ADR-M1-02](#adr-m1-02--matroska-mkv-import-owner-approved-2026-12-14)) | Real MKV evidence shows proxy timing, audio sync or export cannot meet the existing gates; Trial 1A footage needs another container |
| D29 | Baseline | Long-source preview readiness (owner-approved 2026-12-15): an opt-in extended derived-cache profile of 2 GiB on physical storage (the 512 MiB default is kept), an early capacity estimate, and a background proxy-preparation lifecycle with real progress, cancel and retry. Range-based proxies are deferred ([ADR-M1-03](#adr-m1-03--long-source-preview-readiness-owner-approved-2026-12-15)) | A real source that fits neither profile, an unloaded-machine build time that still blocks editing, or evidence that segmented proxies are needed for multi-hour footage |
| D30 | Baseline | Local AI priorities shift to parallel P0 tracks for ASR (SenseVoiceSmall INT8 Fast / Whisper Large v3 Turbo Accurate) and standalone Khmer voice generation (VoxPocket v6.3 Q8_0, 5-step; Text-to-Speech, Subtitle-to-Speech, Dialogue dubbing) using the existing model manager and task supervisor, targeting a Kator AI Preview build; VoxCPM2 and advanced dubbing automation stay deferred and Stage C3 production acceptance stays separate ([ADR-LA-02](#adr-la-02--asr-and-standalone-khmer-voice-generation-priority-shift-owner-approved-2026-12-17)) | External user testing shows Khmer ASR vs ZH/KO/EN localization demand requires different model priorities, or VoxPocket permissions/quality block experimental testing |
| D31 | Baseline | Accurate transcription ships whisper.cpp `b5907` as bundled CPU and Vulkan builds with automatic device selection and automatic CPU fallback; no CUDA or cuBLAS is bundled and there is no manual backend setting. The persistent voice worker and a CUDA downloader stay out of production ([ADR-LA-03](#adr-la-03--whisper-cpu-and-vulkan-runtime-with-automatic-gpu-selection-owner-approved-2026-12-18)) | Real-footage or hardware evidence shows Vulkan output differs from CPU, a supported GPU is mis-selected, or the selection rule fails on hardware beyond the one measured laptop |
| D32 | Baseline | Owner-approved 2026-12-25; the commands and `kator mcp` are implemented; Claude Code on Windows is tested ([evidence](evidence/mcp-claude-code-windows.md)): local `kator mcp` command that gives an outside agent the same tools and edit mode as Kator's own agent, with connecting it as the consent; and `kator export`, `import`, `info` and `list` commands ([ADR-P1-MCP](adr-p1-mcp-cli.md)) | Demand for remote agents; harm that a prompt or limit would have prevented |
| D33 | Baseline | Owner-approved 2026-12-26: the chat shows work in progress as the agent's words and actions in order, with one moving light over the current line in place of a spinner or pulsing dot. This is the one exception to the rule against gradient effects. The session log adds `tool.finished` (tool name, call and success, no arguments or results) so the line is true | The light distracts in long sessions, or providers report their own thoughts |
| D34 | Baseline | Owner-approved 2026-12-26: a project can have [several chats](#several-chats-per-project-2026-12-26), one working at a time, kept in the app's local storage | Chats need to move between computers, or parallel agents become safe |

## Risk register and unresolved questions

| Risk / question | Impact | Mitigation / evidence needed |
| --- | --- | --- |
| T3 backend tightly coupled to its original app | High | Kator-owned `CodexCliAdapter`, `ClaudeCliAdapter`, `SessionManager`, and `ScopedProjectToolRouter` verified in [Gate 3 evidence](gate-3-evidence.md) without forking upstream server internals |
| Composition timing or render parity insufficient | High | Gate 2 Docker verification is historical ([evidence](gate-2-evidence.md)); retain rational ticks and verified original-media resolution in Kator. Re-establish fractional/VFR frame and A/V sync evidence through the Kator exporter (ADR-G6-01). |
| Preview or export too slow for real footage | High | Initial proxies and FFmpeg export adopted; physical reference-hardware acceptance and measured evidence before additional optimizations |
| Provider CLI can bypass staged edit permissions | Critical | Offline CLI sandbox/restricted flag verification (`codex-cli 0.174.0`, `2.1.339 (Claude Code)`), scrubbed env, disallowed tool rejection (`PERMISSION_DENIED`), detached `-pgid` kill, and consent gating (`PROVIDER_CONSENT_REQUIRED`) verified in [Gate 3 evidence](gate-3-evidence.md); native live acceptance subsequently passed for both providers (ADR-G3-02). Live execution remains opt-in; production containment is unresolved |
| Generated HTML/JS escapes renderer or reads secrets | Critical | Negative tests for host access, network, filesystem and IPC; templates-only fallback |
| UI SDK beta churn / WebMCP bridge unavailable | Medium | Pin exact release, wrap adapter, fall back to minimal tested React controls/explicit RPC bridge |
| Git/filesystem/SQLite state diverges on crash | High | Coordinated SQLite WAL journal, backup/rename ordering, fault-injected recovery blocking (`UNRECONCILED_RECOVERY_STATE`), and `rollback`/`complete_commit` reconciliation verified in [Gate 3 evidence](gate-3-evidence.md) |
| Local analysis produces misleading shot rankings | Medium | Expose confidence and provenance; human review; benchmark heuristic usefulness |
| Economy model fails despite tools | Medium | Compare model/tool/context changes, bounded repairs, explicit escalation; no premature 90/10 claim |
| Unexpected upstream telemetry or diagnostic leaks | High | Dependency and runtime egress audit, scoped consent, allowlisted local events and redaction tests |
| External providers receive sensitive footage | High | Consent and context policy, minimal payloads, record provider capabilities and applicable terms |
| Large media, caches and proxies exhaust disk | Medium | Shared originals, quotas, disposable cache, cleanup jobs scoped to owned files |
| Khmer fonts/captions fail in render | Medium | Pinned licensed fonts, multilingual fixtures, glyph/overflow checks and ASR evaluation |
| Dependency/binary/branding restrictions | High | Audit exact pinned refs and distribution artifacts; no public release before review |
| Project name availability | Low | Trademark/domain/package-name search before public branding; Kator is the selected name; clearance remains pending |

Current gate status and outstanding acceptance are maintained in the [launch checklist](launch-checklist.md). Historical results and pinned environments remain in the [Gate 1 audit](gate-1-audit.md), [Gate 2 evidence](gate-2-evidence.md), [Gate 3 evidence](gate-3-evidence.md), and the ADRs below. Gate 4 is accepted; Gates 5–6 still require practical workflow and performance/security evidence within the four-package baseline.

## Upstream reference index

Post-baseline reference research: [OpenCut reuse audit](opencut-reuse-audit.md) pins OpenCut Classic for conventional import, project and resource workflows and the new OpenCut rewrite for research only. This is a proposed post-Phase 0 reference, not a new runtime dependency or accepted architecture change.

These are the upstream links and ideas discussed during planning. They are reference pointers, not a newly verified source audit in this documentation deliverable. Gate 1 must confirm current repository contents, licenses, exact versions and API names, and record immutable commit URLs.

| Project/resource | Reference | Expected area to inspect |
| --- | --- | --- |
| T3 Code | https://github.com/pingdotgg/t3code | Provider adapters, server/client contract, process lifecycle, sessions, checkpointing, branding |
| T3 architecture | https://github.com/pingdotgg/t3code/blob/main/docs/internals/01_architecture.md | Execution environment ownership and RPC boundaries; verify path at pin |
| OpenFilm | https://github.com/openfilm/openfilm | Format and override reference; historical editor/CLI/renderer feasibility, not a runtime dependency |
| UI SDK | https://github.com/vercel-labs/ui and https://ui-sdk.dev/ | Framework-neutral behaviors, React adapter, agent tools, beta stability |
| FFmpeg | https://ffmpeg.org/ | Probing, media processing, encoding, binary licensing |
| whisper.cpp | https://github.com/ggml-org/whisper.cpp | Local transcription and timestamps |
| OpenCV | https://opencv.org/ | Optional local visual signals, not needed by default |
| Playwright | https://playwright.dev/ | Browser integration and deterministic rendering environment |
| Tauri 2 | https://v2.tauri.app/ | Approved desktop direction; scoped native infrastructure and sidecar supervision |

Remotion was considered but is not the baseline creative runtime. OpenChatCut and other agentic video editors were discussed as landscape references, not selected dependencies. Svelte, Web Components, WebCodecs and Electron were considered; React and Tauri 2 are the UI/desktop direction under ADR-D01, with playback selection open under ADR-D02; Kator owns FFmpeg export under ADR-G6-01. Do not treat alternative evaluation as a commitment to implement multiple engines.

### ADR-G3-01 — Local providers and scoped tools

**Decision:** Follow the [Gate 3 scope review](gate-3-scope-review.md). Evaluate a minimal Codex App Server stdio integration first. Then evaluate the unmodified official Claude streaming CLI against the same contract, with the Agent SDK as a secondary option. Track unresolved Claude compatibility separately from Codex Gate 3 acceptance. Preserve native conversation identity and distinguish native resume from local event replay. The controlled Gate 3 test uses Docker, the restricted test gateway, and a dedicated Codex-managed test profile. Production Kator should launch native Codex, prefer the existing provider-managed profile, and use provider-native connectivity with appropriate containment. Docker is not a production prerequisite. Production containment is a separate engineering question and the Gate 3 result does not establish it.

Prioritize existing provider-managed local sign-in where officially supported and compatible with verified isolation. API-key authentication remains optional and requires explicit opt-in. Do not copy credentials, implement a token broker, or auto-select API billing. Claude subscription support is conditional on authorization for the exact integration. Host auth detection and offline fixtures are preflight evidence only.

Keep the canonical composition, server command validation, staged proposals and explicit approval. An unverified auth or isolation mode blocks the live experiment. No T3 packages or source files were imported for this review.

### ADR-G3-02 — First validated provider and Gate 3 feasibility

**Status:** Accepted by the owner on 2026-12-08.

**Decision:** Claude Code is Kator's first validated provider. Gate 3 architectural feasibility is **GO**: a provider staged an edit through Kator's scoped tools, and Kator applied it only through explicit approval ([evidence](gate-3-claude-preflight.md)). The validated route is the unmodified streaming CLI with the user's own sign-in, plus Kator tools over the documented `--mcp-config` stdio route. It does not use the Agent SDK or its internal control channel.

**Live application path:** passed for both providers on 2026-12-08 with native sign-in, staging, approval and native resume ([section 9](gate-3-claude-preflight.md#9-application-integration)). **Not established:** production containment. Codex later passed its own nine checks through the App Server on the same day. Gate 3 was accepted (`GO`) by the owner on 2026-12-08, and merging PRs #10, #12 and #14 was approved. Production release is not approved: production containment and acceptance of Anthropic's Commercial Terms are release blockers, and unverified execution modes stay disabled. Acceptance or clarification of Anthropic's Commercial Terms is a **release requirement**. T3 Code's approach is a technical reference, not evidence of legal compliance. Do not add authentication infrastructure, another provider or gateway scope.

### ADR-G4-01 — Kator-owned editor workspace instead of OpenFilm's editor UI

**Status:** Accepted by the owner on 2026-12-08 ([PR #13](https://github.com/davidsokha/kator/pull/13)).

**Finding:** OpenFilm's editor cannot be embedded from the published package. `openfilm@0.5.4` ships its studio UI only as a prebuilt bundle (`studio/ui/dist`). Its `./studio` and `./studio-ui/*` exports point at `studio/ui/src`, which the package does not contain. Running the bundle requires OpenFilm's own server, including the hosted account and community modules that the [Gate 1 audit](gate-1-audit.md) excluded. Reusing the editor would mean vendoring its source from GitHub as a long-lived fork, or running OpenFilm's whole application beside Kator's server. Both conflict with the existing rules: no permanent fork as a starting point, and Kator's server as the only write authority. Kator replaces OpenFilm's editor UI because it cannot be reused, not for architectural purity.

**Decision:** Kator builds its own React editor workspace in `apps/web`: project header, media panel, preview, timeline, inspector, agent and review panel, and status bar.
- Interaction primitives come from `@ui-sdk/react` and `@ui-sdk/core` `0.1.0-beta.24` (Apache-2.0), wrapped in `apps/web/src/ui/` so that beta API changes stay in one place.
- `@phosphor-icons/react` `2.1.10` (MIT) is the single icon family.
- The timeline is drawn with DOM elements; there is no Canvas rewrite.

**Unchanged:**
- `film.html` remains the only canonical composition, parsed and serialized through `@kator/core`. OpenFilm's format semantics apply.
- At the time of this ADR, the Gate 2 render and export path through OpenFilm was retained. This portion is superseded by ADR-G6-01.
- The server remains the only write authority. Editor and agent edits go through the same revision-aware `/commands` path, and the browser keeps only transient workspace state.

**Development shortcuts, not production paths:**
- The Vite dev server's connection and media routes are development-only. They answer only same-origin requests addressed to the loopback dev server.
- `dev-server.ts` builds a throwaway project from a local folder. Media metadata comes from ffprobe; files it cannot probe are skipped.
- `pnpm kator <project-folder> [--media <folder>]` creates a real project from a media folder or reopens one (`apps/server/src/kator.ts`). Originals are linked in place with a content hash and ffprobe metadata. The project takes the first video's frame rate, and clips are placed at exact project frames. Runtime state lives in a per-user state folder, keyed by project ID and folder location so copies never share recovery state. The server's capability token reaches the developer editor through a connection file readable only by the user (`KATOR_CONNECTION_FILE`); it is not printed or passed on a command line. The production runtime serves the built React assets and, only when the local browser launcher explicitly opts in, a same-origin connection bootstrap from the local Kator server; headless and agent-facing server runtimes keep that bootstrap disabled. The Vite dev server is a development and browser-test tool only (experimental desktop PR A). By default the launcher now registers locally installed, signed-in Codex and Claude Code CLIs on Linux inside the bubblewrap sandbox (see “Local signed-in providers by default” below); the Docker gateway remains the controlled acceptance path. Importing into an existing project needs a new edit command and is not supported yet.
- Preview media is served by Kator's server. An authorized client requests per-asset grants (`POST /api/projects/<id>/media-grants`, bearer token required). Each grant is an HMAC-signed URL valid for one asset for eight hours, signed with a random key per server process. The media route serves only registered assets, read-only, with byte ranges and a fixed media-type allowlist. It refuses requests the browser marks cross-site, and the capability token never appears in a URL. Its resource policy is `cross-origin`, because for IP-address hosts browsers treat each port as a separate site, and `same-site` blocked playback from the workspace. Thumbnails and filmstrip sprites are also served by Kator's server under the same grant (see Media parity below).

**Manual editing (timeline):**
- Clips can be moved by dragging, trimmed by dragging either edge, and split at the playhead from the timeline toolbar or with `S`. `Q` and `W` trim the clip start or end to the playhead. `,` and `.` nudge the selected clip by one frame, and with Shift by one second. Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z (or Ctrl+Y) undo and redo. Alt+Arrow is left to the browser.
- `apps/web/src/editor/edit-planning.ts` turns each gesture into `trim`, `split` and `move` commands in whole project frames, using `@kator/core`. Trimming the start edge sends a trim and a move together, so the rest of the clip stays in place. Every command goes through `POST /commands` with the current base revision, and the server validates it again. A refused edit changes nothing; the timeline then shows why and reloads the current project.
- Drags stop at the source length and at neighbouring clips on the same track. Existing overlaps are not treated as walls, because the editing contract allows intentional overlaps. Locked properties show no handles, and the planner refuses them before contacting the server.
- Undo and redo reverse one edit at a time by clip, following OpenFilm's per-edit inverse model (`plugins/film` `undo.ts`, `main` `c856eb855f1b`; the idea was used, no code was copied). When an edit is accepted, `invertEditCommands` in `@kator/core` computes the commands that reverse it from the project as it was. Undo sends those commands through the same revision-checked `/commands` path as any edit, as a new revision, so a change made to other clips in between (for example by an agent) is kept. Git history is never truncated. A step that no longer fits, because its clips changed or are now locked, is refused without any change and removed from the undo list with a notice; a stale-revision refusal reloads the project and keeps the step. Restoring a checkpoint from the list and approving a proposal still undo by restoring the checkpoint before them, which replaces everything changed after it. The undo list holds the latest 100 steps and lasts for the browser session. Delete, ripple edits, moves between tracks and multi-clip edits are not implemented.
- A `join` command was added to the edit contract as the exact reverse of `split`. It merges a clip with the clip that directly follows it on the same track, only when they are continuous in time and source and have identical attributes and enabled state. It is refused if either clip is locked against splitting or if the removed clip has any lock. It does not delete media or arbitrary clips. It is not offered to agents in the CLI tool schema.
- Manual edits, undos and redos show on screen before the server answers (owner-approved 2026-12-09, following OpenFilm's `use-film.ts` model; no code copied). The editor predicts the result with the same `@kator/core` compiler the server runs, then queues the edit. Queued edits are sent one at a time, each against the revision the previous one produced, so the server still validates every edit and remains the only writer. If the server refuses an edit, the editor puts the server's state back on screen, drops the edits queued after it, restores the undo history from before it and shows the reason. An edit the prediction refuses is never sent. Up to 20 edits may wait at once. Project refreshes are held while edits wait, so they cannot overwrite edits on screen. Checkpoint restores and proposal approvals are not predicted and wait for the server. The header shows "Saving…" while edits wait and "Saved" once the server has them.

**Browser regression harness (Gate 4, 2026-12-09):** `apps/web/e2e` adds a Playwright suite (`@playwright/test` `1.63.0`, Chromium only, an `apps/web` devDependency; no new workspace package). Each test runs the real server through `apps/server/src/e2e-server.ts`. That launcher uses the same create and reopen functions as `pnpm kator` and registers only the mock agent provider. Projects are made from synthetic ffmpeg lavfi media generated outside the worktree. The suite includes deterministic workspace screenshots at 900×670, 1280×800 and 1920×1080, and interaction tests that check the server revision. The 18 candidate baselines are listed in `apps/web/e2e/baselines.json` as **pending owner review**. They are not approved, and a default run never writes or replaces a baseline. The two-window UI-tool spec is `fixme` until the UI-client registry and the `ui_*` tools land. Escape now cancels a timeline drag, as §5 of the UX guidelines requires. Known gaps are listed in `apps/web/e2e/README.md`. Later fix (2026-12-16): the harness still runs Vite and Kator on two loopback ports, but the packaged runtime had stopped allowing the editor's port as a browser origin, so every API call answered `FORBIDDEN_ORIGIN` and the suite never reached its first assertion. `kator --web-port` now adds that loopback port to the allowed origins again; the editor served by Kator itself stays same-origin.

**Agent chat panel (2026-12-09):** reworked after owner feedback that the chat was hard to use, taking interaction ideas (not visuals or code) from OpenFilm's chat.
- The conversation reads as your messages in bubbles and the agent's replies as plain text. New chat and connection settings sit in the right panel's tab bar (see the shell redesign below). The revision and provider are no longer shown in the chat. Later change: connection settings left the tab bar and the chat on 2026-12-16 (see the Settings split below).
- The agent's work folds into one line, "Worked 3s · 2 steps". Opening it shows each step as an action ("Read the project"), with the raw tool name in a tooltip, the agent's notes, and token usage, or "Token usage unavailable". A duration that is unknown is left out rather than shown as 0.
- A proposal shows as a card in plain words: status, clips changed and length change. An out-of-date or invalid proposal says why it can't be accepted. Accept and Reject still use the existing approve and reject path. The raw proposal ID is no longer shown.
- Provider consent was explicit and per provider: a checkbox was replaced by a sentence saying where messages go and an "Allow" button, and changing provider asked again. Superseded on 2026-12-16 by the owner decision below: the prompt is removed and sending is allowed by default.
- The composer grows with its text. It holds the provider picker, the model name and a Send button, which becomes Stop while the agent works. Enter sends and Shift+Enter adds a line. Server, project and token fields stay in connection settings; that form was removed on 2026-12-16 (see the Settings split below).
- Fixed an existing bug where a finished turn's project refresh was dropped, so the new proposal never appeared in the chat. The chat now also shows proposals the session knows about before the project refresh arrives.
- Not changed: the panel's width and placement in the right tab. At the 900×670 stress size, the thread has about 200 px of height.

**Provider and model in the agent chat (2026-12-16):** interaction ideas from T3 Code's composer and provider settings, no code copied.
- The model name in the composer is now a control. It opens a picker with a selected "Provider default" row, the current model, a custom model field and a link to Settings → Providers. A blank model is the provider's own default: the composer shows "Default model" and can send without a model name. (Originally the composer blocked sending with "Choose a model first"; changed after owner feedback on 2026-12-16 when local providers landed.)
- The empty thread names the provider and model the first message will use, or "Default model" when none is set.
- Each provider remembers the last model chosen for it in this session, shared by the chat and Settings. Switching provider restores that provider's own model; a Claude model is never left selected for Codex.
- Changing provider now says that the next message starts a new session and which provider keeps the thread's tool history. Changing the model within one provider keeps the current session.
- Owner decision on 2026-12-16: the per-provider "Allow" consent prompt is removed; sending is allowed by default. Choosing a provider and model is the opt-in, and the destination (messages, project details and requested contact sheets go to the selected CLI) is still named in the model picker (since 2026-12-28, on owner request, in the tooltip of its button instead of a line in the menu) and Settings → Providers. The editor sends `consentGranted: true` with the explicit start/resume request; the server contract and its refusal for `false` are unchanged, so tests and other clients still prove the boundary.
- Owner feedback on 2026-12-16 asked to upgrade the composer UI/UX using T3 Code's composer and model menu as visual reference: the composer is one rounded quiet surface with a ghost provider picker, model+reasoning chip and larger send control; the empty thread centers its heading, destination chip and suggestion rows.
- Later owner feedback on 2026-12-16 asked where model names and reasoning were, then approved adapting T3 Code's code and data. The server now sends `providerCatalog` in the project snapshot: Codex models, descriptions, default reasoning and supported reasoning levels come from the installed Codex App Server's own `model/list` response (`probeCodexModelCatalog`), and Claude's current model list plus effort levels come from T3 Code's `model-manifest.json` pinned at `36df167dc70d1d1d4291f111db0a580e71fbb278` (MIT notice preserved in `apps/server/src/agent/provider-catalog.ts` and `THIRD_PARTY_NOTICES.md`), filtered by the installed CLI version. Nothing is invented; arbitrary custom model names remain accepted through the custom field.
- The model picker is now a two-pane panel with search, a model row list with the selected check, a custom-model toggle, and a Reasoning pane listing the selected model's reported levels with the current one checked. The composer chip and empty-state meta show the actual model name and reasoning level (for example "GPT-6.3-Astra · Low"); selecting a model or reasoning level applies from the next message. Reasoning is persisted with the session (`reasoning_effort`), sent to Codex as `turn/start.effort` and Claude as `--effort`, and exposed in Settings → Providers. The mock provider keeps the fallback Provider default/custom picker.
- The chosen provider, model and reasoning per provider are kept as a local browser preference (`kator.agent.preferences`) so a page reload or Vite hot update does not reset them; invalid or unknown stored values fall back safely.
- Chat bubbles are kept per project in local storage (`kator.chat.history.<projectId>`, capped and validated on read) so reloads keep the conversation visible; the latest server session is reattached on project load for resume/proposal context. New chat clears the stored bubbles for that project; switching projects restores each project's own thread. Superseded by [several chats per project](#several-chats-per-project-2026-12-26).
- Proposal preview stability (owner feedback that previewing a proposal was glitchy): entering or leaving the After preview pauses playback, clamps the playhead to the preview duration and forces one clean seek instead of carrying a playing video across changed clip maps; drafts are cleared on preview switch and the proposed view receives the snapshot's template props. The timeline fits the proposed duration while previewing and restores the previous zoom when leaving, so a short proposed cut is not a tiny cluster at the old long-sequence zoom.
- Playback stutter at the start of each clip (owner report, reproduced on rough-cut segments sharing one source): every cut re-seeked the single playing `<video>` to the next clip's source time; seeking stalled decoding and audio briefly. While playing, the next clip on the picture track is now loaded and pre-seeked in a hidden standby slot; at the cut the two preloaded slots swap and the new active element starts playing immediately without a seek (verified with browser media events: no seek on the incoming clip). The second slot exists only while playing with a following clip, so paused/seek behavior, the low-spec single-video invariant and memory use are unchanged.
- Remaining freeze and late cuts after the standby slot (owner report, measured with `requestVideoFrameCallback` on the same project): a paused standby still took about 100 ms after `play()` to present its next frame, so each cut showed a frozen first frame (149 ms gap at the first cut in the dev build), and the swap waited for a React render of the whole editor. The hidden standby now waits 0.6 s before its in point, starts just before the cut and has its rate nudged so it reaches the in point in step (measured 2-26 ms off); the playback loop hands the picture over directly on the elements at the cut, and the following render does not re-seek it. The two slots render in a fixed DOM order so a playing `<video>` is never moved. Production build after the change: cuts at 50-66 ms (one 24 fps source frame is 42 ms) across three runs. Every playback frame also re-rendered the header and inspector because of an inline callback and slot; both are now stable. The dev server still re-renders the editor shell, preview and timeline on each playhead frame and is far busier than the production build (about 75% versus 16% main-thread time in headless Chromium); moving the playback clock out of React state is the follow-up if dev-server playback must match production.
- Playback clock out of React state, and a stuck clock at a sub-frame cut (owner report: video played but the timecode and playhead froze). A clip whose source cut ends between timeline frames (clip 3 of the rough cut ends at 11.903 s; clip 4 starts at 11.933 s) made the cut step round the playhead back to 11.900 s, still inside the ending clip, so the playback loop stopped waiting for a clip change while the video ran on. The step now moves to the first frame at or after the clip's exact end, a gap under one frame still hands over to the prepared next clip, and the cut is taken half a frame before the out point so a reported time never rounds into the next clip. While playing, the playhead now lives in a `PlaybackClock` store: the preview, the timeline's playhead marker (moved directly on its elements) and the captions list follow it; editor state takes the position when playback stops, and seeks and steps update the clock first. Measured on the dev server in headless Chromium: main-thread idle during playback rose from about 17% to about 52%, and the editor shell and timeline no longer render per frame. A 32 s probe played all seven cuts to the end with the timecode and marker moving throughout.
- Playback dip and audio stutter when a clip on a second picture track starts (owner report): the coordinated start, which holds the picture until every layer can play, ran again each time the set of playing layers changed. A V2 clip starting or ending therefore paused V1 and the separated sound, for as long as the V2 file took to load and seek (up to the 500 ms limit). Clips now join and leave a running picture; only pressing Play, a new picture source, or a seek that changes the set of layers starts them together. While playing, clips on upper picture tracks and audio tracks are loaded up to 2 s before they start, hidden and silent, and their preview files are asked for then. This adds elements only while playing with such a clip close ahead; the paused low-spec single-video rule is unchanged. A preview file that is still being built no longer stops playback: its layer appears once ready. Measured with `apps/web/e2e/follower-entry.e2e.ts` on Windows headless Chromium with two 720p sources: before, V1 and A1 each paused at both V2 edges and the V2 video had no data when it was due (one run); after, no pauses and V2 ready and within 13 ms (two runs). The owner confirmed smooth playback on the reported project in the desktop dev build. Remaining: a clip on an upper track that outlives the picture below it still moves to a new element at that point.
- Preparing panel flash on replay (owner report): after playback reaches the end no clip is on screen, so the editor forgets the proxy was ready (ADR-M1-03: a clip coming back asks the server again, since the cache may have evicted it). Playing again from the start showed "Starting the preview" with Stop until the server's answer arrived (about 2 ms on the server; two frames in the browser) although the proxy was ready. The re-check is unchanged and no video is requested before the answer; the panel now stays blank for the first 400 ms of waiting for that first answer, like the existing delayed preparing notice, and appears as before when the answer is late or a build is running.
- Token label (owner question about "Tokens: 135051 in" after a short request): Codex's `thread/tokenUsage/updated` carries the thread's running `total` and the latest model call (`last`), and Kator recorded `total`, so a resumed thread showed every earlier turn's prompts again. A turn's usage is now `total` minus the total before the turn (`total - last` at the turn's first update, verified against the `codex app-server generate-ts` schema). Prompt tokens read from the provider cache (Codex `cachedInputTokens`, Claude `cache_read_input_tokens`) are recorded separately as optional `cachedInputTokens`, part of `inputTokens`, and the label reads "Tokens: 19k new + 37k cached in, 125 out". Records already stored keep the old total; nothing is recomputed.
- Agent subtitles (owner report: "add subtitles" ended with "rejected as an unsupported mutation"): the caption commands existed in Core for people but were never in the agent's `propose_revision` schema, and a refused proposal returned only its error code, so the agent could neither form a caption edit nor learn why. Owner chose the narrow option on 2026-12-16: the agent may propose `addTrack` (captions), `setCaption` and `setCaptionStyle` with text the user gave, must ask instead of inventing dialogue, and receives validation messages for its own proposal payloads. Not taken: sending transcript or existing subtitle text to providers (needs the `get_transcript` specification and per-use consent) and bulk `setCaptions`. See [agent intelligence](04-agent-intelligence.md).
- Replies offer a copy action that confirms "Copied", or says "Copy failed" when the clipboard is unavailable.
- Not taken: model catalog discovery, provider installation/authentication status, per-model options, queued or steered messages, and provider handoff budgets. Kator keeps one explicit model string per provider and no automatic provider or model escalation.

**Local signed-in providers by default (2026-12-16):** owner feedback after “No agent providers available” that agent setup was far more complicated than T3 Code's, where an installed, signed-in agent simply works.
- Cause: `pnpm kator` registered providers only through `launcherProviderOptions()`, which required `KATOR_LIVE_PROVIDER_CONSENT=1` and a verified Docker gateway (network, image, profile volumes), even though Docker is test infrastructure (ADR-G3-01). An installed, signed-in Claude Code or Codex CLI therefore never appeared. T3 Code's provider detection and own-sign-in model was the interaction reference; no code was copied.
- When `KATOR_LIVE_PROVIDER_CONSENT` is unset, the launcher now detects signed-in Claude Code (`~/.claude/.credentials.json` or `CLAUDE_CONFIG_DIR`) and Codex (`~/.codex/auth.json` or `CODEX_HOME`) CLIs on `PATH` (or `KATOR_CLAUDE_BINARY`/`KATOR_CODEX_BINARY`) and registers only those it can run. Providers still come from the server's list; no model catalog or capability is fabricated.
- They run on Linux inside the existing bubblewrap sandbox with the provider's own profile directory mounted writable into the sandbox home, so native resume works and Kator never reads or forwards credentials or API keys. The scoped Kator tool policy is unchanged; Kator still blocks provider built-in tools. The consent prompt was removed separately by owner decision on 2026-12-16 (see the provider/model note above). Network egress is not restricted in this local mode; that is the explicit tradeoff, and production containment and provider terms remain release blockers.
- The Docker gateway path is unchanged when `KATOR_LIVE_PROVIDER_CONSENT=1`; gateway settings without that consent are refused rather than silently using local profiles. `KATOR_LIVE_PROVIDER_CONSENT=0` or `KATOR_LOCAL_PROVIDERS=0` disables local providers. Without bubblewrap, a signed-in profile, or a matching CLI, the launcher stays offline and the editor explains that no signed-in CLI is available.
- The model is optional for live providers: a blank model omits the CLI model flag/parameter, and the composer, Settings and empty-state meta say "Default model". An explicit model still takes effect from the next message and is remembered per provider.

**Local signed-in providers on Windows (2026-12-16):** owner report that the Windows desktop app showed no providers, because the change above was Linux-only; owner approved a Windows-native containment follow-up.
- Each turn runs inside a new AppContainer (internet client capability only) and a kill-on-close Job Object, started by `tools/windows-provider-sandbox`. Without the launcher, a signed-in profile or a native CLI executable, providers stay unregistered; there is no uncontained fallback.
- Unlike Linux, the host profile is not exposed. Granting it on Windows would mean editing ACLs on the user's real files and would reveal other projects' CLI history. Kator copies only `.credentials.json` or `auth.json` into a per-session config directory, removes the copy after the turn, and writes a token the CLI refreshed back only if the host file did not change meanwhile. This narrows the earlier "Kator never reads credentials" statement: on Windows it copies the file, and still never forwards or logs it. CLI-level settings from the host profile do not apply to Kator turns.
- The AppContainer is granted that config directory, a private home and temp directory, a read-only workspace snapshot, the CLI executable, and Node for Claude Code's MCP relay. Grants use a per-turn SID and are revoked on exit; the server repeats the revoke after every turn, including cancellation and timeout. Claude Code reaches Kator's tools through a named-pipe bridge owned by the launcher.
- Limits: network egress is not restricted beyond AppContainer defaults. If the Kator server itself is killed mid-turn, that turn's grants and credential copy can remain until removed. Claude Code logs a non-fatal failure to save its own `.claude.json`. Verified on one Windows 11 x64 machine with both CLIs (tool call, staged proposal, resume, cancellation); installer-level and other-hardware acceptance are not claimed, and no gate status changes.

**Settings splits connections from agent choices (2026-12-16):** owner feedback that the server connection and the agent/provider choice were mixed in one form, and that the connection should never be a user chore.
- The connection was already automatic: the packaged server serves the bootstrap connection, and the Vite dev server serves `/__kator-dev-server/connection.json` from the machine-local state folder. The UI nevertheless asked for a Server URL, Project ID and capability token, with Apply and Discard, which could only contradict the connection the app already held. That form, its draft state, its loopback validation and its per-provider unsaved model drafts are removed. Opening a project through the library is the only way the connection changes.
- Settings now groups its navigation as Preferences › General, Connections › Server and Agents › Providers, the same separation T3 Code uses for sharing/access versus providers. The Server page is read-only: a status (Connected, No project open, or Not connected), the address in use, and plain guidance to reopen or restart. It has no inputs.
- The Providers page applies immediately, calling the same handler as the chat composer, so the two cannot disagree. It still names where each provider sends data, and it is disabled with a stated reason while a turn, pending edits, an export, an import or unreconciled recovery is in progress.
- The chat composer is only present when a project and a provider are available. With no project open the panel shows one heading and one sentence instead of a second, dead input; with no provider it names the reason and links to Settings → Providers. The send control sits at the trailing edge, so it never floats alone at the left of an empty box.
- The chat no longer offers a connection button in its header or its empty state; with no project open it says to open or create one. The chat is ready whenever a project snapshot is loaded.
- Not taken: editable connection settings, multiple server profiles, and connection health checks. A connection is established by the app, not configured by the person.

**Provider accounts in Settings (2026-12-23):** the owner asked for each provider's version, account and sign-in in Settings, following T3 Code. This replaces the earlier choice not to show authentication status or sign in from Kator.
- Kator runs each provider's own unmodified CLI, as T3 Code does (`ClaudeAuth.ts`, `CodexCliAuth.ts`, `AntigravityAuth.ts`, MIT): `claude auth login`, Codex App Server's `account/login/start`, and `agy acp --login`. The CLI keeps the credential; Kator passes on only the one-time code a person pastes, and only accepts a sign-in link on the provider's own HTTPS host.
- OpenCode's sign-in is an interactive terminal prompt. Settings lists its connected services and gives the command instead. T3 Code does not sign in to OpenCode either.
- Requests name a provider, never a program, path or link. Sign-in and sign-out are refused while an agent turn or dubbing runs. Afterwards, and when Settings finds that a CLI was signed in, signed out or installed outside Kator, the server detects providers again, so no restart is needed.
- **Check again** in the Providers header re-reads versions, accounts and models on request, like T3 Code's refresh button, and shows when they were last checked.
- Each provider can be turned off. This is a local preference for what the editor offers, not a server policy.
- Not taken: API-key entry, Anthropic Console and SSO sign-in, several accounts per provider, and provider updates. These stay in the CLI.
- **Install (owner request, 2026-12-23):** Settings also lists supported providers that are missing, because nobody could tell that Antigravity was supported. **Install** shows the vendor's own published command and runs exactly that command only after a second click, as T3 Code does (`vendorCliInstall.ts`, `VendorCliInstallation.ts`, MIT). It runs as the user, with no terminal, input or API keys, and its output is not kept. Kator bundles nothing and pins no version. An install counts only if the CLI then starts. The vendors' install folders are searched after `PATH`, which a running Kator does not see change. OpenCode has no PowerShell installer, so Windows uses npm. Providers are not listed where Kator cannot run them, such as macOS or Linux without bubblewrap.
- Install verified on Linux in an empty home folder with all four real installers (Codex 0.180.0, Claude Code 2.1.357, OpenCode 2.6.7, Antigravity 1.6.3), and Antigravity sign-in up to Google's page and a refused code. Not verified: Windows installers.
- Verified on Linux with real Claude Code 2.1.357, Codex 0.180.0 and OpenCode 2.6.7 up to the provider's sign-in page, a refused code and cancellation; completed sign-in uses fake CLIs. Not verified: a completed live sign-in and Windows.

**OpenCode translation (owner request, 2026-12-23):** OpenCode can translate captions and dubs, next to Codex and Claude (`packages/contracts/src/translation-provider.ts`). Antigravity stays excluded ([ADR-P1-ACP](adr-p1-acp-providers.md)).
- A translation turn gets no Kator tools, and every permission request is refused.
- The turn fails if OpenCode does not accept the chosen model. It used to continue with another one, which could send the text to a service the person did not choose. Agent chat turns still continue.
- OpenCode passes text to the service its model belongs to, so the notices name that service. They also warn about free models, because OpenCode's documentation says some of them may use the text for training. When no model is chosen, Kator uses OpenCode's own default rather than the first in its list, which is a free one.
- Verified on Linux with one real request (three made-up lines, English to Khmer, OpenCode 2.6.7, `opencode-go/deepseek-v4.1-flash`): valid result in 10.6 s. Not verified: Windows, long dubs, and other OpenCode models. Khmer quality was not reviewed.

**Editor shell redesign (2026-12-09):** the owner shared a mockup and chose: keep the brand lime accent, show only controls that work, replace the status bar with a header indicator plus a details popover, and ship the whole shell in one change.
- Header (44 px): the Import/Edit switch is a segmented control. The center shows the project name and revision, plus "Saved", "Saving…" or "Not connected" as a dot with words. The name opens a popover with connection, revision, `film.html` schema, frame rate and contents; Escape or a click elsewhere closes it and focus returns to the name. Export is a light button. The unused Export mode tab is removed.
- The status bar is removed. Everything it showed is in the header or the popover. The playhead timecode still shows in the preview and timeline ruler.
- Right panel: the "Context" header and collapse button are removed (the header toggles still collapse panels). Tabs are a text-only segmented control; the Agent tab puts New chat and connection settings in the same bar, which wraps under the tabs in a narrow column. Later change: connection settings are gone from that bar (2026-12-16, see the Settings split).
- Media panel: the collapse button is removed for the same reason.
- Preview: a round play button in the middle of the transport; zoom and frame rate sit at the left.
- Timeline: one toolbar with Split and a summary (frame rate, length, clip count) on the left and zoom on the right. The mockup's snap, magnetic, linked, sync, marker, caption and ripple toggles are not added, since none of them work yet, and undo and redo stay only in the header.
- Not taken from the mockup: radial gradients, glows, blur, the walkthrough, the accent picker and web fonts.
- Space plays and pauses wherever focus is, including on buttons, tabs and sliders, and never also presses the focused control (owner request). It still types a space in text fields and does nothing inside modal dialogs. Holding it down toggles once.
- Icons that read badly in the filled style were swapped: New chat is a pencil (Phosphor's filled Plus is a boxed square that looked like a disabled checkbox), List view uses rows, and undo/redo use U-turn arrows.
- After further owner feedback, the whole icon set moved from Phosphor's filled weight to its bold line weight. Filled glyphs blurred into blobs at 10–16 px (film strip, magnifier, export box). It is still one family in one weight. Export is text only. A media thumbnail's type icon now sits inside its duration chip, and in list view beside the name. Send is lime only when it can send; when disabled it is a neutral button rather than faded lime.
- The dev server's mock agent (dev only, no model call) now reads the length asked for ("5 seconds", "3s", "15-second"). If the first clip is too short for that length, it says so in words instead of staging a proposal that could never be applied. With no length named, it picks one that fits. The first chat suggestion is now "Make the intro shorter" rather than assuming a 5-second intro.
- The master audio meter is narrower (62 px to 44 px), with fixed 8 px channel bars and smaller scale labels (owner request).

**Stage size, track state, waveforms and filmstrips (2026-12-09):** owner requests to set the video's width and height, control tracks and make the timeline readable and quick.
- Stage size: a new `setStage` edit command (whole, even sizes from 16 to 7680 px) changes the composition's frame. It is validated by the server and can be undone. Footage keeps its framing and is fitted inside the frame; nothing is reframed (vertical reframing stays deferred, see doc 04). The inspector offers Original (the first video's size, with rotation applied), common presets and custom W/H. Saving `film.html` used to drop `width=` from the viewport, so a custom width was lost on reload; fixed. Not offered to agents yet.
- Preview: Fit plus true-scale zoom (100% = actual stage pixels). The surround uses the panel surface, with no frame outline (owner decision, replacing #141414).
- Track state: a new `setTrack` command locks, mutes or hides a track, stored as attributes on its `<section>` in `film.html`, validated and undoable like any edit. The server already refuses clip edits on a locked track. An agent can mute or hide but can never lock or unlock. Mute and hide affect the preview only, because there is no export yet; export must honour them when it is built. Hidden tracks keep playing, so timing and their sound continue.
- Track row height is a per-viewer layout preference kept in the browser. It never creates a revision.
- Waveforms: the server computes peaks with ffmpeg (audio only, mono, 8 kHz) behind the same per-asset grant as the media, caches them in memory and returns a few KB. The browser used to download and decode whole files, which took several seconds. Files without audio get no waveform; failures are retried and not shown as silence. Waveforms are drawn as a filled shape from the bottom of the clip (owner choice).
- Filmstrips and thumbnails: video clips use one sprite of evenly spaced frames chosen by time, instead of one frame repeated, and photos use a small thumbnail instead of the full-size original. First built for the dev media server; the Kator server now serves them too (Media parity below).
- Playback: the audio meter connects media to Web Audio only once its context is running, and starts the context on the first click or key press, so a cold sound device no longer holds up the first Play. Only the next clip is preloaded.
- Dev server: a generated audio bed fills A1 when the media folder has no audio, and loopback CORS now allows range requests.
- Server fixes: route matching escapes project IDs, revision numbering handles IDs outside `rev-NNNN`, and checkpoint restore and rollback recovery restore and clean `shots/` template files.

**Media parity (2026-12-10):** `pnpm kator` showed no thumbnails or filmstrips, because only the Vite dev route made them. The real server now serves them. This is a bounded preview-frame route, not a proxy or general media-processing system.
- Routes: `GET /api/projects/<id>/media/<assetId>/thumbnail` and `.../filmstrip?frames=N` (1–60), each with the per-asset grant from `/media-grants` (which needs the bearer token). Only registered asset IDs are resolved; the client never sends a path. Video and image assets get thumbnails, video assets get filmstrips. A missing original answers `404 MEDIA_UNAVAILABLE`, an unreadable one `422 FRAMES_UNAVAILABLE`, and the editor keeps its no-thumbnail fallback.
- The ffmpeg arguments live in one module (`apps/server/src/media-frames-args.ts`) that the dev route also imports, so both produce the same images.
- Frames are cached in `<runtime dir>/derived/frames`, under the machine-local state folder, never in the project folder or beside originals. The cache key is the asset's content hash plus algorithm version and settings, with size and mtime as a change hint. The folder carries an ownership marker. Cleanup deletes only regular files with Kator-generated names in a marked folder, oldest first, above 512 files or 256 MiB.
- Bounds: two ffmpeg processes at once, a queue of 32 (then `503 BUSY`), 15 s per thumbnail and 60 s per filmstrip, and 16 MiB of output. Closing the server kills running ffmpeg processes first. Originals are only read. Nothing is logged, nothing leaves the machine, and making frames never creates a revision.
- Not done: no proxies, no background pre-generation, and no cache-size setting in the UI.

**Revisit trigger (historical):**
- OpenFilm publishes embeddable editor components under compatible terms; this is not a planned reintegration under ADR-G6-01.
- A measured DOM timeline bottleneck appears in Gate 6.
- A UI SDK release breaks the wrappers.

### ADR-G4-02 — Scoped agent UI transport

**Status:** Architecture approved by the owner on 2026-12-09 for Gate 4 PR A. Acceptance is pending the combined browser test (PR B) and owner review.

**Finding:** the UI bridge (`apps/web/src/ui/agent-bridge.ts`) was tested in jsdom but not connected. `App.tsx` did not pass a registry to `EditorShell`. The server offered agents no UI tools and had no way to reach a browser window. Each window has its own in-memory registry, so routing between windows has to happen on the server.

**Decision:** agent UI commands travel over Kator's existing loopback HTTP server using long-polling. Commands are low-frequency, and every route already requires the bearer capability token. `EventSource` cannot send that header, and nothing justifies adding WebSockets.
- **Window identity.** Each page load creates a random window id (`win-<uuid>`). It is held in memory only, never in `localStorage` or `sessionStorage`, so two windows never share one. The id names a window; it grants nothing, and the capability token is still checked on every route.
- **Routes**, all under `/api/projects/<id>/` and all requiring the bearer token:
  - `POST ui-clients` registers the window.
  - `GET ui-clients/<win>/commands` is the long-poll (held for up to 25 s).
  - `POST ui-clients/<win>/commands/<cmd>/result` returns the window's answer.
  - `POST ui-clients/<win>/disconnect` is sent on page hide, with `keepalive`.
- **Session binding.** Starting or resuming a session records the window that made the request. The server routes the session's UI tools only to that window and project. Tool arguments are parsed against exact schemas, so an agent cannot name a different window or project.
- **Tools.** `ui_seek {seconds}`, `ui_select_clip {clipId|null}`, `ui_select_media {mediaId|null}` and `ui_open_tab {tab}` form a strict allowlist. There is no JavaScript, no DOM selectors and no generic UI SDK `act`/`query`. The server rejects unknown clips and media before delivery. The browser checks the command shape, window, project and expiry again before running anything. The browser handlers only move the playhead, change the selection or open a panel tab, so the transport gives the agent no editing authority. **Amended 2026-12-25 (D32):** the server also sends a window the notice `proposal_staged {proposalId}` when an outside agent stages an edit, with a deadline of 20 s once the window has collected it. No agent can send it. The window decides by the user's edit mode, as described in [ADR-P1-MCP](adr-p1-mcp-cli.md).
- **Lifecycle** (`apps/server/src/agent/ui-client-hub.ts`):
  - Each command has a unique id, is delivered at most once and has a 5 s deadline.
  - Each window may have at most 8 commands outstanding, and at most 32 windows may be registered.
  - A late, duplicate, unknown or cross-window result is refused (`UI_COMMAND_REJECTED`).
  - A window that has not polled for 35 s expires. Its pending commands resolve as `UNAVAILABLE`.
  - If the same id registers again for another project, the pending commands for the previous project are invalidated.
  - Re-registering after expiry starts empty, so nothing is replayed or sent to another window.
  - Shutdown ends held polls and resolves pending commands as `UNAVAILABLE` before the HTTP server closes.
- **Persistence.** None: the transport adds no SQLite tables, revisions, proposals or durable queue. The existing session event log still records `tool.called` with the tool name only, as it does for every agent tool, and `tool.finished` with the call and whether it succeeded (D33).

**Evidence (this PR):** `apps/server/src/ui-transport.test.ts` covers hub lifecycle unit tests and the HTTP path with a real server, the mock provider and two simulated windows. It checks that only the bound window receives commands, that the revision, checkpoints and proposals are unchanged, that a disconnected window returns `UNAVAILABLE`, that retargeting and unknown clips are refused, that every route requires the token, and that shutdown is prompt. `apps/web/src/ui/ui-command-loop.test.tsx` covers the browser loop and two `EditorShell` windows. The real two-browser-window test belongs to the Playwright harness (PR B). Live Codex and Claude runs that use the new tools have not been performed; the tool schemas have only been checked against the hermetic fixtures.

**Not in scope:** `pnpm kator` still registers no provider, so this path is reachable with the dev mock agent ("seek to 3s", "select clip-02") until Gate 5 connects real sessions there.

**Revisit trigger:** UI command latency or frequency outgrows long-polling, desktop packaging justifies replacing HTTP with scoped IPC, or an agent needs a UI capability beyond the four tools above.

## Gate 5 scope direction — 2026-12-10

Owner direction establishes the editing contract first, then normal-entry-point Codex/Claude integration using existing authenticated CLIs, deterministic time sampling and labelled contact sheets, the D12 template set, thin rough-cut orchestration with deterministic lint and at most one repair, revision-derived proposal review, and bounded local diagnostics/economy evidence. Existing authenticated sessions do not constitute live-run consent: model selection and usage budget remain explicit before execution. Import into existing projects is deferred to Phase 1 unless Phase 0 acceptance requires it; editor export remains mandatory Gate 6 work. No scene-detection subsystem, vector database, additional provider/authentication architecture, autonomous multi-agent loop, cloud telemetry, marketplace or ripple engine is implied. Gate 4 baselines stay frozen; Gate 6 preview optimization stays frozen except for previously identified acceptance blockers and correctness fixes.

## ADR-G5-01 — Insert and remove through the shared editing contract

**Status:** accepted owner direction, 2026-12-10. Implementation and acceptance evidence remain separate in the [Gate 5 evidence](gate-5-evidence.md).

**Problem:** trim/move/split/join cannot place registered media or remove a clip. Manual deletion, media placement and downstream rough-cut assembly need these primitives.

**Decision:** add `insertClip {clipId, mediaId, trackId, at, sourceIn, sourceOut}` and `removeClip {clipId}` to the existing runtime-validated command union. Both human edits and agent proposals use the same compiler, revision checks, atomic commit, idempotency and recovery paths. No new engine, timeline store, package or provider dependency.

Insertion uses only an approved registry media ID; the compiler resolves the alias and tag. It requires a fresh clip ID, existing unlocked compatible track, nonnegative position and a positive half-open source interval inside the registered duration. Import, editor projection and insertion share the supported media extensions. Phase 0 track classification determines compatibility: audio goes on audio tracks, video/stills on video tracks; procedural overlays remain template-only. Overlaps and gaps are allowed without moving other clips.

Removal leaves a gap and does not modify media, shot files, other clip positions, the asset registry or history. Any track, clip, property or element lock blocks removal; locks must never silently lose their target. Insertion cannot reuse an identity with outstanding locks. The server owns request deduplication; duplicate clip IDs inside a batch are refused.

Delete/Backspace acts only on timeline selection outside form/modal contexts. Media drag/drop commits once; Escape/native drag cancellation commits nothing. `I` inserts one selected media item at the playhead on the first compatible unlocked track. Gestures and highlighting are transient. Placement uses the full registered source range where it fits the persisted time format. If rounding would extend the clip past the source, placement uses the last whole project frame within bounds.

Insertion undo uses `removeClip`. Removal uses the checkpoint restore fallback to preserve arbitrary clip attributes and procedural documents. Undo records the confirmed revision immediately before and after the edit. The server compares the expected active revision inside the mutation lock. An accepted local command undo or redo can establish an equivalent state when it starts from a verified local history state and reproduces the earlier composition and metadata. Checkpoint undo still submits the current revision for the server guard. Users can explicitly choose an older checkpoint in Review. Selective inverse restoration of arbitrary removed clips is deferred rather than introducing a privileged raw-HTML edit command. Checkpoint restoration creates a new revision.

**Scope:** PR A only. Import into existing projects stays deferred; integrated editor export belongs to Gate 6. Provider registration, compact context, templates, rough cut/lint/repair, proposal review and diagnostics/economy remain subsequent Gate 5 slices. No live model execution is authorized by this ADR.

**Revisit:** need for explicit track/media-kind metadata, selective deletion undo, ripple editing or clip restoration across intervening edits. These require a separately tested contract decision.

## ADR-G5-02 — Compact media context from sampled ranges and the existing contact-sheet generator

**Status:** implemented in Gate 5 PR C (2026-12-11), under the owner's 2026-12-10 direction (deterministic time sampling and labelled contact sheets). Evidence is in the [Gate 5 evidence](gate-5-evidence.md#pr-c--compact-media-context).

**Problem:** agents could list assets but had no way to choose footage: no candidate ranges, no stable references and no visual context.

**Decision:**

- **Candidates are sampled ranges, not shots.** Each visual or audio asset is cut into equal slices of about 4 s (`ceil(duration / 4 s)`), with at most 16 per asset and never more than its tick count. Stills give one candidate. Stills, video and audio are told apart by the shared `inferMediaKind` classifier, not by timebase, so a 1 fps video is sampled as a video. `find_shots` replies are pages of at most 32 assets and 64 candidates that never split an asset. A numeric `nextCursor` continues the listing, so agents need no asset id to discover media. Boundaries are whole source ticks (`floor(i × total / n)`), so `sourceIn`/`sourceOut` can be copied into `insertClip` or `trim` unchanged. Each candidate has a stable id (`shot_` plus 12 hex characters of SHA-256 over the sampling version, asset fingerprint, range and rate), a legend label (`A<asset>-<slice>`, which follows asset order) and rounded seconds for reading.
- **One sheet per asset, made by the existing generator.** `get_contact_sheet` reuses `MediaProxyManager`: the same cache directory, fingerprint-and-version cache key, SHA-256 verification before generation, job slot, budget and atomic publication as the editor's scrubbing sheet. The only change is that the generator can tile an explicit list of frame indices (the middle frame of each candidate) as well as a fixed interval. Tiles are 256×144 in a grid up to 4×4, so the image is at most 1024×576. Larger than 384 KiB is refused rather than sent. One manager per open project now serves both the editor routes and the agent tool.
- **Frames must match their times, or there is no sheet.** Before a video sheet is made, the generator checks the source with the existing proxy timing screen (`assertSupportedSourceTiming`: constant frame rate, zero start). The stream rate must also equal the registered rate, and every requested frame index must be inside the video stream's own duration, which can be shorter than the file's container duration. These checks are only a cheap screen. The proxy screen allows up to 2% between the nominal and average frame rate, so a source with one dropped frame passes it.

  The decisive check is in the same FFmpeg run. FFmpeg's built-in `showinfo` filter logs every selected frame's decoded timestamp before tiling. The sheet is published only if exactly the requested frames arrive, in order, and each is less than half a frame period from its legend time (`index / registered rate`). Half a frame is the rounding tolerance: any larger offset means a different frame. Otherwise the tool fails with `INVALID_TIME_BASE` and nothing is cached; candidate ranges are still listed.

  Agent sheets use a versioned cache profile (`frames-v2`), so sheets made before this check are never reused.
- **Labels go in a text legend.** Each tile's cell, row, column, shot id, label, frame time and source range go in the legend that accompanies the image. They are not drawn into the picture, which would need font files and `drawtext` on every machine.
- **Providers get the picture itself.** Claude receives an MCP `image` content block. Codex receives an App Server `inputImage` item with a `data:` URL. Text replies stay as before. Missing originals are listed as unavailable without candidates; changed originals, audio, unknown ids and oversized sheets are refused.

**Not added:** scene detection, embeddings, new dependencies, background workers, extra provider calls, persistent analysis records or a separate media-analysis subsystem.

**Known limits:**

- **Refused sources.** Variable-frame-rate video, nonzero-start sources, sources whose video stream is shorter than the registered duration, and containers that report no video stream duration (often WebM) get no sheet.
- **Long assets.** They are covered by 16 evenly spaced samples. Listing is paged, but candidates within one asset are not refined.
- **Labels and consent.** Labels are in the text legend, not on the image. The provider consent text says sampled frames may be sent.
- **Codex code mode.** For `gpt-6.2-sol` in Codex code mode, the tool reply reaches the model's script as one string (legend, then `data:` URL). The model sees the image only if the script passes it to `image(...)`, as the tool description says.
- **Live behaviour is unverified.** Model-level visual understanding is not established. It is a Gate 5 exit requirement and will be tested in the final economy evaluation: synthetic footage with distinguishable content and ground-truth candidate ids, where the model must select the correct footage.

**Revisit:** PR E needs a different candidate rule, long assets need finer candidates, or the economy evaluation shows a provider not using the image.

## ADR-G5-03 — Three templates drawn once by FFmpeg, shown by preview and export

**Status:** implemented in Gate 5 PR D (#41, 2026-12-11); passed owner re-review and approved for merge on 2026-12-11, with the six template screenshot baselines approved. The owner approved the shared PNG renderer, one bundled font and narrow template-only changes to the frozen preview and exporter on 2026-12-11. Evidence is in the [Gate 5 evidence](gate-5-evidence.md#pr-d--three-templates-in-preview-and-export).

**Problem:** all three template IDs produced the same 1920×1080 HTML card in the system font. Neither the preview nor the exporter drew templates; export refused any project containing one.

**Decision:**

- **One layout in Core.** `@kator/core` (`templates.ts`) owns each template's schema, stage-adaptive layout and fade. Sizes scale with the stage's short side, and boxes stay inside a 6% safe area. Text wraps greedily to at most 2–3 lines and shrinks by at most 25%; text that still does not fit is refused. Widths come from the pinned font's own advance table, generated into Core and checked against the font file by a test. Kerning is not applied, so measured widths are never narrower than drawn text.
- **One rasterizer on the server.** `MediaProxyManager.ensureTemplateRaster` draws the layout with FFmpeg `drawbox` and `drawtext` into a transparent PNG of the stage size. It uses the existing derived-media cache, job slot, budget, cancellation and atomic publication. The cache key covers template, version, normalized props, stage, font hash and renderer version. Text reaches FFmpeg only as files (`textfile`, `expansion=none`), and the font, text files and filter refer to each other by fixed names inside a private scratch directory. FFmpeg's `drawtext` and its options are checked before the first run, and every PNG's size and RGBA format are checked before publication.
- **Preview and export show that PNG.** The editor fetches the PNG for its current revision over the authenticated API (`GET /templates/<clipId>?revision=`; another revision is refused). It shows it over the stage at an opacity computed from the playhead on every render. The exporter overlays the same PNG and implements the same fade with FFmpeg `fade` filters on the template's own time. Both use the half-open clip interval, skip hidden tracks and stack in composition order (track, then clip). The preview covers a template that lies beneath the topmost visible picture clip at the playhead, as export does, even when the monitor plays a lower clip. The fade uses the template duration the server reports with the PNG, so both sides read it from one place. The preview loads at most 12 templates, two at a time, the ones on screen first. It retries while the server's job queue is full (after 0.25–4 s back-off); then it shows an explicit busy state and keeps retrying every 10 s, so a template is never left at "Preparing template". While a template is on screen, the monitor leaves out its empty-stage placeholder text, which export does not draw.
- **One pinned font.** Inter 4.1 SemiBold (`apps/server/assets/fonts/Inter-SemiBold.ttf`, SHA-256 `78a843fa…bafcde3`), unmodified from the official release, with its OFL-1.1 license beside it. The rasterizer hashes it before each run and has no system-font fallback. Templates accept only characters the font maps (printable Latin, Latin-1 Supplement, Latin Extended-A and common punctuation).
- **Declarative shot files, compatible props.** `shots/<clipId>.html` now holds data only (template ID, version, text, subtitle, anchor), with no styles or script. Shot files from the first version are still read. v1 keeps `text` and `subtitle`; the callout adds `anchor`. Unknown keys are refused instead of being silently dropped, as the first version did; they were never persisted. Clips record the template's own duration (`data-kator-template-duration`), so split parts fade as one template. First-version clips have no such attribute; their duration is read from the first-version shot file's own `duration`, and a clip whose duration cannot be recovered is refused with a request to apply the template again (no timing is invented). Trims of a template clip stay within `[0, duration)`; a first-version clip without a recorded duration can only be shortened. Applying a template to one split part is refused, because the parts share one shot file.

**Templates:** editorial title (centred heading and optional subtitle on a full-width band, with a lime rule between them); lower third (name plate and lime role plate, bottom left); callout (compact plate with a lime marker and optional note, at one of five anchors).

**Not added:** a browser or HTML/JS runtime for templates, motion beyond the linear fades, more templates, Khmer shaping or fonts, CSS animation, new dependencies or a second cache.

**Known limits:**

- **Stage changes.** A stage change that a template no longer fits is accepted. The preview then shows "Template unavailable" and export fails with the same reason. Hidden templates are not checked.
- **Element overrides.** As for other clips, element overrides recorded on a template clip are not drawn.
- **Track placement.** New projects have one picture track (`v1`), so templates share it with footage and stack by clip order.
- **Preview load limit.** Beyond 12 templates overlapping at one time, the preview draws the top 12 and says so; export draws all.
- **Parity.** Preview and export show the same PNG with the same opacity function, but scaling, alpha compositing and H.264 encoding mean the pixels are not identical.

**Revisit:** Khmer or another script is needed, a template needs motion or per-element overrides, or measured preview cost requires preloading changes.

## ADR-G5-04 — Rough cut, deterministic lint and bounded repair

**Status:** implemented in Gate 5 PR E (2026-12-11) on `main` (`0143cff`), following owner scope review.

**Problem:** agents could inspect projects (`get_project_summary`), sample shot candidates (`find_shots`), view contact sheets (`get_contact_sheet`), and stage raw `EditCommand[]` (`propose_revision`), but had no semantic rough-cut workflow that turns editorial intent into validated, linted, reviewable proposals without agent-side frame arithmetic or a second timeline engine.

**Decision:**

- **Thin orchestration over existing primitives.** `assemble_rough_cut` is a semantic convenience tool in `ScopedProjectToolRouter` and `KATOR_NATIVE_TOOLS` (`'propose'` permission scope) that compiles ordered visual segments and optional D12 template overlays (`editorial_title`, `lower_third`, `callout` v1) into existing `EditCommand[]` (`removeClip`, `insertClip`, `applyTemplate`) through `validateAndCompileEditBatch` in `@kator/core` (`rough-cut.ts`). No second editing engine, separate timeline store, or new persistence table is introduced.
- **Simplified single-track placement contract.** One primary picture track per rough cut (`trackId` optional, defaulting to the first video track); `mode` is `'append'` (default, preserving existing clips) or `'replace_track'` (explicit opt-in, refusing if any targeted clip or track is locked). Per-segment track selection and independent audio assembly remain deferred. Generated clip IDs are server-owned. Overlay `atSeconds` is relative to the assembled sequence's start, including in `append` mode.
- **Explicit base revision and unambiguous candidate resolution.** `assemble_rough_cut` uses the session's captured `ctx.baseRevision` (refusing any mismatch without silent fallback to latest active revision) and resolves shot candidates unambiguously by `(assetId, shotId)` via `resolveShotCandidate`, verifying original media presence on disk.
- **Deterministic round-trip lint and at most one bounded repair.** `lintRoughCutComposition` inspects the round-tripped compiled `ParsedFilmDocument` using exact rational intervals (never rounding clip spans), verifies every persisted segment remains inside its originally selected source interval, allows intentional D12 template overlays (`iframe`) and preserves pre-existing overlaps while catching accidental overlaps on newly assembled sequential picture segments. `append` placement uses `'ceil'` quantization so appended footage cannot overlap existing clips, and `targetDurationSeconds` is measured against the newly assembled sequence rather than unrelated existing material. Editorial warnings (`DURATION_MISMATCH`, `TIMELINE_GAP`, `VERY_SHORT_CLIP`, `DUPLICATE_SHOT_USE`, `TEMPLATE_OUTSIDE_COMPOSITION`) and repair disclosures (`REPAIR_APPLIED`) are persisted in `ProposalDiffSummary.diagnostics` so they remain available across project reopen. At most one deterministic repair pass is permitted: clamping requested `durationSeconds` to the selected candidate/source bound, quantizing out-of-bounds persisted source ranges inward (or refusing if no positive interval remains), and shifting quantization-induced overlaps on new sequential segments. Existing human clips, locks, stale revisions, missing assets, and invalid template text/layout are never modified or bypassed and always refuse.
- **No proposal persistence on refusal and concurrency-safe turn guard.** `ProjectManager.stageRoughCut` runs revision validation, compilation, lint, bounded repair, and reviewable proposal persistence inside `runSerialized`, throwing on refusal without writing an `invalid` proposal row. `ScopedProjectToolRouter` enforces the advertised schema bounds and mutually exclusive segment selection, returning the full `ProposalRecord` internally while `callNativeKatorTool` returns a compact summary to the model. `NativeTurnState` uses a shared synchronous `proposalInFlight` reservation across `propose_revision` and `assemble_rough_cut` so concurrent calls cannot stage twice in one turn.

**Revisit:** when multi-track audio assembly or PR F proposal review UI needs richer structured diagnostics.

## ADR-G5-05 — Revision-derived proposal review and non-destructive before/after preview

**Status:** implemented in Gate 5 PR F (2026-12-11) on `main` (`954c497`). Ready for review; not a Gate 5 pass.

**Problem:** `AgentChatPanel` and the right-panel Review tab previously showed only clip counts, total delta seconds, and diagnostic counts without explaining added/removed/moved/trimmed clips, template changes, lock conflicts, persisted lint warnings/repairs, or letting the reviewer preview the proposed result non-destructively before approving.

**Decision:**

- **Revision-derived comparison in Core.** `buildProposalComparison` (`packages/kator-core/src/proposal-diff.ts`) compiles `proposal.commands` against the current canonical `film.html` via `validateAndCompileEditBatch` and diffs the base and compiled `ParsedFilmDocument`s—never trusting the agent's summary text. It reports added, removed, moved, and trimmed clips, template changes, stage changes, duration delta, lock conflicts, and stale-revision status.
- **Read-only server review and template preview endpoints.** `GET /api/projects/:id/proposals/:proposalId/review` returns `{ proposal, comparison }`, and `GET /api/projects/:id/proposals/:proposalId/templates/:clipId?baseRevision=...` rasterizes proposed templates in memory via the existing `MediaProxyManager.ensureTemplateRaster` cache without writing to `film.html`, `shots/`, or `activeRevision`.
- **Non-destructive Before/After preview in the existing editor.** `ProposalReviewPanel` (`apps/web/src/editor/ProposalReviewPanel.tsx`) renders inside `RightPanel`'s `#panel-review` using existing UI primitives. Toggling `After` passes the compiled `proposedDocument` as a transient `previewProject` to `PreviewMonitor` (clamping the preview playhead to the proposed duration without creating revisions or altering the canonical timeline). Whole-proposal approval/rejection, hash verification, and stale-revision refusal remain unchanged.

**Revisit:** when multi-proposal queuing or richer visual diff overlays on the timeline are needed post-Phase 0.

## ADR-G6-01 — Kator-owned FFmpeg authoritative export engine (2026-12-10)

- **Status:** Accepted by owner (supersedes the rendering portion of D05 and ADR-G4-01; preserves historical Gate 2 feasibility evidence and `film.html` format compatibility).
- **Decision:** Kator owns its authoritative export engine built directly on FFmpeg (`apps/server/src/media-export.ts`), consuming canonical `film.html` and `@kator/core` rational timing/composition semantics. OpenFilm is removed as a planned runtime dependency. Use the software FFmpeg path as the correctness baseline; hardware export acceleration, stream copy and additional optimization require measured evidence. Do not add a generic compositor, another writable timeline or arbitrary HTML/JS runtime in Phase 0. See the launch checklist for acceptance.
- **Scope (Phase 0):** Video, image, and independent audio tracks; trims, splits, source offsets, timeline gaps, overlapping layers, track mute/hide, stage dimensions, the three approved Gate 5 templates, H.264/AAC MP4 output, rational timing, A/V synchronization, and original-media SHA-256 verification. Unsupported composition elements fail closed rather than being silently omitted.


## ADR-G5-06 — Bounded local diagnostics, metrics, and separated offline/live economy evaluation (PR G)

**Status:** Accepted for Gate 5 PR G implementation (`20658fa`).

- **Allowlist-first, redact-second diagnostics:** The server owns a bounded append-based local diagnostic store (`<runtimeDir>/diagnostics/`, separate from project files, SQLite recovery state, and checkpoints) that accepts only a closed, typed `DiagnosticRecord` schema (`kator.diagnostics.v1`) with strict ISO-8601 UTC timestamp normalization. Raw prompts, responses, media, frames, transcripts, credentials, session tokens, absolute filesystem paths, raw exception messages, raw tool arguments, project names, asset fingerprints, and stable user/device identifiers are excluded by explicit field projection at the source.
- **Retention and failure isolation:** Diagnostic storage is bounded to **30 days** and **50 MiB** (whichever is reached first) via append-based NDJSON writes with async rotation/pruning, single-pass linear byte eviction, startup/clear `.tmp` reconciliation, and physical removal of expired records. All filesystem operations (append, prune, export, and clear) are serialized through a single async operation chain (`opChain`) so in-flight writes or rotations cannot resurrect cleared records. Writes are queued and non-blocking: unwritable storage, exhausted capacity, backpressure, or malformed events never block editing, approval, export, or recovery. Disabling or clearing diagnostics touches only `<runtimeDir>/diagnostics/` and accurately reports persistence/deletion status.
- **Precise metric definitions:** Tool attempts/successes/failures are recorded at the final native-tool boundary (`callNativeKatorTool`, including non-throwing `ui_*` `ok: false` and post-router `find_shots` result-size refusals) and at the router boundary for direct offline adapters without double-counting; repair attempts/success rate record actual `repair.attempted`/`repair.applied` from rough-cut assembly and expose `repairUnknownCount` for failed assemblies whose repair status is unobservable (`repairSuccessRate` applies to known attempts only); proposal outcomes (`staged`, `applied`, `rejected`, `stale`) are recorded from committed state transitions in `ProjectManager` (never button clicks or idempotent retries); turn elapsed time uses monotonic `performance.now()` distinguishing resumed turns and cancellations; contact-sheet usage records count and decoded bytes actually returned; unavailable provider usage/cost stays `null` (`available: false`, `costProvenance: 'unavailable'`), never fabricated as `0`.
- **Offline vs live evaluation:** Reproducible offline evaluation (`apps/server/src/gate5-offline-eval.test.ts`) runs in routine CI with synthetic media and mock providers. The live economy evaluation preflight validator (`tests/gate-5-harness/run-live-economy-eval.mjs`) validates explicit owner authorization (provider, model, effort, turn/timeout budget, native sign-in profile volumes, and repetitions) without executing live sessions; full live evaluation execution and evidence collection remain a separate authorized Gate 5 exit task.
- **Minimal UI:** Defer dedicated diagnostics dashboards and settings UI in Phase 0; reuse existing agent usage display and expose authenticated loopback export (`GET /api/diagnostics`), clear (`POST /api/diagnostics/clear`), and enable/disable (`POST /api/diagnostics/settings`) endpoints.

## ADR-P1-01 — Short-drama reel editing in the existing composition and export path

**Status:** accepted by the owner (2026-12-13), on the `t3/ux-ui-design-workstream` branch. It does not change any gate's status or evidence.

**Problem:** The Short-Drama → Khmer Reel workflow needed a terminal to create a project, could not import later, and had no reframing, subtitle covering, Khmer text, clip volume or ducking.

**Decision:**

- **One composition, no second format.** Framing, masks, volume and ducking are optional attributes on existing clips. Captions are clips on one caption track, with a shared style on that track. All changes use the revision-checked command path, and undo works as for other edits.
- **Captions are drawn by FFmpeg's libass.** `drawtext` places Khmer vowels and subscripts incorrectly; libass shapes them with HarfBuzz. Preview pictures and export use the same renderer, style and bundled font (Noto Sans Khmer Bold). FFmpeg must be built with libass. The three Latin-only templates are unchanged.
- **Caption style drafts respond while dragging.** The browser shows a temporary caption using the bundled Khmer font while a slider is active or while the exact preview image is pending. Releasing the slider submits one style edit through the existing command path. The exact preview uses the style currently in the workspace and the same renderer as export. The caption editor uses the same local font for Khmer glyphs.
- **Masks belong to the source picture**, not the stage. There are two modes, blur and black. Text that is covered by blur can stay partly legible; black always hides it.
- **Ducking is a fixed gain envelope** computed from clip times, shared by preview and export. It does not analyse the sound. Volume cannot go above 100%, so a change never adds clipping by itself.
- **Projects and import in the editor.** The loopback API lists folders, projects and supported media under the home folder and mounted drives only (`KATOR_MEDIA_ROOTS` overrides this), skips hidden folders and resolves links before checking. It needs the capability token and is not an agent tool. Files are linked in place.

- **Script table (owner decision, 2026-12-13).** The Subtitles tab can open as a wide table. A caption may name its speaker (`data-kator-speaker`, at most 40 characters); the name is a working note, never drawn, and not written to `.srt`. Reading speed, "not in Khmer" and "without voice" are derived, not stored. The speed limit, 17 letters a second, is a working value: no published Khmer limit was found.
- **Export and preview cost (owner decision, 2026-12-13).** Export encoding uses all but two processor threads, never under two (it was fixed at two). Editing proxies keep 540 pixels on the short side, so upright footage is 540×960 instead of 304×540; wide footage is unchanged. Gate 6 evidence recorded before this used the earlier values.

**Not added:** transcription, translation, generated voices, per-caption styles, word timing, keyframes, saved export ranges, or a batch recipe.

**Revisit:** when permitted real footage has been through the whole workflow, or when a release build must state its FFmpeg configuration.

## ADR-M1-01 — Media preparation and source transcripts (owner-approved 2026-12-14)

**Status:** Accepted by the owner as direction on 2026-12-14. Documentation only: this ADR and the [media preparation contract](media-preparation.md) change no code, dependency, composition format, gate threshold or gate status. Schemas are proposed and are finalized in M1-B to M1-E.

**Problem:** Kator can import media, probe one video and one audio stream, fingerprint files, build proxies and waveforms, and edit Khmer captions in a script table. It cannot yet turn raw source media into trustworthy, timestamped, editable reference material: only the first video/audio stream is recorded, there is no reusable audio, subtitle files are only importable by hand into the caption track (and that import shortens overlapping cues), embedded subtitle tracks are invisible, and no transcript exists as data. Trial 1 would otherwise depend on already-prepared scripts and timed captions supplied by hand.

**Decision:**

- **Extend, do not duplicate.** Build on incremental import (ADR-P1-01), `probeMedia` and fingerprints, derived-cache keys and leases, the shared single-slot media job queue, the `setCaptions`/`setCaption` commands and the script table. No second asset registry, scheduler, caption renderer or timeline.
- **Stream inventory** is derived data keyed by asset SHA-256 and a probe schema version, covering every relevant stream with rational timing, nullable unknowns and bounded untrusted strings. `MediaAssetRecord` remains the registry.
- **Audio extraction** has two distinct profiles: `analysis-v1` (mono 16 kHz PCM candidate for speech recognition) and `editing-v1` (source quality and channel layout preserved, lossless). Neither is the authority for final export, which keeps using verified originals (ADR-G6-01). Source-time mapping, including nonzero stream start offsets, is recorded and never hidden by resampling or padding.
- **Subtitle acquisition** covers external SRT, WebVTT and ASS/SSA files and embedded text streams through FFmpeg. External files have their own fingerprint and an explicit asset association, are parsed in TypeScript only and never reach FFmpeg. Replacing a file invalidates only its transcript. Bitmap formats (PGS, VobSub and similar) return an explicit unsupported-format response. ASS import never executes or interprets styling, drawing or embedded resources and reports what it ignored. Burned-in subtitles are deferred to OCR research.
- **Source transcripts** record the original acquired text, asset and stream or file identity, source-relative rational timestamps, acquisition method and provenance, optional speaker and language basis. Human corrections and review state live in a separate overlay; the acquired text is immutable. Source transcripts are derived analysis: they have no timeline position and editing them never creates a project revision. Only text that a person applies through the revision-checked caption commands becomes composition content.
- **Rational timing.** SRT, WebVTT and ASS values are interchange units converted exactly into `RationalTime` at the ingestion boundary, with declared precision. Quantization to composition frames happens once, explicitly, when cues are applied. Overlapping cues are preserved; because the caption track cannot hold overlaps, applying them requires an explicit per-overlap resolution and never silently shortens dialogue.
- **Language and rendering.** The pinned caption fonts draw Khmer and Latin; source-language text they cannot draw (for example Chinese) stays working reference and is refused by the existing caption text check if someone tries to apply it. The libass renderer stays intact and Khmer rendering parity is judged by evidence, not by reopening the architecture.
- **ASR and OCR** are separate, timeboxed, isolated research spikes (Research A and B) under the gates in the contract: license, native or ONNX-style form (no Python runtime), no run-time egress, measured accuracy on permitted footage, and resource cost on the Gate 6 reference profile. They become additional transcript acquisition methods only after a follow-on ADR. OCR and ASR results never silently overwrite each other or a subtitle-file transcript.
- **Translation** is never automatic. Any provider call that carries transcript text requires explicit per-use provider consent, separate from telemetry. M1 ships no provider translation; Khmer text is written or reviewed by a person in the script table.
- **Privacy and security.** Transcripts, subtitle files, stream titles and extracted audio are private content. Diagnostics get closed enums and bounded numbers only. Subprocesses use argument arrays; all routes sit behind the existing loopback capability token and containment rules and are not agent tools. Agents do not write transcripts in M1.
- **Sequence:** M1-A (this ADR and contract), M1-B stream inventory, M1-C subtitle acquisition, M1-D cached audio extraction, M1-E transcript integration with the script table, then Research A and Research B. Each implementation PR carries its own regression tests. See the [contract](media-preparation.md#8-delivery-sequence-and-required-tests).
- **Trial 1 readiness.** Trial 1A (video plus external or embedded text subtitles) is accepted on the deterministic M1 pipeline. Trial 1B (video and audio only) additionally needs validated ASR or subtitle OCR. See the launch checklist.

**Relationship to other decisions:** ADR-P1-01's "Not added" list (transcription, translation, generated voices) stays true for runtime behavior until the M1 PRs land; this ADR authorizes only the deterministic acquisition work above and the research spikes. ADR-D01/D02 and ADR-G6-01 are unchanged. Gate 6 and its thresholds are unchanged.

**Excluded from M1:** Python runtime integration; new database engines or vector databases; speaker diarization and source separation; automatic external-provider translation; new caption renderers or fonts; another job scheduler; Tauri or Rust migration; changes to Gate 6 thresholds; dubbing; batch production.

**Risks and open items:** where the review overlay is stored (project files versus the existing runtime store) is decided in M1-E against the contract's constraints and a cleanup-survival test; the caption-quantization rounding rule is proposed and confirmed with frame-boundary evidence; initial parser size and cue caps are working values; ASR and OCR accuracy, licensing and low-end hardware cost are unmeasured, and unmeasured stays unavailable, not zero; real-footage rights must be documented before any evaluation.

**Revisit:** when M1-E shows the overlay cannot live within the stated constraints, when Research A or B produces evidence, or when Trial 1A is run on permitted footage.

**M1-E update (2026-12-14):** the open items are decided in the first M1-E PR. The review overlay is stored as versioned JSON in the runtime directory's `review` folder (not a cache, not the project folder, no new engine), and the caption quantization rule is confirmed with frame-boundary tests. See the [contract's M1-E notes](media-preparation.md#5-source-transcript-contract-m1-cm1-e-proposed).

**M1-E owner follow-up (2026-12-16):** review is optional. Acquired transcript lines are eligible for `Add to subtitles` as read; only lines the person explicitly marks `rejected` (Skip) are left out. Corrections and Status toggles remain in the optional, collapsed-by-default Review section for bookkeeping and exclusion. New-line overlaps are fitted automatically when applying (trim earlier, else later, else skip the shorter), existing captions are preserved, and dense OCR output shows a pre-add warning; no per-overlap prompts block the main flow. Stale-source checks are unchanged. OCR reads also show live worker progress and a Cancel action in the Transcript panel.

## ADR-M1-02 — Matroska (MKV) import (owner-approved 2026-12-14)

**Status:** Accepted by the owner as direction on 2026-12-14. This ADR changes no dependency, composition format, gate threshold or gate status. Implemented in a separate PR (2026-12-14), after M1-B to M1-E and before Trial 1A; implementation notes and evidence gaps are in media preparation section 11. It extends [ADR-M1-01](#adr-m1-01--media-preparation-and-source-transcripts-owner-approved-2026-12-14) and the [media preparation contract](media-preparation.md).

**Problem:** The supported media registry (`SUPPORTED_MEDIA`) lists `.mp4`, `.webm`, `.mov`, `.mp3`, `.wav`, `.m4a` and four image types. `.mkv`, `.avi` and `.ts` are not importable; the file browser does not list them and import skips them. Raw short-drama sources are commonly Matroska with several audio tracks and several subtitle tracks, so Trial 1A would otherwise fail at the first step. Stream inventory (M1-B) and embedded text subtitle extraction (M1-C) already work on any registered file, so the missing part is registration, preview, audio selection and export.

**Decision:**

- **Add `.mkv` only.** AVI and MPEG-TS are deferred; each needs its own evidence and a separate decision. `.mka` and `.mk3d` are not added. No remuxing step is introduced, and no new decoder, demuxer or dependency: the existing FFmpeg and ffprobe cover Matroska.
- **Container is not codec.** Registration accepts the container. A file whose selected video or audio codec FFmpeg cannot decode, or whose timestamps the existing timing checks refuse, fails with a closed, user-visible error at import or proxy time, never a crash and never a silent partial import.
- **Preview is proxy-first.** Browsers and WebView2 are not required to decode Matroska. Playback of an MKV asset uses the existing short-GOP H.264/AAC MP4 proxy; the original is never served to a `<video>` element as a fallback, and the media route has no `video/x-matroska` entry. While the proxy is not ready the UI shows an honest "preparing preview" state. No fake progress.
- **Export stays on the verified original.** Final export reads the original through the existing FFmpeg path (ADR-G6-01), re-verified by SHA-256. Proxy output is never the export source.
- **Explicit audio-stream choice.** The proxy builder has no `-map` and so takes FFmpeg's default audio selection, while the export graph and waveform peaks use the first audio stream of an input (`[i:a]` and `0:a:0`). None of those follows an explicit choice, which is wrong for multi-audio sources. The implementation records one chosen audio stream on the asset, selected with the M1-B rule (a lone stream, or a single `default`-flagged stream, otherwise the user must choose; never a guess from language), and passes it with explicit `-map` to the proxy, export, peaks and M1-D extraction. If more than one audio stream exists and none is chosen, the dependent operation returns a "choice required" error. **Storage decided (owner, 2026-12-14):** the selected playback audio stream is a creative playback decision, not cached metadata, so it is persisted in the canonical asset record through the validated, revision-checked command path, and it survives reopening, checkpoint restoration and project portability. This is the one narrow schema change the implementation PR may make, and it must state its migration and unsupported-version behavior. Required semantics:

  - **Bound to the fingerprint.** The record holds the stream index and codec name (for example `{ "selectedAudioStream": { "streamIndex": 2, "codecName": "aac" } }`) and is valid only for the asset's verified SHA-256. A replaced file or a stream that no longer matches makes the selection invalid, never silently re-pointed.
  - **Legacy assets keep working.** An asset with no selection keeps exactly today's behavior (no silent switch to another track in an existing project). Assets without audio have no selection and need none. A multi-audio asset with no selection and no unambiguous default reports "choice required" instead of guessing.
  - **Changing it is a revision-checked edit** with undo, and invalidates only the derived artifacts that depend on it (proxy audio, peaks, any extraction for that stream). Extracting another stream for transcription (M1-D `stream` parameter) never changes the composition's playback audio.
- **Explicit stream mapping everywhere.** Proxy and export commands map only the selected video and audio streams and disable subtitle, data and attachment streams (`-sn -dn`, no attachment mapping). Bitmap subtitle streams (PGS, VobSub, DVB) must not be able to fail a proxy build. Subtitle streams are reachable only through the M1-C acquisition path.
- **Attachments and fonts are inert.** Matroska attachments (embedded fonts, cover art) are listed in the stream inventory as data and are never extracted, installed, executed or passed to the caption renderer. Chapters and tags are not trusted or displayed beyond the existing bounded inventory fields.
- **Timing.** Source-to-proxy timing and audio synchronization must meet the existing frame-timing and secondary-sync gates without relaxed thresholds. Matroska timestamps are millisecond-based by default; the implementation records how they map to rational time and refuses, by the existing nonzero-start rule, sources it cannot represent exactly. Audio start offsets come from the M1-B inventory and M1-D mapping, and are never padded or stretched to hide a mismatch.
- **Untrusted container parsing.** Containers remain untrusted input: ffprobe and FFmpeg run with `-protocol_whitelist file`, argument arrays, bounded output and timeouts through the shared media job slot. No new route is added beyond existing import and media routes.
- **Original media is never modified.** Registration records SHA-256 and a read-only locator; originals are unchanged before and after import, proxy generation, extraction and export.

**Acceptance (implementation PR):**

- Real FFmpeg-generated MKV fixtures with H.264 video, two or more audio streams, and SRT plus ASS subtitle streams, generated in the test without checked-in media.
- Import into a new and an existing project; registered assets carry the container and chosen audio stream.
- Stream inventory and embedded subtitle acquisition on the fixture (no change to M1-B or M1-C behavior).
- Proxy built from the chosen audio stream (verified by content, not index), with source-to-proxy frame timing and audio sync inside the existing tolerances; trim and final MP4 export on the same fixture with the chosen audio.
- Refusals without crashes: undecodable video codec, unsupported timestamps or nonzero start, truncated file, and "audio choice required" for ambiguous multi-audio; bitmap subtitles present in the file do not affect proxy or export.
- Original SHA-256 unchanged across the whole flow.
- Existing supported types unchanged; web preview shows the proxy state and never loads the MKV directly.

**Not verified:** Windows FFmpeg behavior, large real-world MKV files, variable frame rate MKV, and non-H.264 video codecs (HEVC, AV1, VP9) are unmeasured and stay unavailable, not zero, until the implementation PR records them; unsupported cases are refused, not approximated.

**Excluded:** automatic remuxing, a new decoder or demuxer dependency, AVI, MPEG-TS, `.mka`, embedding Matroska playback in the browser, automatic subtitle or audio track selection by language, any Gate 6 threshold change, and any change to the canonical composition format beyond what the explicit audio choice requires (which is approved separately in the implementation PR).

**Risks and open items:** the exact field name, migration and unsupported-version wording of the asset-record change (resolved in the implementation PR: `selectedAudioStream` and `container`, optional additive fields, `schemaVersion` stays 1; see [media preparation section 11](media-preparation.md#11-matroska-mkv-import-adr-m1-02-implementation)); whether proxy build time on long MKV sources fits the low-profile budget (the existing media-proxy timing failures are a known open Gate 6 item and are not addressed here); Matroska files with timestamp gaps or negative starts may be refused at first.

**Revisit:** when the implementation PR produces real evidence, or when Trial 1A footage needs AVI, MPEG-TS or a codec outside H.264.

## ADR-M1-03 — Long-source preview readiness (owner-approved 2026-12-15)

**Status:** Accepted by the owner as direction on 2026-12-15, after Trial 1A phase A ([evidence](evidence/trial-1a/phase-a.md)). No new dependency, composition format, gate threshold or gate status. It extends the existing derived-media cache, job slot and AbortSignal cancellation; it adds no scheduler, cache index or subsystem. Implementation notes and evidence: [media preparation section 12](media-preparation.md#12-long-source-preview-readiness-adr-m1-03).

**Problem:** A real 65-minute 1080p episode needs a 990 MiB preview proxy. The default cache budget is 512 MiB, so the build ran about 9.5 minutes before failing with nothing usable, and the proxy route held a request open for the whole build (about 7 minutes when it fit). The cache also lived in the OS temporary directory, which is RAM-backed on some systems.

**Decision:**

- **Keep the 512 MiB standard profile as the default.** Add an opt-in **extended profile of 2 GiB**, selected with `KATOR_MEDIA_CACHE_PROFILE=extended`, on physical storage only: `<runtimeDir>/derived/proxy`, or a per-project folder under `KATOR_MEDIA_CACHE_DIR`. It is refused, with the standard profile used and a closed reason reported, when that folder is RAM-backed, inside the project folder or cannot be created. RAM-backed detection is Linux only; elsewhere the result is "unknown", not "verified physical".
- **One total budget.** A single artifact never bypasses it. The existing lease-aware LRU eviction and mandatory disk-headroom check are unchanged.
- **Early capacity estimate.** A conservative size estimate (the measured episode's bytes per second of source plus 25 percent) refuses before anything is queued or encoded when a source is very unlikely to fit the budget or the free space. The real output limit is still enforced while FFmpeg writes; the estimate never replaces it.
- **Background proxy preparation.** `queued`, `preparing`, `generating` (FFmpeg's own progress), `verifying`, `ready`, or `failed` / `cancelled`. Duplicate requests join one build, a build can be cancelled (FFmpeg is killed and the temporary file removed) and retried. The proxy route never holds a request for a whole build.
- **Proxy quality unchanged:** the 540p short-GOP profile.
- **Original verification is unchanged.** Repeated hashing is measured before it is optimized, on an unloaded machine first. Size and modification time are hints, not proof. Before and after final export the full SHA-256 stays.
- **Deferred:** range-based or segmented proxies, which add seeking, timestamp mapping, cache identity and transition complexity, until the simpler approach is shown insufficient.

**Consequences and open items:** the extended profile is configuration, not a UI setting. A source that needs more than 2 GiB still fails early with a clear message. Build time on an unloaded machine is still to be measured. The combined cache budget across all derived artifact types remains deferred to native resource governance ([ADR-D01](adr-d01-native-desktop.md)); this decision only raises the proxy ceiling by choice.

**Revisit:** when a source exceeds the extended profile, when measured build time on an unloaded machine is still too long to start editing, or when multi-hour footage needs segmented proxies.

## ADR-LA-01 - Local AI editor UX design decisions (owner-approved 2026-12-16)

**Status:** Accepted design direction from the owner's review of the development-only prototype at `88bcf4d` and its follow-up fixes. No worker, provider, dependency or production route is approved by this decision; the prototype remains a design reference and must not be promoted into production. Evidence, review fixes and the PR A-I sequence: [Local AI UX prototype](local-ai-ux-prototype.md) and [visual review](evidence/local-ai-ux/visual-review.md).

**Problem:** The seven native local-model packages (OCR, ASR, diarization, separation, Khmer TTS) are technically feasible in isolation, but exposing them directly would scatter model management across the editor and risk creating a second AI workspace. Review of the first prototype also found state-integrity gaps around review vs audio generation, a locked soundtrack after separation, and unenforced generation prerequisites.

**Decision:**

- **Integrate into the existing editor.** Keep AI capabilities beside Media, Preview, Transcript/Subtitles, Inspector, Timeline, Agent and Settings. No permanent AI sidebar, separate AI Studio, second timeline, node workflow builder or global navigation.
- **Model lifecycle lives in Settings -> Local AI.** Exact sizes, licences and storage are disclosed there and in contextual install dialogs; downloadable models require explicit consent; unresolved redistribution rights keep models unavailable for bundled or hosted distribution.
- **Shared background task surface.** One header task indicator/popover handles progress, queue and cancellation for OCR, transcription, separation, generation and installs. Cancellation publishes no partial assets; tasks respect the shared heavy-GPU slot and surface CPU fallback honestly.
- **Accepted visual decisions.** Lime remains Export-only per D21/BRAND and `docs/09-ux-ui-guidelines.md`. The contextual character rail stays on wide screens and collapses into the Inspector on smaller screens. The standard subtitle table gains an optional Dialogue view. Experimental models are labelled and disabled where acceptance is pending. User-facing messages use plain availability wording; technical acceptance details stay in documentation and advanced diagnostics.
- **State invariants.** Translation/timing review is tracked independently from audio generation; editing the original flags review without overwriting accepted audio. A text or voice change invalidates only affected lines. Regeneration preserves accepted audio until replacement. Separation prevents simultaneous playback of original soundtrack and stems and provides an obvious restore-original action. Voice generation checks model availability, Stage C3 acceptance and reference authorization. Speaker identification settings are respected by transcription.
- **Production reuse boundary.** Production implementation reuses `TranscriptPanel`, the subtitle table, the audio inspector, timeline clips, revision-aware commands/undo and one shared local-processing task interface. It does not promote `LocalAiPrototype.tsx`. Recommended sequence: PR A model management, B task supervision, C subtitle OCR, D dialogue separation, E speech recognition, F characters, G translation, H Khmer dubbing, I end-to-end qualification. PRs A-C form the first usable milestone: import -> OCR -> correct subtitles -> export; avoid implementing all seven models simultaneously.

**Consequences and open items:** Visual approval of candidate mockups remains open; no screenshot is registered as an automated baseline. The prototype's export, import, removal, playback and progress are simulations. Audio-only timing still requires manual correction, general translation still needs the consent-based agent/manual/import workflow, and TTS integration remains conditional on Stage C3 acceptance. The prototype's on-demand contextual drawer at narrow widths should map to the existing Inspector tab in production.

**Implementation update (2026-12-16, PR A-C):** PR A implements Settings → Local AI model management with a separate `.kator-owned.json` ownership marker and verified removal boundaries. PR B adds the narrow native OCR supervisor on the shared background slot, closed task states and the shared header task popover. PR C wires verified `PP-OCRv6 Small` into the existing Transcript panel as a reviewable source transcript; it uses the worker's fixed bottom subtitle band and optional user language tag, does not bundle the worker binary yet, and leaves real-footage accuracy, hardware qualification, drag-region/sample UI and Trial 1B/Research B acceptance open. See [local model management](local-ai-model-management.md), [task supervision](local-ai-task-supervision.md) and [OCR integration](local-ai-ocr.md).

**Revisit:** when owner visual approval or the first production PR changes a surface, or if implementation evidence shows the reuse boundary or task interface needs a different shape.

## ADR-L10N-01 — Multi-language UI localization with Khmer first (2026-12-16)

**Status:** Owner-directed localization track (2026-12-16) proceeding without blocking or relaxing Gate 6 acceptance, thresholds, or the 40 approved `en-US` visual baselines. No new workspace package or third-party i18n dependency is introduced.

**Problem:** [Project lifecycle §5](11-project-lifecycle.md#5-language-and-portability) kept Phase 0 English-first while requiring translatable UI separation and Khmer readiness. With the Short-Drama → Khmer Reel flagship workflow ([ADR-P1-01](#adr-p1-01--short-drama-reel-editing-in-the-existing-composition-and-export-path)) and experimental desktop shell active, Khmer (`km`) editors need a native Khmer interface and keyboard-layout-resilient shortcuts without altering persisted canonical compositions, server authority, or Phase 0 visual baselines.

**Decision:**

- **Typed in-repo i18n in `apps/web/src/i18n/`.** Bundle offline locale catalogs (`en` and `km` first) with compile-time key/placeholder checks and standard browser `Intl.PluralRules`, `Intl.NumberFormat`, `Intl.DateTimeFormat`, and `Intl.Segmenter` APIs. No remote translation fetch and no third-party i18n runtime dependency.
- **Transient user preference.** Store `LocalePreference` (`'system' | 'en' | 'km'`) in `localStorage` under `kator.settings.locale` (matching `kator.settings.theme`), defaulting to `'en'` when unset or when system locale is not Khmer, and applying `document.documentElement.lang` pre-paint. Switching languages never writes `film.html`, `project.json`, or Git revisions.
- **Canonical invariants preserved.** Composition serialization, `EditCommand` payloads, template IDs/rendering (`Inter-SemiBold.ttf`), server error codes, diagnostic closed enums, and user-authored captions/transcripts stay invariant and are never auto-translated. Server/Core error codes and structured conflicts are mapped to localized prose in `apps/web`.
- **Khmer typography and Western numerals.** Bundle `NotoSansKhmer-Regular.ttf` (400) alongside `NotoSansKhmer-Bold.ttf` (700) from the same audited `fonts-noto-core` OFL-1.1 source (`apps/server/assets/fonts/`), scoped via `unicode-range` so Latin rendering and `en-US` visual baselines remain unchanged. Apply `:root:lang(km)` line-height adjustments (`--kator-line-height-tight` / `--kator-line-height-ui`) to avoid vertical clipping of Khmer subscripts, and format all editor numbers/timecodes with Western digits (`km-u-nu-latn`, `0–9`) per owner decision.
- **Physical-key fallback for non-Latin keyboards.** Editing shortcuts match `event.key` first and fall back to `event.code` (`KeyS`, `KeyI`, `KeyQ`, `KeyW`, `KeyZ`, `KeyY`, etc.) when OS keyboard layouts emit non-Latin characters outside text inputs.

**Consequences and open items:** Native human linguistic review of the `km` catalog, full panel-by-panel extraction across all remaining views, and localized Windows NSIS installer strings remain incremental work items until complete; missing keys fall back safely to `en`.

The agent chat, Server and Providers settings, History, selection label and proposal change list were extracted on 2026-12-16. Their Khmer strings were drafted without native review and are part of the open review item above. Text stored in the project or sent to a provider, provider-reported labels and server messages are not translated by that change.

**Revisit:** when adding a third UI language, adopting an external translation workflow (`.po`/XLIFF), or expanding Phase 0 templates beyond Latin `Inter-SemiBold.ttf`.

## ADR-LA-02 — ASR and standalone Khmer voice generation priority shift (owner-approved 2026-12-17)

**Status:** Owner-approved priority shift (2026-12-17) building on [ADR-LA-01](#adr-la-01--local-ai-editor-ux-design-decisions-owner-approved-2026-12-16), [local model management](local-ai-model-management.md), [task supervision](local-ai-task-supervision.md) and [OCR integration](local-ai-ocr.md). Reuses the existing model manager, single-slot `LocalTaskSupervisor`, `SourceTranscript` review/apply path and revision-aware editing commands; introduces no new orchestration framework, mandatory cloud service or additional model discovery.

**Problem:** Early user interest centers on transcribing videos and testing Khmer voice generation directly, without first setting up a full drama-dubbing workflow, transcript or character roster. OCR has already established model management, worker packaging, task supervision and transcript review.

**Decision:**

- **Revised priority order:**
  - **P0 (parallel):** Speech-to-text (ASR) and Khmer voice generation (TTS).
  - **P1:** Speaker identification (following ASR) and dialogue separation (following TTS).
  - **P2:** OCR qualification (continue opportunistically) and advanced dubbing automation (deferred).
  - **P3:** Additional model research (closed).
- **Track A — ASR (Transcript → Transcribe speech):** Support language selection, Fast (`SenseVoiceSmall INT8`, CPU/lower-end) and Accurate (`Whisper Large v3 Turbo`, GPU) modes, optional speaker identification, full-video or selected-range transcription, editable draft timestamps with an explicit review warning while alignment remains unresolved, subtitle application and SRT export.
- **Track B — Standalone Khmer voice generation:** Support three entry points — **Text to speech** (priority for user testing), **Subtitle to speech**, and **Dialogue dubbing** — with Khmer text input, voice selector, authorized reference audio, voice preview, Generate/Regenerate, Add to timeline and Save WAV. Start with `VoxPocket v6.3 Q8_0` (5-step generation); keep `VoxCPM2` deferred. Allow controlled experimental testing once applicable model and voice permissions are established; keep Stage C3 production acceptance separate.
- **Parallel 5-PR sequence:**
  - Track A: PR 1 package native speech worker (`kator-speech-worker`), PR 2 transcription and progress integration, PR 3 Transcript UI and subtitle application, PR 4 real-footage testing, PR 5 speaker identification.
  - Track B: PR 1 package native VoxPocket runtime, PR 2 speech generation and WAV validation, PR 3 Text-to-Speech UI and voice preview, PR 4 Khmer listener testing, PR 5 subtitle-to-speech integration.
- **First external testing build (Kator AI Preview):** Three independently usable capabilities — **Transcribe video**, **Generate Khmer voice**, and **Extract burned-in subtitles** — collecting feedback on transcription accuracy/correction effort, Khmer pronunciation/naturalness, voice similarity with authorized references, generation speed, installation difficulty and repeat usage.

**Consequences and open items:** Existing ASR benchmarks cover Chinese, Korean and English; Khmer ASR accuracy is still unestablished. Survey results on whether users primarily want Khmer ASR or Chinese/Korean/English transcription for Khmer localization may adjust Track A model priorities. Stage C3 acceptance, model/voice permissions and hardware qualification remain explicit gates.

**Revisit:** when survey/preview testing resolves Khmer vs ZH/KO/EN ASR demand, or when Track A/B PR 4 evidence is recorded.

## ADR-LA-03 — Whisper CPU and Vulkan runtime with automatic GPU selection (owner-approved 2026-12-18)

**Status:** Owner-approved (2026-12-18) following the [GPU backend research](https://github.com/davidsokha/kator/blob/7df69f58ad1eb61aca72c329c964409f2ed421d0/docs/research/gpu-backends/README.md) and [persistent worker decisions](https://github.com/davidsokha/kator/blob/7df69f58ad1eb61aca72c329c964409f2ed421d0/docs/research/gpu-backends/persistent-worker.md). Narrows the Track A "Accurate (GPU)" wording of [ADR-LA-02](#adr-la-02--asr-and-standalone-khmer-voice-generation-priority-shift-owner-approved-2026-12-17): Accurate mode runs on any machine and uses a GPU only when one is suitable.

**Problem:** The Accurate mode was measured with a CUDA build. Bundling CUDA and cuBLAS makes the installer large, ties acceleration to NVIDIA hardware, and would ask users to pick a backend.

**Decision:**

- Build whisper.cpp `b5907` from its pinned commit as a portable CPU build and a Vulkan build (`pnpm runtime:whisper`) and bundle both under `workers/whisper/`. No CUDA, cuBLAS or Vulkan loader ships; the Vulkan build uses the GPU driver's `vulkan-1.dll`.
- Select the device automatically. The speech worker probes Vulkan once per server process (`gpu-devices`). Kator prefers the discrete GPU with the most memory, provided it has at least 2 GiB (Whisper Vulkan peaked at 912 MB). Otherwise it uses the lowest-index integrated GPU, which measured 2.1–2.5× faster than the CPU. Otherwise it uses the CPU. Devices below Vulkan 1.2, and CPU, virtual or unknown device kinds, are never selected.
- If the Vulkan build fails to start or produces invalid output, the same job is retried on the CPU, and Vulkan stays off for the rest of the server process. Cancellation and timeouts are never retried.
- No manual backend selection in the normal workflow. An explicit `KATOR_WHISPER_CLI_BINARY` override runs as CPU only.
- The persistent VoxPocket worker stays a separate preview PR until lifecycle and memory safeguards exist. The CUDA downloader is deferred. Voice generation stays CPU-only and experimental.

**Consequences and open items:** The selection rule and the integrated-GPU preference rest on one hybrid laptop (AMD integrated GPU plus RTX 3080 Laptop); broader hardware qualification stays open. A CPU and a Vulkan run produced identical text on one English test clip; real-footage accuracy parity is not yet measured. Shader warm-up (owner decision: run the actual shipped executable) is not implemented yet, so the first Vulkan run is slower: on the integrated GPU, a 10 s clip ran at RTF 1.52 first and 0.89 warm.

**Measured long-form cost (2026-12-18, RTX 3080 Laptop, packaged `b5907` builds, one English test clip, default decoding):**

| Clip | Backend | Process wall | whisper load | Encode | Prompt (previous-window context) | Whisper total |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 10 s | Vulkan (warm) | 3.03 s | 1.05 s | 0.23 s | 0 | 1.66 s |
| 10 s | CPU | 18.20 s | 0.96 s | 15.85 s | 0 | 17.87 s |
| 60 s (looped) | Vulkan | 16.67 s | 0.97 s | 0.65 s | 10.55 s (257 runs, 41.1 ms each) | 14.51 s |
| 60 s (looped) | CPU | 55.70 s | 0.88 s | 48.55 s | 0.71 s (255 runs, 2.8 ms each) | 55.42 s |

The research RTF of 0.035–0.05 is a corpus figure over short single-window FLEURS clips with one model load, which never conditions on a previous window. In a cold, single-file run, the fixed startup (model load and Vulkan initialization, about 2–3 s) dominates a 10 s clip. On audio longer than one 30 s window, Vulkan prompt processing for the previous-window context is about 15× slower per call than on the CPU and dominates. A diagnostic run with `-mc 0` (no previous-window context) took 4.4 s instead of 14.5 s, but that changes decoding and is not adopted without an accuracy comparison. Follow-ups: measure a newer pinned whisper.cpp/ggml Vulkan backend on real long-form footage, and keep one worker process across files instead of reloading the model.

**Revisit:** when hardware beyond the measured laptop shows mis-selection or Vulkan/CPU output differences, or when shader warm-up lands.

## ADR-AL-01 — Asset Library shell and phased asset categories (2026-12-18)

**Status:** Phase 1 shell and information architecture implemented in the editor; later phases remain proposed. The owner-supplied asset-library plan and mockup guide the direction. No server contract, project storage format, provider tool or dependency is added by Phase 1.

**Problem:** The left sidebar was a flat project-media bin at 240–520 px. A reference asset library with a permanent left sub-sidebar would squeeze thumbnails to one column at normal widths, and inventing built-in packs, folders or stock media without storage would replace real project authority with dead UI.

**Decision:**

- Keep the workspace switcher as **Assets | Agent** and place a scrollable horizontal category strip (Media, Voices, Templates, Sounds, Music, Text, Stickers, Filters, Effects, Transitions) with a `»` overflow cue at the top of the library. Media is the default category.
- Use unified tonal scope pills **Import / Favorites / Library** under the category strip. At container width ≥420 px the scope strip becomes a 104 px left sub-rail; below that it stays horizontal so thumbnails keep their width.
- Keep project media read-only and authoritative from `WorkspaceProjectView`. Media → Import lists linked project media; Media → Favorites filters favorited project media. Other categories and Media → Library show honest not-available states until real library packs exist. No mock library items are shown.
- Favorites are a local user preference stored in `localStorage` (`kator.asset-library.favorites`, grouped by project id); toggling a favorite never changes a revision. Folder persistence, drag-to-folder, built-in packs, hover-scrub previews, audio preview playback, OS drag-and-drop and agent library tools remain later phases.
- Consolidate search, import, filter (All / Video / Image / Audio / Unused), sort and grid/list into one compact, wrapping toolbar. Card-level insert and favorite actions stay siblings of the card button, never nested interactive controls.

**Consequences and open items:** Phase 1 changes layout and accessible names (Media → Assets, Media panel → Asset library), so approved visual baselines require separate owner review. Built-in categories and the Library scope need asset-pack contracts before content is exposed. The local favorites store is per-browser, not synced across machines. The remaining phases need real asset-provider contracts and should add no second timeline or project revision path.

### Local model download scope (2026-12-18)

Extend the [user-initiated model download](local-ai-model-management.md#model-download-amendment) to PP-OCRv6 Small and SenseVoiceSmall INT8 so preview users can install the complete verified packages without assembling nested folders. Keep folder installation and existing acceptance labels. SenseVoice downloads come directly from the upstream conversion repository. This decision does not authorize bundling or mirroring its weights.

### VoxPocket v6.3 download (2026-12-19)

The owner authorized public hosting and direct download of the [v6.3 Q8_0 conversion](https://huggingface.co/kator-app/VoxPocket-Khmer-GGUF) with the Apache-2.0 license, conversion notice and credit to VoxPocket, Ing Muyleang. This covers the exact GGUF in the inventory. The earlier research checkpoint, recordings and voice references remain outside this authorization. The [model manager](local-ai-model-management.md#model-download-amendment) retains consent and checksum verification. Stage C3 remains open.

### VoxCPM2 default and download (2026-12-20)

The owner preferred VoxCPM2 at 10 steps in a listening comparison with VoxPocket and approved its integration. This supersedes D30's deferral of VoxCPM2. Quality and Dub use it when installed. VoxPocket remains available for Fast and Balanced. The owner also authorized public hosting of the exact [Q8_0 conversion](https://huggingface.co/kator-app/VoxCPM2-GGUF/tree/c473db762d5bcc662433b371e5a39dcd3165081e) under Apache-2.0 after the [license review](research/voxpocket-khmer/license-review.md#voxcpm2-q8_0-conversion-review). Recordings and voice references are outside this authorization. The [model manager](local-ai-model-management.md#model-download-amendment) retains consent and checksum verification. Stage C3 remains open, including the missed speed target.

### CUDA voice worker in the packaged runtime (2026-12-20)

The owner asked for the CUDA voice worker to be packaged. This supersedes D31 and [ADR-LA-03](#adr-la-03--whisper-cpu-and-vulkan-runtime-with-automatic-gpu-selection-owner-approved-2026-12-18) for voice generation only. Whisper still ships CPU and Vulkan builds without CUDA. `pnpm runtime:voxpocket` builds the worker from the same pinned source, and packaging verifies and bundles it under `workers/voxpocket/cuda/`. Kator tries CUDA on a suitable NVIDIA GPU, then Vulkan, then CPU.

The worker and its two cuBLAS DLLs add about 635 MB before compression. The DLLs are distributable under Attachment A of the CUDA Toolkit EULA, which is staged beside them. That EULA also sets conditions on Kator's own distribution terms, so the release review in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) must cover it before a public installer ships. Hosted CI has no CUDA Toolkit and builds with `--without-cuda`, so CI installers use Vulkan on NVIDIA GPUs.

### Optional NVIDIA acceleration package (2026-12-20)

The owner approved offering the CUDA voice worker as a [separate package](local-ai-model-management.md#nvidia-acceleration-package) that users add after installation. This lifts the CUDA downloader deferral in ADR-LA-03 for voice generation. The public installer (`pnpm desktop:installer`) leaves CUDA out by default (owner decision, 2026-12-20). `pnpm package:runtime` still bundles it for local desktop development. The owner authorized publishing Kator's worker to [kator-app/kator-cuda-voice-worker](https://huggingface.co/kator-app/kator-cuda-voice-worker). The cuBLAS DLLs are downloaded from NVIDIA instead of being hosted by Kator. The worker links the CUDA runtime statically, which Attachment A of the CUDA EULA lists as distributable. The release review still covers the EULA's other distribution terms.

### Trimmed MinGit and split updates (2026-12-20)

The owner approved trimming the bundled Git and writing a split-update design. The packaged runtime now ships only the MinGit files that local project history needs (`GIT_RUNTIME_PATHS` in `scripts/runtime-cache.mjs`), which lowers Git from about 35 MB to 3 MB compressed. The packaged Git has no network transports, credential manager or shell. Kator also disables Git hooks for its own history, because global user hooks could block checkpoints. The owner then approved the [split-update design](split-update-design.md) and its installer spike, with manual update checks, public GitHub Releases hosting and no Windows code signing certificate before the first public release. The spike passed. Kator has its own update signing key, kept as a secret of the GitHub `release` environment with an offline backup held by the owner. The owner then asked for the in-app updater. Update checks are manual unless the user turns on the startup check. No release is authorized.

### Khmer ASR to usable subtitles prioritized as P0 (2026-12-21)

The owner shifted **Khmer ASR → usable automatic subtitles** to **P0** alongside Windows alpha stability and Gate 6 qualification — ahead of additional TTS models, hosted AI inference, and advanced editing features. **P1:** Khmer dubbing/voice quality, subtitle translation, and editing usability. **P2:** automatic speaker diarization and Kator-hosted AI.

The dedicated research and qualification charter is in [docs/research/khmer-asr/README.md](research/khmer-asr/README.md). Existing `whisper.cpp` (`b5907`, CPU + Vulkan) remains the preferred runtime; `SenseVoiceSmall` does not officially support Khmer (`zh`/`yue`/`en`/`ja`/`ko` only) and Meta MMS-1B is both incompatible with `whisper.cpp` GGML and licensed `CC-BY-NC 4.0`. No production Khmer ASR model is selected yet, and the charter's 60-minute Cambodian corpus and targets (≤ 10% clean CER, ≤ 20% difficult CER, ≤ 200 ms median boundary error, ≤ 0.25× GPU / ≤ 1.0× CPU RTF, ≤ 2 min correction per min footage, zero broken Khmer graphemes, zero silence hallucinations, offline operation) are **proposed targets, not achieved results**.

### Proposed ASR amendment — opt-in Krama preview (2026-12-22)

On the same narration sample Whisper Turbo returned empty results or repetition. Krama produced reviewable Khmer with significant remaining errors. Permit a [source-only Krama experiment](research/khmer-asr/krama-preview.md) for explicit Accurate Khmer requests using the existing task supervisor and transcript review. The experiment isolates the ONNX dependencies outside the workspace. Allow an explicit user download of the pinned Krama package and Silero detector into the verified local store when the source worker is configured. Show the selected model before transcription and the recorded model ID in draft summaries so Auto-detect and Khmer can be distinguished. It confers no production model selection, packaged Python exception, new runtime distribution approval or Gate 6 acceptance. Revisit after native packaging, redistribution review and qualification on independent recordings.

### Saved voices that cannot be read (2026-12-24)

A damaged `my-voices/index.json` used to look like an empty list, and the next saved voice replaced it. Now the panels say that voices could not be read, deleting is refused, and adding a voice first copies the damaged list to `index.damaged-*.json`. A list that cannot be opened is never written, and entries Kator does not understand are kept.

### Local AI page redesign (2026-12-24)

The owner asked for a better local model management page. It now follows the Providers page: one action per row and details on demand. After trying it, the owner asked for rows that lead with the model name, less text, and a Download button that downloads. The click on Download is the consent: the host and size are visible next to it, and the licence and acceptance status are in the details. Models are grouped by purpose instead of by installed state so that rows do not move when a model is installed. Behaviour is specified in [local model management](local-ai-model-management.md#api-and-ui).

The owner then asked for a speaker identification download, a download queue and progress in the header. The two speaker files come from the upstream sherpa-onnx conversions on Hugging Face at pinned revisions, under licences already cleared in the inventory. Downloads run one at a time so that each gets the full connection and the space check stays exact.

NVIDIA acceleration used to be hidden where it could not be installed. The owner asked for it to always be listed, with the reason, because its absence was not explained anywhere. Krama follows the same rule: it is listed with its reason where the Krama worker is missing.

The owner then asked for other things that disappear without a reason. Hardware now names a missing engine instead of leaving out its row, Translation says which providers it needs, a video without subtitle tracks says so (and a failed check is told apart from it), and Khmer transcription says when Whisper replaces Krama.

### Hardware page (2026-12-24)

The owner asked for a Hardware page in Settings so that people know their own specifications. It is read-only, because Kator chooses the graphics card or processor itself (ADR-LA-03), and it shows what transcription and Khmer voices run on now. `GET /api/hardware` describes the computer that runs the server, which the page says, because a browser may be on another one. Graphics cards come from the speech worker's own report; without it Kator asks the operating system (`lspci`, `Win32_VideoController` or `system_profiler`), and `nvidia-smi` adds memory and driver. Nothing is stored or sent.

NVIDIA acceleration stays in Local AI, which owns every download, queue and removal (ADR-LA-01). Where it is supported and not installed, the Khmer voices row on Hardware has a **Speed up** button that opens it there.

### Preview storage setting, Settings search and recent projects (2026-12-24)

The owner asked for three fixes after a review of Settings.

- **Preview storage** is now a choice in Settings → General: 512 MB (default) or 2 GB for each project. A video of about 27 minutes or more does not fit 512 MB, and the only way out was to start Kator with `KATOR_MEDIA_CACHE_PROFILE=extended`. The saved choice wins over that variable; the location rules are unchanged. A change stops running previews, removes the old ones and starts those on screen again. It is refused while an export or agent turn runs. Going back to 512 MB also removes the larger previews of other projects when they are next opened.
- **Settings search** matches page names and what each page holds, in English and Khmer.
- **Recent projects** follow the saved voices rule: the start page says when the list could not be fully read, a damaged list is copied to `recent-projects.damaged-*.json` before a new one is written, and a list that cannot be opened is never replaced.

### Linked clips, ripple delete and clip speed (2026-12-24)

Requested by the owner. All of it uses the existing revision-aware command path; no new package or timeline database.

- **Separate, linked sound.** A video with sound placed on the timeline becomes a picture clip and a sound clip on an audio track, linked. Generated speech and dub tracks are not used for it. Editors can also add only the picture or only the sound. Imports that would exceed 100 commands keep the sound in the picture clips. Existing projects are not converted; **Separate audio** does it clip by clip.
- **Links.** Moves, trims, splits, removals and speed changes apply to every linked clip or to none. A locked partner refuses the edit.
- **Ripple delete.** On the main picture track the whole film closes, including titles and subtitles. On another track only that track closes. Locked tracks stay. An edit that would create an overlap or break sync is refused.
- **Speed.** 10% to 1000%, constant for the clip, with pitch preserved. The rounded timeline length is saved with the clip, so pieces of a split clip meet exactly. Dubbing refuses clips with a changed speed. Browsers may mute preview sound at extreme speeds; export includes it.
- **Preview.** Opening a source and selecting in the preview are transient and create no revision.
- **Agents.** The four new commands are not in the proposal schema yet.

### Source marks, group moves, clipboard and ripple trim (2026-12-24)

Requested by the owner. These plan edits from existing commands; the editing contract is unchanged.

- **Source marks.** In and out marks belong to the open editor, not the project. They last until the project is changed or the page reloads. Adding from the source preview uses them; adding from the asset panel uses the whole source.
- **Group moves.** Selected clips and everything linked to them move by one amount, the nearest that covers no other clip. Only clips on the dragged clip's track can change track with it, and only when no other moving clip is already there. One locked clip refuses the move.
- **Clipboard.** Copied clips stay in the editor, for the same project, and never reach the system clipboard. A paste keeps the clips' settings and distances but not their locks, and gives linked clips a link of their own. When the original track is occupied, clips go to a free or new track rather than cover anything. Subtitles need a free place on the caption track. Duplicate pastes right after the copied clips.
- **Ripple trim.** Follows the ripple delete rules. The clip keeps its start on the timeline whichever edge is trimmed, and can extend into its neighbour's place by pushing it. The toolbar switch is off by default and remembered in the browser.
- **Alignment.** Six Inspector buttons put a picture's edge or center on the frame's, using the saved framing and the size export uses. Each direction is set on its own and the zoom stays. Several selected pictures are aligned to the frame, each by its own size, not to each other.

### Look, fades and dissolves (2026-12-24)

Requested by the owner as the tools an editor needs every day. This adds `setClipLook` and `setClipFades` to the editing contract and raises the volume limit to 200%.

- **Scope.** Rotation, flips, opacity and three basic color controls are corrections, not grading: no curves, wheels, LUTs or keyframes.
- **Same result in preview and export.** The preview uses CSS filters and the exporter the same factors on luma and chroma, clipped at the same steps. Export tests compare rendered pixels with the CSS formula. Strongly saturated colors can differ slightly, because the exporter does not convert to RGB.
- **See-through pictures.** A clip with a look or fades is placed exactly, without black bars, so the track below shows around it as well as through it. Masks fade with their picture.
- **Dissolve.** Not a new object: one clip is lengthened under or over the other and the upper one fades. Neither cut moves, nothing behind them shifts, and each part can be edited or undone like any other. Clips on one track end up on two. Without trimmed-off footage at the cut it was refused with the reason; since [transitions](#transitions-2026-12-27) the clips overlap instead. Linked sound keeps its own cut. The outgoing clip's own sound does not fade when it is the lower one.
- **Paste settings.** Copies framing, look, covered areas, fades and volume, by kind of clip. Speed is left out because it changes the length.
- **Volume above 100%.** Plays through Web Audio in the preview. Loud recordings can clip, in the preview and in the export; there is no limiter.
- **Agents.** The proposal schema does not offer look or fades yet, and keeps its 100% volume limit. Proposal review names both settings.
- **Not included.** Keyframes and automatic loudness. Markers, freeze frames and J/K/L playback followed in the next section.

### Playback keys, markers and freeze frames (2026-12-24)

Requested by the owner. This adds `setMarkers` and `removeMarker` to the editing contract and one server route for still frames.

- **J/K/L.** L plays forward and J backward, at 1×, 2× and 4×; K stops. Linking moved from L to Shift+L. Backward playback steps the preview through seeks and has no sound.
- **Markers.** Saved in `film.html`, so they follow undo, checkpoints and revisions. Whole-film ripple edits move them with the footage. Kator versions without markers can open the film but may drop them when they save an edit.
- **Freeze frame.** The server takes the frame from the original at full size and registers it as a project picture. The clip and its linked sound are split, everything later moves by two seconds, and the picture keeps the clip's framing, look and covered areas. One undo removes it from the timeline; the picture stays in the project's media. The original is only read.
- **Still storage.** Pictures are kept by content hash in Kator's runtime folder (since 2026-12-26, in the project's `media/kator` folder; see [Projects that can be moved](#projects-that-can-be-moved-2026-12-26)). They are project media, not a cache, and must not be cleaned up while a project uses them.
- **Picture color.** Export now writes pictures with the footage's color matrix. Before, pictures in HD exports used the SD matrix and came out with slightly wrong colors, which would have made a freeze frame flash. Output is tagged only when the footage is. HDR frames get no special handling.
- **Agents.** The proposal schema does not offer markers or freeze frames.

### Title entrance (2026-12-25)

Requested by the owner. Extends [ADR-G5-03](#adr-g5-03--three-templates-drawn-once-by-ffmpeg-shown-by-preview-and-export), which had left out motion beyond the fades.

- **Setting.** Every template takes an optional `motion` prop: `slide_up`, `slide_down`, `slide_left` or `slide_right`, named for the way it moves. The full-screen title accepts only up and down, because its band spans the stage and moving it sideways would uncover an edge. Without `motion` a title only fades, as before, and its shot file is unchanged.
- **Movement.** The title starts 5% of the stage's short side away from its place and slows down as it arrives, over 0.4 s or half a shorter title. It leaves with the fade alone.
- **One formula.** `templateOffset` in Core gives the offset. The preview uses it directly and export evaluates the same expression in FFmpeg's `overlay`. Offsets are even stage pixels, because FFmpeg places overlays on 4:2:0 video at even pixels. A test finds the plate in exported frames, also for a split title and a range that starts mid-slide.
- **Same picture.** The title's PNG does not depend on the motion, so changing it draws nothing new.
- **Whoosh.** When adding a moving title, the form offers a soft whoosh, off by default. It is the built-in `whoosh-low` at 50% volume, placed where the title starts as a normal sound clip. The title and the sound are one edit, so one undo removes both from the timeline; the sound stays in the project's media. If the sound cannot be added, the title is not added either and the form says so. The two clips are not linked: moving the title does not move the sound.
- **Agents** can set `motion`, so that rewording a title does not have to drop it.
- **Older versions.** A Kator version without this setting shows the title with the fade only, and drops the setting when it updates that title.
- **Not included.** An exit slide, a speed setting, a choice of whoosh, and adding the whoosh when an existing title is changed or by an agent.

### Sound effects (2026-12-25)

Requested by the owner. **Sounds → Library** holds 20 short sound effects that come with Kator.

- **Provenance.** All are CC0, checked on each sound's own source page, and listed with maker, source and hash in [PROVENANCE.md](../apps/server/assets/sound-effects/PROVENANCE.md). A test compares the files with that list. Sounds whose licence page could not be checked, and Mixkit sounds, which may not be redistributed, were left out.
- **Copied, not linked.** Adding a sound writes it as WAV to the project's runtime folder (since 2026-12-26, the project's `media/kator` folder), because projects do not accept Ogg files and MP3 or AAC would add a short delay at the start, and registers the copy as project media, like a freeze frame. An app update can then never change or remove a sound a project uses. These copies are project media, not a cache.
- **Placement.** At the playhead, on a free sound track, as one undoable edit. Undo leaves the sound in the project's media.
- **Favorites** are kept locally and are the same in every project.
- **Offline.** Nothing is downloaded. The sounds add about 0.4 MB to the app.
- **Not included.** Dragging a sound to the timeline, automatic placement on cuts, music, and agent access.

### Earlier messages for a new provider session (2026-12-25)

Requested by the owner, after Gemini was asked to fix a subtitle that Claude had edited and saw only the last sentence. It replaces the "not taken: provider handoff budgets" note above and follows how [T3 Code](https://github.com/pingdotgg/t3code/blob/a97b76c0a4176425009f1855ba012bcd7b9473f8/packages/provider-core/src/server/handoffBudget.ts) selects history; no code was copied.

- **When.** A message that starts a new provider session in a chat with earlier messages: after switching provider or model, or when the old session cannot continue. A continued session gets nothing extra. **New chat** starts empty, also after a restart.
- **What.** The words of both sides, errors, and tool names. Not tool arguments or results, progress notes, or what was selected in the editor. At most 32,000 bytes, about 8,000 tokens of English and fewer characters in Khmer. The latest request, latest reply and first request go first, then newest to oldest. A message is whole or left out.
- **How.** The app chooses, since only it stores the chat. The server checks the limits, labels the messages as history rather than instructions, and puts them above the new message, one JSON object per line.
- **Shown.** The chat says "Earlier messages shared with {provider}", or how many of them, from the count the server recorded. The provider may be another company than the one that wrote them.
- **Model changes.** Choosing another model used to have no effect while a session could continue. It now starts a new session.
- **Not included.** A summary written by a model, a way to read messages that were left out, and sharing only what a provider missed when switching back.

### Project cards on the home screen (2026-12-25)

Requested by the owner. Recent projects are cards with a picture from the project, on the home screen and in the Projects dialog.

- **Picture.** Half a second into the first visible video or picture clip on the timeline, else the first imported media. It is the original frame: crops, colour, captions and titles are not drawn. It fills a 16:9 card (owner decision); a tall picture is cropped, keeping more of its upper part.
- **Reading only.** `GET /api/library/cover?path=` answers only for projects in the recent list. It reads `project.json` and `film.html` without opening the project. Pictures are cached in `derived/project-covers` under the local state folder, with the limits of other preview frames, and can be deleted.
- **Without a picture.** An empty project, missing media or a missing folder shows an icon.
- **Same names.** The folder path moved to the tooltip; projects that share a name also show their folder name.

### New home page (2026-12-25)

Requested by the owner, who approved the mockup. It amends [Project cards on the home screen](#project-cards-on-the-home-screen-2026-12-25).

- **One surface.** The title bar and the page have no line between them. Project search is in the title bar.
- **Starting from footage.** Dropping or choosing files creates the project, named after the first file. The first picture placed sets the project to the nearest of 9:16, 4:5, 1:1 and 16:9, in the same undoable edit that places the clips.
- **Starting empty.** Clicking Reel, Feed post, Square or Widescreen, in the list or the drawing, creates the project at once, with that name. A shape is lit only while it is pointed at or focused, so it does not look selected. A taken name gets the same number as its folder, such as "Reel 2".
- **Room.** The start area is about a third shorter once there are projects.
- **Projects.** The open project comes first in every order, marked **Open**; clicking it goes back to it. Cards or a list, sorted by name, shape, length or last opened. The view and the order are remembered on this computer. Covers have the project's own shape instead of 16:9. `GET /api/library` also returns each project's size and length, read without opening it.
- **Removed.** The name field, the format form, the templates on the start page and the Projects dialog. **New or open project** goes to the home page, and the open project stays one click away there.
- **Headline.** 28 px, the only text above the 20 px page heading size.
- **Desktop.** The app takes file drags from the web page, so it sends `kator://native-drag` when files enter or leave the window. It carries no paths.
- **Not included.** Rename, Duplicate, Show in folder and Remove from list came later: see [Project menu](#project-menu-2026-12-26).

### Accessible home screen revamp (2026-12-28)

Requested and approved by the owner after mockup review. It amends [New home page](#new-home-page-2026-12-25) to improve clarity for new and non-technical users.

- **Hero and progressive disclosure.** Replaces the 3-column layout, the `ShapeFrames` nested wireframe drawing and the always-visible empty-shape list with a single-focus hero (**Make a new video**), plain-language copy (**Add videos or photos**), an animated decorative visual on the right (reduced-motion safe), and a **Start empty** dropdown menu listing Vertical (TikTok, Reels, 9:16), Widescreen (YouTube, TV, 16:9), Feed post (Instagram, 4:5) and Square (1:1). Menu labels stay separate from project shape names so new projects keep names like "Reel" and "Reel 2".
- **Task shortcuts.** Adds three restrained task buttons (**Add subtitles**, **Add a voiceover**, **Ask AI for a rough cut**) with honest setup notes shown upfront before file selection. Picking a task creates the project, runs the normal Import dialog and opens the matching panel only when import succeeds.
- **One home per action.** Keeps **Open a project…** in the Projects header only.
- **First-run vs. returning density.** Shows the full hero, task descriptions and a quiet empty state (*"Your projects will appear here."*, without the raw folder path) when there are no recent projects; compacts the hero and task buttons when projects exist so the first row of recent projects stays visible.
- **Deferred.** A bundled sample project and tour remain out of scope until rights-cleared sample footage is approved.

### Project menu (2026-12-26)

Each project on the home page has a ⋯ button with the actions that apply to it. None deletes a file.

- **Rename.** One revision on the revision-checked path (journal operation `project_rename`). The folder keeps its name. Refused while a proposed edit waits, which it would make out of date. Restoring an earlier version keeps the current name.
- **Duplicate.** A new folder, project ID and history. Originals are linked, not copied. Proposals, chats, transcripts and dubbing work are not copied.
- **Show in folder.** Desktop app only.
- **Remove from list.** Changes only the recent list; uploads the project uses stay marked as used. Not for the open project.
- **Access.** `POST /api/library/rename`, `duplicate` and `remove` accept only the open project or a listed path, and are closed to the `kator` command and agent keys.

### Beat markers (2026-12-25)

Requested by the owner. **Add markers on beats** in a clip's menu finds the beat of its sound and adds timeline markers, so dragged clips snap to the music.

- **Detection.** Kator's own TypeScript, run on this computer from FFmpeg's decoded audio, with no new dependency. Method, accuracy against hand-marked beats and limits are in [the research notes](research/beat-markers/README.md). Results are kept in memory only, behind the same media grant as waveforms.
- **Certainty.** Speech and unsteady music get a warning instead of a refusal, because some music with a low score is still marked correctly.
- **Choice.** Every half beat, beat, 2nd or 4th beat, and which beat to start on. The detector does not know where bars begin.
- **One edit.** New markers replace the clip's earlier beat markers in one undoable edit. Markers the user named are kept. `removeMarkers` was added because undoing more than 100 markers with `removeMarker` exceeded the batch limit.
- **Crowded markers.** Unnamed markers closer than 24 px are drawn as ticks until the timeline is zoomed in, so the ruler can still be pressed.
- **Limits.** Files up to 20 minutes, and 500 markers in a project. Agents cannot add beat markers.

### Inspector layout, crop and angle (2026-12-24)

Requested by the owner, with another editor's Inspector as the reference for structure. Kator's own controls and tokens are used.

- **Sections.** Position and size, Fades, Crop and fill, Appearance, Color, Covered areas, Timing, Sound. Position and size are pixels of the frame; width and height keep the picture's proportions.
- **Crop and angle.** Optional parts of framing, so projects without them do not change. The export turns the picture on a clear background, and tests compare rendered pixels for videos and pictures. Kator versions without them refuse a film that uses them.
- **Handles.** In the preview, corners zoom, side bars crop and a knob turns the picture, settling at quarter turns or in 15° steps with Shift. A label under the picture shows its size. Each drag is one edit, and Escape cancels it. Hovering outlines the clip a click would select, and dragging that clip selects and moves it in one step. A press on the selected picture always belongs to it, even under another clip. Titles, subtitles and locked clips are only selected.
- **Source part.** **From** under Timing shows another part of the source in the same place and for the same length. It uses `trim` on the clip and everything linked to it.
- **Agents.** The proposal schema offers neither crop nor angle. An agent's framing change replaces the whole setting and removes them; proposal review shows that. Both changed on [2026-12-26](#what-an-agent-may-send-2026-12-26).
- **Not included.** Keyframes, stretching out of proportion, rounded corners, blend modes and reversed clips.

### Version history in the title bar (2026-12-24)

Requested by the owner. Review is no longer a tab of the right panel. A clock button in the title bar, **Version history**, opens the same content (the waiting proposal, Before/After and the checkpoints) in the right panel, so the preview stays visible while comparing.

- **Closing.** The button or the panel's close button puts the panel back as it was: the earlier panel, or collapsed.
- **Waiting proposals.** The button has a dot, also in its tooltip and description. Opening a proposal from the agent chat still opens the panel.
- **Agents.** `open_tab` with `review` works as before.

### Subtitles, Transcript and Voice in the timeline toolbar (2026-12-24)

Requested by the owner. The right panel has no tabs any more. It shows the Inspector, and **Subtitles**, **Transcript** and **Voice** open in its place from the timeline toolbar.

- **Closing.** The same button or the panel's close button returns to the Inspector, or collapses the side again if it was collapsed. Closing version history returns to the panel that was open before it.
- **Selecting.** Picking a subtitle still opens Subtitles, and picking another clip from there returns to the Inspector. Transcript, Voice and version history stay open.
- **Icons only.** These buttons and the timeline's fit button show an icon, with the name as tooltip and accessible name. In a narrow toolbar the zoom slider hides and its two buttons stay.

### Fixes from making the promo video (2026-12-25)

The owner asked for the problems found while making Kator's promo video in Kator to be fixed.

- **Drives.** On Windows the file browser also offers every drive except the system drive, which stays reachable through the home folder only. Drives are looked for again each time a folder is listed, and one that does not answer within 1.5 s is left out. `KATOR_MEDIA_ROOTS` still replaces the whole list, and hidden folders are still refused.
- **Undo.** An undo or redo pressed while a save or restore runs waits for it and then runs, instead of being dropped. A new edit is refused with a message until waiting presses have run.
- **Previews.** Amends [ADR-M1-03](#adr-m1-03--long-source-preview-readiness-owner-approved-2026-12-15): a clip that comes back on screen is shown at once while the server is asked again. An evicted preview is rebuilt, found by that answer or by the video's own error. Videos further along the timeline are prepared one at a time while nothing on screen is waiting. This is skipped when the timeline's videos exceed 20 minutes in total, so preparing never evicts what it just made.
- **Generated speech.** Clicking **Add at playhead** is the approval. The take still becomes a proposal and passes the same checks and revision-aware approval; it is left for review if anything needs a look. Dubs still wait for approval. Recordings Kator makes have an optional `displayName` on the asset, from the words they speak; `schemaVersion` stays 1.
- **Export folder.** Exports go to `Exports` beside the projects by default, not into Kator's own state. Earlier exports stay where they are.
- **Loud exports.** The finished file is decoded once to measure its peak. From 1 dB over full scale the export result says so. The sound itself is not changed.
- **Agents.** Amends [ADR-G5-04](#adr-g5-04--rough-cut-deterministic-lint-and-bounded-repair): `assemble_rough_cut` puts its template overlays on the first unlocked overlay track with room, or on a new one, never on the footage track. Its refusals say what is wrong with the request, as `propose_revision` already did. Instructions ask for titles on an overlay track and for replies without IDs, tool names or corrected attempts.

## App-wide edit mode (2026-12-24)

Owner-approved amendment to the per-proposal approval UX. Propose edits remains the default with explicit Accept in chat or approval in review. The owner chose optional advance approval for clean edits to avoid a second panel and repeated confirmation during iterative work. Originals and revision history support recovery. Neither replaces validation.

The owner expanded the initial session-only choice to all projects. Save the selected mode in local app preferences and synchronize open windows. Missing or invalid values default to Propose edits. Authorization for an individual turn remains in memory and expires on project or mode changes. It authorizes future user-submitted turns, never replay or existing proposals. Only one unambiguous staged proposal from a completed turn can qualify. Bind it to the originating project, session, event range and revision. Recheck proposal identity, hash, diagnostics and comparison before the existing server approval path. Never bypass locks, recovery, stale-base rejection, provider permissions or media consent. Ambiguous proposals remain manual. Auto edit requires zero diagnostics. No gate status changes.

**Full access scope.** The requested third mode follows [T3 Code’s distinction between edits and broader actions](https://github.com/pingdotgg/t3code/blob/8f79a6df4eb2a1c65060cc1455664fbc6f04a582/apps/web/src/components/chat/runtimeModeConfig.ts) within Kator’s editor boundary. Kator keeps its existing provider containment. For an authorized new turn only, the client can approve a proposal-scope prompt for `propose_revision` or `assemble_rough_cut` and accept informational diagnostics. Unknown severities, warnings and errors prevent automatic application. Local profiles that already preapprove staging may see no staging prompt in any mode. No new permissions for sensitive reads, media transfer, translation, export or arbitrary commands.

### Full access applies warnings (2026-12-29)

Owner-approved amendment, after the owner reported that Full access still asked about edits.

- **Warnings.** Full access also applies an edit whose diagnostics are all informational or warnings, in Kator's chat and for outside agents. Since `lintEdit` was added, small gaps and small text had made most edits wait. The receipt in the chat lists the warnings, and Undo restores the earlier revision. Errors, unknown severities, conflicts, out-of-date edits and edits that review cannot show still wait. Auto edit still requires zero diagnostics.
- **Turn in progress.** Changing the mode now covers a turn this window has already sent; the mode in effect when the turn ends decides. Switching to Propose edits therefore also stops it. Edits that already wait stay with the user.
- **No question while applying.** The chat showed Accept and Reject while Kator was applying an edit by itself. It now shows only the receipt, or the card if applying fails.
- **Unchanged.** Sending sound still asks in every mode. This replaces the opposite statements about warnings and mode changes above and in later entries.

### The chat's agent can export (2026-12-29)

Owner-approved. "Export to MP4" in the chat was answered with a hint to use the Export button. This replaces "no new permissions for … export" above, for Kator's own chat only.

- **What.** `export_sequence` exports the whole saved project through the same path as the Export button, to the folder the user last chose or the default one. It has no arguments. File names never collide, so nothing is overwritten.
- **Who allows it.** Each export is a question in the chat with Propose edits and Auto edit, also for local providers whose staging is preapproved. Full access answers it for a turn sent from this window, and the chat then does not show it.
- **Edits.** An export after an edit in the same turn is refused, because that edit is not in the project yet. The agent tells the user to ask again. Edits waiting from earlier are counted in the reply.
- **Window.** The server asks the window bound to the chat, which starts the export and shows its progress, Cancel and the finished file in the chat. The agent learns that it started, not the path. Without a window nothing is exported.
- **Outside agents** still cannot export.

## Several chats per project (2026-12-26)

Owner-approved (D34).

- **Storage.** App local storage: a list per project (`kator.chat.index.<projectId>`) and the messages of each chat apart. The chat from before this change keeps its old key, so nothing is converted. A list entry has the title, any given name, the draft and the provider session with its last shown event. A failed save is reported in the panel.
- **One at a time.** While the agent works, a message waits or an edit is being decided, other chats can only be read. Two agents would make each other's proposals out of date.
- **Coming back.** Opening a chat reattaches its session, and a reply that finished meanwhile is added. If the session cannot continue, the next message starts a new one and shares the earlier messages. Going Home no longer clears the chat.
- **Deleting.** Removes the chat from this computer after a question. Edits, media and the project's session log stay.

## Findings from real agent turns (2026-12-26)

Four small turns with Claude Opus 5.5 at medium reasoning, on a project of test patterns.

- **Gaps.** Shortening a clip left an empty gap. The instructions now ask the agent to move what follows, unless the user wants the gap. The next turn did so.
- **Replies.** One or two short sentences. In Kator's own chat the agent no longer says that an edit waits for approval: the card shows that, and Auto edit makes it untrue. Outside agents are not told this, as they have no card.
- **Out-of-date edits.** The card offers **Propose again**, which sends the edit's summary as a new message.
- **Streaming.** After a tool call with thinking, Claude Code 2.1.358 sends the whole reply at once. The same happens without Kator, so the chat keeps showing Thinking until the text arrives.

Three turns with Codex (codex-cli 0.180.0, GPT-6.3-Astra at low reasoning) and the same request:

- **Edit commands.** Codex does not see the list of commands in the `propose_revision` schema. It guessed names, was refused 19 times in the first turn, and then rebuilt the whole track with `assemble_rough_cut`. Its tool description now has the commands as text, made from the schema, and a refusal says what was expected. The same request went from 76 to 14 seconds and from 405k to 51k input tokens, most of them cached.
- **Rough cuts.** Assembling clips again loses their volume, framing and other settings. The instructions now say to change clips on the timeline with `propose_revision` only.
- **Streaming.** Codex sends its reply word by word.

OpenCode 2.6.7 with `opencode-go/deepseek-v4.1-flash` at low reasoning, and the same request:

- **No tools.** Kator's deny-all setting also hid Kator's own tools from the model, so OpenCode could not edit at all. The model wrote its tool call as text and the chat showed that as the reply. Kator's tools are now set to `ask` by name; each call still passes Kator's own check, and all other tools stay denied.
- **After.** The right edit on the first try in 14 seconds.
- **Second message.** Each turn ran in a new empty folder, and OpenCode refuses to continue a conversation from another one, so every second message failed. A conversation now keeps its folder.

Antigravity (`agy` 1.6.4 on Windows) with Gemini Helium at medium reasoning, and the same request:

- **Edits.** The right edit on the first try in 19 seconds, with no refused edits. A second message in the same chat changed the title in 12 seconds.
- **Permission.** It asked before each of the 19 Kator tool calls. Every request named `call_mcp_tool` with the server and the tool, which Kator's check already accepts.
- **Files.** It reads the descriptions of Kator's tools, which it keeps in its own folder, with its built-in `read_file` and does not ask first. It does ask before reading a file elsewhere ([tool check](adr-p1-acp-providers.md#decision), item 7).

A whole job, once with each agent: cut a 37-second made-up interview with three coffee clips into a vertical reel of about 15 seconds, without the mistakes, with an opening title and English subtitles.

- **Result.** All three kept the five good lines. Claude finished in 61 seconds, Codex in 45 and OpenCode in 57 (second try), with no refused edits. The exported frames were checked. Claude's first cut ended one line 60 ms early.
- **Time limit.** Kator stopped every turn after 2 minutes, which ended OpenCode's first try. The limit is now 15 minutes, as the user can stop a turn at any time. Translations keep 2 minutes. The chat says "It timed out after 15 minutes."
- **Half an edit.** `assemble_rough_cut` uses the only proposal of a turn, so OpenCode's first try had no subtitles, coffee clips or vertical stage. The instructions now say to put such a job in one `propose_revision`.
- **Uncovered edges.** Codex filled the frame at a zoom of 0.51, so the interview showed above and below the coffee clips. The framing command now says that a zoom below 1 leaves the edges uncovered.
- **Long replies.** Claude described a large edit in several paragraphs. The instructions now ask for one or two short sentences whatever the size.
- **Antigravity.** A similar 41-second interview on Windows. Helium finished in 42 seconds with four of the five good lines, the vertical stage, full-frame coffee clips, a title and subtitles in one edit, at 17.5 seconds. Its second message took 22 seconds.
- **Export of that second edit.** It failed with `EXPORT_OUTPUT_PLAN_MISMATCH`. Captions end on a millisecond, so one that ends with the video could end just after the last frame, and FFmpeg wrote one frame too many. The planned length is now a whole number of frames. This was not specific to Antigravity.
- **Limits that would stop larger jobs.** Found by reading the code after these turns, whose test footage was too simple to meet them. A turn ended after 32 tool calls, and then even the finished edit was refused; it is now 200, and staging has 10 to spare. An agent's output was limited to 2 MB, which a long turn over real footage could pass; it is now 64 MB, with 2 MB a line. No real turn has met either limit yet.
- **Missing edits.** Agents could not change speed, fades, colours, crop or angle, or raise the volume above 100%. They now can, and review shows each one. Linked sound, markers and moving clips in one command stay manual ([what an agent may send](#what-an-agent-may-send-2026-12-26)). The project summary now shows clip settings, which an edit replaces as a whole and agents could not see, along with markers and muted or hidden tracks.
- **Checked with all four agents on Windows.** One request for double speed, black and white, a fade in, 150% volume and no gaps, then a second message for a crop that keeps the black and white. Claude, Codex, OpenCode and Antigravity each saved the same clip times and settings on the first try, in 14 to 31 seconds a message.
- **Second message.** Claude and Codex each shortened the accepted reel, changed its title and enlarged its subtitles in about 25 seconds.

## What an agent may send (2026-12-26)

Requested by the owner after a probe found that the proposal schema offered 18 of the 27 edit commands but validation accepted all of them. An agent that guessed `setMarkers`, `setLink` or `setEmbeddedAudio` could stage an edit that review showed as no change, and Auto edit could apply it.

- **One list.** `COMMAND_ACCESS` in Core marks every edit command `agent` or `manual_only`. A new command does not compile until it is listed, and the server does not compile when the schema offers other commands than the list.
- **One check.** Every request with the actor `agent` passes it: staging, review and approval, for Kator's own agents and for `kator mcp`. It also refuses the fields only the editor sends: `linkId` and `embeddedAudio` when inserting. A proposal staged by an older version with such a command can no longer be approved.
- **Always visible.** A test makes one edit with each agent command and requires that review shows it. Auto edit and Full access leave an edit that review cannot show for the user.
- **Opened the same day.** `setSpeed`, `setClipFades`, `setClipLook`, crop and angle in framing, and volume up to 200%. Opening more is a separate decision.
- **Reframing keeps the crop.** When an agent's framing leaves out the crop or the angle, Core keeps the clip's own. `crop: null` and `angle: 0` remove them, and a framing of `null` still resets everything. The editor always sends the whole framing, so nothing changes there.
- **Shifting linked clips.** Core now also takes linked sound along when an agent shifts a picture, as it does for a move, and refuses the whole edit when that sound or its track is locked. With that in place, agents can send `shiftClips`: one command closes the gap after a cut, where each later clip needed its own `move` out of at most 100 commands.

## Checking and correcting an agent's edit (2026-12-26)

Requested by the owner. `propose_revision` returned no warnings, and an agent that saw a mistake in its own edit could not correct it in the same turn.

- **Warnings.** `lintEdit` in Core compares the project before and after an agent's edit. It names a stretch where nothing is shown (`TIMELINE_GAP`) and a clip set to fill the frame that leaves part of it empty (`FRAME_NOT_FILLED`), only when the edit caused it. Titles count as something shown. The end of the video, small pictures off the centre, cropped or turned pictures, and pictures shown together are not judged.
- **Never a refusal.** The agent gets the warnings with the result and they are kept with the proposal. Auto edit and Full access already leave an edit with warnings for the user, so nothing new holds it back.
- **Replace, not stack.** A later proposal in the same chat turn takes the place of the earlier one, whose status becomes `superseded` ("Replaced"). It can no longer be accepted or rejected. Nothing of it is kept, and the tool says so both times. Kator picks the proposal to replace; the agent cannot name one, and an edit of another conversation or one the user has decided on is never replaced.
- **Bounded.** One edit and two corrections per turn. Refused edits do not count, but they do count as tool calls.
- **Refused edits.** The agent now gets the reason. A refused correction leaves the earlier edit as it was.
- **Not for `kator mcp`.** Those calls belong to no turn, so their proposals still wait side by side. They do get the warnings.

## Agents see the finished picture (2026-12-26)

Owner-approved after the Kator promo, whose agent could edit but had to export test videos to see what it had made.

- **What.** `get_edit_frames` returns one JPEG with 1 to 12 frames of the finished picture and a legend with each frame's time and clips. Without times, six frames are spread over the timeline. Fewer frames are shown larger.
- **Which version.** The agent's own edit that still waits for the user, or the project when there is none. A waiting edit is worked out again in memory; nothing is saved. An agent never sees another conversation's waiting edit.
- **Same as the export.** The frames use the exporter's render plan and filters, so titles, captions, masks, framing, look and fades match. A test compares a waiting edit's frame with the exported video.
- **Sent to the provider.** The same kind of data, under the same conditions, as `get_contact_sheet`. Nothing is sent unless the agent asks for it. Captions on the timeline are visible in the frames.
- **Originals.** They are only read and must be present, but their fingerprint is not checked again for each look, which would read whole files. Export still checks it.
- **Bounded.** One request is drawn at a time, with three FFmpeg processes, a 60-second limit and the size limit of a contact sheet. Its temporary folder is always removed.
- **Not included.** Sound, moving pictures, and pictures for models that cannot see images; those still get the legend.

## Beats and library sounds for agents (2026-12-26)

Owner-approved after the Kator promo, whose agent placed 13 sounds and every cut on the beat by hand. It lifts the hold on sound effects and beats; dubbing stays on hold (lifted by [speech for agents](#speech-for-agents-2026-12-28)). It changes "agent access" and "Agents cannot add beat markers" in the [sound effects](#sound-effects-2026-12-25) and [beat markers](#beat-markers-2026-12-25) decisions only as stated here.

- **Beats.** `find_beats` runs the same detector as **Add markers on beats**, on this computer. For a clip it returns timeline frames, counting its trim and speed, so an agent has no arithmetic to do. It also says how clear the beat is. Only numbers go to the provider.
- **Markers stay manual.** An agent uses the beats for cuts and sounds, not to fill the ruler.
- **Sounds.** `list_sound_effects` lists the 20 sounds. An agent inserts one by a media ID from that closed list, never by a path.
- **Joins with the edit.** The sound is added to the project's media when the user approves the edit, in the same revision. A rejected edit leaves the project's media as it was; the copy in the project's `media/kator` folder may stay for the next use. A sound the project already has is used again.
- **Not included.** Automatic sounds on cuts, music, and finding where a bar starts.

## Projects that can be moved (2026-12-26)

Owner-approved after the Kator promo, whose 21 media files stop being found when its folder is renamed. Details are in [Project lifecycle, section 2](11-project-lifecycle.md#moving-a-project-folder).

- **Found, not rewritten.** Kator keeps recording full paths and looks inside the project folder only when a file is not at its path. Existing projects gain this without a format change, and older versions of Kator can still open them.
- **Place, not proof.** A match needs a folder and the file name, and the content is still checked by SHA-256.
- **Kator's own files travel.** Library sounds, still frames and generated voice go to `media/kator` in the project folder instead of the machine's runtime folder. A sound or voice take that the user rejects may stay there; it is small, and Kator does not clean the project folder on its own.
- **Not included.** Media linked from outside the project is not gathered into it. A "collect files" export can come later.

## Keyframes (2026-12-26)

Owner-approved after the Kator promo, whose slow zooms and moves had to be made outside Kator. It lifts "no keyframes" from [ADR-P1-01](#adr-p1-01--short-drama-reel-editing-in-the-existing-composition-and-export-path) and the later Inspector sections, only as stated here.

- **What moves.** Zoom, position, angle and opacity of videos and pictures, and volume of anything with sound. A setting without keyframes stays as the clip has it.
- **Tied to the footage.** Times are kept in the clip's source, like its trim. Cutting, moving, slipping or changing the speed of a clip needs no rewriting, and both halves of a split keep the movement they had.
- **In the project.** One optional attribute on the clip in `film.html`; projects without keyframes do not change. Older versions of Kator open such a project but ignore the keyframes: they show and export the clip without movement.
- **In the Inspector.** **Add keyframe** starts it. After that, changing the setting, by number or by dragging in the preview, changes the keyframe at the playhead or adds one there. Each change is one revision.
- **On the timeline.** Diamonds mark the keyframes. They cannot be dragged or clicked yet.
- **Same as the preview.** Preview and export take positions from the same rule in Core. A test measures a moving picture in every exported frame: within 0.15 pixel of that rule. FFmpeg's `perspective` filter does the moving, because `zoompan` and an animated `crop` jump by whole pixels.
- **Agents.** `setKeyframes` is open to agents, with times counted from the clip's start. Review names what changes, such as "zoom 100% → 120%".
- **Cost.** A clip that moves exports at about 30 frames per second at 1080p on a 12-core computer, measured on test footage. Other clips export as before. A clip with keyframes is always re-encoded.
- **Limits.** FFmpeg changes volume in blocks of sound, so a jump can come up to 21 ms late. At most 60 keyframes per clip.
- **Not included.** Keyframes for crop, covered areas and colour, custom curves, motion blur, and editing keyframes on the timeline. A mask can now do what a moving crop would: see [masks](#masks-2026-12-26). Titles followed in [a later section](#titles-that-move-and-take-a-mask-2026-12-26).

## ADR-GC-01 — Generated clips drawn by a sandboxed browser (owner-approved 2026-12-26)

- **Status:** Rule change accepted by the owner. Implemented for Windows x64 and Linux x64 as described in [Generated clips](generated-clips.md).
- **Why.** The Kator promo needed animated silk footage that had to be made outside Kator. An agent can write such a picture as a web page, but [ADR-G6-01](#adr-g6-01--kator-owned-ffmpeg-authoritative-export-engine-2026-12-10) allows no HTML or JavaScript runtime.
- **What changes.** Kator may draw a page written by an agent in a hidden Chrome, only to make a video file. That file is then ordinary media: preview and export play the same file through the existing FFmpeg path, and `film.html` stays the only composition. Everything else in ADR-G6-01 stands: Chrome never draws the film itself.
- **The page.** One self-contained HTML document that shows a given moment when Kator asks for it, so the frames do not depend on how fast the computer is. Its source is kept in the project so the clip can be changed and made again.
- **Isolation, required.** Chrome's own sandbox is always on. The page has no internet, no local network, no files, no Kator address and no credentials; images and fonts from the project are placed in the page. Time, memory, length and size are limited, and each clip gets a new profile that is removed afterwards. Where the sandbox cannot start, generated clips are unavailable; Kator never starts Chrome without it.
- **The browser.** A pinned `chrome-headless-shell`, an optional package under **Settings → Local AI** like the local models. Without it, the agent is told to ask the user to download it: about 115 MB, from Google. Only the 12 files Kator needs are fetched, each checked by size and SHA-256. It is not part of the installer. It comes under the Google Chrome Terms of Service, and Kator does not distribute it.
- **Review.** A generated clip reaches the project like any other agent edit, as a proposal. Drawing one asks for the same permission as other local jobs of an agent.
- **Not included.** Transparent clips, sound, libraries such as Three.js, fonts of the user's own, and a button to make a clip without an agent. The bundled title fonts followed on 2026-12-27: a page that names one of them gets it ([Generated clips](generated-clips.md#what-a-page-can-do)).
- **Evidence.** A test on 2026-12-26 used Chrome 159.0.8154.112 on Linux with the sandbox on. Requests to a file, a local server, a WebSocket and the internet were all blocked, and the local server saw none. Two separate runs of 30 transparent 1080p frames, with WebGL and CSS animation, were identical. They were drawn at about 7 frames per second. WebRTC over UDP is tested as well; without the launch flags that stop it, the same test does see traffic. The tests, real browser included, also pass on Windows in CI ([#238](https://github.com/davidsokha/kator/pull/238)). macOS is not offered.
- **Known obstacle.** Ubuntu 23.10 and later block the sandbox of a downloaded Chrome until an administrator adds an AppArmor profile once. Kator says so instead of failing without a reason, and the steps are documented.
- **Reference.** T3 Code (MIT, commit `91d205e1b99f20fdf48ad1d4ff3447b17bce48a4`) draws agent pages in the same way, but gives them public internet. Any code taken from it needs its notice.

## Free-text titles (2026-12-26)

Requested by the owner after the promo video, where the three fixed designs were not enough. Extends [ADR-G5-03](#adr-g5-03--three-templates-drawn-once-by-ffmpeg-shown-by-preview-and-export); those three templates, their files and their approved pictures are unchanged.

- **A fourth template, `free_text`.** The author chooses the words (up to 200 characters, with line breaks), font, weight, size, position, alignment, colour, letter and line spacing and a soft shadow. It uses the same `applyTemplate` command, shot file, locks, review and undo as the others. Every setting is stored, so a later change of defaults cannot alter an old title.
- **Khmer.** Titles of this kind are drawn by the subtitle renderer (FFmpeg's `ass` filter), which shapes Khmer. Letter spacing applies to Latin letters only: the renderer takes spaced Khmer apart into loose marks. The three older templates still draw Latin only, and the form points to Free text when someone types Khmer in them.
- **Entrances.** Besides the fade and slides: `words_fade`, `words_rise`, `lines_rise` and `typewriter`. Khmer words are found without spaces, and marks stay with their letter. An entrance takes at most 3 seconds or half the title's duration; longer text comes in faster.
- **One drawing for preview and export.** Core decides where each word is in each frame. The server draws those frames once into a lossless movie, which export plays; the preview steps through the same frames laid out in one picture. A long entrance on a large stage is scaled down in that picture, so it can look slightly softer in the preview while it moves. Text is drawn over black and over white, and its transparency is worked out from the two, because FFmpeg 8.0 and the bundled 9.1 draw half-transparent text differently on an empty picture. Tests pass with both.
- **Fit.** Text is wrapped and kept inside the picture. Text that cannot fit at its size is refused with a reason, never shrunk, because the size is the author's choice.
- **Fonts.** Six more files from sources already in use: Inter 4.1 Regular and ExtraBold, and Noto Serif and Noto Serif Khmer in Regular and Bold ([notices](../THIRD_PARTY_NOTICES.md)). They add about 2.3 MB. [BRAND.md](../BRAND.md) asks for the owner's review of any new font; merging the pull request is that review.
- **Not included.** Several colours or sizes in one title, outlines, and fonts of the user's own. Turning, dragging and keyframes followed in [titles that move and take a mask](#titles-that-move-and-take-a-mask-2026-12-26).

## Masks (2026-12-26)

Owner-approved after the Kator promo as the last of its gaps: shapes, text, and crops that change over time.

- **What it is.** A video or picture is shown only inside a box, a circle or the letters of a text, or only outside it. The mask has a place, size and angle, and a soft edge; a box can have round corners.
- **Moves with the picture.** Places and sizes are fractions of the picture, so zooming, moving or turning the clip takes the mask along. Quarter turns and flips are the exception: they turn the picture and leave the mask where it is.
- **Changes over time.** Place, size and angle take keyframes, by the same rules as [the others](#keyframes-2026-12-26). There are no separate keyframes for the crop: a box mask with keyframes does that, and the clip's crop stays still.
- **In the project.** One optional attribute on the clip in `film.html`, named `shape` in the code because `masks` already means covered areas. Projects without masks do not change. Older versions of Kator open such a project but show and export the whole picture.
- **In the preview.** The selected clip's mask has an outline, a round handle to move it and corners to resize it around its middle. Dragging elsewhere still moves the picture. The same can be done with numbers in the Inspector.
- **Same as the export.** Both take the shape from one rule in Core. The preview draws it as an SVG mask; FFmpeg's `ass` filter, already used for subtitles, draws it in the export. A test compares the exported frames of a moving mask with that rule: the middle is within 0.3 pixel and the area within 2% plus 12 pixels. The tests pass with FFmpeg 8.0 and the bundled 9.1.
- **Text.** Khmer and Latin, in the fonts of [free-text titles](#free-text-titles-2026-12-26). The preview enlarges one picture of the letters, so a text made far larger than the frame looks softer there than in the export.
- **Agents.** `setShape` and the mask's keyframes are open to agents, through the same review. An agent is warned when it moves a mask that the clip does not have.
- **Cost.** On a 12-core computer, 10 seconds of 1080p test footage exported at 115 frames per second with a still circle, 66 with a moving one and 83 with a growing soft text; the same clip re-encoded without a mask ran at 89. These are single runs, for scale only. A clip with a mask is always re-encoded.
- **Fixed on the way.** A clip with both fades and opacity keyframes had the wrong opacity when an export started partway through it. That error came with keyframes and is not about masks.
- **Not included.** More than one mask per clip, freely drawn shapes, a clip or picture used as a mask, masks that follow an object by themselves, and line spacing for mask text. Masks on titles followed below.

## Titles that move and take a mask (2026-12-26)

Owner-approved after a test in which an agent made the opening of the promo inside Kator. The word "Cut." could not be sliced as a title, so the agent put the words into a generated clip, where the user cannot change them.

- **What it is.** Titles take the place, size, angle, opacity, mask and keyframes that pictures have, with the same commands and controls. Subtitles do not.
- **The rule.** Such a title is a see-through picture as large as the stage. It grows and turns around the middle of its capital letters. Its mask is measured on the stage before the title is moved, and moves with it. The design's own slide is added to the movement, and keyframes of the opacity replace its fades. Titles without these settings are drawn as before.
- **New words.** Changing a title's words or design keeps its place, mask and movement.
- **In the export.** The title is drawn up to 4 times larger when it grows, as far as 8 million pixels allow, so that its letters stay sharp. Word-by-word entrances are not drawn larger. The preview enlarges the ordinary picture and looks softer.
- **Same as the preview.** A server test compares every exported frame of a moving title with the rule, within 0.4 pixel. A browser test compares the preview with an export of two halves that move apart. The server test passes with FFmpeg 8.0 and the bundled 9.1.
- **Cutting in two.** Two copies with the same box mask, one of them inverted. Where two soft edges meet, a faint line shows; agents are told to let the halves overlap by about two pixels at 1080p, which removes it.
- **Agents.** They are told to build from separate clips that the user can change: words as titles, and generated clips only for footage.
- **Cost.** The ten seconds of the promo test, with two moving, masked titles at a time over most of it, exported at 25 frames per second at 1080p on a 12-core computer. Only the part of the stage that a title passes through is worked out, and only a title that grows by more than a tenth is drawn larger.
- **Not included.** A crop, flips and colours on titles, and settings of single words or letters.

## Masks that open (2026-12-27)

Owner-approved after the same test. A word filled with footage was to grow until the footage fills the screen. However large a word is, the gaps between and inside its letters stay, so the agent faded in a second copy of the footage over it.

- **What it is.** A mask has one more setting, "Show the rest": how much of what it hides shows after all, from 0 to 100 %. At 100 the whole picture is seen. It takes keyframes like the mask's other settings.
- **The rule.** What the mask lets through at a point becomes `m + (1 − m) × open`, for soft edges and inverted masks alike. The preview and the export both lay one white sheet over the mask. In the preview, a click on the hidden part picks the clip once more than half of it shows.
- **Other uses.** A still value of about 30 % leaves the surroundings dim, as a spotlight does.
- **Agents.** They are told to let one clip grow and open, and not to add a second copy.
- **Not included.** A flight through one letter. It would need the outlines of the letters, and masks many times larger than the limit of 10.

## Transitions (2026-12-27)

Owner-approved plan in three steps. The first gave one shared command, with a dissolve and a fade through black, for the user and for agents. The second added slide, push, wipe, circle and zoom. The third blends the sound.

- **No new object in the film.** A transition is made of ordinary clips: their fades, or an overlap on two tracks with fades, keyframes or a mask. Kator recognises it again by what it is made of. Every part can be edited like any other clip.
- **One planner.** `planTransition` in Core works out the frames. The editor sends the commands it returns, so undo works as for any edit. Agents send `setTransition` with the second clip, a kind and a length, and Core expands it.
- **No unused footage at the cut.** Every transition but a fade through black needs both pictures at once. It first uses footage that was trimmed off the end of the first clip, then off the start of the second. What is still missing comes from moving the second clip and everything after the cut earlier, so the film gets shorter. The Inspector and the timeline menu say by how much before it is chosen. Markers after the cut and linked sound move too. Music that started before the cut stays, and so do clips on locked tracks.
- **Clips in the way.** Where a moved clip now begins before the last one on its track has ended, sound, titles and subtitles end earlier. A picture in the way refuses the transition.
- **Length.** Half a second to begin with, and at most half of the shorter clip, so that a clip has room for a transition at each end.
- **Fade through black.** The first clip fades out and the second fades in; nothing moves. It is refused where another picture lies underneath, because that would show instead of black.
- **Limits.** Trimming or moving a clip afterwards does not adjust its transition. Taking away a transition that made the film shorter leaves a plain cut and does not bring the lost length back; undo does.
- **Slide, push, wipe, circle and zoom.** A slide and a push move pictures by one stage with keyframes. A wipe and a circle uncover the upper picture with its mask, or cut away the first picture where the second lies below it, which looks the same. A zoom enlarges the first picture by 1.6 while it dissolves. Slide, push and wipe come from any side.
- **Masks only while it runs.** The mask of a transition is fully open ("Show the rest" at 100 %) before and after it, so the clip can still be moved and cropped freely. A picture that is larger than the stage gets one during a slide or push too, because otherwise the part outside the stage would come into view.
- **For agents and in the review.** `get_project_summary` gives the transition on the second clip, in the form an agent sends it. The review of an edit names it ("Slide from the left, 0.5 s") before the settings it is made of.
- **Sound.** The sound of the first clip fades out while that of the second fades in, over the same time as the pictures. Linked sounds that begin and end with their pictures overlap like them, the second one on another sound track, and get fades. A clip that plays its own sound gets two volume keyframes, unless its picture already fades and takes the sound along. Sound that was cut at another place on purpose, is locked, or has no room keeps its own cut. In a fade through black, linked sound fades with its picture.
- **Tracks.** The same transition on every cut keeps to two tracks, and one mask serves both ends of a clip. Circles cannot share a mask, so a row of them takes one more track for each.
- **What it refuses.** A clip with a mask of its own where the transition needs one, and a clip whose own keyframes move the same setting during the transition. Movement that starts after it, or ends before it, stays.
- **Transitions in the library.** The list puts one at the cut of the selected clip, on either side of it, and marks the one that is there. The length and the side are in the Inspector.
- **Checked.** Tests in Core compare 30 places of the stage at several moments with what each transition should show, from every side and in both track orders, also for pictures that are turned or larger than the stage. A browser test compares the middle of each of the five in the preview with the exported frame. Export tests measure the sound of both clips over the overlap. In a live test with Claude on generated footage, one request gave a slide from the left, a wipe from the bottom and a circle, and a second one in a new session changed the circle to a fade through black and took the wipe away; each took one proposal.
- **Cost.** Thirty seconds of 1080p with one transition exported in 9 s for a dissolve, a wipe or a circle on a 12-core computer, and in 21 to 22 s for a slide or a zoom, because a clip with movement is drawn frame by frame for its whole length. A push was not measured.

## Shapes (2026-12-27)

Owner-approved plan for logos and shapes in three steps. The first gave a box, a circle, a line and an arrow, the second lets them draw themselves. The third is [SVG logos](#svg-logos-2026-12-27).

- **What it is.** A shape has a colour, and a box or circle also an outline, of which either may be left out. A box can have round corners, and every shape a soft shadow. The library has a section for them, and the Inspector their settings.
- **Its own kind, on the title system.** For people and agents a shape is something other than a title. Underneath it is one more design of the titles, placed with the same command, so slides, fades, position, angle, opacity, masks, keyframes, locks and undo work without a second set of rules. Kator versions from before this cannot open a project that contains a shape.
- **Names.** In the code, "shape" already means a clip's mask. The new ones are called drawn shapes there.
- **Same as the preview.** Core works out the outlines once. The preview draws them itself, so a slider shows its effect at once, and the export draws them with libass. A browser test compares the two for filled and hollow shapes, with and without a shadow. Titles and shapes fade in and out one frame longer in the export where a quarter of a second is not a whole number of frames, because FFmpeg rounds up; that was so for titles before.
- **Sizes.** In % of the short side of the stage, so that a circle stays round when the stage changes. A shape is kept on the picture. To let it run over an edge, move or grow it.
- **Longer and shorter.** The end of a shape can be pulled past its first length on the timeline, unlike that of a title.
- **Tried with an agent.** In a live test, Claude put words on a see-through card with round corners, underlined one of them and let an arrow point to the middle. On a second request it made the card blue with a white outline and turned the arrow into a ring, and changed nothing else. In a second test, one request gave a card that opens from the left, a line that draws itself under a word, a ring that draws around the middle and an arrow that draws towards it.
- **Drawing themselves.** A line or an arrow draws from its start to its end, with the head in front. An outline draws around its shape, clockwise from the top, while the inside and the shadow fade in. A box or a circle opens from its middle, and a box from any side, with its corners and its outline as they will be. Drawing takes 0.8 seconds and opening 0.5, or half of a shorter clip, and both slow down as they arrive. There is no setting for the length, and at the end the shape fades out as before.
- **Entrances in the export.** Core gives the outlines of every frame. The export plays them as a short movie, like titles that come in word by word. A shape that grows is drawn larger in it, so that it stays sharp.
- **Not included.** Drawing by hand, single points, gradients, ready-made icons and stickers, and joining a box to its words so that they move as one.

## SVG logos (2026-12-27)

The third step of the plan above.

- **Drawn once, at import.** Kator reads the SVG, draws it with FFmpeg's librsvg and adds the PNG to the project, in `media/kator/svg-pictures`. The SVG is only read. After that the logo is an ordinary picture for the preview, the export, agents and older versions of Kator, it looks the same on a computer with other fonts, and librsvg is not needed again. The price is that a changed SVG has to be imported again.
- **Size.** At most 3840 pixels on a side and 4 million in all, in the logo's own proportions. A square logo gets 2000 × 2000, so it stays sharp when it fills a full HD picture. In a new project made from a folder, a logo does not decide the size of the stage.
- **What is refused.** Scripts, including `on…` attributes and `javascript:` links; pictures, fonts and styles from other files or websites; pieces of web pages; files without a size; and files that show nothing. librsvg runs no scripts, and FFmpeg gives it no way to open other files, so these could do no harm, but the logo would come out with parts missing and no word about it. Ordinary links on a logo are allowed. Document types are refused except for the plain names Illustrator defines, and their expansion is limited.
- **Words.** Text that was not turned into outlines is drawn with this computer's fonts, and Kator asks to check it.
- **Corrected by Kator.** FFmpeg draws an SVG that has only a `viewBox` in a small square, and hands out see-through colours too dark. Kator writes the size into a temporary copy and puts the colours right itself, because FFmpeg versions differ in it. Tests check both.
- **Tried with an agent.** In a live test, Claude put Kator's symbol small into the upper right corner, and let it move to the middle and grow at the end. It was sharp and see-through in the exported film at both sizes.
- **Not included.** Animated SVGs (they show as a still picture), changing a logo's colours, and following changes to the SVG.

## ADR-AL-01 — Kator-owned asset registry and agent discovery (2026-12-27)

- **Status:** Accepted direction for PR 1. Independent of Gate 6; does not alter Gate 6 scope, candidate, or thresholds.
- **Ownership.** Kator owns its creative asset library as a core product capability across manual editing and AI agents. External repositories such as AI Video Library are design references only; no upstream runtime, code, or asset packs are imported.
- **Decision (PR 1 — unified discovery):**
  - Derive a read-only typed registry (`ASSET_REGISTRY` in `@kator/core`, `packages/kator-core/src/asset-registry.ts`) directly from existing authoritative definitions: caption presets (`CAPTION_PRESETS`), title templates (`TITLE_TEMPLATE_IDS`), drawn shapes (`DRAWN_SHAPES`), transitions (`TRANSITION_TYPES`), sound effects (`SOUND_EFFECTS`), and built-in Khmer voice presets (`BUILTIN_KHMER_VOICE_PRESETS`).
  - No duplicate parameter schemas, no new validation dependency, no separate manifest files, no new renderer abstraction, and no theme engine yet. Existing `film.html` structure, visual baselines, commands, validation, rendering, and specialized discovery tools (`list_sound_effects`, `list_voices`) remain unchanged.
  - Namespaced registry IDs use `<category>:<nativeId>` so existing native IDs, `film.html` attributes, and media IDs stay compatible.
  - Expose read-only `list_assets` to agents with optional `category`, `query` (keyword), and `khmerSupport` filters. Results remain compact and stay under the 32 KiB tool-result bound; sound `mediaId`/`sourceOutTicks` and local voice-pack availability remain owned by `list_sound_effects` and `list_voices`.
- **Subsequent priorities:**

| PR | Scope |
| --- | --- |
| 1 | Unified registry and agent discovery (this ADR) |
| 2 | Original Khmer-first caption presets |
| 3 | Real ASR word timing and synchronized highlighting |
| 4 | Original title and motion graphic presets |
| 5 | Procedural background and chart recipes |

- **Timing constraint.** `splitWords` is suitable for decorative text entrances only. Speech-synchronized captions must use measured Krama alignment marks, with static cue-level fallback when unavailable.
- **Themes.** Shared theme tokens wait until multiple original presets demonstrate the need.
- **Not included in PR 1.** New assets, theme tokens, UI asset-browser redesign, renderer changes, manual procedural-clip creation UI, or any amendment to [ADR-GC-01](#adr-gc-01--generated-clips-drawn-by-a-sandboxed-browser-owner-approved-2026-12-26).

## Groups (2026-12-27)

Owner-approved plan in three steps, after the second promo test showed that a card and its words could not move as one. The first step is groups themselves, for people. The second is transitions between groups, the third gives agents the commands.

- **One clip that opens.** The other choice was to keep the pieces on the timeline and only select them together. One clip was chosen because it can fade, take a mask and later a transition as one picture, and because it keeps the timeline short.
- **Still one composition.** The pieces are in `film.html`, in sections that name their group. There is no second file, and a group is not rendered to a video first, so every piece stays editable and as sharp as before.
- **One rule.** Core puts the pieces at their film times for the preview, the export, the agent's summary and the review. Without settings of its own, a group is drawn exactly as its pieces would be. With settings, its pieces are drawn on a see-through picture as large as the stage, which is then moved, turned, masked and faded. What lies outside the stage is therefore cut off, also when the group moves back into view.
- **Open.** The timeline and the Inspector show only the pieces, at the film's times. The preview, the playhead, subtitles, dubbing and the export keep the whole film. Opening is not an edit. New sounds and titles go into the open group; imported media goes on the film, so importing leaves the group.
- **Nothing in between.** All pieces end up at the height of the topmost one. If a clip that was not chosen lies between them and covers one, Kator asks to add it or move it, because otherwise the picture would change without a word.
- **Ungrouping.** The pieces go back as they are inside. Kator does not work the group's size or movement into them, because that cannot be done for turned masks and fades, and asks first when something is lost.
- **Copying.** A copy has pieces of its own, so changing one group does not change the other.
- **Older versions.** Kator versions from before this refuse to open a film with a group, instead of leaving it out.
- **Checked.** A browser test compares preview and export for a group that grows, turns, fades and has a soft mask, for one without settings, and for one with footage that is turned and see-through. Export tests check groups against the same pieces ungrouped, a mask, fades over covered pieces, trims in picture and sound, and hidden and muted tracks.
- **Not included.** Groups in groups, subtitles in a group, changing a group's speed, splitting a group, and dragging clips into or out of an open one; cut and paste does that.

### Transitions of groups

The second step of the plan above: all seven transitions between groups, and between a group and a video or photo.

- **A group is a picture.** The same planner is used as for footage, with the group's own middle, around which it grows and turns. What a trim hides of a group is used first; where there is nothing, the film gets shorter, as with footage.
- **Over footage.** While a video plays below both groups, as under cards or labels, it goes on as it is with its sound and subtitles. Only the second group comes earlier, with the titles and groups on it or right after it, and the film keeps its length. Kator does the same when moving everything is not possible.
- **See-through groups.** Under a video or photo the first clip can simply stay until the end, because the second one hides it. A group can have empty places, where the first clip would show and then vanish at once. So there the lower clip leaves or arrives as well: along the same edge for a slide, wipe and circle, and for a dissolve and zoom with a fade over the half in which the upper one is mostly there. Two full pictures would get up to an eighth darker by that, so it is left out when Kator knows that the upper group fills the frame: by footage, or by a box without fades.
- **Layers.** A group stays among the titles and a video among the videos. The second clip goes on the next free track above the first. Where something on a higher track would then be covered, such as a logo or another title, it gets a new track right above the first instead. This also corrects cuts between videos with a logo above them.
- **Checked.** Core tests go through every kind, in both directions and back to a plain cut, and look at points on both sides of the edge for groups that are enlarged, turned and off-centre. A browser test compares the preview with the export for each kind that overlaps.
- **Not included.** Blending the sound inside groups: both are heard in full while they overlap.

### Groups for agents

The third step of the plan: agents can send `makeGroup`, `ungroup` and `nameGroup`, and add a track inside a group. They change a piece directly, by its own ID, without opening or taking apart the group.

- **No arithmetic.** Kator works out what a group turns and grows around: the middle of what its pieces cover, by the rule the editor uses. An agent cannot send that point or the track.
- **Designs.** The size and text of titles and shapes are in their shot files, which Core did not see until now. The server passes them in when it stages, reviews and saves an edit, so all three come to the same result. With them, Kator also knows for agents when a box fills the frame.
- **Review.** A new group is shown with its name and number of pieces.
- **Tracks in one edit.** Making a group takes away the tracks it empties. A track that a later command of the same edit names now stays, and its ID is not given to a track inside the group. The live runs below were refused for this at first.
- **Live runs.** The promo brief was run twice with the built-in Claude agent. In the first run Kator refused to show frames of a group with settings, so the agent spent its 15 minutes looking for the cause and delivered nothing; that is fixed. The second run delivered the whole film in 13 minutes, with 12 titles in one font of at least 3.5% and six groups. It did not use Kator's transitions between groups, because they made the film shorter and moved the cuts off the music; it made fades, slides and zooms by hand.
- **Readable words.** After the promo tests, the instructions name sizes for labels, running text and titles, and ask for one font per film unless the user wants more. Kator also warns (`TEXT_TOO_SMALL`) when an edit leaves words of a `free_text` title under 3% of the stage's short side at their largest, counting the zoom of the title and its group. Like the other warnings, it never refuses the edit. Mixed fonts are not judged, because a pair can be on purpose.

## Blending (2026-12-27)

Owner-approved plan in three steps. The first is blending for videos and photos, for people. The second adds titles, shapes, groups as a whole and transitions. The third gives agents the command.

- **What it is.** A setting of the clip, next to its opacity: Normal, Screen, Multiply, Overlay, Lighten or Darken. It works together with opacity, fades, masks, crop and keyframes, and does not itself change over time.
- **Why these.** FFmpeg and browsers compute them alike: in a test of all 256 levels against each other, at full and at half opacity, they differ by at most 2. FFmpeg's Soft Light differs by up to 31 levels. Add and Color Dodge would need formulas of their own.
- **In the project.** One optional attribute, apart from the look, because an agent replaces the whole look. Films without blending do not change. Versions of Kator from before this open such a film and draw the clip as usual.
- **Same as the export.** The preview uses `mix-blend-mode`. The export mixes the colours in RGB with the same formulas and lays the result over the film with the clip's own opacity. Frames in which the clip is not seen are not converted.
- **No black bars.** A blended picture is placed exactly, like one with opacity. Bars beside it would turn the film black under Multiply.
- **Groups.** A piece blends only with the others in its group, whether or not the group has settings. Otherwise a group would look different as soon as it is moved. Kator refuses to group a blended clip without the clip it lies on, and says which one to add. A group can itself blend with the film, as one picture. Taking such a group apart loses that, so Kator asks first.
- **Titles and shapes.** They blend with the settings they have, their own fades and entrances included. New words keep it.
- **Transitions.** What lies below a blended picture shows through it, so the other picture has to leave too, or it would vanish in one frame at the end. In a dissolve and a zoom, the lower one of the two fades over the whole time when the upper one blends: two lights that follow each other are then together about as bright as one. For a slide, push, wipe or circle, the lower one is cut away where the upper one comes in, as with groups. When a clip starts or stops blending, transitions at its ends are put right in the same step, which one undo takes back. Pasting settings onto a clip does not do that, because it also replaces the fades a transition is made of.
- **Memory.** The export has to split the picture in two for this. FFmpeg would keep every frame before the clip in memory; for a clip 36 seconds into a 1080p film that was 3.9 GB. Now one in ten of those frames goes through as well, unseen, and the same export took 738 MB, against 556 MB without blending.
- **Checked.** Export tests compare every mode with the formulas, for see-through photos, for footage with and without stated colours, and for a group with empty places, on FFmpeg 8.0 and the bundled 9.1. A browser test compares moving footage in the preview with the exported frame for every mode, also in a turned group, and plays through cuts between modes. The same is compared for blended titles, shapes, a title that comes in word by word, groups, and through a dissolve between two blended clips.
- **Agents.** They send `setClipBlend` with a clip and a mode, for a whole group with the group's ID, and see the mode in the project summary. The schema says what each mode is for and that the clip belongs above the picture it blends with. When the clip is part of a transition, Core adds the fades and masks it then needs, because an agent does not know about them; the editor still sends them itself, so that undo takes everything back.
- **Nothing below.** After an agent's edit, Kator warns (`BLENDS_WITH_NOTHING`) when a blended clip has nothing below it: in the film, or among the pieces of its group. Over the empty film, Multiply, Overlay and Darken turn a clip black, so for these it also names the first stretch in which nothing lies below. Hidden tracks and subtitles do not count. Like the other warnings, it is shown to the agent, never refuses the edit, and names only what the edit caused.
- **Live runs.** The built-in Claude agent got three requests in one made-up project: footage, two light leaks on black and a logo on white. Asked only to hide the black and the white box, it chose Screen for the leaks and Multiply for the logo, and dissolved between the leaks inside a group. Asked to take the group apart, it kept the picture. Asked to remove the background below the logo, it got the warning and told the user that the logo can no longer be seen.
- **Cost.** 40 seconds of 1080p with a blended clip over 3 of them exported in 26 s on a 12-core computer, and in 20 s with the clip drawn as usual. Single runs, for scale only.
- **Not checked.** The desktop app, which can use another browser engine.

## Speech for agents (2026-12-28)

Owner-approved plan in four steps. It lifts the hold on dubbing for agents. The first step, this one, is narration. Still to come: agents that can hear listen to their edit, dubbing a clip, and keeping its music.

- **What it is.** `make_speech` speaks Khmer lines with the voice engine of **Voice**, on this computer. It returns a recording for each line and its length, so that titles, cuts and speech fit together in one edit. A line can have a time it must fit: Kator speaks it up to 1.3 times as fast, the limit of **Dub**, and says when that is not enough. It never cuts words off.
- **Voices.** Only the six that come with Kator, which are synthetic. A voice the user saved, or one of the optional Drama pack, belongs to a person, and an agent could make that person say something they never said. The user can still choose them under **Voice**.
- **Joins with the edit.** A recording is named by its content and joins the project's media when the edit is approved, like a generated clip. The same rule now covers takes from **Voice** and **Dub**, which had one of their own.
- **Lines, not one long recording.** Each line can start with its picture and be changed alone. Lines that did not change are not spoken again.
- **What an agent cannot hear.** The voice engine's own checks refuse silent, distorted and repeating takes. After an edit, Kator warns when speech does not play whole (`SPEECH_CUT_OFF`) or starts before other speech ends (`SPEECH_OVERLAPS`). Warnings hold the edit for the user, also in Auto edit. The dub track is not judged, because a dub is one recording with pauses.
- **What leaves the computer.** Nothing new: the agent writes the text, and the sound stays here.
- **Live run.** The built-in Claude agent made an eight-second film with three spoken sentences, a title for each and music that is quieter under them, in one edit and 31 seconds. Tones of about the length of the words stood in for the voice.
- **Not checked.** Real voices: the voice engine is built for Windows only, and this was made on Linux. How Khmer speech sounds, how long lines take there, and whether the lengths suit an agent's plan are open until a run on Windows with a Khmer speaker.

## Agents listen to their edit (2026-12-28)

The second step of [speech for agents](#speech-for-agents-2026-12-28). The owner approved sending sound from the edit, footage included, to the AI provider.

- **What it is.** `listen_to_edit` plays up to 60 seconds of the agent's waiting edit, or of the project. The sound is the exporter's own mix, so volume, fades, keyframes and ducking are as in the finished video. The legend says which clips sound when, and warns when the mix is above 0 dB.
- **Who gets it.** Only a model that its provider lists as able to hear, in Kator's own chat. Today that is Codex with `gpt-6.3-astra`, by the `inputModalities` of `model/list`. Other models are not offered the tool and are told, as before, that they cannot hear.
- **What was tried (2026-12-28).** Codex 0.180.0 passes an MP3 in a tool result on to the model; it did not pass on a WAV. Claude Code 2.1.358 and OpenCode 2.6.7 save sound from a tool to a file instead. Antigravity was not tried.
- **Asked first.** The permission card says that sound is sent, to whom, and that it includes voices in the footage. It appears in every edit mode, also Full access, and covers one chat. Declining sends nothing.
- **A fault, corrected the same day.** The app approves agents' tools without a question, because the edit card is where the user decides. That also skipped the question about sound, so a chat with a model that can hear sent sound without asking. No release had this. Listening now always asks, and its test runs with the setting of the app.
- **Agents that cannot hear.** `make_speech` returns `heard`, what Krama made of each line on this computer, when Khmer transcription is installed. Kator does not judge it, because recognition makes mistakes of its own; the agent compares it with its words. `take` asks for another reading of the same line.

## Speech for agents with real voices (2026-12-28)

The Windows run that the first step of [speech for agents](#speech-for-agents-2026-12-28) left open, on a laptop with an RTX 3080 (8 GB, Vulkan), VoxCPM2 Q8 and Krama. It found three faults that stand-in tones had hidden.

- **`take` changed nothing.** The voice engine starts from the same noise every time, so takes 1 to 3 of a line were the same file. Each take now asks for its own guidance value (`--cfg-value`), and readings differ. Under **Voice**, speaking the same words again gave the same recording; since [dubbing for agents](#agents-dub-a-clip-2026-12-28) it gives the next take.
- **Good lines looked wrong.** Recognition misheard first and last words that had no quiet beside them. Kator now checks a copy with 0.4 s of quiet on both sides; the recording itself stays as it is.
- **The voice was loaded again for each line.** Recognition takes its place in memory. All lines are now spoken first and checked after that: six short lines took 50 s instead of 88 s. Single runs, for scale only.
- **What Krama heard.** One short sentence in each of the six voices: four word for word, one with one letter too many, and one, in the deep male voice, with a wrong first word. Other takes of that line got its second word right and never its first. A line of one syllable is not recognized reliably.
- **Speed.** About 4 s for a short line once the voice is loaded, and 7 to 11 s for the first. VoxPocket took about 3.5 s and 7 s.
- **Not checked.** Whether the voices sound natural, which needs a Khmer speaker. The run called the speech code directly, not an agent in the app. The CUDA and CPU engines were not used.

## Agents dub a clip (2026-12-28)

The third step of [speech for agents](#speech-for-agents-2026-12-28).

- **What it is.** The agent translates what is said in a clip and sends the lines with their times and a voice for each speaker. `dub_clip` speaks them on this computer, fits each to its time with the rules of **Dub**, and mixes one recording for the clip. It returns the finished edit commands, which lower the original sound to 20%. The agent puts them into its edit, and the user accepts or rejects that as usual.
- **All or nothing.** When a line is too long even at the fastest natural speed, there is no recording. The agent learns how long the line takes and how much room it has, and shortens the words. Lines that stay the same are not spoken again.
- **One dub, two ways in.** The dub is an ordinary one and opens in the **Dub** panel as "Agent's dub". The user can listen to it, change and lock lines, and place it again. An agent that changes it later first reads the lines as the user left them. It cannot change a locked line, or a dub for which the user chose a voice of their own.
- **Kept by clip, not by revision.** Other dubs belong to one revision of the project. This one would be lost as soon as the edit is accepted, so it belongs to the clip and the part of the source that it plays. A clip that is trimmed later starts without a dub.
- **Placing it again** replaces the earlier dub of the same time range and keeps its volume and ducking. Other dubbing that overlaps is never replaced.
- **Another reading.** **Regenerate** in **Dub**, and speaking the same words again in **Voice**, now give the next take. Before, they gave the same recording, because the voice engine always starts from the same noise.
- **Limits.** Khmer only, the six voices that come with Kator, clips at normal speed and 60 lines for each clip. The words do not follow the lips. The music of the original gets quieter together with its voices, unless it is [kept](#agents-keep-the-music-of-a-dubbed-clip-2026-12-28).
- **Live run.** A 26-second clip with two synthetic English speakers, on a laptop with an RTX 3080, VoxCPM2 and Krama. Codex with `gpt-6.3-astra` transcribed, translated and dubbed it in one request and 110 seconds, as eight lines in two voices that all fit. In a first run the lines began up to 1.5 s before the speakers, because the transcript was rounded to whole seconds. Agents are now told to look for the pauses, and lines then began about 0.1 s after the speakers did.
- **Not checked.** How the translation and the voices sound to a Khmer speaker, real footage with noise or people who talk at once, a dub by Claude, and the steps in the desktop app.

## Agents keep the music of a dubbed clip (2026-12-28)

The fourth and last step of [speech for agents](#speech-for-agents-2026-12-28).

- **What it is.** With `keepMusic`, `dub_clip` takes the original voices out of the clip and keeps its music and effects, as the **Dub** panel does, with the same model (HTDemucs) on this computer. The music gets softer while someone speaks and comes back in the pauses.
- **In the dub, not beside it.** `duckOthers` lowers other sound for the whole length of a dub, also in its pauses. Mixed into the dub, the music follows each line. The panel keeps it when the user changes a line.
- **The original is switched off.** The edit sets the volume of the clip's own sound to 0, on its linked audio clip where it has one. Other sound in the film plays on. A later dub without the music sets it back to 100%, not to an earlier volume. Removing the dub by hand leaves it at 0, unless that is done with undo.
- **Refused before any work** when the separation model is missing, the clip has no sound, or its sound is on a locked track or changes its volume over time.
- **Only what is needed.** Kator separates the part of the source that the clip plays, once, and only after all lines fit.
- **Measured** on one synthetic mix of speech with a chord and a beat: the voices were about 15 dB quieter than before, and the music kept its level within 0.2 dB. Separating 26 s took 27 s on the CPU of a Ryzen 9 5900HS laptop.
- **Live run.** Codex with `gpt-6.3-astra` dubbed that clip with its music kept, in one request and 114 seconds. It asked before it listened.
- **Limits.** The model takes singing out with the speech. A trace of the original voices stays.
- **Not checked.** Real footage with music, how the result sounds to a person, and the steps in the desktop app.

## Agents speak English too (2026-12-28)

- **What it is.** `make_speech` can use the English voice of **Voice** (Kokoro-82M, [ADR-TTS-01](#adr-tts-01--english-narration-via-kokoro-82m-q8_0-on-crispasr-2026-12-28)) next to the six Khmer ones. It runs on this computer and needs only its own model, not a Khmer one.
- **Each voice speaks one language.** Kator refuses Khmer text for the English voice and the other way round, and names the voice to use. It cannot tell English from other languages in Latin letters, so agents are told to translate first.
- **Narration only.** There is one English voice, so two speakers would sound the same. `dub_clip` stays Khmer.
- **Takes.** This engine reads the same words the same way each time. Another take has another pace, from 13% slower to 13% faster. For a name that is said wrong, agents are told to spell it as it sounds.
- **Quiet is trimmed.** The engine puts about 0.3 s before the words and 0.5 s after them. That counted against the time of a line, so Kator leaves only a breath.
- **Checked like Khmer.** `heard` comes from Whisper, or the fast transcription model where only that is installed.
- **Tried** with the real engine on the RTX 3080 laptop (Vulkan), with Whisper: eight lines in under a minute, from one word to a 30-second paragraph. All were heard as written, apart from the spelling of one place name and an abbreviated unit. **Live run:** Claude (`claude-sonnet-5-5`) added three spoken sentences with a title for each to a silent clip, in one edit and 36 seconds.
- **Not checked.** How it sounds to a person, the CPU for whole narrations, and the steps in the desktop app.

## ADR-AL-02 — Original Khmer-first cue-level caption presets (2026-12-27)

- **Status:** Implemented in PR 2, independent of Gate 6.
- **Decision.** Expand `CAPTION_PRESETS` from 2 (`outline`, `box`) to 8 original cue-level styles defined once in `CAPTION_PRESET_SPECS` (`@kator/core`, `packages/kator-core/src/captions.ts`): `outline`, `box`, `cinema`, `cream_pill`, `amber_pill`, `glow_hook`, `noir_strip`, and `cobalt_pill`.
- **Rendering & restraint.** Every preset renders natively through the existing `libass`/HarfBuzz caption path (`apps/server/src/captions/caption-render.ts`) using only already-bundled OFL-1.1 fonts (`Inter` Regular/SemiBold/ExtraBold, `Noto Serif` Regular/Bold, `Noto Sans Khmer` Regular/Bold, `Noto Serif Khmer` Regular/Bold) verified by SHA-256 against `TITLE_FONTS`. No new font files, dependencies, decorative accent stripes, glass borders, or renderer abstractions are added. Visual differentiation relies on typography weight, serif/sans contrast, line spacing, font-metric-balanced padding (keeping card presets within 5% horizontal safe margins including padding), and silhouette (`areaOutline` `\p4` rounded cards/capsules with a single soft `\blur` shadow, optional subordinate `speaker` ID on `amber_pill` bounded within safe margins and never fabricated, or borderless diffused shadows with a fine dark halo for bright detail and dual-scale setup-over-hero hierarchy on `glow_hook`). Preview PNGs (`captionRasterArgs`) recover straight RGBA via an exact black+white Porter-Duff matte pass so semi-transparent surfaces (`box`, `noir_strip`) match direct FFmpeg export without altering export pipelines.
- **References studied (design principles only; zero upstream code or assets imported).** Studied `Aaryan6/ai-video-library` `captions/` design cues: `quiet-serif-line` (restraint and diffused shadow for `cinema`), `lime-mint-pill` (high-contrast rounded light pill with dark ink for `cream_pill`), `romance-ink-strip` (warm bone text on a tight dark strip for `noir_strip`), `documentary-two-font` (font/weight pairing), and `cobalt-gradient-rise` (setup-over-hero size hierarchy for `glow_hook`).
- **Contrast & compatibility.** Light-surfaced pills (`cream_pill`, `amber_pill`) pair light swatches with dark ink (`#171916` / `#1A140C`). Explicit low-contrast colours on card presets (e.g. `#171916` on `noir_strip` or `cobalt_pill`, below WCAG 4.5:1) are never silently overridden: `setCaptionStyle` rejects them after track-lock checks with a clear error naming a readable alternative, and `CaptionsPanel` surfaces a warning notice with an explicit opt-in action (disabled when locked). `outline` and `box` retain their existing ASS parameters and export behavior verbatim; preview raster fingerprints include `rasterizer: 'matte-v1'` to invalidate prior `alpha=1` caches. Older Kator versions reject the 6 new preset values in `validateCaptionStyle`.
- **Discovery & UI.** `ASSET_REGISTRY` derives all 8 entries automatically from `CAPTION_PRESETS`; `CAPTION_STYLE_JSON_SCHEMA` reuses `CAPTION_PRESETS` for agent edits via `setCaptionStyle`; `CaptionsPanel` presents a wrapping button group with live typographic specimen chips (`កA`) reflecting each preset's actual surface, ink, radius, and font.
- **Not included.** Word-level or karaoke highlighting (PR 3, using measured Krama alignment marks with static cue-level fallback when unavailable), per-cue style overrides, new bundled fonts, or shared theme tokens.

## ADR-TP-01 — Editable bilingual title packs (PR B, 2026-12-27)

- **Status:** Implemented in PR B, independent of Gate 6 and independent of the visual asset browser (PR A).
- **Decision.** Add the three owner-approved v3 bilingual title compositions (`broadsheet_news`, `sela_opener`, `still_water_opener`) in `packages/kator-core/src/title-packs.ts` and expose them directly in the existing **Add title** popover (`TemplateComposer.tsx`, `title-pack-planning.ts`) without modifying `MediaPanel`, `AssetBrowser`, `film.html` schema, contracts, dependencies, or renderers.
- **Composition & atomicity.** Each pack compiles into one atomic `EditCommand[]` batch of existing native `free_text` + `shape` clips (with `setFraming` `angle: 45` for Sela's diamond and `setClipLook` `opacity` for subtle rule opacity), followed by `makeGroup`, collapsing temporary overlay tracks into one editable group clip. Stale revisions, invalid pieces, missing track headroom, and nesting inside an open group reject cleanly with zero partial mutation; one Undo removes the whole group.
- **Design discipline.** Hairline rules are reserved strictly for `sela_opener`. `broadsheet_news` uses bold scale contrast + flat index pill; `still_water_opener` uses calm asymmetrical placement. `phraseUnits`/`wrapTitlePackText` keeps `PHNOM PENH`, `រាប់ សតវត្សរ៍`, and leading Khmer connectors (`សម្រាប់`, `ក្នុង`, `នៃ`, …) attached to the next word, preserves interior blank lines, and matches `free_text`'s native line normalization (`CR/LF` → `LF`, per-line trim, whitespace-run collapse). Omitting one language or optional field collapses cleanly (including Sela's divider ornament and act flanking lines).
- **Native limitations (vs scratch v3 explorations).** Entrances use existing supported motions (`lines_rise`, `words_fade`, `fade`, `open_right`, `draw`); `libass \clip` baseline wipes, dual-layer ambient shadows, feathered radial veils, and automatic footage-luminance polarity detection remain deferred. Authors select `Light text` or `Dark text` explicitly.

## ADR-TP-02 — Editable bilingual title packs, Wave 2 (2026-12-27)

- **Status:** Implemented as native editable groups in the existing title-pack architecture (`ADR-TP-01`), independent of Gate 6.
- **Decision.** Add the three owner-approved Wave 2 v3 compositions to `packages/kator-core/src/title-packs.ts` and `TemplateComposer.tsx` with EN/KM contextual labels and zero new schema, contracts, dependencies, or renderer changes:
  - `sela_verse` (02 Sela Verse): symmetrical literary serif with at most one fine hairline rule strictly above the optional attribution (`footer`); centered inside the `9:16` Reels UI safe rectangle (`x: 46%`, max width `72%` so actual ink stays inside `6%..86%`). Uses `មិនដែល` connector binding plus orphan rebalancing so portrait copy balances cleanly (`ទឹកហូរ` / `មិនដែលត្រឡប់ក្រោយ។`) without altering authored text.
  - `sela_artist_credit` (03 Sela Artist Credit): matte plate tightly sized from bundled font advance metrics with restrained native `shadow: true`, strong bold role typography, and a single inner Sela hairline rule only when both name and role exist. Plate and rule both use synchronized full-width fade (not `open_right` or `draw`) so frame 0 has zero stray rule and text never overhangs an unfinished plate. Uses a scoped Khmer coeng extra-width estimate (empirically measured via FFmpeg/libass probes of all 35 Khmer consonants in the bundled OFL fonts; estimate only, not full HarfBuzz shaping), plus shaped widths for the split vowels `ើ ឿ ៀ ោ ៅ` (one or two `េ` advances, checked against HarfBuzz in all four bundled Khmer fonts), strictly inside `sela_artist_credit` so no other pack's line breaks change.
  - `still_water_location` (08 Still Water Location): prominent serif place name plus one optional metadata line directly beneath, with zero dashes, rules, or plates.
- **Safety & readability.** Secondary, attribution, role, and metadata sizes start at `3.9%` of the short side on `9:16` (`~14 px` at `360 px` wide). Unused fields are hidden in the composer and ignored by `planTitlePackLayout`. Missing optional fields collapse with zero empty ornament. Standalone separator dots (`·`, `•`, `|`, `/`) bind to the following unit so they never dangle at end-of-line; because `free_text` stores a single verbatim authored string, the dot is preserved rather than silently deleted when wrapping between languages (suppressing a decorative dot solely at wrap boundaries would require separate authored vs. display fields). All six packs compile atomically into one editable group clip and undo in one step.

## ADR-TP-03 — Editable bilingual lower thirds: Documentary Interview, Newsroom Correspondent, Quiet Speaker (2026-12-28)

- **Status:** Implemented stacked on Wave 2 (ADR-TP-02); independent visual review of real MP4 exports found no blockers at `6ecca0a`. Independent of Gate 6.
- **Decision.** Add three distinct Khmer-first lower thirds to `TITLE_PACK_IDS` (`packages/kator-core/src/title-packs.ts`) using only existing native `free_text` + `shape` + `group` clips and the existing atomic `planInsertTitlePack` + `makeGroup` path (zero new schema, contracts, dependencies, fonts, or renderers):
  - `still_water_interview` (LT-01 Documentary Interview): bare floating regular serif Khmer/English names plus a crisp sans role (`weight: 'bold'` — `Inter SemiBold` 600 / `Noto Sans Khmer Bold` 700, nearest bundled weight stronger than Regular 400 because no Medium 500 font is bundled). Zero plates, zero rules, zero stripes; optional scrim is **off by default** (no background shape emitted).
  - `broadsheet_correspondent` (LT-02 Newsroom Correspondent): stepped broadcast tabs with rounded Lime/Carbon place pill + inline EN bureau on `16:9`, simplified to **plain place text (no pill)** on `9:16` portrait. Enforces a `>= 20 px` (`0.022 × short`, `~24 px` nominal at `1080p`) Khmer-to-Latin name gap horizontally on `16:9` and vertically on `9:16`. Dark role strip uses lifted Graphite `#262A24` (`12.91:1` vs `#F0F2E9`). Zero hairline rules or vertical side stripes.
  - `quiet_speaker` (LT-03 Restrained Speaker Identifier): monochrome neutral capsule (`#242722` @ 88% dark with shadow / `#F8F8F5` @ 92% bright without heavy drop shadow), single-row pill (`round: 100`) on short `16:9` inputs, balanced wrapped capsule (`round: 20`) on `9:16` or long roles. Every `·` separator dot is emitted with identical font, size, color, vertical center, and left/right spacing.
- **Motion, typography & content preservation.** All three lower thirds use simultaneous full-width native `0.25 s` fades (`motion: undefined`) — zero `open_right`, zero `draw`, and zero unsupported `delaySeconds`, eliminating any plate-overhang during entrance/exit. Landscape role sizes are `3.1%` of frame height (`>= 3.0%` floor); portrait secondary/role sizes are `3.9%` (`~14 px` at `360 px` wide). Identical authored content (including `ឌីជីថល`) is preserved verbatim across `16:9` and `9:16` without dropping or altering characters.
- **Safe-zone note & gaps.** Opaque edges stay inside the `9:16` Reels UI safe area (`x >= 7.8%`, `x <= 86%`, `y <= 82%`). Dark-polarity shapes with native `shadow: true` feather soft blurred shadow pixels slightly left of the `7.8%` opaque edge (`blur = 1.5u`). No Medium (500) font, frosted blur, gradient scrim, Khmer letter-spacing, or auto luminance detection is included.

## ADR-ASR-01 — Replace SenseVoiceSmall with Cohere Transcribe 2 Nano Q8_0 via CrispASR (2026-12-27)

- **Status:** Accepted by owner (2026-12-27). Supersedes the Fast CPU ASR slot (`sensevoice-small`) in [ai-stack-architecture.md](research/ai-stack-architecture.md); retains `whisper-large-v3-turbo` (Accurate) and `krama-km` (Khmer) unchanged. Historical `sensevoice-small` transcripts remain readable in `SourceTranscript`.
- **Problem:** `SenseVoiceSmall INT8` remained blocked on redistribution review (`FunASR Model License v1.1`), trailed Whisper Turbo on Korean (`6.70%` CER) and English (`8.43%` WER), and did not meet audio-only subtitle boundary targets. Testing `CohereLabs/cohere-transcribe-2.0-nano` under `sherpa-onnx` INT8 failed: `sherpa-onnx` discarded the model's dual timing heads (`0/25` timestamps) and collapsed into repetition loops on Mandarin (`86.82%` no-gloss CER).
- **Decision:** Adopt **`Cohere Transcribe 2 Nano Q8_0`** (`cstr/cohere-transcribe-2.0-nano-GGUF` @ `e6ea048e799a67d0d41085ccb48d72f34a6aaecb`, `cohere-transcribe-2-nano-q8_0.gguf`, `504,498,240 B`, Apache-2.0) running through **`CrispASR v0.8.61`** (`CrispStrobe/CrispASR`, MIT, CPU + Vulkan) as the Fast transcription profile (`cohere-transcribe-2-nano`).
- **Evidence:** On the matched 25×3 `google/fleurs` benchmark ([cohere-nano-benchmark.md](research/multilingual-asr/cohere-nano-benchmark.md)), `CrispASR` Q8_0 achieved `2.01%` Korean CER, `3.73%` English WER, and `6.19%` no-gloss Mandarin CER (zero loops) with `25/25` native 10 ms word/character timestamps on all three splits, at `0.053–0.057×` CPU RTF (`0.974 GB` Peak WS) and `0.021–0.041×` Vulkan RTF (`0.66–0.84 GB` Peak Host WS).
- **Runtime & packaging:** `kator-speech-worker` adds a `cohere` subcommand mirroring `whisper` (SHA-256 verification, cooperative `--cancel-file` exit 130, Vulkan-to-CPU fallback, atomic JSON publication, and `words` → `marks` extraction). `scripts/runtime-pins.mjs` pins `CrispASR v0.8.61` Windows x64 CPU and Vulkan archives by SHA-256, and `scripts/prepare-runtime-tools.mjs` / `scripts/package-runtime.mjs` / `scripts/verify-runtime.mjs` stage and verify both CPU and Vulkan builds.
- **Open items:** Measuring multi-minute drama subtitle boundary error (`<= 300 ms` p95) and low-profile (`i5-8250U` / `8 GB`) CPU qualification remain follow-ups.

## ADR-TTS-01 — English narration via Kokoro-82M Q8_0 on CrispASR (2026-12-28)

- **Status:** Accepted by owner (2026-12-28). Adds an optional English narration model (`kokoro-82m`) alongside Khmer `VoxPocket v6.3` / `VoxCPM2` without adding any new runtime binary.
- **Problem:** Kator's offline Speak workflow supported Khmer (`VoxPocket v6.3` / `VoxCPM2`) only. Users editing English reels or narrating English explainers needed a lightweight, commercially clean, studio-quality English TTS option.
- **Decision:** Adopt **`Kokoro-82M Q8_0`** (`cstr/kokoro-82m-GGUF` @ `ab19534a3b5cc12bc2741478e9790eadb328654a`, `kokoro-82m-q8_0.gguf`, `141,322,336 B`) + **`af_heart`** voice pack (`cstr/kokoro-voices-GGUF` @ `1c98db113c69e3feef9644cf0aaec5c0bea02a8e`, `kokoro-voice-af_heart.gguf`, `522,784 B`) — `135.3 MiB` total, **Apache-2.0** weights — running through the already-bundled **`CrispASR v0.8.61`** (`kokoro` backend, MIT, using MIT `olaph` G2P with zero GPL `espeak-ng` dependency).
- **Benchmark & listening comparison (2026-12-28, Windows 11 Ryzen 9 5900HS / RTX 3080 Laptop GPU, 5 prompts):**
  - **Kokoro-82M `Q8_0`** (`135.3 MiB`, Apache-2.0): Ranked #1 in listening quality (cleanest 24 kHz studio clarity, natural cadence), `0.598×` Vulkan RTF (`0.679 GB` RAM), `2.654×` CPU RTF (`0.920 GB` RAM), `3.49%` round-trip WER (0 real pronunciation errors), no spoken AI disclosure prefix.
  - **Chatterbox Turbo `Q4_K`** (`700.6 MiB`, MIT): Ranked #2 (lively creator delivery, voice cloning + expressive tags), `2.783×` CPU / `3.004×` Vulkan RTF (`1.37 GB` RAM), deferred as optional expressive tier.
  - **Kyutai Pocket TTS `Q8_0`** (`117.9 MiB`, CC-BY-4.0): Ranked #3 on audio fidelity (noticeable 12.5 Hz Mimi codec sheen), fastest on CPU (`0.687×` RTF, `0.488 GB` RAM), kept as future CPU-only fallback candidate.
- **Implementation:** `LocalTaskSupervisor.submitKokoroTts` runs `crispasr.exe --backend kokoro` with Vulkan-to-CPU fallback; `generateEnglishSpeech` validates WAV output and publishes atomically; `/api/local-ai/tts/generate` routes `voicePresetId: 'en-kokoro-heart'` to Kokoro; `VoicePanel` exposes `English (Heart · Kokoro)` and checks `englishInstalled && englishWorkerAvailable`.

## ADR-TTS-02 — All English Kokoro voices (2026-12-28)

- **Status:** Requested by owner (2026-12-28). Extends ADR-TTS-01, which adopted `af_heart` only; the default stays Heart.
- **Problem:** The converted voice packs Kator pins (`cstr/kokoro-voices-GGUF`) hold one English voice. The authors publish 28.
- **Decision:** Offer all 28 (11 women and 9 men American, 4 women and 4 men British). The other 27 are a separate package, `kokoro-voices-en` (14,109,120 B), so an installed `kokoro-82m` stays valid.
- **Provenance:** `hexgrad/Kokoro-82M` @ `f3ff3571791e39611d31c381e3a41a3af07b4987`, `voices/*.pt`, **Apache-2.0**. Kator fetches only the 522,240 bytes of floats in each file (nothing is unpickled), puts the GGUF header of CrispASR's `convert-kokoro-voice-to-gguf.py` before them and checks a pinned SHA-256 of the result. The same method, with the upstream identity stamps, reproduces the pinned `kokoro-voice-af_heart.gguf` byte for byte.
- **Deviation:** The packs carry no `speaker_identity` stamp. Upstream documents only `af_heart` of these voices as synthetic, so Kator does not claim it for the others. CrispASR then prints a warning and adds no spoken disclosure.
- **Evidence (2026-12-28, Windows 11, RTX 3080 Laptop GPU, CrispASR 0.8.61):** each of the 28 voices spoke one 11-word sentence, and Whisper Large v3 Turbo heard every word of it. No listening comparison was made, so the package is marked `acceptance: pending`. The authors grade the voices from A (Heart) to F+ (Adam); each group is listed best first.
- **Known limit:** CrispASR gave the same American phonemes for `-l en` and `-l en-gb` in a test with `bf_emma`, so British voices speak with American pronunciation.

## ADR-T01 — Privacy-first diagnostics and opt-in telemetry architecture (2026-12-29)

- **Status:** Owner-approved direction (2026-12-29). PR 1 (audit fixes, installation-scoped local diagnostics, expanded closed-enum events, and Settings UI) shipped in #277; PR 2 (#278) implements the opt-in `kator.telemetry.v1` contract, server sender, loopback preview/settings routes, and `Off / Basic / Full` Settings UI targeting the live standalone `telemetry.kator.app` Cloudflare Worker collector (`davidsokha/kator-telemetry`, deployed 2026-12-29). Extends [ADR-G5-06](#adr-g5-06--bounded-local-diagnostics-metrics-and-separated-offline-live-economy-evaluation-pr-g) and [10 — Telemetry, diagnostics and privacy engineering](10-telemetry-diagnostics.md).
- **Problem:** Auditing Kator's current diagnostics and outbound surface found four gaps: (1) `DiagnosticsStore` hardcoded `ALLOWED_PROVIDERS` to `codex | claude | mock`, silently dropping every `opencode` and `antigravity` diagnostic event; (2) `DiagnosticsStore` lived per-project inside `SessionManager` and `/api/diagnostics*` returned 404 without an open project, leaving home-screen and pre-project local AI failures unobservable; (3) exports and local AI downloads emitted no diagnostic records and users had no Settings UI to inspect, save, clear, or disable local diagnostics; and (4) `PRIVACY.md` omitted `raw.githubusercontent.com` for the pinned Silero VAD artifact bundled in `krama-km`.
- **PR 1 decision (local only, zero network):**
  - Keep `kator.diagnostics.v1` strictly allowlisted and fail-closed; derive `ALLOWED_PROVIDERS` from `PROVIDER_KINDS` so new providers never drift out of diagnostics.
  - Scope `DiagnosticsStore` to the app profile (`<stateDir>/diagnostics/`, bounded to 30 days and 50 MiB, serialized `opChain`, separate from projects and recovery) so `/api/diagnostics`, `/api/diagnostics/settings`, and `/api/diagnostics/clear` work with or without an open project. Single-project test servers without `libraryOptions` keep falling back to the session manager's store.
  - Extend the closed allowlist with export lifecycle events (`export.completed`, `export.failed`, `export.cancelled`), local AI download events (`local_ai.download.completed`, `local_ai.download.failed`, `local_ai.download.cancelled`), `modelId` (closed `LOCAL_MODEL_IDS` enum), `agentOrigin` (`builtin | mcp`, never the external agent's name), and bounded export error codes. Never record paths, URLs, prompts, responses, transcripts, filenames, voice names, or raw exception messages.
  - Surface **Settings → General → Privacy & diagnostics** using `@ui-sdk` primitives: on/off switch for local diagnostics, current disk usage, an inspectable report viewer with Copy and Save (local file download, zero network) plus a reminder to review before sharing, and Clear diagnostics behind confirmation (`data-agent-confirm`). No toggles for unavailable remote services appear in PR 1.
  - Disclose `raw.githubusercontent.com` under Optional model downloads in `PRIVACY.md`.
- **PR 2 direction (opt-in remote telemetry, deferred until collector deployment):**
  - Three-level control (**Off [default] / Basic / Full**), strictly **Off** by default, with an optional single unchecked choice on first run or after first export and live payload preview in Settings.
  - **Off means zero:** switching to `Off` sends no opt-out event, drops queued batches immediately, cancels retries, and is overridable via `KATOR_TELEMETRY_ENABLED=false` or `DO_NOT_TRACK=1`.
  - **Identity:** use a daily-rotating random ID generated fresh per UTC day and never reused for another day (approximate DAU and distinct-install error counts with zero cross-day linkability). Never read or hash provider CLI auth/config files for telemetry identifiers.
  - **Amendment (owner-approved 2026-12-29, before any release with telemetry):** an end-to-end run against the live collector showed that one send per day from a 6-hour timer missed short sessions and all activity after the send. The client now sends cumulative totals one minute after start or opt-in, then hourly when they changed, and the final totals of a day at the next run. For this the daily ID is saved locally while telemetry is on, until the final totals are sent, for two days at most; `Off` deletes it. Batches also report the real app version and update channel.
  - **Amendment (owner-approved 2026-12-29, before any release with telemetry):** **Full** also sends processor and graphics model names, thread count, main driver version, Windows edition, and memory and storage sizes rounded to usual sizes, to decide which hardware local AI must support. Exact values were rejected because together they could identify one computer across days despite the rotating ID. **Basic** keeps only broad groups.
  - **Amendment (owner decision 2026-12-29, before any release with telemetry):** the collector no longer deletes rows after 90 days, so long-term trends stay available. Rows are kept until the owner deletes them, and `PRIVACY.md` says so.
  - **Amendment (owner decision 2026-12-29, before any release with telemetry):** the default is **Basic**, not **Off**; this replaces "strictly **Off** by default" above. To keep the rule against undisclosed requests, the client sends nothing until a first-run notice with **Turn off** has been shown, and then waits the usual minute. The notice returns until it is answered. A saved **Off** and the environment switches are kept, and an unreadable settings file means **Off**. **Full** stays opt-in.
  - **Amendment (2027-01-02, startup pop-up removal):** Keep **Basic** as the default. Disclose it in the existing welcome screen and start the usual one-minute delay once the user continues. Preserve prior disclosure and saved levels. Profiles that have skipped onboarding without a prior disclosure need to revisit **Settings → About → Welcome page** or choose a level to enable sending.
  - **Amendment (owner-approved 2026-12-29):** wire `env.locale`, `fullOnly.crashes` (closed desktop sidecar/panic/UI boundary codes in `<stateDir>/diagnostics/crashes.ndjson`), `recordToolAttempt` origin attribution, and bounded shutdown flushing; extend `kator.diagnostics.v1` and optional `kator.telemetry.v1` `counts.localAiTasks` and `counts.exportBreakdown` rollups (collector-first in `davidsokha/kator-telemetry`) to observe local AI execution backends/errors and export encoder/fallback breakdowns without any content or path leakage.
  - **Payload & collector:** send only a strict closed-allowlist subset (coarse version/OS/locale/RAM/GPU-vendor/VRAM buckets, catalog provider/model names, rolled-up feature counts, and error codes; **Full** adds sanitized crash codes and performance/RTF buckets). Route to a Kator-owned first-party endpoint (`telemetry.kator.app`) with no third-party analytics SDK, discarding IP/User-Agent before storage, and publish exact fields, retention, and IP transport disclosure in `PRIVACY.md` before shipping.


## Amendment 2026-12-30 — Creating and exporting a video in one turn

A complete edit can exceed the earlier command budget. Allow 500 commands per edit, 12 successful stages and 400 regular tool calls per turn. Chat can append to its current proposal by validating the combined commands against the same base. This keeps one review decision and one canonical composition.

Chat may defer an approved export until the matching final edit is applied. A subsequent stage clears that intent. MCP has no shared turn and uses complete proposals. Its argument-free export request goes to the active editor under Full access only after the agent has no waiting proposal. The editor retains the export token and destination.

`kator create` initializes a locked new or empty project folder, optionally links a media folder and records the project in Recents. The library reports available providers and the model catalog before a project opens so a user can begin from an empty workspace.

## Amendment 2026-12-30 — Agents keep working in projects that are not open

Opening another project stopped the running turn, because the server held one project at a time and closed it on every switch. The server now keeps a project whose agent has a running turn, with its project lock, and closes it when the turn ends. Opening it earlier shows the same running turn. The editor edits only the open project. A background turn can only stage a proposal, as before.

- `/api/library` lists these agents as `backgroundAgents`. Requests that name such a project's ID reach it, so its questions can be answered.
- Under Full access, the window that sent the turn answers the same questions as in an open project. Applying the edit, and an export that waits for it, happen when the project is opened again. Tools that need the editor window are refused meanwhile.
- Rename, remove and delete are refused while the agent works. Closing Kator stops every turn.
- An outside agent still belongs to the open project and is disconnected on a switch.

## Amendment 2026-12-31 — Holes in the picture, and one video per scene

Owner report: timelines made by an agent show many gaps, and playback sometimes stutters. The gaps on the narration, title and sound tracks are pauses and are left alone; only the picture must be continuous.

- `TIMELINE_GAP` now also names footage that is missing behind text. Text before the first footage, after the last, over a full-frame shape, or in a film without footage is not named. Gaps are judged by whether a frame of the film falls in them, so a single empty frame counts; it was ignored before and exported as black.
- A gap of one or two frames that an agent's edit leaves is closed in the staged edit with a `trim` of the clip before it, if the source goes on that long. It is part of the proposal like any other command. Edits by a person are never changed.
- Scenes that alternate between V1 and V2 were played by two videos each during an overlap: a layer, and the hidden standby for the cut. Three videos then decoded at once. The standby slot now shows the incoming clip from its start, so one video plays it all through and the cut changes nothing. `apps/web/e2e/alternating-scenes.e2e.ts` checks this, also across a pause. Frame times were not a usable measure on the shared test computer; the effect on the owner's computer is not measured.
- Unchanged: playback that starts, or a seek that lands, inside an overlap still uses two videos for the incoming clip until the cut.

## ADR-GC-02 — Directed one-shot videos, scene kit and headline fonts (2027-01-01)

- **Status:** Requested by owner (2027-01-01): better script, storyboard, visuals, motion and typography from a simple prompt. Extends [ADR-GC-01](#adr-gc-01--generated-clips-drawn-by-a-sandboxed-browser-owner-approved-2026-12-26).
- **Problem:** Two owner results (octopus, cat) had the same look: a headline on top, a whole flat animal centred on a gradient, a caption below. The guide asked for that: it fixed the art at y 22–64% between a headline and a caption, and its starter page was one centred group bobbing on a sine. It had no step for the script or shots, and titles had two text fonts and no headline font.
- **Decision:**
  - The playbook starts with a treatment. New guide topics `story` (one-sentence story, shapes, beats, script, editing checklist), `storyboard` (pictures for lines, one sheet with all shots) and `look` (light, colour, type, motion); `svg_scene` has a new example page, which the tests draw.
  - A scene kit that Kator adds to pages that call `kit.`, like the fonts. It is page code in the same sandbox, with no new dependency, permission or request.
  - `kit.ink`, flat illustration with sprayed shading, is the default 2D style in place of shapes that imitate photographs.
  - `kit.sculpt`, a small renderer in the same kit for 3D animation. By owner decision agents use it only when the user asks for 3D; 2D drawing stays the default. Photos found online (Openverse, Wikimedia Commons) were tried for the same purpose, were not reliable, and were removed before release.
  - Two headline fonts for titles, text masks and pages: `display` (Anton) and `editorial` (Playfair Display). Each has one weight in titles. Khmer text in them uses the bundled Khmer fonts.
  - By owner request a scene becomes two clips, background and subject, from one page with a marked subject. The subject is VP9 with transparency. `MediaAssetRecord.transparent` marks such files; they are previewed from the original and never through the H.264 proxy. As Kator then knows where the subject is, the edit lint warns when its edge runs through a title (`TITLE_OVER_SUBJECT`). On the third film below it named the three titles that were hard to read and none of the other four; its limits were set on that film.
  - `MIXED_FONT_FAMILIES` allows one text font with one headline font.
- **Limits:** A Kator version without these fonts cannot draw a title that uses them. Playfair Display has no `µ`; such a title is refused with a reason. Drawn scenes do not become photographs: real footage or pictures of the user still look more real.
- **Evidence:** Both topics were staged again by hand with the kit and fonts, in Kator's own clip and title renderers. Two real turns from the one-line prompts "make a video about octopuses" and "make a video about coffee" (Claude, medium effort) each ended in an edit that exported, in 11 and 14 minutes, without narration because that build had no speech engine. They were made before scenes had two layers. A third turn with them (octopuses again, 23 seconds of film) put the background and subject of all five shots on two tracks and ended in just under 10 minutes. A fourth turn (coffee, with a speech engine and six two-layer shots) did not finish: it hit the 15-minute limit with pictures and narration staged, but no titles, captions or sounds. A turn that starts on an empty timeline may now run for 30 minutes, and the guide asks for pictures and narration to be staged as soon as the last clip is made. A fifth turn with both changes (coffee, OpenCode with DeepSeek V4.1 Flash, medium effort) ended in just under 24 minutes with a 28-second film: six two-layer shots, narration, captions, titles and sounds. Its first edit was staged at 21 minutes. A sixth turn (coffee, same model) gave a 21-second film in 24 minutes, and a seventh (octopuses) a 25-second film in 21.5 minutes. The seventh copied its narration word for word from the example in the guide, so it says nothing about the story rules; it also left out captions, and one edit was refused because the guide gave `duckOthers` as `true`. The guide now forbids reusing its example and gives a number, and the lint names narration without captions (`NARRATION_WITHOUT_CAPTIONS`). An eighth turn (lighthouses, same model) wrote a story of its own with a turn in it and captioned every line: 31 seconds of film in 22 minutes. Two of its six shots hardly changed for four to six seconds, and both headlines and the only label were at the top left. `make_clip` now says in `notes`, for previews too, when nothing but a slow camera happens in a shot of 3 seconds or more. On those six shots and the three example scenes of the guide it named exactly those two; its limit was set on them. In a ninth turn (bees, same model, 23 seconds of film in 21 minutes) it named two shots: the first in its preview, which the agent then redrew so that the flower opens, and the fourth only once it was rendered, which the agent saw and left as it was. That film also drew a tomato flower with purple petals, and a title spoke against the voice; the guide now asks for a list of how a real thing looks before it is drawn, and for titles that agree with the voice and do not give the ending away. In a tenth turn (the human heart, same model, 26 seconds in 19 minutes) the agent listed the parts of a heart first, and drew its chambers, vessels and conduction path in about the right places. A stricter limit for previews, tried in that turn, named five of six shots, two of them wrongly, and the agent stopped heeding it. It was removed, and medium changes over a larger area now count as well.
  - **Time:** in the eighth and ninth turns about two thirds of 21 to 22 minutes was the agent writing and a quarter was waiting for clips to be drawn. A call that orders a clip now returns after 4 seconds at most, and the agent writes the next shot while Kator draws, two clips at once on larger computers (39 seconds instead of 69 for four short clips). Stopping the turn stops the drawing. The first turn with both (volcanoes, same model, 28 seconds of film in six two-layer shots) ended in 16 minutes: 4 for story, board and voice, 7 for the shots and 5 for assembly and checks. The next (northern lights, 23 seconds, six two-layer shots) took 22 minutes: about 4.5 were spent in tools, as with the volcanoes, and about 18 were the model writing, against 12. Drawing in the background removes the waiting, but the time of a film still depends mostly on how much the model writes and how fast it answers.
  - **Soft light and loudness:** the northern lights film showed glows as flat discs, and it, the heart and the volcano film were all near -26 LUFS. Kator now notes a large see-through disc of one colour whose blur is under a quarter of its radius (5 of the 6 pages of that film, none of the 23 of the four before it), and the guide gives a fading gradient instead. `make_speech` brings each line to about -16 LUFS, the level of the built-in music, with its peaks held down; the same film mixed again measured -16.7 LUFS instead of -25.8. Ducking in the guide went from 25 to 50, because the voice is louder. The next run of the same prompt drew soft auroras and voice lines of -16.0 to -16.3 LUFS, but reached the 30-minute limit before it had an edit.
  - **A turn that runs out of time:** Kator now keeps the work of a turn that makes a film from nothing and fails (not one the user stops). If the agent has staged no edit and the timeline is still empty, Kator stages the finished shots in the order they were begun, subjects above their backgrounds, with the largest batch of narration spread over them. It has no titles, captions or music, and lines made again later are not used. It is an ordinary edit for the user to accept: the editor applies no edit of a failed turn by itself. Results of `make_clip` also carry `time` when the agent should act on it: under 15 minutes left, order the remaining shots; under 9, stage what there is; and after 3 previews without an order, order the shot. Replayed on the files of the failed run, this gives all six shots with narration, 33.8 seconds.

## Amendment 2027-01-02 — Khmer subtitles that were cut off or hard to read

Owner report: Khmer subtitles always have bad quality and cut-off text. Each step was reproduced with real sentences; the causes were separate.

- **Transcript panel.** A line sat in a box of one row, so the rest of a long line was hidden. The box now grows with its text.
- **Model.** Khmer reached Krama only as `km` with Accurate. The panel opened on Fast, whose list had no Khmer, and the agent tool did not mention Khmer. Choosing Khmer now selects Krama at either speed, `km-KH`, `khm` and `Khmer` mean `km`, and the panel and the tool say that Khmer has to be chosen. Auto-detect still does not recognize Khmer.
- **Lost words.** Soft first and last words were dropped before recognition; see [the measurements](research/khmer-asr/krama-preview.md#quiet-words-at-the-edges-of-speech-2027-01-02).
- **Drawing (`kator-captions-v2`, every preset).** Transcript cues made for two wide lines did not fit a vertical stage, shrank to as little as 60% and left one word on a last line. Text that does not fit as typed is now broken again into even lines, at full size where three are enough; cues hold 40 clusters instead of 52. Words the dictionary cannot read whole (កោរព) are no longer divided between lines. Widths of two-part vowels were up to 28% too large. Khmer lines without a card stand 1.52 em apart (serif 1.58) instead of about 1.35, where subscripts touched the marks below them, and the `box` panel has room for the deepest subscripts. Captions in existing projects are drawn the new way; their text and times do not change.
- **Translation.** The prompt gives each subtitle a length that can be read in its time, says that sentences run over several subtitles, and shows each batch the four lines before it. This was not tried with a live provider.
- **Misheard words.** Krama now weighs how Khmer is spelled while it transcribes, with counts from Khmer Wikipedia that are built into the worker. It needs no extra step and sends nothing; see [the measurements](research/khmer-asr/krama-preview.md#spelling-2027-01-02). A "Check spelling" button that asked the AI provider was tried and dropped: slow, little better, and one more thing to do. The panel remembers the language chosen for speech, agents are told to correct misheard words before they use a transcript, and translation expects them.
- **Not established:** the quality of Khmer wording, by a Khmer reader. Recognition still makes mistakes in names, slang and rare words.
