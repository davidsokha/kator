# ADR-P1-MOTION — Baked mannequin motion sequences

**Status:** Owner approved implementation in parallel with Gate 6 on 2027-01-01. Initial scope is one isolated vertical slice.

## Decision

Build one declarative motion-sequence preset to test whether creators can reorder or retime a short mannequin routine and keep the picture, HUD and sound in sync. Use one Kator-owned or redistribution-cleared rig, three original non-contact motions with compatible poses, one fixed camera and an opaque studio background. The fixture includes a repeated move, a speed change and a pause.

The sequence uses a versioned pack ID and an ordered list of move IDs, speeds and pauses. Clip metadata defines duration, cue time and blend bounds. Core validates those inputs and derives one timing plan for pose sampling, HUD changes and audio placement. Quantize visual cues once to the project frame grid and place sound at the resulting frame time on the audio sample grid. Sample source poses and blend weights at absolute clip-local time so random seeks and sequential bakes agree.

Prototype in isolation with pinned Three.js and evaluate hidden WebView2 capture on the reference machine. Bake frame by frame to an opaque video through FFmpeg. Preview and export use the same baked picture, and HUD and sound remain in the existing editable overlay and audio paths. Derived output is keyed by normalized inputs, pack fingerprints, renderer version and output settings. Keep capture local with approved assets and fail closed if isolation cannot be enforced.

For editor integration, persist the sequence in canonical `film.html` using the shared revision-aware command path and existing staged review. Generated picture and cue placements derive from the same sequence revision. Verify that failed or superseded bakes cannot attach stale output and that locked edits and stale writes are rejected without partial changes.

## Evidence before editor integration

- Verify pose repeatability through blends and confirm that the HUD and sound line up with the intended frame in the exported reel after reorder and speed changes.
- Record bake wall time, peak memory, cache size and baked playback on Windows with UHD 620 and 8 GB RAM. Compare startup and idle memory against a same-machine project without the preset. Set numeric bake and memory limits before running the study. Missing hardware evidence leaves integration pending.
- Stop the slice if deterministic sampling, local isolation or the agreed resource limits fail.

Development can proceed while Gate 6 remains open. The slice is outside Gate 6 acceptance and does not change [ADR-D02](adr-d02-playback-feasibility.md) or expand the existing generated-clips runtime. Perspective tilt remains an independent 2.5D workstream. Live WebGL playback, alpha output, user model or motion imports, paid packs, and rigging tools are deferred.
