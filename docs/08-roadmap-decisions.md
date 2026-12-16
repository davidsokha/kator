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

## Decision register

| ID | Status | Decision and rationale | Revisit trigger |
| --- | --- | --- | --- |
| D01 | Baseline | Kator: agent-native, local-first editing IDE; editable output and human control | Product validation disproves target workflow |
| D02 | Baseline | TypeScript/React for Phase 0; hybrid Rust infrastructure and TypeScript authority after Phase 0 ([ADR-D01](adr-d01-native-desktop.md)) | Packaging/security/performance evidence |
| D03 | Baseline | Tauri 2 + Node.js 22 sidecar for initial packaging after Phase 0; supersedes Electron ([ADR-D01](adr-d01-native-desktop.md)) | Packaging/security/performance evidence |
| D04 | Baseline | Four workspace packages during Phase 0 | Demonstrated extraction boundary |
| D05 | Baseline | T3 Code orchestration patterns/adapters, OpenFilm-compatible format, Kator-owned editor (ADR-G4-01) and FFmpeg export (ADR-G6-01), UI SDK interaction behaviors | Gate evidence on extraction, licensing or incompatibility |
| D06 | Baseline | `film.html` sole canonical composition; no second writable timeline; `@kator/core` owns exact rational `Time` across repeated edits and converts at OpenFilm's `<= 0.5 ms` `toFixed(3)` boundary ([ADR-G2-01](gate-2-evidence.md#4-narrow-architecture-decision-adr-g2-01-openfilm-findings-and-gate-2-acceptance)) | Sub-millisecond single-frame NTSC slip in real multi-clip edits; explicit migration ADR |
| D07 | Baseline | Human and agent persistent edits share server-validated commands | No bypass; contract may evolve |
| D08 | Baseline | UI tools transient; editor tools revisioned and headless-capable | No persistent mutation through an unvalidated UI path |
| D09 | Baseline | Shared read-only original media; Git tracks lightweight creative docs | Asset portability or recovery evidence |
| D10 | Baseline | Staged proposals, explicit review, stale rejection, override/lock protection | Refine merge UX, not integrity invariant |
| D11 | Baseline | Local analysis, semantic plans, parameterized templates and deterministic lint enable economy models | Benchmark tunes tools and context, not goal |
| D12 | Baseline | Three initial templates: editorial title, lower third, callout; owner confirmed the set on 2026-12-10 and approved the single-renderer design and one bundled font on 2026-12-11 ([ADR-G5-03](#adr-g5-03--three-templates-drawn-once-by-ffmpeg-shown-by-preview-and-export)); owner approved the six template screenshot baselines on 2026-12-11 | Gate 5 rendering and parameter fixtures |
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
| D26 | Baseline | Media preparation extends existing import, derived-cache, job-slot, caption-command and script-table paths. Source transcripts are derived analysis with an immutable acquired record and a separate human review overlay; they are never canonical composition ([ADR-M1-01](#adr-m1-01--media-preparation-and-source-transcripts-owner-approved-2026-12-14)) | A feature that needs writable timeline semantics in the transcript; storage lifecycle failures in M1-E |
| D27 | Baseline | M1 uses FFmpeg and TypeScript only. Local speech recognition and subtitle OCR are separate benchmark-gated research spikes with no dependency until a follow-on ADR; translation needs explicit per-use provider consent ([ADR-M1-01](#adr-m1-01--media-preparation-and-source-transcripts-owner-approved-2026-12-14)) | Research A/B evidence on license, egress, accuracy and reference-hardware cost |
| D28 | Baseline | Matroska (`.mkv`) video joins the supported media registry in a separate implementation PR before Trial 1A. Container support does not imply codec support: playback stays proxy-first, export stays on verified originals through FFmpeg, multi-audio sources need an explicit stored audio-stream choice, and AVI and MPEG-TS stay deferred ([ADR-M1-02](#adr-m1-02--matroska-mkv-import-owner-approved-2026-12-14)) | Real MKV evidence shows proxy timing, audio sync or export cannot meet the existing gates; Trial 1A footage needs another container |
| D29 | Baseline | Long-source preview readiness (owner-approved 2026-12-15): an opt-in extended derived-cache profile of 2 GiB on physical storage (the 512 MiB default is kept), an early capacity estimate, and a background proxy-preparation lifecycle with real progress, cancel and retry. Range-based proxies are deferred ([ADR-M1-03](#adr-m1-03--long-source-preview-readiness-owner-approved-2026-12-15)) | A real source that fits neither profile, an unloaded-machine build time that still blocks editing, or evidence that segmented proxies are needed for multi-hour footage |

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
- Owner decision on 2026-12-16: the per-provider "Allow" consent prompt is removed; sending is allowed by default. Choosing a provider and model is the opt-in, and the destination (messages, project details and requested contact sheets go to the selected CLI) is still named in the model picker and Settings → Providers. The editor sends `consentGranted: true` with the explicit start/resume request; the server contract and its refusal for `false` are unchanged, so tests and other clients still prove the boundary.
- Owner feedback on 2026-12-16 asked to upgrade the composer UI/UX using T3 Code's composer and model menu as visual reference: the composer is one rounded quiet surface with a ghost provider picker, model+reasoning chip and larger send control; the empty thread centers its heading, destination chip and suggestion rows.
- Later owner feedback on 2026-12-16 asked where model names and reasoning were, then approved adapting T3 Code's code and data. The server now sends `providerCatalog` in the project snapshot: Codex models, descriptions, default reasoning and supported reasoning levels come from the installed Codex App Server's own `model/list` response (`probeCodexModelCatalog`), and Claude's current model list plus effort levels come from T3 Code's `model-manifest.json` pinned at `36df167dc70d1d1d4291f111db0a580e71fbb278` (MIT notice preserved in `apps/server/src/agent/provider-catalog.ts` and `THIRD_PARTY_NOTICES.md`), filtered by the installed CLI version. Nothing is invented; arbitrary custom model names remain accepted through the custom field.
- The model picker is now a two-pane panel with search, a model row list with the selected check, a custom-model toggle, and a Reasoning pane listing the selected model's reported levels with the current one checked. The composer chip and empty-state meta show the actual model name and reasoning level (for example "GPT-6.3-Astra · Low"); selecting a model or reasoning level applies from the next message. Reasoning is persisted with the session (`reasoning_effort`), sent to Codex as `turn/start.effort` and Claude as `--effort`, and exposed in Settings → Providers. The mock provider keeps the fallback Provider default/custom picker.
- The chosen provider, model and reasoning per provider are kept as a local browser preference (`kator.agent.preferences`) so a page reload or Vite hot update does not reset them; invalid or unknown stored values fall back safely.
- Chat bubbles are kept per project in local storage (`kator.chat.history.<projectId>`, capped and validated on read) so reloads keep the conversation visible; the latest server session is reattached on project load for resume/proposal context. New chat clears the stored bubbles for that project; switching projects restores each project's own thread.
- Proposal preview stability (owner feedback that previewing a proposal was glitchy): entering or leaving the After preview pauses playback, clamps the playhead to the preview duration and forces one clean seek instead of carrying a playing video across changed clip maps; drafts are cleared on preview switch and the proposed view receives the snapshot's template props. The timeline fits the proposed duration while previewing and restores the previous zoom when leaving, so a short proposed cut is not a tiny cluster at the old long-sequence zoom.
- Replies offer a copy action that confirms "Copied", or says "Copy failed" when the clipboard is unavailable.
- Not taken: model catalog discovery, provider installation/authentication status, per-model options, queued or steered messages, and provider handoff budgets. Kator keeps one explicit model string per provider and no automatic provider or model escalation.

**Local signed-in providers by default (2026-12-16):** owner feedback after “No agent providers available” that agent setup was far more complicated than T3 Code's, where an installed, signed-in agent simply works.
- Cause: `pnpm kator` registered providers only through `launcherProviderOptions()`, which required `KATOR_LIVE_PROVIDER_CONSENT=1` and a verified Docker gateway (network, image, profile volumes), even though Docker is test infrastructure (ADR-G3-01). An installed, signed-in Claude Code or Codex CLI therefore never appeared. T3 Code's provider detection and own-sign-in model was the interaction reference; no code was copied.
- When `KATOR_LIVE_PROVIDER_CONSENT` is unset, the launcher now detects signed-in Claude Code (`~/.claude/.credentials.json` or `CLAUDE_CONFIG_DIR`) and Codex (`~/.codex/auth.json` or `CODEX_HOME`) CLIs on `PATH` (or `KATOR_CLAUDE_BINARY`/`KATOR_CODEX_BINARY`) and registers only those it can run. Providers still come from the server's list; no model catalog or capability is fabricated.
- They run on Linux inside the existing bubblewrap sandbox with the provider's own profile directory mounted writable into the sandbox home, so native resume works and Kator never reads or forwards credentials or API keys. The scoped Kator tool policy is unchanged; Kator still blocks provider built-in tools. The consent prompt was removed separately by owner decision on 2026-12-16 (see the provider/model note above). Network egress is not restricted in this local mode; that is the explicit tradeoff, and production containment and provider terms remain release blockers.
- The Docker gateway path is unchanged when `KATOR_LIVE_PROVIDER_CONSENT=1`; gateway settings without that consent are refused rather than silently using local profiles. `KATOR_LIVE_PROVIDER_CONSENT=0` or `KATOR_LOCAL_PROVIDERS=0` disables local providers. Without bubblewrap, a signed-in profile, or a matching CLI, the launcher stays offline and the editor explains that no signed-in CLI is available.
- The model is optional for live providers: a blank model omits the CLI model flag/parameter, and the composer, Settings and empty-state meta say "Default model". An explicit model still takes effect from the next message and is remembered per provider.

**Settings splits connections from agent choices (2026-12-16):** owner feedback that the server connection and the agent/provider choice were mixed in one form, and that the connection should never be a user chore.
- The connection was already automatic: the packaged server serves the bootstrap connection, and the Vite dev server serves `/__kator-dev-server/connection.json` from the machine-local state folder. The UI nevertheless asked for a Server URL, Project ID and capability token, with Apply and Discard, which could only contradict the connection the app already held. That form, its draft state, its loopback validation and its per-provider unsaved model drafts are removed. Opening a project through the library is the only way the connection changes.
- Settings now groups its navigation as Preferences › General, Connections › Server and Agents › Providers, the same separation T3 Code uses for sharing/access versus providers. The Server page is read-only: a status (Connected, No project open, or Not connected), the address in use, and plain guidance to reopen or restart. It has no inputs.
- The Providers page applies immediately, calling the same handler as the chat composer, so the two cannot disagree. It still names where each provider sends data, and it is disabled with a stated reason while a turn, pending edits, an export, an import or unreconciled recovery is in progress.
- The chat composer is only present when a project and a provider are available. With no project open the panel shows one heading and one sentence instead of a second, dead input; with no provider it names the reason and links to Settings → Providers. The send control sits at the trailing edge, so it never floats alone at the left of an empty box.
- The chat no longer offers a connection button in its header or its empty state; with no project open it says to open or create one. The chat is ready whenever a project snapshot is loaded.
- Not taken: editable connection settings, multiple server profiles, and connection health checks. A connection is established by the app, not configured by the person.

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
- **Tools.** `ui_seek {seconds}`, `ui_select_clip {clipId|null}`, `ui_select_media {mediaId|null}` and `ui_open_tab {tab}` form a strict allowlist. There is no JavaScript, no DOM selectors and no generic UI SDK `act`/`query`. The server rejects unknown clips and media before delivery. The browser checks the command shape, window, project and expiry again before running anything. The browser handlers only move the playhead, change the selection or open a panel tab, so the transport gives the agent no editing authority.
- **Lifecycle** (`apps/server/src/agent/ui-client-hub.ts`):
  - Each command has a unique id, is delivered at most once and has a 5 s deadline.
  - Each window may have at most 8 commands outstanding, and at most 32 windows may be registered.
  - A late, duplicate, unknown or cross-window result is refused (`UI_COMMAND_REJECTED`).
  - A window that has not polled for 35 s expires. Its pending commands resolve as `UNAVAILABLE`.
  - If the same id registers again for another project, the pending commands for the previous project are invalidated.
  - Re-registering after expiry starts empty, so nothing is replayed or sent to another window.
  - Shutdown ends held polls and resolves pending commands as `UNAVAILABLE` before the HTTP server closes.
- **Persistence.** None: the transport adds no SQLite tables, revisions, proposals or durable queue. The existing session event log still records `tool.called` with the tool name only, as it does for every agent tool.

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
