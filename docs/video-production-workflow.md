# Video Production Workflow for Kator Agents

> Single source of truth lives in [video-production-guide.ts](../apps/server/src/agent/video-production-guide.ts).
> Agents receive the compact playbook automatically when starting a turn on an empty timeline, and can fetch detailed sections on demand with `get_production_guide({ topic })`.

## Stages

1. **Audit & Setup** — Read `get_project_summary` and `get_capabilities`. Install missing Local AI packages (`clip-browser`, `kokoro-82m`, `voxpocket-v6.3`) with `install_local_model` in chat when needed. Set stage dimensions with `setStage` unless the user already chose a shape.
2. **Voice First** — Write a tight script with a 2-second hook (~2.2 words/s) and generate all lines in one `make_speech` call. Size every visual beat from returned `sourceOutTicks` with `>= 0.25s` breathing room between lines.
3. **Locked Visual System & Hero Preview** — Write one reusable 1–2 KB CSS/SVG style block and paste it verbatim into every `make_clip` page. Preview Scene 1 first with `make_clip(..., previewAt: [0.2, 2.5, 4.5])` (~2 s still contact sheet, no video saved) before committing to full 30 fps renders.
4. **Time Budget & Visual Variety** — Default to 5–6 scenes and at most 2 clip re-renders so QA finishes inside the turn limit. Mix animated SVG, user media, and clean type-only beats; avoid repetitive `01 / 06` counter pills and stacked primitive ovals.
5. **Transition-Tail Rule** — For any cut using a transition of length `T` (e.g. `0.5s`), render the outgoing `make_clip` at `beat + T` seconds with motion alive through the tail, and insert it with `sourceOut = beat`. The spare tail absorbs the transition so narration timing never shifts.
6. **Two-Pass Assembly** — Stage footage, narration (`duckOthers: true`), and SFX/music bed first (`propose_revision`, `mode: "replace"`). Then append native `free_text` titles, `setCaptions`, and `setTransition` (`mode: "add"`). Keep headlines non-redundant with captions and clear of caption bands and edge safe zones.
7. **Deterministic Lint & Visual/Audio QA** — Inspect hero, mid-scene, and transition frames with `get_edit_frames`, resolve any `lintEdit` warnings (`TITLE_CAPTION_OVERLAP`, `TEXT_OUTSIDE_SAFE_ZONE`, `TITLE_TOO_BRIEF`, `MIXED_FONT_FAMILIES`, `SPEECH_CUT_OFF`, `SPEECH_OVERLAPS`), call `listen_to_edit` if available, and call `export_sequence` last only when the user requested an MP4.

## Preset-Tailored Workflows

When starting on an empty timeline, `buildCreationPlaybook(prompt)` detects matching Home presets (and natural equivalents) and appends a compact preset-specific recipe. Agents can also fetch any preset's full guide via `get_production_guide({ topic })`:

| Preset | Aspect | Key workflow overrides |
| --- | --- | --- |
| `chaotic_vlog` | 9:16 | 1.5–3s hard jump cuts, silence trimming, alternating punch-in zoom, snappy location callouts + energetic captions + SFX pops |
| `logo_reveal` | 16:9 | Skip narration unless asked; 1 hero `make_clip` SVG (verified via `previewAt`) with entrance, light sweep, 2s hold, native tagline, single SFX sting |
| `walkthrough` | 16:9 | Calm 4–6 chapter flow driven by narration, 0.5s cross-dissolves with transition tails, left-aligned lower-third chapter labels |
| `science_concept` | 16:9 | Voice-first 5–6 animated SVG diagrams sharing one verbatim 1–2 KB CSS/SVG style block, `previewAt` check on Scene 1, non-redundant data callouts |
| `product_showcase` | 1:1 | Tight 20s 5-beat arc (hero hook, 3 feature beats, CTA), centered square balance, high-contrast 2–4 word feature cards, 0.25–0.35s cuts/wipes |
| `montage` | 9:16 | Beat-first editing via `find_beats`, 1.5–3s rhythmic cuts, warm cohesive framing + gentle zoom keyframes, minimal opening title card only |
