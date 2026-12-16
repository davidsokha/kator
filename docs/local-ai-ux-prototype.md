# Local AI editor UX — interactive design prototype

**Status:** development-only design prototype for review (2026-12-16). It is not a production
feature, does not connect a worker, model, provider or file, and does not change any Gate 6 or
Stage C3 acceptance status. All task progress, subtitle results, voices and export completion in
this prototype are illustrative.

The prototype lives in [`apps/web/src/editor/local-ai/`](../apps/web/src/editor/local-ai/) and is
reachable only in Vite development mode at `/?local-ai=1`. It reuses the editor's semantic tokens
and shared primitives from `apps/web/src/ui/`; it does not add a package, route or production
worker.

## Open and review

```sh
pnpm --filter @kator/web dev -- --port 5180
```

Open `http://127.0.0.1:5180/?local-ai=1` (or add `&scene=media`, `dialogue`, `audio`, `voices`, or
`settings`). The strip at the top switches the five mockup scenes; **Reset** restores the
representative project. The route is rejected outside `import.meta.env.DEV`, matching the
`?gallery=1` guard.

The representative state is a mid-project Chinese drama episode (`The Quiet Harbour · Ep. 03`)
with eight synthetic dialogue lines, three characters, Chinese originals and Khmer translations.
Sizes, licences and model names come from the frozen research inventory in
[`docs/research/ai-stack-architecture.md`](research/ai-stack-architecture.md).

## The five scenes

| Scene | Surface | What it shows | Interactive checks |
| --- | --- | --- | --- |
| 1. Media & transcript | Media panel, Preview, Transcript tab, header tasks | Recommended OCR source, subtitle region on the preview, sample read, source alternatives, audio-only timing warning, import-from-file dialog, contextual install | Drag or arrow-key the OCR region, test a sample, extract/cancel/retry, switch to speech recognition and accept the install prompt |
| 2. Dialogue & characters | Wide Subtitles → Dialogue table and character rail | Bilingual table, six generation states, filters, row playback, character rename/voice/merge/reference controls, translation workflow | Edit Khmer or original text (only that line is invalidated), select rows to seek/highlight, assign a voice, merge characters, open the translation modal |
| 3. Audio separation | Inspector → Audio and timeline | Separated dialogue and music & effects components with volume/mute/solo/preview, then adding them to the timeline | Preview a stem, add separated audio; A2 appears, A1 is muted and its mute/solo toggles lock while stems are in use |
| 4. Khmer dubbing | Wide Dialogue view, character rail, timeline, header | Character voice assignment, authorized project-local reference, voice preview, per-line states, Generate selected / missing / changed, cancellation | Assign a voice, regenerate changed lines or generate missing ones, cancel a running task, watch A3 clips update only when a task completes |
| 5. Local AI & tasks | Settings → Local AI, install dialog, header task popover | Seven-package inventory with exact sizes and licences, installed/available/experimental states, hardware preferences, advanced thread/storage settings, import-archive and remove flows, background task queue | Download and continue, open the task popover, cancel a task, remove a model, switch hardware preference |

Supplementary interaction evidence is captured after the primary mockups for the install dialog and
the queued background-task popover.

## Alignment with the UX plan and repository rules

- **No new workspace or sidebar.** The AI work sits in the existing Media, Preview, Inspector,
  Subtitles/Transcript, Timeline, Agent and Settings surfaces. No second timeline, AI Studio,
  node builder, model marketplace or global navigation is introduced.
- **Vocabulary on the surface, model names under Details.** Transcript sources, speed options and
  generation actions use plain language. Actual model names appear in **Settings → Local AI** and
  in folded **Details** sections.
- **OCR-first and honest timing.** Burned-in subtitle recognition is recommended for the sample
  episode; audio-only speech recognition carries a visible timing-review warning, consistent with
  the failed audio-only alignment spike (`0/6` fixtures under the original 300 ms boundary).
