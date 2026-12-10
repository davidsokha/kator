# 02 — Architecture

## Baseline decisions

TypeScript and React for Phase 0; Tauri 2 with Rust native infrastructure and a Node.js 22 TypeScript sidecar is the approved post-Phase 0 desktop direction ([ADR-D01](adr-d01-native-desktop.md)). Adopt T3 Code's local provider orchestration selectively, `film.html` composition format compatibility with a Kator-owned editor UI (ADR-G4-01) and Kator-owned FFmpeg authoritative export engine (ADR-G6-01), and UI SDK as a headless interaction layer. Do not change the Phase 0 production runtime or start a full Rust rewrite or new NLE engine. Playback/compositing remains an open two-candidate benchmark ([ADR-D02](adr-d02-playback-feasibility.md)); custom Canvas and new media engines require measured evidence.

The execution environment that owns the project files owns project mutations, provider processes and render jobs. Browser/desktop clients are thin clients of a typed local server. Persistent editing does not depend on the UI being open.

```mermaid
flowchart TD
  U[React editor / agent UI] -->|typed RPC| S[Local kator-server]
  A[Local coding agent subprocess] -->|scoped MCP tools| S
  S --> C[Kator Core: validate / plan / apply]
  C --> P[film.html and shot documents]
  S --> D[SQLite operational state]
  S --> M[Shared original media and caches]
  S --> R[Kator FFmpeg export & derived-media jobs]
  R --> M
  S -->|transient UI events| U
```

## Four workspace packages only

```text
kator/
  apps/
    server/src/{agent,analysis,media,render,rpc}/
    web/src/{editor,agent,review,ui}/
  packages/
    contracts/src/
    kator-core/src/{composition,commands,planning,timing,lint,revisions}/
    kator-core/templates/
  tests/
  docs/
  AGENTS.md
  README.md
  package.json
```

Directories are proposed, not a requirement to scaffold empty modules. Workspaces and package manager should follow the selected upstream integration constraints. Keep third-party code and notices traceable. No additional workspace package until a real ownership, build or dependency boundary warrants extraction.

| Package | Owns | Must not own |
| --- | --- | --- |
| `apps/web` | React workspace, preview interaction, editor adapter, review, UI SDK wrappers | Direct authoritative filesystem writes or provider credentials |
| `apps/server` | RPC/MCP, process lifecycle, permissions, project I/O, SQLite, analysis/render jobs, UI routing | Independent duplicate timeline truth |
| `packages/contracts` | Versioned RPC/event schemas, IDs, command and tool DTOs | React, OS-specific I/O, subprocess execution |
| `packages/kator-core` | Pure composition interpretation, timing, edits, plans, validation, conflicts, templates | UI dependencies, provider-specific authentication, privileged process execution |

Core should be testable without an agent, browser or database; rendering-dependent checks are expressed as jobs/results handled by server. Server is the only production write authority. Browser may calculate optimistic previews but not commit changes independently.

## Upstream reuse plan

| Foundation | Reuse goal | Verify before commitment |
| --- | --- | --- |
| T3 Code | Agent providers, subprocess/event plumbing, persistent threads, permission behavior, typed RPC patterns | Actual dependency graph, provider auth, current adapter availability, isolation boundaries, packaging and branding |
| OpenFilm | `film.html` composition format compatibility; editor UI ([ADR-G4-01](08-roadmap-decisions.md#adr-g4-01--kator-owned-editor-workspace-instead-of-openfilms-editor-ui)) and FFmpeg export engine ([ADR-G6-01](08-roadmap-decisions.md#adr-g6-01--kator-owned-ffmpeg-authoritative-export-engine-2026-12-10)) are Kator-owned (OpenFilm runtime dependency retired) | Format semantics and time precision; historical Gate 2 evidence preserved |
| UI SDK | Resizing, multi-select, focus/keyboard, inspector interactions and agent UI tools | Pinned beta API, React adapter, browser/runtime support and license |

Prefer a supported upstream API or package when available; otherwise use a narrow vendored adapter with recorded upstream commit and license. A permanent fork is a gate outcome, not a starting assumption. Keep upstream patches small, independently tested and documented. Do not copy unrelated T3 features. Kator owns the editor and composition-to-FFmpeg export (ADR-G4-01 and ADR-G6-01), not codecs or a general-purpose rendering framework. Preview and export share composition semantics and rational timing, with different execution paths; export reads captured authoritative revisions and registered originals. Reuse small process-lifecycle and resource-control primitives rather than introducing a generic job scheduler.

## UX/UI ownership

[UX/UI guidelines](09-ux-ui-guidelines.md) define the persistent editor shell, semantic tokens, component primitives, accessibility and visual regression contract. Keep the small, on-demand wrapper layer inside apps/web/src/ui/; preserve upstream functionality and document exceptions. No new workspace package, custom timeline rewrite or backend authority change follows from the design guideline.

## Interfaces and state

Typed RPC requests use runtime-validated schemas with stable IDs, request IDs and explicit errors. Server events carry sequence/cursor information so reconnecting clients can rehydrate state and avoid double applying events. Long-running jobs have a job ID, lifecycle (queued/running/succeeded/failed/cancelled), progress and cancellation. Cancellation must not publish incomplete outputs.

Persistent composition and source definitions live in the canonical project. SQLite holds sessions, job metadata, approvals, active proposal references, and cache/index state; it is not a second timeline. Git checkpoints lightweight documents, not media. Cache and proxy files are derived. UI selection, playhead, zoom, panel state and focus are transient (personal workspace settings may persist separately, outside creative history).

## Future architecture (not initial scaffold)

If justified, extract `kator-ui`, `kator-timeline`, `kator-agent`, `kator-media`, `kator-render`, `kator-review`, and `kator-mcp` from existing modules; add `apps/desktop`, workers for Chromium/FFmpeg/transcription and optional skills/test harness directories. Keep the same project contract. Post-Phase 0 Rust infrastructure follows ADR-D01, with clear protocols, single ownership and parity tests; additional native decoding/compositing requires ADR-D02 evidence. Remote execution requires authentication, authorization, transport and media-access review; never expose the local daemon merely because it is headless-capable.

## Package identity

Phase 0 uses `@kator/contracts` and `@kator/core` (workspace directory `packages/kator-core`); `@kator/ui` and `@kator/mcp` remain future extractions, not packages to scaffold. Scope ownership is unverified; workspace-only names until publication is authorized.
