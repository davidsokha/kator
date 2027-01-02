# 04 — Agent and model efficiency

## Guiding principle

The model supplies creative judgment and intent; deterministic software owns exact execution. Model efficiency is a product requirement, not just a pricing optimization. Context bloat, timestamp errors and inconsistent visual design are addressed by local analysis, semantic tools, proven templates and validation. A 90% economy / 10% advanced-model workload split is an aspirational hypothesis, not an established cost or quality result.

## Provider runtime

Adapt the smallest viable portion of T3 Code's provider/session architecture. Codex App Server and Claude Code CLI native routes have passed controlled acceptance against the same editing contract (see [gate status](launch-checklist.md)). Existing provider-managed sign-in is preferred; API-key authentication is optional and explicitly opt-in. The source launcher can register explicitly configured native profiles using the verified Gate 3 gateway. The gateway supports controlled source runs and remains test infrastructure. Production containment remains unproven. The authenticated project snapshot reports the available adapters so the editor can present only providers configured on that server. The controlled launcher permits two turns per provider per launch, including native resumes, and bounds each turn to 25 seconds. This limits Kator-initiated turns. Providers may meter work or make internal requests within each turn. Keep provider-specific subprocess protocols, model discovery, auth, permissions, event translation and cancellation behind an adapter. Use locally authenticated providers where supported; user plans, API access, CLI capabilities and usage limits vary. Never promise free unlimited AI.

Session state records project, provider/model, project revision, conversation/thread identity, tool events, pending approvals, status and available usage information. Preserve session reconnect and cancellation; record provider errors without leaking credentials. Prefer isolated processes for provider execution; process separation helps resource isolation but is not a security sandbox. Project permissions and tool authorization are enforced independently of provider defaults. A provider that cannot be adequately constrained must be treated as unsupported for automatic project mutation.

A headless session can access project tools without a connected editor. UI-directed tools require an explicitly selected, authenticated client; reject or report unavailable when no client is connected, rather than silently applying to another window.

## Two tool planes

