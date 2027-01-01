# ADR-P1-3D — Declarative depth presets

**Status:** Proposed. Post-Phase 0 product direction.

## Context

Reels and explainers benefit from perspective motion with a few predictable controls. Kator needs editable parameters that people and agents can review, with preview and export following the same motion. [ADR-G6-01](08-roadmap-decisions.md#adr-g6-01--kator-owned-ffmpeg-authoritative-export-engine-2026-12-10) makes FFmpeg authoritative for export, so a preview-only CSS effect would leave the exported film unchanged.

## Decision

Start with one perspective tilt on an existing visual layer. Add card entrances and title flips after the first preset demonstrates parity. Store a built-in preset ID and bounded, validated parameters in canonical `film.html`. Manual and agent edits use the shared revision-aware command path, including lock checks and property-level descriptions in Visual Change Review. Preset values cannot contain executable code, shader source, or arbitrary asset paths.

Core evaluates renderer-neutral projected geometry from the validated preset and clip-local time. Preview may use CSS to display that geometry, and FFmpeg uses it for export. The first slice uses the existing renderers and dependencies. Check the same frame after direct seeks, sequential playback, and export, covering portrait and landscape framing, transparent edges, and overlap with adjacent layers. Test edge-on geometry and backface visibility before adding title flips. Define visual tolerances for the pinned renderers before running parity checks.

## Follow-on feasibility

The first 3D feasibility candidate is the [baked mannequin motion sequence](adr-p1-motion-sequence.md). Its isolated implementation can proceed in parallel with Gate 6 and the 2.5D workstream. Any later transparent preset still needs alpha, layer order and preview/export parity evidence.

## Scope

Phase 0 and Gate 6 retain their existing acceptance criteria. User-imported `.glb` assets and dedicated 3D clip commands are deferred. A full 3D editor stays off the roadmap.
