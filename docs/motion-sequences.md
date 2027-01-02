# Baked mannequin motion sequences

The decision and its limits are in [ADR-P1-MOTION](adr-p1-motion-sequence.md). This page records the
isolated first slice and what remains before editor integration.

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

The fixture only exercises existing overlay/audio export paths. The sequence is still not persisted
in `film.html` and no editor or agent command exists yet.

## Not yet wired

Editor integration is not implemented yet: the preset is not written to `film.html`, exposed as an
agent command, or inserted into preview/export. There is also no UI for editing a sequence. The
current slice is importable and tested in isolation; the study evidence above unblocks editor
integration.

## Checks

Core timing, validation, and deterministic pose tests run with the normal workspace suite. Browser
baking tests run only when `KATOR_CLIP_BROWSER` names a `chrome-headless-shell` that the system
allows to use its sandbox (the same requirement as generated clips). They check opaque MP4 output,
cache reuse, and that random seeks match sequential playback.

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
