# Baked mannequin motion sequences

The decision and its limits are in [ADR-P1-MOTION](adr-p1-motion-sequence.md). This page records the
isolated slice, its study evidence and the editor integrations.

## Current slice

- **Core** (`packages/kator-core/src/motion-sequence.ts`) owns the closed, Kator-owned mannequin
  pack (`kator-mannequin@1`), its rig, and three original non-contact moves: `jab`, `cross`, and
  `slip`. The pack has a guard base pose and authored cue times and blend bounds. No external model,
  rig, rigging tool, or user import is involved.
- A sequence is `{ packId, background, moves: [{ moveId, speed, pauseAfterMs }] }` with 1 to 10
  moves (the progression HUD has one free-text line per move).
  `background` is a closed enum (`studio_dark` now) defaulting to the dark studio look for
  forward-compatible alternate looks. Unknown fields, other pack/background/move IDs, invalid
  speeds, invalid pauses, and sequences over the limits are refused.
- Core derives one timing plan on the project frame grid. Step boundaries, cue frames, HUD spans,
  and sound sample positions all come from that plan. Visual cues are quantized once to project
  frames, and each sound sample is placed at that frame's time on the audio sample grid.
- Poses are sampled from absolute clip-local frame time, including blend weights. A random seek and
  sequential playback therefore evaluate the same pose with no accumulated state.
- **Server prototype** (`apps/server/src/motion/`) renders the plan with pinned Three.js
  (`three@0.188.0`) in the existing sandboxed clip page. Frames are encoded to an opaque H.264 MP4
  in the project's derived `motion-sequences/` folder. Output is keyed by normalized sequence
  inputs (including background), pack fingerprint, renderer version, project timebase, and output
  dimensions. A new bake reports the WebGL vendor/renderer string and whether it looks like
  software rendering so reference-machine measurements can distinguish hardware from SwiftShader.
  The clip browser launches with GPU disabled, so the baker uses CPU SwiftShader by design and
  reports `software: true`; it does not use hardware WebGL. Failed or interrupted bakes publish no
  partial file.
- The baked picture is opaque and contains only the mannequin studio scene. Its timing plan also
  returns HUD spans and sound cue frame/sample positions so editor integration can place separate,
  editable overlays and audio from the same sequence revision.

## Isolated 9:16 reel fixture

`apps/server/src/motion/motion-sequence-fixture.ts` exports one isolated 9:16 reel through the
existing export path: the baked motion picture, a left-side progression HUD made from editable
free-text clips, and bundled SFX clips placed from the same timing plan. Its browser test checks
the fixture before and after swapping moves and retiming one move to `0.5x`:

- every exported frame shows the HUD highlight row for that frame's active step;
- the mannequin never enters the HUD box in the baked picture;
- every SFX onset lands within one output frame of its cue time;
- the exported frame count follows the retimed plan.

The fixture exercises the existing overlay/audio export paths directly.

## Editor integration

The editor integrations share `apps/server/src/motion/motion-sequence-prepare.ts` (closed input
validation, planning and baking) and `apps/server/src/motion/motion-sequence-edit.ts` (the atomic
command batch).

- The agent calls `make_motion_sequence` with a `sequenceId`, ordered `moves` (1 to 10, with
  optional speed and pause), an optional background, timeline `atSeconds` and an optional video
  track. The tool validates the sequence, lays out the HUD, bakes the mannequin picture into the
  project's `motion-sequences/` derived-media folder and returns one atomic batch of existing edit
  commands.
- The command batch adds the baked picture `insertClip` (carrying the declarative
  `data-kator-motion` record on the clip), `applyTemplate` free-text HUD clips (a base list on one
  overlay track and the active row above it on another, with solid keyframes so the highlight does
  not fade), and library SFX `insertClip` commands. Passing the commands to `propose_revision`
  stages one reviewable proposal; approval persists the sequence in canonical `film.html` through
  the revision-aware command path. No preview/export renderer changes were needed: the picture,
  HUD and sound are ordinary native clips.
- `get_project_summary` lists each saved sequence with its moves, speeds, pauses, step frames and
  seconds, cue frames and sound IDs, and marks its picture clip with `motionSequenceId`.
