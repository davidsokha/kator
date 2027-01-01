# Video Production Workflow for Kator Agents

> Single source of truth lives in [video-production-guide.ts](../apps/server/src/agent/video-production-guide.ts).
> Agents receive the compact playbook automatically when starting a turn on an empty timeline, and can fetch detailed sections on demand with `get_production_guide({ topic })`.

## Stages

1. **Setup** — Read `get_project_summary` and `get_capabilities`. Install missing Local AI packages with `install_local_model` in chat when needed. Set the stage unless the user already chose a shape.
2. **Story, then storyboard** — Before anything is drawn or spoken, the agent writes the story in one sentence with a "but" and a "so", then the script, and edits it (topic `story`). It sketches all shots as rough shapes on one sheet (topic `storyboard`, `make_clip` with `previewAt`) and repairs the order and the weakest shot there. Each shot is then drawn as two clips, background and subject, on two tracks, so that either can be changed alone ([generated clips](generated-clips.md#background-and-subject-as-two-clips)). The look follows: one palette with its light source and one type pairing (topics `look`, `svg_scene`, `ink`).
3. **Voice first** — Generate all lines in one `make_speech` call (~2.2 words/s, hook in 2 seconds). Size every beat from `sourceOutTicks` with `>= 0.25s` between lines.
4. **2D unless 3D is asked for** — Films are drawn as flat 2D illustration with `kit.ink` (topic `ink`): bold shapes, few colours, sprayed shading. When the user asks for 3D animation, subjects are built with `kit.sculpt` (topic `sculpt`) from limbs and balls in three dimensions, which Kator lights, shades and covers with skin or fur. The agent does not choose 3D by itself. The user's own media comes first.
5. **Shots** — Cropped, lit from one side, layered in depth, with a moving camera from the scene kit. Preview every scene with `previewAt` and redo one that could pass for a template.
6. **Time budget** — 20–35 seconds in 5–7 shots by default, and at most 2 clip re-renders. 30 seconds of layered 1080p scenes take about 6 minutes to draw.
7. **Transition-tail rule** — Hard cuts by default. For a transition of `T` seconds render the outgoing clip at `beat + T` and insert it with `sourceOut = beat`.
8. **Two-pass assembly** — Footage, narration and sound first (`mode: "replace"`), then native titles, captions and transitions (`mode: "add"`). Titles only on 2–4 key shots, placed where the shot leaves room.
9. **QA** — Inspect the hook, each shot and each transition with `get_edit_frames`, resolve `lintEdit` warnings, call `listen_to_edit` if available, and `export_sequence` last only when the user requested an MP4.

## Preset-Tailored Workflows

When starting on an empty timeline, `buildCreationPlaybook(prompt)` detects matching Home presets (and natural equivalents) and appends a compact preset-specific recipe. Agents can also fetch any preset's full guide via `get_production_guide({ topic })`:

| Preset | Aspect | Key workflow overrides |
| --- | --- | --- |
| `chaotic_vlog` | 9:16 | 1.5–3s hard jump cuts, silence trimming, alternating punch-in zoom, snappy location callouts + energetic captions + SFX pops |
| `logo_reveal` | 16:9 | Skip narration unless asked; 1 hero `make_clip` SVG (verified via `previewAt`) with entrance, light sweep, 2s hold, native tagline, single SFX sting |
| `walkthrough` | 16:9 | Calm 4–6 chapter flow driven by narration, 0.5s cross-dissolves with transition tails, left-aligned lower-third chapter labels |
| `science_concept` | 16:9 | Voice-first 5–6 animated SVG diagrams sharing one palette and `kit.scene` look, `previewAt` check on every scene, non-redundant data callouts |
| `product_showcase` | 1:1 | Tight 20s 5-beat arc (hero hook, 3 feature beats, CTA), centered square balance, high-contrast 2–4 word feature cards, 0.25–0.35s cuts/wipes |
| `montage` | 9:16 | Beat-first editing via `find_beats`, 1.5–3s rhythmic cuts, warm cohesive framing + gentle zoom keyframes, minimal opening title card only |
