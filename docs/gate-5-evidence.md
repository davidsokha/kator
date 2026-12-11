# Gate 5 — Shared editing and economy workflow evidence

Status: **accepted by owner David Sokha on 2026-12-11** (PR #47 approved at `52e8ff8`; closure evidence merged at `eec5f10`; [#6](https://github.com/davidsokha/kator/issues/6)). PR A (#33), PR B (#35), PR C (#40), PR D (#41), PR E (#42), PR F (#43, 31 approved baselines), PR G (#44, bounded local diagnostics and offline economy evaluation under ADR-G5-06), and PR #45/#46 (frozen Gate 5 exit evaluation harness and plan) are merged. The owner-authorized six-turn live economy evaluation passed `6/6` at `f3f8347` ([codex-live-eval.json](evidence/gate-5/codex-live-eval.json), [claude-live-eval.json](evidence/gate-5/claude-live-eval.json)). Gate 4 remains frozen and its 24 approved baseline files are unchanged.

## Scope and decision

Base: `81ba6fd` (accepted Gate 4 documentation closure). [ADR-G5-01](08-roadmap-decisions.md#adr-g5-01--insert-and-remove-through-the-shared-editing-contract) records the owner's 2026-12-10 direction. Insert/remove extend the existing compiler, human-edit queue and agent proposal schema. They add no package, persistent timeline, provider SDK or network request.

Acceptance checks for PR A:

- Registered media insertion with explicit ID, track, placement and source range; video/still and audio track restrictions.
- Non-ripple removal, unchanged other clip positions, refusal of all property/element and track locks.
- Shared human/agent validation, whole-batch refusal, stale revision and duplicate-request safety.
- Staging/rejection leave accepted state unchanged; approval, restart and checkpoint restore retain stable IDs and original bytes.
- Delete, media drag/drop and keyboard insertion use the existing revision-aware editor queue.
- Existing visual baselines remain unchanged; new visual baselines are not approved by this work.

## Verification record

Tested implementation: `29d3340`; final browser-readiness correction and test tree: `8f798f84fc362a933127c3730e85e50ed0ac7bd4`. Environment: Linux x64, Node `22.23.2`, pnpm `11.20.0`; browser/FFmpeg/font checks use the existing pinned Playwright harness. Routine tests use synthetic local media and mock providers only; no live provider call, new consent or usage budget is assumed.

| Command | Outcome |
| --- | --- |
| `pnpm check:baseline` | Passed |
| `pnpm fmt:check` | Passed |
| `pnpm typecheck` | Passed |
| `pnpm build` | Passed; existing web bundle-size warning |
| `pnpm --filter @kator/contracts test` | 1 passed |
| `pnpm --filter @kator/core test` | 47 passed |
| `pnpm --filter @kator/server test` | 102 passed, 5 live-provider tests skipped on final rerun |
| `pnpm --filter @kator/web test` | 132 passed; manifest matches 24 baseline files |
| `pnpm --filter @kator/web baselines:check` | Passed; 24 approved files unchanged |
| `pnpm --filter @kator/web test:e2e` | Final full run: 34 passed, 1 failed on Chromium `net::ERR_NETWORK_CHANGED` during compact agent session start; targeted rerun passed (1/1) |

The first browser run passed 30/34 and failed four existing cases: two locked-track assertions read the server revision before optimistic changes committed, and two missing-media screenshots captured different filmstrip geometry before asynchronous media drawing settled. `728fa5f` changes only test readiness: poll the server revision and wait for synthetic video sprites, which load through `Image()` outside `document.images`. The next full run passed 33/35 (including the new foreign-drop/cancel check); locked-track cases passed, but both missing-media cases still differed. Traces showed waveform arrival changes the filmstrip's available height. `8f798f8` also waits for the known audible fixture's waveform; both missing-media cases then passed in a focused rerun (`pnpm --filter @kator/web exec playwright test visual.e2e.ts --grep 'missing media'`). The final full run at `8f798f8` passed 34/35, including all locked/missing-media cases. Its compact agent-error case failed before the intended error state because the session POST returned Chromium `net::ERR_NETWORK_CHANGED`; the trace's network failure is distinct from a model/tool failure. `pnpm --filter @kator/web exec playwright test visual.e2e.ts --grep 'agent panel compact.*agent error'` then passed 1/1. Thus all 35 cases passed across the final full run and this focused rerun; a single uninterrupted 35/35 pass is not claimed. No screenshot pixels, comparison tolerances, production waveform or filmstrip code were changed.

During development, test helper mistakes (wrong reopen signature and treating a keyed fixture result as an array) were fixed. A concurrent server/web run reproduced two five-second `media-proxy.test.ts` timeouts, followed by a cleanup-related ENOENT from its unfinished HTTP request. This is a failed run, not a pass. The previously recorded Gate 6 timeout issue is not fixed here and performance thresholds/timeouts are unchanged.

## Limits and review gaps

- Deletion undo uses the existing whole-checkpoint restoration fallback, with a check on the active revision. When a later edit still changes the project state, the UI refuses automatic restoration and leaves the checkpoint available in Review. A verified local inverse can return the project to the expected state under a new revision. Insertion undo is clip-scoped. This is documented in the README and ADR. Selective restoration of arbitrary attributes/procedural clips is deferred.
- Existing implicit track/media-kind conventions are shared between UI projection and core. Explicit persisted kind metadata is not introduced. Unusual imported codecs/track IDs remain subject to those conventions.
- Placement uses the full registered duration where it fits the persisted format and a whole-frame endpoint within the source otherwise. Overlaps are permitted; no snapping or ripple is introduced.
- Existing compact/standard/full-HD fixtures protect the accepted shell. The transient drop outline and new inserted/deleted states have no new owner-approved screenshot baselines; behavioral browser checks cover the interactions. New visual baseline approval is not claimed.
- Provider registration, actual Codex/Claude execution through `pnpm kator`, context/contact sheets, distinct templates, rough cut/lint/repair, expanded proposal review, diagnostics export and consented economy evaluation remain outstanding.
- Import into existing projects remains unsupported; integrated editor export remains mandatory Gate 6 work. No production or gate acceptance is implied.

## PR A review fixes

Tested code: `7be5e1da302b20609cb1bf0ba9e8dabb5d089471`. Regression coverage verifies that serialized insertion ranges which collapse or overrun are refused, that invalid insertion leaves canonical state and revision intact, and that media with misleading filenames or ALAC audio goes on the track used by the import policy. App tests hold a prior move while Delete is queued and verify that Undo keeps the accepted move. The real browser and server also verify that Delete undo refuses to roll back a later edit.

- `pnpm check:baseline`, `pnpm fmt:check`, `pnpm typecheck`, and `pnpm build` passed.
- `pnpm --filter @kator/contracts test`, `pnpm --filter @kator/core test`, `pnpm --filter @kator/server test`, and `pnpm --filter @kator/web test` passed with 285 tests total and five live-provider tests skipped. The web check verified all 24 approved screenshot files.
- `pnpm --filter @kator/web exec playwright test interaction.e2e.ts --grep 'insert and remove|foreign media'` passed all four cases. This follow-up used the focused interaction suite. The preceding full browser results above remain associated with their original commit.

## Sequential undo and redo review

Tested tree: `1920eec65d89ed4df1e91f6b12e2eae2d8b7842b`. A confirmed local command inverse can establish that a new revision represents an earlier history state. The inverse must start from the recorded state and reproduce the accepted composition and project metadata, including locks and media references. The checkpoint restore still uses the actual active revision for the server's compare-and-restore guard. An external revision breaks the chain.

- Formatting, type checking, build and the documentation baseline passed for the implementation at `93a78df`. The follow-up changes only the browser fixture's nudge direction.
- `pnpm --filter @kator/web test` passed 138 tests and verified all 24 baseline files. Tests cover Delete followed by a move or trim, repeated undo and redo, and an external edit followed by local command undo.
- The first browser run was stopped after the new test tried to move into an adjacent clip and the editor correctly refused. The corrected test moves into the gap and passed `pnpm --filter @kator/web exec playwright test interaction.e2e.ts --grep 'undo and redo cross'`.
- The final full run of `pnpm --filter @kator/web test:e2e` passed all 37 Chromium cases in 3.0 minutes, including undo and redo across deletion, move, and trim and rejection after another client edits. The manifest matched all 24 approved baselines. No screenshot or comparison tolerance changed.

## PR B — Source launcher provider integration

Tested implementation: `3f48b73dd90a5736e3fb327d1c37a9fa2dcf9d11`, based on `55dc66c`. The source launcher registers the configured Codex and Claude native profiles after explicit runtime opt-in and verification of the existing Gate 3 gateway. The adapter rechecks that boundary per turn, and the application still requires session consent and separate permission to stage a proposal. The shared tool catalog exposes the active revision to both providers without transmitting checkpoint history. Shutdown cancels active sessions before closing the project store.

- `pnpm check:baseline`, `pnpm fmt:check`, `pnpm typecheck`, `pnpm build` and `node --check tests/gate-3-harness/verify-restricted-egress.mjs` passed.
- `pnpm --filter @kator/server test` passed 110 tests with five live-provider tests skipped. Hermetic provider fixtures used the application HTTP routes for consent, permission, proposal approval and cancellation, and verified discovery and successful revision reads in both native tool protocols. Startup policy tests cover provider selection, unconfigured startup, separate profiles and gateway refusal.
- A local smoke using `node apps/server/dist/kator.js` and FFmpeg-generated synthetic media opened a new project, refused both provider sessions with no profiles configured, and removed the connection file on shutdown. Opt-in without profile configuration failed before project creation.
- The Docker gateway image was absent on this machine. The configured gateway-to-launcher path was not exercised end to end, and no authentication, network containment or live inference result is claimed for this commit. A live run still needs consent and a bounded usage decision. Existing Gate 3 evidence covers the earlier isolated acceptance harness.

### PR B review follow-up

Tested implementation: `25dbec44807aca845aaf4046d91c1bd2e444970d`. The controlled source launcher limits each provider to two Kator turns per launch, including resume, and restores the 25-second execution timeout. The authenticated project snapshot supplies the provider list. Normal manual editing exposes no agent provider, while the test launcher can still advertise its registered mock.

- `pnpm check:baseline`, `pnpm fmt:check`, `pnpm typecheck` and `pnpm build` passed.
- `pnpm --filter @kator/server test` passed 110 tests with five live tests skipped. Both hermetic native protocol fixtures delivered a seek to the bound editor client, kept the project revision unchanged through staging, and rejected a third turn via both start and resume.
- `pnpm --filter @kator/web test` passed 140 tests. The built default launcher smoke also verified an empty provider list in the authenticated snapshot of a synthetic project.
- The bounded authenticated acceptance uses the previously selected models and efforts. The harness checks UI command delivery through an authenticated HTTP editor client, exact proposal approval, native resume, turn-limit refusal, source hash and shutdown. The interactive launcher checklist covers the real browser playhead. Neither authenticated path was run in this follow-up.
- `pnpm --filter @kator/web test:e2e` passed all 37 Chromium cases against the 24 approved baselines. The provider selection change required no screenshot or tolerance updates.

### PR B bounded authenticated acceptance

Tested implementation: `5f1510e79329e266bd4b3d23570013f23552a84b`, run on 2026-12-10 with the owner's authorization for four provider turns in total. The run used `pnpm kator` through `tests/gate-3-harness/verify-restricted-egress.mjs --native-app=codex,claude --launch-kator`, with the existing native sign-in profiles and no API keys. Models were `gpt-6.2-sol` at low effort and `claude-opus-5-5` at medium. Each turn had a 25-second timeout. Media was one synthetic 4-second clip generated by ffmpeg. Kator made no automatic retries or model fallbacks.

| Check | Result |
| --- | --- |
| Gateway allow and deny rules, before each launch | Passed: the two provider API hosts were reachable (unauthenticated `401`); an unlisted proxy target got `403`; direct public IPv4 and IPv6 were refused; the host gateway timed out |
| Codex turn 1: `get_revision`, then `ui_seek` in the real browser, then a staged trim | Passed: the browser playhead moved to `00:00:01.000` while the project stayed at `rev-0001`; the proposal waited for explicit permission and approval |
| Approval in the browser | Passed: `rev-0002` |
| Codex turn 2: native resume | Passed: started, resumed and two completed turns; `get_revision` only |
| Codex third turn | Refused before execution (`PERMISSION_DENIED`, turn limit) |
| Claude turn 1: `get_revision`, `ui_seek` in the real browser, then a staged trim | Passed: the browser playhead moved to `00:00:02.000`; the proposal staged against `rev-0002` |
| Claude turn 2: native resume | Passed in 4.5 s; `get_revision` only |
| Approval of Claude's proposal in the browser | Passed: `rev-0003` |
| Original media | Unchanged: SHA-256 matches the recorded value after both launches |
| Project history | `rev-0001`, `rev-0002`, `rev-0003` in Git; working tree clean; recovery journal committed |
| Clean shutdown (SIGTERM, as Ctrl+C) | Passed on the second launch: launcher and harness exited in 635 ms with code 0; connection file removed; gateway container and networks removed |

**Interruption.** The first launch ended part-way through. The agent running the acceptance hit its own usage limit, which killed the launcher during the Claude turn-2 setup. No project or media damage followed: the project was clean at `rev-0002`, the recovery journal was committed and the original matched its hash. The killed run left its connection file, its gateway and client containers and two Docker networks behind; these were removed by hand. The owner then authorized one relaunch to send only the fourth and final turn. Because the turn budget is held in memory, the relaunch reset the per-process count. So the third-turn refusal was verified live for Codex only. For Claude it is covered by the offline fixtures. No turn beyond the four authorized was sent.

**Not established here:** production containment, a vendor billing cap (the turn limit resets on launcher restart), economy-model task success, and UI tools other than `ui_seek` with real providers.

## PR C — Compact media context

Tested implementation: `696521ab53c193a853cf91bb70c6beb73628874f`, based on `4117954` (PR B merge). Decision and limits: [ADR-G5-02](08-roadmap-decisions.md#adr-g5-02--compact-media-context-from-sampled-ranges-and-the-existing-contact-sheet-generator). Environment: Linux x64, Node `22.23.2`, pnpm `11.20.0`, FFmpeg `8.0.1`. All tests use synthetic lavfi media and fixtures; no provider was called and no new dependency, worker or persistent record was added.

**What changed**

- `find_shots` returns deterministic sampled candidates per asset: shot id, label, `sourceIn`/`sourceOut` ticks, seconds and the frame shown. It takes an optional `assetId`. It no longer returns the asset hash or `readOnly`.
- `get_contact_sheet {assetId}` is new and read only. Like every Kator tool, it is on the router allowlist and offered to both providers.
- `MediaProxyManager` can tile explicit frame indices as well as fixed intervals. One manager per open project serves both the editor routes and the agent tool. The editor's scrubbing sheet keeps its cache key and output.
- Claude receives an MCP `image` block; Codex receives an `inputImage` `data:` URL.

**Codex reply format.** The installed Codex `0.175.0` App Server schema (`codex app-server generate-json-schema`) lists `inputImage {imageUrl}` as a dynamic tool content item. Upstream `rust-v0.175.0` `codex-rs/tools/src/tool_output.rs` (`content_items_to_code_mode_result`) shows how code mode handles it. Code mode applies to `gpt-6.2-sol`: text and image items reach the model's script as one newline-joined string. The tool description therefore tells the model to pass the `data:` line to `image(...)`.

| Check | Outcome |
| --- | --- |
| `pnpm check:baseline`, `pnpm fmt:check`, `pnpm typecheck`, `pnpm build` | Passed |
| `pnpm --filter @kator/contracts test` / `@kator/core test` | 1 / 48 passed |
| `pnpm --filter @kator/web test` | 140 passed; manifest matches 24 baseline files |
| `pnpm --filter @kator/server test` | 121 passed, 5 live tests skipped, in two of three runs. The third timed out one existing Gate 6 test (see below). |
| `pnpm --filter @kator/web test:e2e` | 37 passed (3.6 min) against the 24 approved baselines |

**New tests (`apps/server/src/agent/media-context.test.ts`, 8 cases)**

- **Determinism and stable ids.** The same input gives the same reply. Ranges are contiguous whole ticks. A new fingerprint gives new ids, and asset order changes only labels.
- **Bounds.** At most 16 candidates per asset and 64 per reply, with truncation and an `assetId` hint; the text reply is under 32 KiB. Stills, audio and two-frame assets are handled.
- **Missing media.** Missing originals are listed as unavailable with no candidates. Unknown ids, audio, missing originals and sheets over 384 KiB are refused.
- **Provider delivery.** The Codex `inputImage` reply and the Claude MCP `image` reply carry the image itself; tool arguments pass through; the image stays out of the text; oversized `find_shots` text is refused.
- **Real FFmpeg through the scoped router.** A JPEG of 768×144 for three candidates, with legend ids matching `find_shots` and no file paths. The second call is served from the cache: same single file, unchanged mtime. The original's SHA-256 is unchanged.
- **Cache invalidation and isolation.** An original changed on disk before any sheet exists is refused with `ASSET_FINGERPRINT_MISMATCH` and nothing is published. A re-import fingerprint gets its own sheet and ids. Each project has its own manager and cache. A deleted original is reported unavailable and refused.

The Codex and Claude native-protocol fixtures (`gate3-providers.test.ts`) list the new tool in both catalogs.

**Gate 6 timing.** This machine was shared with other work (load average 10–15 on 12 cores). `media-proxy.test.ts > generates and ffprobe-validates a 540p short-GOP proxy…` took 3.7–4.2 s against its 5 s default on `4117954`, and 4.3–4.8 s with this branch's extra real-FFmpeg file running in parallel. It timed out in one of three server runs. Running the full workspace `pnpm test` concurrently, the base commit itself failed 1–3 of these Gate 6 tests in each of four runs, and this branch failed 2–3 in each of four runs. These are recorded as failed runs, not passes. The new FFmpeg tests encode their media once and use 320×180 sources to limit contention. Gate 6 tests, timeouts and thresholds are unchanged.

**Not established**

- Live behaviour: whether Claude Code and Codex, including `gpt-6.2-sol` code mode, show the sheet to the model, and what it costs in tokens. This needs a separately authorized live run.
- Burned-in labels: the legend carries them instead.
- Paging, confidence scores, transcripts and levels 3–4 of the context table.
- Frame accuracy for variable-frame-rate sources.

### PR C review fixes

Tested implementation: `3a2fcd95c157318b6de287e75e9bf112a076e550`. The owner's review of `5450f7f` asked for four changes, and each is fixed below. No new dependency, analysis subsystem or provider call was added, and Gate 6 tests and thresholds are unchanged.

- **P1 — frames and their times.**
  - A video sheet is now made only after three checks:
    - The source passes the existing proxy timing screen (`assertSupportedSourceTiming`: constant frame rate, zero start).
    - The stream rate equals the registered rate.
    - Every requested frame index is inside the video stream's own duration.
  - Otherwise `get_contact_sheet` fails with `INVALID_TIME_BASE` and nothing is cached; candidate ranges are still listed.
  - New real-FFmpeg fixtures cover variable frame rate, 8 s of audio over a 4 s video, and a mismatched registered rate. A direct probe of the generator on equivalent files returned `UNSUPPORTED_VFR_TIMING`, `FRAME_OUTSIDE_VIDEO_STREAM` and `FRAME_RATE_MISMATCH`.
- **P2 — still detection.** Stills, video and audio are classified with `inferMediaKind`. A real 1 fps MP4 (`1/1` timebase) gets two 4 s candidates and a two-tile sheet with frames at 2 s and 6 s.
- **P2 — asset discovery.** `find_shots` returns pages of at most 32 assets and 64 candidates and never splits an asset, with a numeric `nextCursor`. A 200-asset fixture is fully reachable in 7 pages, each under the 32 KiB text bound. Invalid cursors are refused.
- **P2 — wording and consent.**
  - The Codex and Claude consent text now discloses that contact sheets of still frames sampled from the footage may be sent. A web test checks this.
  - README, spec and ADR-G5-02 state that labels are in a text legend, list the refused sources, and record model-level visual understanding as unverified. That check is a Gate 5 exit requirement, deferred to the final economy evaluation.

| Check | Outcome |
| --- | --- |
| `pnpm check:baseline`, `pnpm fmt:check`, `pnpm typecheck`, `pnpm build` | Passed |
| `pnpm --filter @kator/contracts test` / `@kator/core test` | 1 / 48 passed |
| `pnpm --filter @kator/web test` | 140 passed; manifest matches 24 baseline files |
| `pnpm --filter @kator/server test` | 123 passed, 5 live tests skipped, in each of three runs (load average 6–9) |
| `pnpm --filter @kator/web test:e2e` | 37 passed (3.1 min) against the 24 approved baselines |

`apps/server/src/agent/media-context.test.ts` now has 10 cases. The Gate 6 `media-proxy.test.ts` timing issue remains a separate follow-up; it did not recur in these three runs on a less loaded machine.

**Not established:**

- Whether either provider's model correctly uses the sheet.
- Sheets for WebM or Matroska sources without a video stream duration (refused).
- Frame-accurate sampling for variable-frame-rate sources (refused).

### PR C re-review fix — decoded frame timestamps

Tested implementation: `dbfe9e627f7a2a90b4f53c9214618486463c90ba`. The owner's re-review of `0f10b22` found that the timing screen is only a heuristic.

**Reproduction.** An 8 s, 30 fps synthetic video with frame 45 dropped and its original timestamps kept reports `r_frame_rate=30/1` and `avg_frame_rate=239/8`. That is inside the 2% screen, and import registers it at 239/8. Under FFmpeg 8.0.1 the selected frames 59 and 179 decode at 2.000 s and 6.000 s. The legend states 1.975 s and 5.992 s.

**Fix, all inside the existing generator.**
- **Logging:** for video sheets, FFmpeg's built-in `showinfo` filter runs after `select` in the same command and logs each selected frame's decoded timestamp before tiling. Kator keeps at most 256 KiB of that output.
- **Check:** `assertSelectedFrameTimes` publishes the sheet only if exactly the requested frames arrive, in order, and each is less than half a frame period from `index / registered rate`. Otherwise it throws `FRAME_TIME_MISMATCH`, which the tool reports as `INVALID_TIME_BASE`.
- **Cache:** agent sheets move to the `frames-v2` cache profile, so older sheets are never reused.
- **Unchanged:** the proxy timing screen, the editor scrubbing sheet and Gate 6 tests.

**Regression coverage**
- A unit test of the parser and tolerance covers exact, within-rounding, the dropped-frame case, offsets beyond tolerance, and missing, extra and absent log lines.
- A real-FFmpeg fixture of the dropped-frame video:
  - passes `assertSupportedSourceTiming` and is registered at 239/8;
  - is refused with `INVALID_TIME_BASE`;
  - leaves a planted sheet at its previous `frames-v1` key unread and unchanged.
- A direct generator probe returned `FRAME_TIME_MISMATCH` for this video, while a 30 fps video and a 1 fps video still produced sheets.

| Check | Outcome |
| --- | --- |
| `pnpm check:baseline`, `pnpm fmt:check`, `pnpm typecheck`, `pnpm build` | Passed |
| `pnpm --filter @kator/contracts test` / `@kator/core test` | 1 / 48 passed |
| `pnpm --filter @kator/web test` | 140 passed; manifest matches 24 baseline files |
| `pnpm --filter @kator/server test` | 124 passed, 5 live tests skipped, in each of three runs |
| `pnpm --filter @kator/web test:e2e` | 37 passed (3.4 min) against the 24 approved baselines |

## PR D — Three templates in preview and export

Tested implementation: `09c24eb`, on `main` at `6c4be64`. Owner approvals (2026-12-11): one shared PNG renderer, one bundled pinned Inter font, and template-only changes to the frozen preview and exporter. Decision: [ADR-G5-03](08-roadmap-decisions.md#adr-g5-03--three-templates-drawn-once-by-ffmpeg-shown-by-preview-and-export).

**What changed**
- **Core:** per-template v1 schemas, stage-adaptive layouts, font coverage, the fade and declarative shot files (`templates.ts`), plus the generated width table of the pinned font (`template-font.ts`). `applyTemplate` validates props and fits the layout to the current stage before it is accepted.
- **Server:** `MediaProxyManager.ensureTemplateRaster` (existing cache, slot, budget, cancellation and atomic publication), the FFmpeg job builder and `drawtext` check (`templates/template-raster.ts`), the shot reader (`templates/template-clips.ts`), the authenticated preview route and template layers in the exporter.
- **Web:** the template layer of the preview monitor (`template-overlay.tsx`). Template clips are excluded from media playback.
- **Font:** `apps/server/assets/fonts/Inter-SemiBold.ttf` from the official Inter 4.1 release, unmodified. The file's SHA-256 is `78a843fade9d4612a5567302fb595b56976eb5fcebf4fea5a5912d638bafcde3`; the release archive's is `9883fdd4…756b11e`. Its OFL-1.1 text is bundled.

**Acceptance checks (all automated, offline)**

| Requirement | Evidence |
| --- | --- |
| Three distinct templates, validated parameters | Core tests: distinct placement and hierarchy; refusal of unknown keys, wrong types, unsafe markup, overlong text, Khmer, emoji, control characters and version 2; old first-version shot files still read |
| Real transparent PNGs at 1920×1080, 1080×1920 and 640×360 | Real FFmpeg: 9 RGBA PNGs of the stage size, transparent outside the layout, opaque plates, opaque chalk glyphs over a 60% plate |
| Text only as data | The job test puts `%{pts}`, quotes, backslashes and filter syntax in props; the filter contains only `textfile=lineN.txt:expansion=none` and fixed names |
| Pinned font, no fallback | The font's hash equals the pinned release hash; a missing or different file is refused; Core's coverage and width table equals the font's own `cmap`/`hmtx` |
| Cache reuse, invalidation, cancellation | A second call returns the same file with an unchanged mtime; text, stage and template each give a new key; an aborted call or a template that does not fit publishes nothing |
| Export timing and fade | A 1 s lower third at 25 fps from frame 10: measured plate opacity matches `templateOpacity` within 0.025 at frames 9, 10, 11, 13, 20, 32, 34, 35 and 36 (0, 0, 0.16, 0.48, 1, 0.48, 0.16, 0, 0). The interval is half-open |
| Split, hidden track | Split parts fade as one template with no dip at the split; a hidden track exports no template |
| Fail closed | A missing shot file refuses export; a stage too small for templates gives HTTP 422 for the preview and a failed export with the same reason |
| Preview | jsdom tests cover opacity from the playhead (including backwards scrubbing), split parts, hidden tracks, templates beneath the shown clip, no image from another revision, explicit pending and error states, and no extra element when a project has no templates. Two Playwright tests show each template above the video at full opacity, none outside its interval, a 360×640 stage and a track hidden through the editor control |
| Originals | The export test's original video hash is unchanged |
| Baselines | All 24 approved baselines unchanged. Six template baselines were added after review and approved by the owner (see below); 30 approved in total |

**Owner review images (not baselines).** Exported MP4 frames over `testsrc2` footage show each template mid-interval. Raster PNGs cover all nine template and stage combinations. Preview screenshots come from the Playwright run. In the headless Chromium build, the synthetic H.264 footage under the template appears black in those screenshots. The images were sent to the owner with the PR and are not committed.

| Check at `09c24eb` | Outcome |
| --- | --- |
| `pnpm fmt:check`, `pnpm check:baseline`, `pnpm typecheck`, `pnpm build` | Passed |
| `pnpm --filter @kator/contracts test` / `@kator/core test` | 1 / 59 passed |
| `pnpm --filter @kator/web test` | 147 passed; manifest matches 24 baseline files |
| `pnpm --filter @kator/server test` | 137 passed, 5 live tests skipped |
| `pnpm --filter @kator/web test:e2e` | 39 passed (3.1 min), including the 2 new template tests, against the 24 approved baselines |

### Review fixes (changes requested on `f41962d`)

The owner kept the architecture (shared FFmpeg PNG renderer, pinned font, existing cache) and asked for four targeted fixes, regression tests and viewable screenshots. No renderer, dependency, template or live provider call was added.

| Finding | Fix | Regression test |
| --- | --- | --- |
| P1: legacy template duration lost through trim and split | `resolveTemplateDurationSeconds`: the recorded attribute, else the first-version shot file's own `duration`, else an explicit refusal ("apply the template again"); no timing is invented. The server sends the duration with the preview PNG (`x-kator-template-duration`), so preview and export read it from one place | Core: resolution order and refusal. Server: an already-split legacy clip fades by the shot's 1 s duration in export; a legacy shot without a duration fails export with the reason. Web: the preview fades by the server-reported duration, not the clip range |
| P1: preview and export stacking disagree when pictures overlap | `activeTemplates` covers a template below the topmost visible picture at the playhead, in composition order, whichever clip the monitor plays | Web: picture A, title, picture B overlapping → title covered; uncovered once B ends; a later-track picture covers; a hidden picture does not |
| P2: preview load cap vs. server queue | On-screen templates load first, then the nearest others, at most 12 and 2 in flight. `MEDIA_JOB_QUEUE_FULL` and network failures retry with back-off, then show an explicit busy badge and keep retrying every 10 s. Beyond 12 overlapping templates a warning says export draws all | Web: on-screen first, concurrency 2, 12 loaded; retry then success; busy badge then recovery; over-limit warning |
| P2: trims bypass template validation; split parts share a shot | Trim of a template clip must stay within `[0, duration]` (in-point ≥ 0, out-point ≤ duration); a legacy clip without a duration can only shorten. `applyTemplate` on a clip whose shot file another clip shares is refused | Core: trim past the template's end refused, shortening accepted; legacy extend refused; rewriting one split part refused, and a new clip ID writes only its own shot file |

The template fixtures also found a preview defect. Over an empty stage, the monitor's placeholder text ("Paused", project name and timecode) showed through the translucent title band, which export does not draw. The placeholder is now omitted while a template is on screen, with a web regression test.

**Template baselines.** `apps/web/e2e/template-visual.e2e.ts` captures the three templates in the preview at 1920×1080 and 1080×1920 (six files under `apps/web/e2e/__screenshots__/template-visual.e2e.ts/`). The templates sit after the footage, so the files show the template layer without depending on video decoding. They were recorded as `pending-owner-review`. The owner reviewed the six files at `c964f0a` and approved them on 2026-12-11 ("Approved — all six new template screenshots"). Claude recorded the approvals in `baselines.json` on the owner's instruction, without regenerating pixels or changing tolerances. The approval covers these template-only captures on an empty stage, not every composition over real footage. The 24 earlier approval records and all 30 hashes are unchanged; `node e2e/check-baselines.mjs --require-approved` passes. Exported MP4 frames over real footage at both stages were produced for review and are not committed.

| Check at `0b159a0` | Outcome |
| --- | --- |
| `pnpm fmt:check`, `pnpm check:baseline`, `pnpm typecheck`, `pnpm build` | Passed |
| `pnpm --filter @kator/contracts test` / `@kator/core test` | 1 / 62 passed |
| `pnpm --filter @kator/web test` | 152 passed; manifest matches 30 files (24 approved, 6 pending owner review) |
| `pnpm --filter @kator/server test` | 138 passed, 5 live tests skipped when `media-proxy.test.ts` runs alone. In four whole-suite local runs with the host's load average at 14–21 on 12 cores (unrelated builds), its 540p proxy case hit the 5 s test timeout; it also did so with the template tests excluded. The timeout was not changed; CI gives the clean-runner result |
| `pnpm --filter @kator/web test:e2e` | 41 passed (3.9 min), including the 2 template fixtures. An earlier run under the same host load failed 2 tests at the 10 s expect timeout; both passed on rerun alone and in the full rerun |

**Known limits:** see ADR-G5-03. A stage change that a template no longer fits is accepted, then reported by the preview and export. Element overrides on template clips are not drawn. Templates share `v1` with footage and stack by clip order. First-version clips whose duration cannot be recovered must be applied again. Latin script only. No live provider calls were made.

## PR E — Rough cut, lint and repair

**Status:** implemented under [ADR-G5-04](08-roadmap-decisions.md#adr-g5-04--rough-cut-deterministic-lint-and-bounded-repair) from `0143cff`. Ready for review; not a Gate 5 pass.

**Implementation:**

- `@kator/contracts` (`src/index.ts`, `src/gate3.ts`): added rough-cut lint/repair diagnostic codes (`TIMELINE_OVERLAP`, `DURATION_MISMATCH`, `TIMELINE_GAP`, `VERY_SHORT_CLIP`, `DUPLICATE_SHOT_USE`, `TEMPLATE_OUTSIDE_COMPOSITION`, `REPAIR_APPLIED`) and optional `severity` on `DiagnosticEntry`.
- `@kator/core` (`src/rough-cut.ts`, `src/index.ts`): added `compileAndLintRoughCut` and `lintRoughCutComposition` compiling ordered visual segments and D12 overlays into `EditCommand[]` via `validateAndCompileEditBatch`, linting the round-tripped composition, and performing at most one bounded deterministic repair pass.
- `@kator/server`:
  - `src/agent/media-context.ts`: added `resolveShotCandidate` to resolve `(assetId, shotId)` unambiguously and verify original media presence on disk.
  - `src/project/project-manager.ts`: extracted shared `saveReviewableProposal` helper and added `stageRoughCut` inside `runSerialized` so failed rough cuts refuse without persisting any proposal row.
  - `src/agent/tool-router.ts`: added `assemble_rough_cut` to `ALLOWED_SCOPED_TOOLS` with explicit `baseRevision` enforcement and server-owned clip IDs.
  - `src/agent/cli-runner.ts`: added `assemble_rough_cut` to `KATOR_NATIVE_TOOLS`, updated `KATOR_NATIVE_INSTRUCTIONS`, and added a shared synchronous `proposalInFlight` reservation in `NativeTurnState` across `propose_revision` and `assemble_rough_cut`.

**Verification (synthetic media and offline fixtures only; no live provider calls):**

- `packages/kator-core/src/rough-cut.test.ts` (9 tests): sequential assembly with intentional template overlap, `append` mode offset, `replace_track` with lock refusal, candidate-bounded duration clamping, preservation of existing unrelated overlaps, editorial warnings, stale/invalid refusals, mixed-timebase persisted source containment (and refusal when no positive interval remains), exact rational overlap detection without rounding concealment (`10/30` vs `13/40` which both round to frame 10 at 30 fps), and append-relative `targetDurationSeconds`.
- `apps/server/src/rough-cut.test.ts` (9 tests): end-to-end `find_shots` → `assemble_rough_cut` → `approveProposal` with unchanged canonical state before approval; refusal without proposal row on missing `assetId`, unknown `shotId`, locked clip, stale revision, missing original, invalid template, and mid-flight human edit; unambiguous `(assetId, shotId)` resolution across identical-content assets; candidate-bounded repair and persisted warnings/repair disclosures across `ProjectManager.open`, plus unchanged canonical state (`film.html`, `activeRevision`, `locks`) after rejecting a repaired proposal; permission gating and concurrent `assemble_rough_cut` + `propose_revision` turn guard; explicit `baseRevision` mismatch in `callNativeKatorTool`; advertised bounds and mutually exclusive segment selection with full `ProposalRecord` internal return; failed inward-quantization repair persisting zero proposal rows.
- Visual baselines: all 30 approved baselines (`apps/web/e2e/baselines.json`), the D12 template freeze, and Gate 6 preview/export thresholds remain untouched.

| Check | Outcome |
| --- | --- |
| `pnpm fmt:check`, `pnpm check:baseline`, `pnpm build`, `pnpm typecheck` | Passed |
| `pnpm --filter @kator/contracts test` | 1 passed |
| `pnpm --filter @kator/core test` | 71 passed (8 files, including 9 rough-cut tests) |
| `pnpm --filter @kator/web test` | 152 passed; baseline manifest matches 30 screenshot files |
| `pnpm --filter @kator/web test:e2e` | 41 passed (3.2 min, at `4b343dd`); `Baseline manifest matches 30 screenshot file(s)` |
| `pnpm --filter @kator/server exec vitest run --config ../../vitest.config.ts --root . --maxWorkers=2` | 147 passed, 5 live-provider tests skipped. In an earlier unrestricted parallel `pnpm test` run, concurrent FFmpeg workloads caused 5 s / 10 s timeouts in `media-proxy.test.ts` (2 tests) and `media-context.test.ts` (`beforeAll`); both pass cleanly with `--maxWorkers=2` and when run standalone (`media-proxy.test.ts`: 7 passed in 4.66 s). CI thresholds and timeouts were not altered |

## PR F — Proposal review

**Status:** implemented under [ADR-G5-05](08-roadmap-decisions.md#adr-g5-05--revision-derived-proposal-review-and-non-destructive-beforeafter-preview) from `954c497`. Final implementation and visual baseline (`proposal-review-standard-chromium-linux.png`, blob `50df1b0` at `c145d07`) approved by owner on 2026-12-11 for merge; not a Gate 5 pass (PR G remaining).

**Implementation:**

- `@kator/core` (`src/proposal-diff.ts`, `src/index.ts`): added `buildProposalComparison` deriving added/removed/moved/trimmed clips, template changes (including `beforeProps` → `afterProps`), track state changes (`muted`/`hidden`/`locked`), element override changes, stage changes, duration delta, lock conflicts, validation errors (separated from lock conflicts), and stale-revision status directly from base and compiled proposed compositions.
- `@kator/server` (`src/index.ts`): added read-only `GET /proposals/:proposalId/review` (passing `baseShotFiles` for template update diffs) and `GET /proposals/:proposalId/templates/:clipId?baseRevision=...` sharing `serveTemplatePng` with `/templates/:clipId`.
- `@kator/web`:
  - `src/agent-client.ts`: added `getProposalReview` and `getProposalTemplateImage` sharing `fetchTemplatePng`.
  - `src/editor/ProposalReviewPanel.tsx`: added proposal review panel with Before/Proposed duration & clip counts, Before/After preview toggle, changes breakdown (including track state, overrides, and before/after template props), lock conflicts vs validation errors, grouped diagnostics (errors, warnings, `REPAIR_APPLIED`), explicit loading/unavailable/retry comparison gate before enabling approval, and whole-proposal Approve/Reject actions.
  - `src/editor/EditorShell.tsx` & `src/App.tsx`: wired `previewProject` (with distinct `#proposal-<id>` template cache identity) to both `PreviewMonitor` and the read-only `TimelinePanel` with playhead clamping, `activePreviewDuration` for frame stepping and playback completion, and disabled Undo/Redo (buttons + shortcuts), checkpoint `Restore`, and starting new exports during `After` review (leaving export cancellation available and exiting `After` on any tab change including `ui_open_tab`).
  - `src/editor/AgentChatPanel.tsx`: distinguished warnings vs automatic repairs in `ProposalCard` and replaced direct `Accept` with `Review changes` so all UI approvals go through `ProposalReviewPanel`'s comparison gate.

**Verification (synthetic media and offline fixtures only; no live provider calls):**

- `packages/kator-core/src/proposal-diff.test.ts` (3 tests): added/removed/moved/trimmed clips, template additions & updates (`beforeProps` → `afterProps`), track state changes, property overrides, duration delta, lock conflicts vs validation errors, and stale revisions.
- `apps/server/src/proposal-review.test.ts` (1 test): revision-derived comparison, non-destructive proposed template PNG rasterization without writing `shots/`, and `409 STALE_REVISION` refusal after a mid-review human edit.
- `apps/web/src/editor/proposal-review.test.tsx` (5 tests): `ProposalReviewPanel` rendering, diagnostics grouping, Before/After toggle, stale/lock approval blocking, comparison loading/error/retry gate, Before → After → Before template image cache key isolation, and longer proposed composition on the read-only timeline with edits disabled.
- `apps/web/e2e/proposal-review.e2e.ts` (1 test): browser E2E Before/After toggle (zero revision, matching After timeline), mid-review human edit causing `Out of date` + disabled approve + clean reject, fresh proposal approval, and 1 regenerated visual baseline (`proposal-review-standard-chromium-linux.png`, blob `50df1b0`, SHA-256 `46cbfabb1d5418babcd944b6c6b4bcc572b4d472a1d0aaaeeee520d62dc8d0fa`) inspected and approved by owner on 2026-12-11 (all 30 earlier approved baselines preserved; 31 approved in total; `node e2e/check-baselines.mjs --require-approved` passes).

## PR G — Bounded local diagnostics and offline economy evaluation

**Status:** merged in `#44` under [ADR-G5-06](08-roadmap-decisions.md#adr-g5-06--bounded-local-diagnostics-metrics-and-separated-offlinelive-economy-evaluation-pr-g) (`ba4bac3`). Not a Gate 5 pass (authorized live economy evaluation remains separate; see [gate-5-exit-plan.md](gate-5-exit-plan.md)).

**Implementation:**

- `@kator/contracts` (`src/diagnostics.ts`, `src/index.ts`): closed, typed allowlist schema (`kator.diagnostics.v1`, including `ui_select_media`), configured retention policy reporting, `diskStorageBytes` vs `exportedBytes`, `repairUnknownCount`, `DiagnosticMetricsSummary`, and `DiagnosticBundle`.
- `@kator/server`:
  - `src/diagnostics/diagnostics-store.ts`: `DiagnosticsStore`, `projectDiagnosticRecord`, and `summarizeDiagnosticRecords` implementing allowlist-first projection, strict ISO-8601 UTC timestamp normalization, single-chain (`opChain`) serialization across append/prune/export/clear, single-pass linear byte eviction, steady-state half-cap (`25 MiB`) bounding total physical storage (`50 MiB` including atomic `.tmp` rotation), startup/clear `.tmp` reconciliation, periodic idle retention tied to the server lifecycle, failure-isolated writes, and accurate clear/settings persistence status.
  - `src/agent/session-manager.ts`, `src/agent/cli-runner.ts`, `src/agent/provider-adapter.ts` & `src/project/project-manager.ts`: wired monotonic (`performance.now()`) turn duration (distinguishing resumed turns and cancellations), final native-tool outcome recording (`ui_*` `ok: false` and `find_shots` result-size refusals without double-counting), contact-sheet count & bytes, actual `repair.attempted`/`repair.applied` counts + `repairUnknownCount` without guessing on failures, unavailable provider tokens/cost (`null` / `costProvenance: 'unavailable'`), and committed proposal state transitions (`staged`, `applied`, `rejected`, `stale` without double-counting idempotent retries).
  - `src/index.ts`: added authenticated loopback endpoints `GET /api/diagnostics`, `POST /api/diagnostics/clear`, and `POST /api/diagnostics/settings` awaiting serialized store operations, reporting actual deletion/persistence status, and starting/stopping idle diagnostic retention with the server lifecycle.
- `tests/gate-5-harness/run-live-economy-eval.mjs`: executable Gate 5 exit evaluation harness and consent-gated preflight validator (preflight mode validates `KATOR_LIVE_ECONOMY_CONSENT=1`, native Codex/Claude profile volumes, model, effort, and turn/timeout/repetition budgets `<= 25000` ms without executing live sessions; `--execute` additionally requires `KATOR_LIVE_EVAL_EXECUTE=1`, `KATOR_LIVE_PROVIDER_CONSENT=1`, matching `KATOR_CODEX_EFFORT`/`KATOR_CLAUDE_EFFORT`, `KATOR_LIVE_EVAL_OUTPUT`, and verified Gate 3 gateway env, reconciles effective launcher policy, generates blind neutrally named `clip_01.mp4`..`clip_03.mp4` / `asset-01`..`asset-03` media with deterministic per-repetition permutations, reserves turn budget before provider invocation with zero automatic retries, atomically persists incremental evidence across errors, validates pre-assembly contact-sheet delivery for all selected assets + `shotId`/`compareRationalTime` range ground truth + `editorial_title` PNG rendering + canonical pre-approval integrity including `shots/` SHA-256 hashes + original SHA-256 hashes, computes `avgTurnDurationMs` + `repairUnknownCount`, and emits `kator.gate5-eval.v1` evidence exiting non-zero on failure).
- `apps/server/src/gate5-eval-harness.test.ts` (7 tests): offline verification of fail-closed authorization/budget bounds/effective policy effort & 25s timeout checks, 3-repetition blind permutation evaluation with separated `visualSelection`/`editingCorrectness`/`economy` metrics, partial/post-assembly contact-sheet rejection, wrong-order & non-`editorial_title` template rejection, wrong-source-range rejection + built-artifact CLI `--verify-imports` smoke test, `maxTotalTurns` budget reservation/enforcement (`TOTAL_TURN_BUDGET_EXHAUSTED`), and atomic incremental evidence preservation on failed trials and infrastructure errors using scripted offline providers (zero live provider calls).

**Verification (synthetic media and offline fixtures only; no live provider calls):**

- `apps/server/src/diagnostics/diagnostics-store.test.ts` (7 tests): allowlist projection (`ui_select_media` included), strict ISO timestamp rejection, physical 30-day / linear byte-cap pruning (including idle retention), failure isolation (unwritable storage, exhausted capacity, malformed NDJSON, failed settings persistence), deterministic append-vs-clear and seeded-expired-prune-vs-clear race tests, non-throwing UI & `find_shots` result-size refusal metrics, `repairUnknownCount` & cancellation/resume metrics with unavailable usage as `null`, and authenticated loopback endpoints.
- `apps/server/src/gate5-offline-eval.test.ts` (2 tests): offline evaluation matrix covering shot selection, contact-sheet metrics, template rough cut + HTTP PNG rasterization, bounded repair, valid-contract `(mediaId, sourceIn, sourceOut)` invalid-range refusal (`SOURCE_RANGE_OUT_OF_BOUNDS`), genuine stale-revision refusal (`STALE_REVISION`), locked-track refusal (`LOCKED_PROPERTY`), human approval (idempotent) & rejection, unavailable provider metrics, secret-canary redaction, and safe clear/disable without project/recovery mutation.

## Gate 5 exit evaluation harness freeze & preflight (`5f5b1d0`)

- **Merged commit:** `5f5b1d070bc48a554ea343adaaa7ae893362619c` (`5f5b1d0`, PR #45 squash-merged on `main`).
- **Harness status:** Frozen; no further implementation or architecture changes.
- **Final execution preflight (zero live provider calls):**
  - Codex (`gpt-6.2-sol`, `low` effort, `maxTurns: 1`, `maxTotalTurns: 3`, `timeoutMs: 25000`, `repetitions: 3`, `automaticRetries: 0`, volume `kator-gate3-codex-native`, output `docs/evidence/gate-5/codex-live-eval.json`): `preflight_config_valid`.
  - Claude (`claude-opus-5-5`, `medium` effort, `maxTurns: 1`, `maxTotalTurns: 3`, `timeoutMs: 25000`, `repetitions: 3`, `automaticRetries: 0`, volume `kator-gate3-claude-native`, output `docs/evidence/gate-5/claude-live-eval.json`): `preflight_config_valid`.

## Authorized live economy evaluation (`f3f8347`)

Executed on 2026-12-11 from `main` at `f3f8347` under explicit owner authorization for six Kator-initiated turns (`3` Codex `gpt-6.2-sol` at `low` effort, `3` Claude `claude-opus-5-5` at `medium` effort, `25000` ms timeout per turn, `0` automatic retries, existing native sign-in volumes `kator-gate3-codex-native` and `kator-gate3-claude-native`). Both runs executed behind freshly verified Gate 3 restricted gateway instances (`allowedOpenAI: HTTP/1.1 401`, `allowedAnthropic: HTTP/1.1 401`, `deniedUnlistedProxy: HTTP/1.1 403`, `deniedDirectPublic: connection_refused`, `deniedDirectPublicIpv6: connection_refused`, `deniedHostGateway: timeout`, subscription TLS certificates verified) with zero leftover `kator-g5-*` containers or networks after teardown.

- **Atomic evidence reports:** [codex-live-eval.json](evidence/gate-5/codex-live-eval.json) · [claude-live-eval.json](evidence/gate-5/claude-live-eval.json)

| Measurement | Codex (`gpt-6.2-sol`, `low`) | Claude (`claude-opus-5-5`, `medium`) |
| --- | --- | --- |
| Trials passed | `3/3` | `3/3` |
| Turns reserved / observed | `3` / `3` (`budgetExhausted: false`) | `3` / `3` (`budgetExhausted: false`) |
| Blind visual selection | `3/3` exact (`[asset-03,01,02]`, `[02,03,01]`, `[01,03,02]`) | `3/3` exact (`[asset-03,01,02]`, `[02,03,01]`, `[01,03,02]`) |
| Pre-assembly contact sheets | `3/3` all 3 assets (`1319` B/rep, `3957` B total) | `3/3` all 3 assets (`1319` B/rep, `3957` B total) |
| Shot IDs & `RationalTime` ranges | `3/3` valid | `3/3` valid |
| `editorial_title` PNG rendered | `3/3` (`200 image/png`) | `3/3` (`200 image/png`) |
| Canonical pre-approval integrity | `3/3` unchanged (`film.html`, metadata, `HEAD`, `shots/`) | `3/3` unchanged (`film.html`, metadata, `HEAD`, `shots/`) |
| Original media SHA-256 intact | `3/3` (`100%`) | `3/3` (`100%`) |
| Repairs attempted / unknown | `0` / `0` | `0` / `0` |
| Turn durations (ms) | `22124`, `20502`, `20281` (avg `20969`, total `62907`) | `15059`, `15109`, `15550` (avg `15239`, total `45718`) |
| Tool attempts / successes / failures | `21` / `18` / `3` (`7`/`6`/`1` per rep) | `21` / `18` / `3` (`7`/`6`/`1` per rep) |
| Input / output tokens | `218183` in (`72728` avg) / `1376` out | `152528` in (`50843` avg) / `3321` out |
| Provider-reported cost | `null` (`unavailable`) | `$0.238118` (`$0.121742`, `$0.058079`, `$0.058297`, `provider_reported`) |

### Observations & diagnostic investigation (no provider rerun)

- **Repeated single tool failure per trial (`85.7%` tool success rate):** Read-only inspection of the local diagnostic NDJSON logs from all six trials (`/tmp/kator-gate5-live-eval-*/rep-*/runtime/diagnostics/events.ndjson`) shows that every repetition recorded exactly one `tool.failed` event: `{"type":"tool.failed","toolName":"ui_open_tab","outcome":"failure","errorCode":"UI_COMMAND_REJECTED","durationMs":1..2}`. In headless evaluation mode, `SessionManager` runs without a bound browser `UiClientHub` window, so when each provider called `ui_open_tab` to present the staged proposal after `assemble_rough_cut`, `UiClientHub` rejected it as expected. This is an expected headless-environment refusal, not a schema misunderstanding or editorial defect.
- **Context & economy baseline:** Contact-sheet payloads were compact (`1319` B per repetition, `7914` B across all six trials), while total input-token consumption was `218,183` (Codex) and `152,528` (Claude). These measurements are recorded as the initial Gate 5 economy baseline without claiming unmeasured context savings relative to alternative context strategies.
- **Baselines & freezes preserved:** All 31 owner-approved visual baselines, the D12 template freeze, the frozen evaluation harness (`5f5b1d0`), and Gate 6 thresholds remain unchanged.

## Final owner acceptance (2026-12-11)

David Sokha explicitly accepted Gate 5 at PR #47 head `52e8ff8` and authorized merging the closure evidence, reconciling the accepted status and closing issue #6. PR #47 was squash-merged at `eec5f1073c2bcdffc1a4e9e664e312e7aff37f96` after both required CI checks passed on the reviewed head. Both committed JSON reports were independently inspected and their totals reconciled; gateway, cleanup and headless-refusal observations are the local runner's recorded evidence, not independently reproduced in the review. The six-turn authorization is fully consumed. No additional live provider calls are authorized. All 31 approved baselines and existing freezes remain in force. This is Gate 5 acceptance only, not Gate 6 or production release approval. Continue with [Gate 6 / #7](https://github.com/davidsokha/kator/issues/7), using offline evidence first; a real-provider demonstration requires separate authorization.