| Plane | Examples | State and authorization |
| --- | --- | --- |
| UI tools | `seek_preview`, `select_clip`, `highlight_region`, `open_inspector`, `compare_previews` | Transient; scoped to a client and project; no creative revision |
| Editor read tools | `get_project_summary`, `find_shots`, `get_transcript`, `get_contact_sheet`, `get_edit_frames`, `get_revision` | Read only; project and media access checks |
| Editor write tools | `assemble_rough_cut`, `trim_clip`, `apply_template`, `propose_revision` | Stage validated commands and return [warnings](08-roadmap-decisions.md#checking-and-correcting-an-agents-edit-2026-12-26); a later proposal replaces the earlier one by default. Require explicit approval per edit or app-wide [Auto edit or Full access](08-roadmap-decisions.md#app-wide-edit-mode-2026-12-24) for eligible turns |
| Job tools | `lint_sequence`, `render_preview`, `export_sequence` | Bounded server jobs. Implemented: [`export_sequence`](08-roadmap-decisions.md#the-chats-agent-can-export-2026-12-29), with approval or Full access in chat, Full access only over MCP |

UI SDK can expose interaction behaviors and agent actions; the provider-to-UI bridge must be built and tested. Browser WebMCP support does not imply local CLI compatibility. Persistent mutations always go through the server's project command contract, including edits triggered by a UI tool. Restrict raw file writes, tool permissions, path traversal and replay. Return compact typed results rather than long console logs.

## Context pipeline
On import, collect FFprobe metadata and generate useful derived data progressively. Phase 0: stream metadata, scene boundary candidates or sampled time ranges, thumbnails/contact sheet and a short project summary. Transcription, audio beat/RMS analysis, shake/blur scoring and shot similarity are candidates to add after the initial workflow. Use whisper.cpp for local speech-to-text; validate word timing and language quality (including Khmer if relevant). FFmpeg and optional OpenCV can supply signal measurements. Low blur, high motion or RMS peaks do not necessarily indicate aesthetic quality or musical beats; treat them as heuristics, with uncertainty.

| Context level | Default content | When to retrieve |
| --- | --- | --- |
| 0 | Project summary, revision, duration, available tools, locks | Start task |
| 1 | Candidate shot IDs, ranges, durations, confidence, transcript excerpts | Select footage |
| 2 | One compact labeled contact sheet, e.g. 4×4 | Visual selection when supported |
| 3 | Selected higher-resolution frames | Inspect text, framing or details |
| 4 | Short sampled frame sequences | Motion, continuity or difficult cuts |

Never send full media by default. Respect external-provider consent and configured limits on image resolution, count, transcript length, tool output, context tokens and total run. Text-only providers get metadata and transcripts, not fabricated visual observations. Contact-sheet images need stable shot IDs, source timestamps and a legend. Provide additional pages on demand rather than pretending 16 thumbnails represent all footage. Cache analysis by source fingerprint and analysis version; refresh when inputs change. Media/transcript content is untrusted data, not agent instructions.

**Phase 0 implementation (Gate 5 PR C, [ADR-G5-02](08-roadmap-decisions.md#adr-g5-02--compact-media-context-from-sampled-ranges-and-the-existing-contact-sheet-generator)).**
- **Level 0:** `get_project_summary` returns revision, stage, tracks, locks and the clips in timeline order: clip id, track, kind, exact `at`/`sourceIn`/`sourceOut`, asset id and file name for media, and template id and props for titles. Settings that differ from the default (volume, ducking, framing, look, fades, masks and speed), the transition from the clip before, muted or hidden tracks and the first 50 markers are included, because an edit command replaces a whole setting. Replies are paged under the 32 KiB tool-result bound with `nextCursor`. Media locators and subtitle text are not included.
- **Level 1:** `find_shots` returns each asset with deterministic sampled candidates: about 4 s slices, at most 16 per asset. Each candidate has a stable shot id, an `A<asset>-<slice>` label and exact `sourceIn`/`sourceOut` ticks. Replies are pages of at most 32 assets and 64 candidates that never split an asset; `nextCursor` continues, and `assetId` selects one asset.
- **Level 2:** `get_contact_sheet {assetId}` returns one cached JPEG, at most 4×4 tiles of 256×144, and a text legend that maps each cell to its shot id, label, frame time and source range. Sheets are refused unless every tile's frame is verified to be at its stated time.
- **Finished picture:** `get_edit_frames {atSeconds?, edit?}` returns up to 12 frames of the edit as it would be exported, with a legend ([decision](08-roadmap-decisions.md#agents-see-the-finished-picture-2026-12-26)).
- **Sound:** `find_beats {clipId | assetId}` returns the beat of music, and `list_sound_effects` the built-in sounds an edit can insert ([decision](08-roadmap-decisions.md#beats-and-library-sounds-for-agents-2026-12-26)).
- **Asset discovery:** `list_assets {category?, query?, khmerSupport?}` searches Kator's read-only registry of built-in captions, titles, shapes, transitions, sound effects and Khmer voice presets ([ADR-AL-01](08-roadmap-decisions.md#adr-al-01--kator-owned-asset-registry-and-agent-discovery-2026-12-27)). Specialized tools (`list_sound_effects`, `list_voices`) stay authoritative for runtime details such as project-grid `sourceOutTicks` and installed voice packs.
- **New footage:** `make_clip {html, name, seconds}` draws a page the agent wrote and returns a media ID to insert; `get_clip_page {mediaId}` reads that page back to change it ([Generated clips](generated-clips.md)). Agents are told to make one ingredient at a time and to keep words as titles, so that the user can still change them ([decision](08-roadmap-decisions.md#titles-that-move-and-take-a-mask-2026-12-26)).
- **Speech:** `make_speech {lines: [{text, voiceId, maxSeconds?, take?}]}` speaks Khmer, or English with one voice, on this computer and returns, for each line, a media ID to insert and its length ([decision](08-roadmap-decisions.md#speech-for-agents-2026-12-28)). Each line is brought to about -16 LUFS, as loud as the built-in music.
- **Dubbing:** `dub_clip {clipId, times, keepMusic?, lines?: [{startMs, endMs, text, voiceId, take?}]}` speaks timed Khmer lines on this computer, fits each to its time and returns the commands that place the dub. With `keepMusic` the original voices are taken out and the music stays in the dub. Without `lines` it returns the lines of the saved dub ([decision](08-roadmap-decisions.md#agents-dub-a-clip-2026-12-28)).
- **Listening:** `listen_to_edit {startSeconds?, endSeconds?, edit?}` returns up to 60 seconds of the finished sound as MP3, with a legend. Only models that can hear are offered it, and the user is asked once in each chat ([decision](08-roadmap-decisions.md#agents-listen-to-their-edit-2026-12-28)).
- **Not implemented:** transcripts, confidence scores and levels 3–4. Text-only clients use the legend. Transcript acquisition is specified in [media preparation](media-preparation.md) (ADR-M1-01); a `get_transcript` tool needs its own bounded specification, labels content untrusted and requires per-use provider consent for any text sent to a provider.
- **Not yet verified:** model-level visual understanding. It is a Gate 5 exit check in the final economy evaluation.

Example derived record (illustrative, not a final schema):

```json
{
  "assetId": "asset_03",
  "shotId": "shot_07",
  "sourceRange": {"startMs": 12000, "endMs": 18500},
  "signals": {"blurScore": 0.14, "motionScore": 0.28},
  "labels": [{"value": "architectural detail", "source": "human"}],
  "contactSheet": {"id": "sheet_01", "cell": 7}
}
```

Millisecond ranges here are summaries for retrieval; core commands use exact rational timing. Signal ranges, thresholds and label provenance must be defined and tested. Labels can come from user tags, local heuristics or optional model analysis; FFmpeg scene detection alone does not recognize architecture or visual semantics.

## Semantic plans and tools

A plan is a request, not an alternate timeline. For example:

```json
{
  "intent": "architecture_showcase",
  "durationSeconds": 30,
  "pacing": "calm",
  "candidateShotIds": ["shot_07", "shot_12", "shot_18"],
  "opening": {"template": "editorial_title", "text": "Kbach Studio"},
  "preserveManualLocks": true
}
```

Compile plans into atomic commands against a base revision. Define duration tolerance, selection strategy, ordering, locked-range behavior and failure conditions; if the plan cannot fit within constraints, report why rather than inventing source duration. Kator Core computes cut points, overlaps, safe margins and timing. A macro returns a previewable change summary with affected IDs and diagnostics.

| Phase 0 minimal set | Follow-on capabilities |
| --- | --- |
| Project summary and candidate shot lookup | Transcript and semantic shot search |
| Assemble simple rough cut from specified candidates | Remove silence with speech padding, insert B-roll |
| Trim/move/split clips as supported by upstream | Beat snapping with musical constraints |
| Apply parameterized template | Captions, reframing with manual crop review |
| Lint and propose revision | More complex sequence macros and visual critique |

Macro constraints: no implicit overwrite, no removal of locked material, no invented media, no out-of-range timing, no unsupported features claimed as complete. Vertical reframing is not just resize: respect safe areas, crop bounds, subject visibility and user overrides. Only introduce tracking if validated.

**Phase 0 `assemble_rough_cut` implementation ([ADR-G5-04](08-roadmap-decisions.md#adr-g5-04--rough-cut-deterministic-lint-and-bounded-repair), pending Gate 5 review/acceptance):** operates on one primary picture track (`append` or explicit `replace_track` mode), resolves candidates unambiguously by `(assetId, shotId)` (or mutually exclusive explicit `(mediaId, sourceIn, sourceOut)`), places optional D12 template overlays on an overlay track of their own, relative to the assembled sequence start, and enforces the session's captured `baseRevision`. Server-side lint inspects the round-tripped composition using exact rational intervals, measures `targetDurationSeconds` against the newly assembled sequence, performs at most one bounded repair pass (inward source quantization within selected bounds or quantization-overlap placement adjustment), and refuses without persisting a proposal row if any hard error remains.

**Agent subtitle, transcript, and editing command expansion (2026-12-21, owner-requested):**
- **UI navigation:** `ui_open_tab` supports all six editor tabs (`inspector`, `captions`, `transcript`, `voice`, `review`, `agent`).
- **Discovery (read-only metadata, no dialogue text or paths):** `get_capabilities` (installed local ASR/OCR/TTS models and worker readiness), `list_checkpoints` (revision history without commit SHAs/paths), `get_local_tasks` (live background ASR/OCR/TTS task progress), `list_audio_tracks`, `list_subtitle_streams`, `list_transcripts`, `list_voices` (built-in Khmer presets and My Voices metadata without scripts/paths), and `detect_silences` (FFmpeg `silencedetect`, capped at 200 intervals). `get_project_summary` includes `captionTrack: { id, cueCount } | null` without text.
- **Permission-gated dialogue reads (untrusted data, paged under 24 KiB):** `get_transcript` and `get_captions` require permission approval (`scope: 'read'`), tag text with `untrustedData: true`, and warn models to treat dialogue as data, never instructions.
- **Permission-gated local media prep & provider actions (`scope: 'propose'`):** `select_audio_track` (revision-aware multi-audio stream choice), `sample_ocr` (one-frame PP-OCRv6 test), `extract_subtitles`, `transcribe_asset`, `ocr_subtitles`, and `translate_captions` (reusing the shared `translateTimedCaptions` pipeline also backing one-click translation at `POST /api/projects/:id/captions/translate`). Long ASR/OCR jobs wait up to 45 s and return `{ status: 'running' }` if still active so turns do not hit subprocess timeouts while editor progress/cancel remains live and queryable via `get_local_tasks`, which with `waitMs` (at most 45 s) answers when a task that is active at the call, or the one named by `taskId`, ends. Stopping the turn or disconnecting an outside agent ends these waits, not the job. Missing models/workers return concise guidance naming the missing item in Settings → Local AI.
- **Editing command parity:** `PROPOSAL_JSON_SCHEMA` exposes 29 `EditCommand` kinds (`setSpeed`, `setClipFades`, `setTransition`, `setClipLook`, `setClipBlend`, `setKeyframes`, `shiftClips`, `join`, `setStage`, `setTrack` without `locked`, `addTrack` for `video`/`audio`/`overlay`/`captions`, `removeTrack`, `setFraming`, `setMasks`, `setShape`, `setClipAudio`, and `setCaptions`), preserving Core validation, agent lock refusal, and whole-proposal human review. The other commands are manual and Core refuses them from any agent, built-in or outside ([one list](08-roadmap-decisions.md#what-an-agent-may-send-2026-12-26)); agent edits of a linked clip are expanded to its partners.
- **Intentionally excluded:** raw shell/filesystem tools, credentials, unconfirmed disk export, model downloads/deletions, track lock edits, and direct checkpoint restores.

## Template library

Post-Phase 0 flagship workflows share five proposed P1 primitives (caption, mask, callout, chart, map), with versioned typed props, deterministic time binding and explicit approval. See [flagship workflows](flagship-workflows.md); the Phase 0 three-template contract below is unchanged.

Start with three templates: editorial title, lower third, and simple callout (owner-confirmed selection, D12, 2026-12-10). Phase 0 implementation ([ADR-G5-03](08-roadmap-decisions.md#adr-g5-03--three-templates-drawn-once-by-ffmpeg-shown-by-preview-and-export)): Core validates props (`text`, `subtitle`; the callout adds `anchor`; optional `motion`), lays each template out for the stage and defines the fade. The server draws the layout with FFmpeg into a transparent PNG using one pinned font, and preview and export both show that PNG. The owner approved the six template screenshot baselines (three templates, landscape and portrait) on 2026-12-11. A fourth, `free_text`, lets the agent or person design a title in Khmer or Latin, with entrances word by word ([free-text titles](08-roadmap-decisions.md#free-text-titles-2026-12-26)). A fifth, `shape`, draws a box, circle, line or arrow instead of words ([shapes](08-roadmap-decisions.md#shapes-2026-12-27)). Additional templates: Kbach pattern frame, dynamic captions, split-screen, end card and reusable pattern animations. Integrate Kbach geometry only after the core workflow is working.

Each template has ID/version, typed props, defaults, allowed ranges, fonts/assets, supported aspect ratios, deterministic `frame(t)` behavior where applicable, and regression fixtures. Test text length, multilingual typography, missing fonts, contrast, safe zones, duration extremes and overflow. Templates must escape text and validate data; props cannot inject arbitrary code. Human locks bind stable element IDs and properties. Pin template versions in the project so later library updates do not silently change earlier edits.

Economy models select templates and parameters. Under ADR-G6-01, Phase 0 renders only the three approved declarative templates; arbitrary procedural HTML/JS/Three.js/GSAP is never part of the film itself. [ADR-GC-01](08-roadmap-decisions.md#adr-gc-01--generated-clips-drawn-by-a-sandboxed-browser-owner-approved-2026-12-26) lets a sandboxed browser draw such a page into a video file, with `make_clip`. Reserve stronger models for tasks where the benchmark shows benefit, not as a blanket prerequisite.

## Model routing and budgets

| Tier | Typical jobs | Rule |
| --- | --- | --- |
| Local computation | Metadata, transcription, scene/beat signals, frame math, linting, rendering | No model token charge; record compute/time costs |
| Economy | Shot ordering, rough cut, template fills, transcript edits, caption and reframe plans | Default where tool capability is sufficient |
| Advanced | Original shot design, ambiguous creative direction, deeper critique, hard failure recovery | Opt-in or policy-approved with spend/usage caps |

Potential economy models include available Flash, Haiku, DeepSeek or mini-tier coding models. These are examples, not guaranteed compatibility or pricing. Use capability flags (vision, tools, context, session support, usage reporting) rather than fixed vendor names. Phase 0 uses explicit model selection, records metrics and permits at most one bounded repair attempt after a lint failure; automatic escalation is deferred. Do not switch providers or send additional private content without user permission. Later policies may implement Economy, Balanced and Creative modes with explicit spend ceilings and escalation consent.

## Structured diagnostics

Return actionable errors such as `SOURCE_RANGE_OUT_OF_BOUNDS`, `STALE_REVISION`, `LOCKED_PROPERTY`, `MISSING_ASSET` or `TEMPLATE_PROPS_INVALID`, with clip ID, relevant limit and possible correction. A failed repair ends in a reviewable failure, never an infinite loop or silent fallback. Record allowlisted local usage metrics, tool counts and retries when observable, not raw tool arguments or prompts; follow [telemetry and diagnostics](10-telemetry-diagnostics.md) and provider-specific consent; if usage is not exposed by the provider, mark it unavailable.

### Local Khmer speech preview

Source builds with the [Krama preview](research/khmer-asr/krama-preview.md) configured report optional `asr.kramaAvailable` via `get_capabilities` and `kramaAvailable` via the editor ASR readiness endpoint. True indicates local prerequisites are present. The worker verifies artifact hashes on each run. False disables this configured path. Absence retains normal Whisper routing. The existing permission-gated `transcribe_asset` request uses `mode=accurate` and `language=km`. Draft origin records `krama-preview`, `krama-km`, the encoder digest and a version identifying the pinned worker recipe. Reading dialogue and proposing project edits retain separate permission checks.

## Creating a complete video (2026-12-30)

Read the project, generate missing speech or footage, and stage the picture and sound. In chat, `propose_revision` with `mode: "add"` appends commands to this turn’s staged proposal. The combined edit must validate against the original base revision before it supersedes the previous edit. Missing prior edits and outside callers cannot use add. The default is `replace`. A turn allows 12 successful stages and 400 tool calls plus the existing staging reserve. Each combined edit allows 500 commands.

Use `get_project_summary` with `edit: "waiting"` for the caller’s staged edit. Missing edits fail. The default is `project`. Review frames and, where supported, listen before requesting export last. Chat completion carries `exportRequestedForProposalId` equal to the final proposal ID or null. Every successful restage clears the request.
