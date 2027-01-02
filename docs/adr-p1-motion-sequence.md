# ADR-P1-MOTION — Baked mannequin motion sequences

**Status:** Owner approved implementation in parallel with Gate 6 on 2027-01-01. Initial scope was one isolated vertical slice; the agent-tool and manual timeline/Inspector editor integrations are implemented.

## Decision

Build one declarative motion-sequence preset to test whether creators can reorder or retime a short mannequin routine and keep the picture, HUD and sound in sync. Use one Kator-owned or redistribution-cleared rig, three original non-contact motions with compatible poses, one fixed camera and an opaque studio background. The fixture includes a repeated move, a speed change and a pause.

The sequence uses a versioned pack ID and an ordered list of move IDs, speeds and pauses. Clip metadata defines duration, cue time and blend bounds. Core validates those inputs and derives one timing plan for pose sampling, HUD changes and audio placement. Quantize visual cues once to the project frame grid and place sound at the resulting frame time on the audio sample grid. Sample source poses and blend weights at absolute clip-local time so random seeks and sequential bakes agree.

Prototype in isolation with pinned Three.js and evaluate hidden WebView2 capture on the reference machine. Bake frame by frame to an opaque video through FFmpeg. Preview and export use the same baked picture, and HUD and sound remain in the existing editable overlay and audio paths. Derived output is keyed by normalized inputs, pack fingerprints, renderer version and output settings. Keep capture local with approved assets and fail closed if isolation cannot be enforced.

For editor integration, persist the sequence in canonical `film.html` using the shared revision-aware command path and existing staged review. Generated picture and cue placements derive from the same sequence revision. Verify that failed or superseded bakes cannot attach stale output and that locked edits and stale writes are rejected without partial changes.

## Evidence before editor integration

- Verify pose repeatability through blends and confirm that the HUD and sound line up with the intended frame in the exported reel after reorder and speed changes.
- Record bake wall time, peak memory, cache size and baked playback on the Windows study machine defined in the [2027-01-02 amendment](#amendment--study-machine-2027-01-02). Compare startup and idle memory against a same-machine project without the preset. Set numeric bake and memory limits before the study. Missing study evidence leaves integration pending.
- Stop the slice if deterministic sampling, local isolation or the agreed resource limits fail.

Development can proceed while Gate 6 remains open. The slice is outside Gate 6 acceptance and does not change [ADR-D02](adr-d02-playback-feasibility.md) or expand the existing generated-clips runtime. Perspective tilt remains an independent 2.5D workstream. Live WebGL playback, alpha output, user model or motion imports, paid packs, and rigging tools are deferred. The isolated slice and its open evidence are recorded in [motion sequences](motion-sequences.md).

## Amendment — study machine (2027-01-02)

The owner confirmed on 2027-01-02 that no Intel UHD 620 / 8 GB RAM machine is available. That profile belongs to the separate Gate 6 reference requirement and is unchanged. Motion-sequence results must not be described as UHD 620 / 8 GB evidence.

For this motion-sequence study, the study machine is the available Windows laptop: Windows 11 Home `10.0.26300` x64, AMD Ryzen 9 5900HS (8 cores / 16 threads), 16 GB RAM and AMD Radeon integrated graphics. The baker runs on CPU SwiftShader with the GPU disabled; a separate laptop GPU is not used. The [2027-01-02 Windows diagnostic](evidence/motion-sequence-windows-amd-diagnostic-2027-01-02.md) is the first study-machine baseline: 1080x1920 at 30 fps, 132 frames baked in about 24 s, 0.8 MiB cache file, full reel fixture exported in 26.6 s, SwiftShader `software: true`, and sampled process-tree working set about 1.4 GB.

Provisional study limits for a 1080x1920, 30 fps bake of up to 150 frames on this machine:

- bake wall time at most 60 s;
- cache file at most 4 MiB;
- sampled process-tree working set at most 2 GB;
- cached playback meets the existing playback target, with no added idle or startup cost when a project has no motion clip.

The initial diagnostic predates these limits and is a baseline, not a pass/fail result. Repeat bakes met the limits, and the [study evidence](evidence/motion-sequence-windows-amd-diagnostic-2027-01-02.md) records the Kator WebView2 results: the 9:16 fixture played in preview at real time, startup was within run-to-run noise of an empty same-stage project, and the loaded clip added about 144 MiB to idle process-tree working set (ordinary video-preview cost). Editor integration is implemented through the `make_motion_sequence` agent tool and the manual timeline/Inspector UI, canonical `data-kator-motion` records in `film.html`, native HUD/sound clips and staged review; the post-wiring empty-project check showed no measurable startup or idle cost. Manual edits pass through the shared revision-aware human edit path after the shared prepare/bake step. No Gate 6 threshold, release requirement or public performance claim is relaxed.
