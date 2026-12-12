# 01 — Product brief

## Vision and problem

Kator is an agent-native video editing IDE, not a chatbot placed on a conventional editor or a text-to-video generator. A user may edit directly, delegate a task to an agent, inspect its proposed changes, refine the resulting timeline and export. The output is an editable project as well as a rendered video. Existing footage, user choices and revisions remain under human control.

The product's advantage is the environment surrounding the model: deterministic editing, local analysis, templates, verification and targeted context. Aim to make inexpensive agents useful for routine tasks instead of depending on large models to perform timestamp arithmetic, invent every animation or repeatedly repair broken renders.

## Intended users and jobs

| User/job | Typical outcome |
| --- | --- |
| Designer or architect | 30–60 second architectural showcase with careful typography and material details |
| Architectural motion graphics creator | Procedural pattern animations, callouts and polished product films |
| Gamer | Select and trim highlights, arrange gameplay, add simple captions |
| Interview/podcast creator | Transcript-driven cuts, captions and B-roll (later semantic workflows) |
| Technical creative | Custom HTML/CSS/SVG/Canvas/Three.js compositions with editable parameters |

Initial audience is the project owner and a small test group. Windows is the first desktop target; the Phase 0 browser-based development app precedes packaging. No cloud backend or subscription service is required. Local media stays local by default; external agents may receive selected context if allowed.

## Flagship launch workflows

Short-Drama → Khmer Reel and Informative / Infographic Explainer are the owner-selected flagship workflows for the usable Windows product. Both compose from a shared, declarative P1 vocabulary and the existing editor/review/export engine. See [flagship workflows](flagship-workflows.md) for proposed sequencing, scope and acceptance; Phase 0 remains unchanged.

## Core experience

1. Create/open a project; import local assets without altering originals.
2. Play and inspect an editable multitrack composition; select and trim a clip manually.
3. Open a project-bound agent session; choose an available provider/model and editing instruction.
4. Agent retrieves compact media context, proposes semantic edits and receives validation feedback.
5. Review duration changes, affected clips, before/after previews and warnings. Accept or reject a proposal; do not silently apply it.
6. Continue manual refinement, preserve explicit user locks, checkpoint or restore a revision.
7. Export an MP4 and retain the editable project.

Illustrative instruction: “Create a 30-second architecture showcase from these three clips, keep pacing calm, add a minimal opening title, and preserve my title position.”

## Workspace design

A restrained desktop IDE with a media bin, preview monitor, timeline, inspector, and agent workspace. The workspace should feel like one editor, not several upstream applications embedded in frames. Use neutral surfaces, clear typography, dense but readable controls, practical hit targets, keyboard navigation, and few decorative borders. Reuse interaction primitives; avoid building a design system from scratch.

| Area | Responsibility |
| --- | --- |
| Media bin | Import, search, select, view metadata and contact sheets |
| Preview | Play/pause, timecode, seek, inspect frames and proposed output |
| Timeline | Tracks, clips, trims, selection, playhead, audio, procedural shots |
| Inspector | Position, text, duration and other supported properties; manual locks |
| Agent panel | Provider/model, sessions, prompt, events, tools, approvals, errors |
| Review | Proposed vs current revision, changed clips, warnings and accept/reject |
| Export | Settings, progress, cancellation, destination and final verification |

Phase 0 uses a Kator-owned React editor and agent panel because the published OpenFilm studio UI is not embeddable under the accepted boundaries. Retain `film.html` format compatibility; Kator owns the editor ([ADR-G4-01](08-roadmap-decisions.md#adr-g4-01--kator-owned-editor-workspace-instead-of-openfilms-editor-ui)) and FFmpeg export ([ADR-G6-01](08-roadmap-decisions.md#adr-g6-01--kator-owned-ffmpeg-authoritative-export-engine-2026-12-10)). OpenFilm rendering is historical feasibility evidence, not a runtime dependency. UI SDK is used via local wrappers for a small set of interactions; don't redesign every upstream component. Canvas timeline rendering is a possible optimization, not a prerequisite. Maintain accessible semantic controls and keyboard navigation even if Canvas is introduced.

## Success and non-goals

Success means the same source assets can be edited manually and through an agent, with a validated timeline, a review step, a successful export and no silent loss of human edits. Secondary success is measurable context/cost efficiency on repeated test jobs.
Not a Phase 0 goal: competing with full professional NLEs; AI-generated footage; custom codecs or a general-purpose NLE engine; cloud collaboration; mobile editing; remote/Tailscale workflows; advanced grading; multi-agent worktree UX; marketplace; automatic paid model escalation; arbitrary custom procedural code from economy models. These may be evaluated later, not implied by the initial release.
