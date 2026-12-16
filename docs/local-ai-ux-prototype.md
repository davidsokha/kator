# Local AI editor UX — interactive design prototype

**Status:** development-only design prototype finalized after owner design review (2026-12-16). It is
not a production feature, does not connect a worker, model, provider or file, and does not change
any Gate 6 or Stage C3 acceptance status. All task progress, subtitle results, voices and export
completion in this prototype are illustrative.

The prototype lives in [`apps/web/src/editor/local-ai/`](../apps/web/src/editor/local-ai/) and is
reachable only in Vite development mode at `/?local-ai=1`. It reuses the editor's semantic tokens
and shared primitives from `apps/web/src/ui/`; it does not add a package, production route or
worker. **Do not promote `LocalAiPrototype.tsx` into production.**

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
| 2. Dialogue & characters | Wide Subtitles → Dialogue table and collapsible character rail | Bilingual table, six generation states, filters, row playback, character rename/voice/merge/reference controls, translation workflow | Edit Khmer or original text (only that line is invalidated), select rows to seek/highlight, assign a voice, toggle reference authorization, merge characters, open the translation modal |
| 3. Audio separation | Inspector → Audio and timeline | Separated dialogue and music & effects components with volume/mute/solo/preview, adding them to the timeline and restoring the original | Preview a stem, add separated audio, verify A2 appears and A1 is muted/locked, then **Restore original soundtrack** to remove A2 and unmute A1 |
| 4. Khmer dubbing | Wide Dialogue view, character rail, timeline, header | Character voice assignment, authorized project-local reference, voice preview, per-line states, generation prerequisites | Assign a voice, preview a sample, revoke/restore reference authorization, inspect the disabled generation actions and their Stage C3 notice |
| 5. Local AI & tasks | Settings → Local AI, install dialog, header task popover | Seven-package inventory with exact sizes and licences, installed/available/experimental states, hardware preferences, advanced thread/storage settings, import-archive and remove flows, background task queue | Download and continue, open the task popover, cancel a task, remove a model, switch hardware preference |

## Accepted design decisions (owner review, 2026-12-16)

| Decision | Accepted direction |
| --- | --- |
| Lime accent | Keep Export-only (near-white accent remains as in `docs/09-ux-ui-guidelines.md` and `BRAND.md`). |
| Character controls | Keep the contextual rail on wide screens; collapse character controls into the Inspector on smaller screens. The prototype collapses the rail at ≤ 1400 px and opens it on demand as a contextual drawer. |
| AI navigation | No additional permanent sidebar, AI workspace, global navigation or second timeline. |
| Model management | Settings → Local AI is the routine place for model names and lifecycle. |
| Background processing | One shared header task popover for progress, queue and cancellation. |
| Dialogue editing | Extend the existing subtitle table with an optional Dialogue view. |
| Experimental models | Clearly labelled and disabled where acceptance is pending. VoxPocket generation stays disabled until Stage C3 acceptance and distribution rights are cleared; VoxCPM2 stays unavailable. |

## Review follow-up fixes (prototype)

| Finding | Resolution in the prototype |
| --- | --- |
| Speaker identification preference did not affect processing | Simulated transcription captures the toggle and current speaker assignments at task start. With **Identify speakers** off, completion clears line assignments and reports that speakers were not identified; with it on, captured groupings and a grouping notice are restored. |
| Generation could overwrite review when original text changed | `DialogueLine` now tracks `review` (`current` / `needs-review`) independently from `generation`. Editing the original flags review only; **Mark reviewed** clears it; `completeVoiceTask` never overwrites review or newer manually corrected text, and keeps previously accepted audio until replacement. |
| Original soundtrack stayed locked after separation | Separation now shows **Restore original soundtrack** beside the added status. Restoring removes A2 from the timeline, unmutes A1 and unlocks its mute/solo toggles. |
| Voice generation prerequisites were not enforced | Generation checks that the voice model is installed, accepted and that each character reference is authorized. Because VoxPocket acceptance is pending, the actions are disabled with a plain-language availability notice; revoking Mei's reference switches the notice to the authorization action. Internal Stage C3 acceptance details stay in documentation and decision records, not user-facing copy. |
| Character rail consumed 200–220 px | The rail is collapsible on wide screens and defaults collapsed at ≤ 1400 px, where it opens as an on-demand contextual drawer; the right panel narrows to 660/620 px and the dialogue preview grows accordingly. |
| Translation and generation preservation | Accepted audio clips remain on A3 while text/review changes; stale or cancelled generation never replaces them; manual Khmer text stays intact when a task completes. |

## Second visual review corrections (owner review, 2026-12-16)

