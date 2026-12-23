# Local AI workflow overhaul

Proposal for review against 8e0a04e and the alpha.5 release line. No gate or architecture change. Follow [ADR-LA-01 and LA-02](08-roadmap-decisions.md#adr-la-01--local-ai-editor-ux-design-decisions-owner-approved-2026-12-16) and the [launch checklist](launch-checklist.md).

## Implementation status

The first editor pass connects a single placement, reviewed text, translation review, offline subtitle switching, line generation, voice management and staged audio. The header can reopen Dub. Remaining work includes sharing unapplied drafts between tools, following a line across panels, per-stage task recovery, agent parity and installed Windows qualification. The observations below describe the starting point.

## Goal

A person can correct one line, translate it, hear it in the chosen voice and place it in the edit without copying text, repeating analysis or losing prior work. Each step is optional. Keep preview and timeline visible.

## What breaks continuity today

| Observed path | Consequence |
| --- | --- |
| [EditorShell](../apps/web/src/editor/EditorShell.tsx) passes the first media ID to Dub and gates Voices on media presence. [Transcript](../apps/web/src/editor/TranscriptPanel.tsx) has separate asset selection and placement mapping. | Selecting clip B can leave Dub targeting A. Voice management is coupled to having footage. |
| [CaptionsPanel](../apps/web/src/editor/CaptionsPanel.tsx) translates the full cue list and submits replacement text. [App](../apps/web/src/App.tsx) supplies consent on invocation. | There is no side-by-side review before replacement or selected-line scope in this action. |
| [Dub routes](../apps/server/src/dubbing-routes.ts) can acquire fresh speech and OCR for a new session. [Workspace](../apps/web/src/editor/DubbingWorkspace.tsx) submits generation separately from caption editing. | A corrected transcript or translated timeline is not an explicit input choice. Users can pay for translation twice. |
| [Speak](../apps/web/src/editor/VoicePanel.tsx) offers a WAV download. Dub has its own checkpoint, audition, mix and proposal path. | A short voiceover takes a separate trip through file import. |
| Speak and Dub share the quality selector and voice list. Settings, inline readiness, Dub progress and the task list expose different parts of the work. | Keep the working controls. Connect each task to its source, result and next action. |

## Interaction model

Use the existing Transcript and Subtitles surfaces as two views of the same work. Transcript shows source time. Subtitles shows edited timeline time. A shared header identifies the project item, selected range, language and line count. Selecting a line seeks the preview. Switching views follows the same line where a mapping exists. Never silently change the source of a running job.

| Starting point | Primary action | Result |
| --- | --- | --- |
| Footage without text | Transcribe speech or read on-screen text | Review timed lines, then add subtitles or use them directly for Dub |
| Imported or edited subtitles | Translate selection or generate speech | Reuse exact text and timeline timing. Skip recognition. |
| Existing Khmer text | Assign voice and preview line | No provider needed for speech. Generate selected lines or the full track. |
| Blank project | Speak or manage voices | Preview, save WAV or add audio at playhead |
| Quick Dub | Review source, language, voices and requested steps, then generate | Same steps and drafts as manual work. Pause for missing input or permission. |

Show source text and one editable translation together. Spoken wording follows the translation until explicitly customized. Collapse timing, pronunciation and model details by default. Use the same voice picker, audition button and quality choices everywhere. Keep the translation provider distinct from the local speech model. Settings owns downloads, storage, removal and acceleration. A missing model opens its install action with size and returns to the same source after installation. No new permanent sidebar.

## What the editor should feel like

**Select a clip and choose Dub in Khmer.** Keep the playhead and selection in place. The existing Dub view opens with a compact summary, for example **Scene 2 · 00:18–00:42 · 8 Khmer subtitles**. Show the chosen voice, a preview button and **Generate 8 lines**. No model picker, language question or online request is needed when the text is already Khmer. Keep quality and voice overrides available in the same view.

| What the user has | What Kator offers first | What Kator skips |
| --- | --- | --- |
| A selected Khmer subtitle | **Hear this line** with the assigned voice | Recognition, translation and full-track rendering |
| A clip with reviewed foreign subtitles | **Translate 8 lines** with provider and text scope visible | Recognition and OCR |
| A clip with a corrected transcript | **Use reviewed transcript** scoped to the selected placement | Reanalysis and compulsory subtitle insertion |
| A clip with no text | **Transcribe speech** with **Read on-screen text** as an alternative | Automatic OCR of unrelated screen text |
| An unfinished job | **Resume review** with the last selected line and status | Repeating completed steps |
| Text without footage | **Speak** with preview, save and add to timeline | Creating a Dub session |

**Choose only when ambiguous.** A direct action on a subtitle uses that line. Otherwise use the explicit timeline selection, then an unambiguous placement under the playhead. Show a source chooser when there are overlapping placements, conflicting text versions or no clear target. A media-library selection can start source analysis, but placing results requires a timeline destination. Never infer ownership from time overlap alone. Do not switch a running job when the user clicks elsewhere.

**Review in context.** Keep one compact list. Each row shows time, speaker, editable text and play. Expand the selected row for the original, spoken variant and timing details. Show only actionable warnings, such as **0.8 s too long**. Offer **Shorten**, **Edit** and **Retry line** there. A provider-assisted rewrite discloses its scope before sending. Keep the last good take playable until the replacement is accepted.

**Finish without surprises.** Preview the mix against the selected clip. Default to adding audio only when subtitles already exist. Make subtitle replacement explicit. Show the affected range and conflicting clips before staging. Return to the same selection after accept, reject or undo. Let the user keep editing while generation runs and return through the header task list.

## First implementation boundary

The [current staging path](../apps/server/src/index.ts) can clear the whole Khmer dub track, insert the mix at zero and submit a complete caption replacement. Changing only the selected asset in the UI would leave those behaviors intact. Fix placement and staging together before enabling selection-based Dub.

- Reuse [transcript placement mapping](../apps/web/src/editor/transcript-plan.ts). Resolve the selected clip ID against the authoritative revision on the server. For normal-speed footage, source 00:05–00:29 placed at 00:18–00:42 maps source 00:07 to timeline 00:20. Existing timeline subtitles already use timeline time. Convert exactly once.
- Use a placement-specific session and recovery key. A second occurrence of the same file may share source analysis, never the first occurrence's edited lines or mix. Reject unsupported retiming and ambiguous boundary-crossing lines with a specific explanation.
- Scope the mix to the selected duration and insert at the placement start. Preserve unrelated clips and caption formatting. Block conflicting or locked destinations until resolved. Stage media registration and edits together so rejection leaves the project revision unchanged.
- Test with three clips and a repeated middle source. Correct one Khmer line in the second occurrence, preview it, stage audio, reject, then accept and undo. Verify exact placement, zero provider or recognition calls, unchanged neighboring edits and no new revision on preview or rejection. Move the clip during generation and verify stale staging is refused.

## Delivery order and acceptance

1. **Fix targeting and reuse reviewed lines.** Show the active source in Dub. Offer selected timeline subtitles, reviewed transcript, or fresh analysis. Bind work to project, revision, asset fingerprint and placement or cue IDs. Start with one placement. Require a choice for repeated clips and explicitly reject unsupported multi-asset ranges. Test A/B selection, trimmed and repeated clips, stale revisions and switching projects mid-job. A corrected Khmer caption must reach synthesis unchanged with zero recognition or provider calls.
2. **Unify translation review.** Share scope, provider, target language and draft results between Subtitles and Dub. Show what text leaves the device and where before sending. Support selected, missing and all lines. Preview differences, then apply through one validated command or discard. Reject missing, duplicate and unknown cue IDs. Test cancellation, provider failure, concurrent edits, locks and undo. A manual translation must remain usable offline.
3. **Connect voices and audio.** Make Voices available without media. Use one library and distinct source speakers and assigned voices. Add preview and regenerate to each line, plus Add at playhead for Speak. Reuse existing scoped staging and proposal review for generated media. Verify timing, collision handling, rejection, rollback and no duplicate registration. Preserve accepted audio until replacement is approved.
4. **Unify progress and recovery.** Connect header tasks to the exact line, source or install. Show measured progress or an indeterminate state, plus cancel, retry and reopen. Reuse verified outputs after restart. Mark affected lines for review when source text, translation, timing, voice or quality changes. Never overwrite locked lines. Test cancellation during each stage and restart after partial synthesis.
5. **Consolidate and verify.** Route quick Dub and agent actions through the same operations, status and permissions. Remove duplicated actions only after parity. Check English and Khmer, keyboard navigation, narrow panels, installed Windows builds and missing-model states. Review screenshots before updating baselines. Keep speaker detection and separation optional. Qualify them independently before promising automatic speaker assignment.

## Data and release boundaries

Keep film.html authoritative. Source transcripts, translated drafts and audio caches are derived or staged artifacts. Map source intervals to timeline placements explicitly. Revalidate revision, locks and input identity before applying a result. A stale result stays available for review. No independent writable timeline or automatic provider fallback.

Use mock providers and synthetic fixtures in CI. Before release, walk a three-clip project through corrected text, translation, audition, one-line regeneration, acceptance, undo, reopen and MP4 export. Verify untouched lines retain their audio and the original media stays unchanged. Record provider requests and repeated recognition jobs in test fixtures only. Keep release evidence separate from this proposal.
## Development checks

Local working tree based on 076680734eb79931f036a00e1b20ebf3ffee7c2b. Focused Vitest runs passed 127 tests. The staging test exceeded five seconds under concurrent typechecks and passed with the extended timeout. A Chrome component smoke check at 360 px switched both subtitle versions and requested one Studio line with external text consent off. No screenshot baseline, installed-app run, real provider, model synthesis or export qualification.

```sh
pnpm --dir packages/kator-core test src/reel.test.ts
pnpm --dir apps/server test src/dubbing-routes.test.ts src/dubbing-session.test.ts src/dubbing-tts.test.ts src/dubbing-translation.test.ts src/captions-translate.test.ts --testTimeout=20000
pnpm --dir apps/server test src/agent/agent-media-tools.test.ts --testTimeout=20000
pnpm --dir apps/web exec vitest run --config ../../vitest.config.ts --root . src/editor/captions-translate.test.tsx src/editor/DubbingPanel.test.tsx src/editor/voice-panel.test.tsx src/editor/LocalTasksIndicator.test.tsx src/editor/transcript-panel.test.tsx src/editor/edit-planning.test.ts src/editor/workspace-store.test.ts
```