- **Translation gap stays explicit.** The Dialogue view's **Translate…** dialog states that local
  models do not translate general dialogue and offers the configured Codex/Claude connection with
  explicit consent, subtitle-file import, or manual editing. The prototype stops at the consent
  step and sends nothing.
- **Voice safety.** Speaker clusters are anonymous; detection does not establish real identity or
  authorize cloning. Reference audio is project-local and marked authorized; the advanced
  `VoxCPM2` setting stays disabled and experimental.
- **Preservation and cancellation.** Text or voice changes invalidate only affected lines;
  regeneration publishes on task completion so cancelling leaves the previous accepted audio and
  no partial assets. Adding separated audio mutes A1 and locks the original soundtrack controls so
  original and stems cannot play together.
- **Model lifecycle states match the research register.** PP-OCRv6 Small, Pyannote 3 + CAM++ and
  HTDemucs are installed; SenseVoiceSmall and Whisper Turbo are available downloads;
  VoxPocket v6.3 is shown as experimental from a verified local archive; VoxCPM2 is experimental
  and unavailable pending Stage C3 and rights review. The dialog shows size, disk availability,
  licence, storage and SHA-256 verification. These are prototype values; no download occurs.

## Decisions for owner review

1. **Accent colour.** The UX plan mentions a lime accent, while the current accepted
   [UX/UI guidelines](09-ux-ui-guidelines.md) and [BRAND.md](../BRAND.md) reserve lime for the
   Export action and brand mark, with a near-white accent for primary actions and selection. The
   prototype follows the accepted guidelines. Using lime as a general AI accent would require an
   explicit owner decision amending both documents.
2. **Where character controls live in the wide table.** The plan says selecting a character opens
   contextual controls in the existing Inspector. The prototype shows a contextual **Character**
   rail beside the wide Dialogue table so table editing and voice controls stay visible together;
   the standard Inspector tab remains the place for clip/audio controls. Production could either
   keep this rail on wide screens with an Inspector fallback on narrow ones, or switch the right
   tab to Inspector. This needs a decision before implementation.
3. **Separation starting state.** Scene 3 opens with separation finished but not yet added, so the
   preview-then-add step is visible; adding moves Music & effects to A2 and mutes A1. The
   simulated `Separate dialogue` task branch exists but the seeded representative state is already
   separated.
4. **Agent translation hand-off.** The modal shows the consent boundary only. Production still
   needs the exact hand-off into the existing Agent panel, the revision-bound staged proposal for
   applied translations, and cancellation/failure copy.
5. **Prototype-only interactions.** Export, import-archive, removal and playback are visual
   simulations. They must be replaced by revision-aware server commands, real file pickers and
   worker events before shipping; none of these prototype actions create project revisions.

## Verification

Run locally on branch `t3/local-ai-editor-ux` (base `94da7f6`):

| Check | Result |
| --- | --- |
| `pnpm typecheck` | Passed in all four workspace packages |
| `pnpm --filter @kator/web test` | Passed — 48 test files, 324 tests (including 9 new Local AI prototype tests); baseline manifest matched 40 screenshot files |
| `pnpm build` | Passed; the development-only prototype is not emitted into the production editor chunks |
| `pnpm exec prettier --check` on touched files | Passed |
| `pnpm fmt:check` (whole repository) | Fails on pre-existing line-ending formatting in unrelated files; no touched file is listed |
| Chromium interaction pass (Playwright, local Chrome, temporary script) | All five scenes and the OCR, install, task-queue, dialogue, translation, separation, dubbing and settings flows passed with no page errors |

Not run: server integration/media suites and Gate 6 E2E baselines (unchanged by a
development-only web prototype). No screenshot is registered as an automated visual baseline
without review. Candidate mockups live in
[`docs/evidence/local-ai-ux/`](evidence/local-ai-ux/) and are evidence for review only.