- Re-running the same `sequenceId` removes the old derived clips and adds revision-tagged new
  clips in one batch, so reorder, retime and background changes appear as removed/added clips in
  staged review. Stale revisions, locked clips/tracks, mismatched bake keys and missing baked
  files reject the whole batch without changing the project.
- The bake is shared with the fixture: output is keyed by normalized inputs, pack fingerprint,
  renderer version, project timebase and output dimensions. A failed bake publishes no partial
  file and returns no commands; a superseded proposal cannot apply its output.

### Manual timeline and Inspector UI

- The cube button in the timeline toolbar opens the motion composer and adds a sequence at the
  playhead with the next free `motion-N` ID. Selecting a generated motion picture clip opens the
  same composer in the Inspector, bound to that clip's sequence ID, start time and track.
- The composer edits the ordered moves (Jab, Cross or Slip), each move's speed (0.25× to 2×) and
  pause after (0 to 5000 ms), with buttons to reorder, add up to 10 moves, or remove moves. It
  shows the planned duration before submitting. Background remains the fixed `studio_dark` look
  until the pack offers another.
- Submission calls `POST /api/projects/:id/motion-sequence/prepare` with the project revision the
  editor saw. The server runs the shared prepare path, plans the command batch for the current
  film, and registers any missing baked picture or library SFX assets as a metadata-only revision
  so the editor can predict and show the edit immediately. The timeline does not change during
  preparation. The returned commands then go through the same revision-aware human edit queue,
  validation, undo and recovery as every other manual edit; stale revisions, locked tracks or
  clips, and missing or mismatched bake files reject the edit without partial changes.
- The editor parses `data-kator-motion` from `film.html` into its read-only clip view. Re-submitting
  an edited sequence replaces its picture, HUD and sounds atomically, just like the agent tool.
  The manual UI does not edit the HUD text or sound assignments separately; those native clips
  remain ordinary editable timeline clips.

The post-wiring startup/idle check on a project without a motion clip is recorded in the study
evidence above. Remaining limits are the fixed background set, button-based move ordering, and the
shared 30-second / 7200-frame sequence cap.

## Checks

Core timing, validation, and deterministic pose tests run with the normal workspace suite. Browser
baking tests run only when `KATOR_CLIP_BROWSER` names a `chrome-headless-shell` that the system
allows to use its sandbox (the same requirement as generated clips). They check opaque MP4 output,
cache reuse, and that random seeks match sequential playback. Editor integration tests cover the
saved `data-kator-motion` record, native HUD/SFX clips, atomic replace on reorder/retime, stale
revision refusal, lock refusal without partial changes, mismatched/missing baked files, the
`make_motion_sequence` browser bake and rendering a project frame from the export plan. The manual
UI checks cover the shared prepare route (validation, fail-closed browser lookup, registered media
without a timeline change, and applying the returned commands), direct human-edit resolution of
motion and library sounds, parsing the motion attribute into the editor view, the composer's
move/edit/conflict/error behavior, and an App-level add-then-Inspector-update flow through the
human edit queue.

A Windows study-machine run on an AMD Ryzen 9 5900HS / 16 GB laptop passed the real-browser
checks and exported the 1080x1920 fixture. It reported SwiftShader (`software: true`), a 1080x1920
bake of about 24 s for 132 frames, a 0.8 MiB cache file and a 26.6 s full fixture export. Those are
single-run baseline observations; see the
[Windows study-machine baseline](evidence/motion-sequence-windows-amd-diagnostic-2027-01-02.md).
Under the [2027-01-02 ADR amendment](adr-p1-motion-sequence.md#amendment--study-machine-2027-01-02),
this laptop is the motion study machine. The unavailable UHD 620 / 8 GB profile remains a separate
Gate 6 requirement.

The study-machine evidence is recorded: repeat 1080x1920 bakes stayed within the provisional
limits (median 23.2 s, 0.8 MiB cache), the fixture played in Kator's WebView2 preview at real time,
and startup matched an empty same-stage project. Idle memory with the loaded 1080x1920 clip was
about 682 MiB versus 538 MiB for the empty project, which is ordinary video-preview cost.
Editor integration may proceed; once wired, re-check that a project without a motion clip adds no
idle or startup cost from the preset. The isolated 9:16 reel fixture is covered by the browser
tests when `KATOR_CLIP_BROWSER` is available.
