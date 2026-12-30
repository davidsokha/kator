# ADR-P1-3D — Declarative depth presets

**Status:** Proposed. Post-Phase 0 product direction.

## Context

Reels and explainers benefit from perspective motion with a few predictable controls. Kator needs editable parameters that people and agents can review, with preview and export following the same motion. [ADR-G6-01](08-roadmap-decisions.md#adr-g6-01--kator-owned-ffmpeg-authoritative-export-engine-2026-12-10) makes FFmpeg authoritative for export, so a preview-only CSS effect would leave the exported film unchanged.

## Decision

Start with one perspective tilt on an existing visual layer. Add card entrances and title flips after the first preset demonstrates parity. Store a built-in preset ID and bounded, validated parameters in canonical `film.html`. Manual and agent edits use the shared revision-aware command path, including lock checks and property-level descriptions in Visual Change Review. Preset values cannot contain executable code, shader source, or arbitrary asset paths.

Core evaluates renderer-neutral projected geometry from the validated preset and clip-local time. Preview may use CSS to display that geometry, and FFmpeg uses it for export. The first slice uses the existing renderers and dependencies. Check the same frame after direct seeks, sequential playback, and export, covering portrait and landscape framing, transparent edges, and overlap with adjacent layers. Test edge-on geometry and backface visibility before adding title flips. Define visual tolerances for the pinned renderers before running parity checks.

## Follow-on feasibility

Consider one built-in phone reveal only after 2.5D evidence shows a validated workflow needs actual 3D. A separate owner-approved, timeboxed ADR must define the fixture, acceptance thresholds, isolation and stop conditions. [ADR-D02](adr-d02-playback-feasibility.md) covers playback feasibility. [ADR-GC-01](08-roadmap-decisions.md#adr-gc-01--generated-clips-drawn-by-a-sandboxed-browser-owner-approved-2026-12-26) provides a precedent for isolated baking, and extending that path to Three.js and transparent output requires explicit approval.

Test baking first with a built-in mesh and an approved screenshot asset. Evaluate frames by clip-local time at the output frame rate, using a pinned renderer. Reuse the baked alpha media for preview and FFmpeg composition in timeline order. Key derived files by preset and validated props, asset fingerprints, renderer version, duration, frame rate, output dimensions, and alpha format. Test transparency over light and dark footage, layer order, reproducible seeks, and cache invalidation.

Measure bake time, cache size, playback with overlapping clips, and startup and idle cost on a project without 3D against a same-machine baseline. Use the [Gate 6 reference hardware](launch-checklist.md) for the proposed targets of at most 2 s cold start, at most 300 MB idle RAM, and at least 29 fps at 30 fps playback. Any live-rendering follow-up needs a measurable advantage over baking and must use a single lazy renderer with a capped preview buffer. Missing reference-hardware evidence leaves feasibility open. Failure to meet the study criteria ends it without integration.

## Scope

Phase 0 and Gate 6 retain their existing acceptance criteria. User-imported `.glb` assets and dedicated 3D clip commands are deferred. A full 3D editor stays off the roadmap.