The conditional GO review identified three visual issues and one wording recommendation; all were
corrected without changing the accepted design decisions:

- **OCR default region** now sits around the subtitle text with padding (`{ x: 29, y: 75, w: 42,
  h: 19 }`); the subtitle stayed fully inside the region with padding at every captured condition.
- **Compact timeline height** increased (base minimum 244 px, compact 240 px with 32 px rows) and
  responsive rules were moved after base definitions so compact overrides apply; all five tracks
  including A3 are visible at 1093 × 614.
- **Empty voice label** in the table is now `None` (title `No voice assigned`), leaving 36–48 px
  between the voice text and the status badge across conditions.
- **User-facing copy** replaced internal acceptance terminology with the suggested plain wording:
  “Khmer voice generation isn't available yet. You can still assign voices and review dialogue.”
  Model notes, settings notice and Advanced voice hint were simplified; technical acceptance
  details remain in `/docs` only.

The three primary mockups and all 25 review captures were refreshed after these corrections; see
[`visual-review.md`](evidence/local-ai-ux/visual-review.md).

Translation still has no local general-translation model. The **Translate…** dialog offers the
configured Codex/Claude connection with explicit consent, subtitle-file import, or manual editing,
and stops at the consent step without sending anything. `VoxCPM2` remains disabled and
experimental.

## Production boundary and roadmap

The prototype is a design reference, not a second editor. Production implementation should reuse
existing project infrastructure and UI components:

- Reuse `TranscriptPanel`, the subtitle table, the existing audio inspector and timeline clips.
- Reuse revision history, the validated command path and undo/redo.
- Introduce one shared local processing task interface for progress, cancellation, recovery and
  resource scheduling.
- Keep generated stems, transcripts, cues, speaker clusters and authorized references
  project-local and private; never expose unrestricted filesystem/shell access to generated
  content.

Recommended production sequence (owner review):

| PR | Scope | Deliverable |
| --- | --- | --- |
| A | Model management | Verified installation, import, removal and availability |
| B | Native task supervision | Progress, cancellation, recovery and resource scheduling |
| C | Subtitle OCR | Real extraction through the existing Transcript panel |
| D | Dialogue separation | Real separation, preview, apply and restore |
| E | Speech recognition | Fast and accurate transcription |
| F | Characters | Speaker identification, merge and reassignment |
| G | Translation | Editable bilingual dialogue and consent-based translation |
| H | Khmer dubbing | Authorized voice assignment and speech generation |
| I | End-to-end qualification | Real episode, mixing, export and recovery |

PRs A–C form the first usable milestone: import → OCR → correct subtitles → export. Implement that
complete workflow before integrating the remaining models simultaneously. TTS remains conditional
on Stage C3 acceptance; audio-only timing remains subject to manual correction.

## Visual review

The owner-requested visual review of all five mockups at 1366 × 768, 1920 × 1080, 2560 × 1440 and
Windows 125% scaling is recorded with screenshots and measurements in
[`docs/evidence/local-ai-ux/visual-review.md`](evidence/local-ai-ux/visual-review.md). Candidate
mockups live in [`docs/evidence/local-ai-ux/`](evidence/local-ai-ux/). They are review evidence, not
approved automated baselines.

## Open items for owner approval

1. **Visual approval** of the candidate mockups remains open; the review captures have not been
   registered as automated baselines.
2. **Character rail fallback in production:** the prototype uses an on-demand contextual drawer at
   ≤ 1400 px; production should wire the same selection into the existing Inspector tab.
3. **Agent translation hand-off:** the modal shows the consent boundary only; production still
   needs the exact hand-off into the Agent panel and revision-bound staged proposal for applied
   translations.
4. **Prototype-only interactions:** export, import-archive, removal, playback and all task progress
   are simulations. They must be replaced by revision-aware server commands, real file pickers and
   worker events; none of these prototype actions create project revisions.

## Verification

Run locally on branch `t3/local-ai-editor-ux`:

| Check | Result |
| --- | --- |
| `pnpm typecheck` | Passed in all four workspace packages |
| `pnpm --filter @kator/web test` | Passed — 48 test files, 327 tests (including 12 Local AI prototype tests); baseline manifest matched 40 screenshot files |
| `pnpm build` | Passed; the development-only prototype is not emitted into the production editor chunks |
| `pnpm exec prettier --check` on touched files | Passed |
| `pnpm fmt:check` (whole repository) | Fails on pre-existing line-ending formatting in unrelated files; no touched file is listed |
| Chromium visual-review pass (Playwright, local Chrome) | 25 captures across five conditions with zero page overflow and no page errors; primary mockups refreshed |

Not run: server integration/media suites and Gate 6 E2E baselines (unchanged by a
development-only web prototype).
