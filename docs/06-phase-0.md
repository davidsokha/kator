# 06 — Phase 0 implementation plan

## Objective and boundaries

Prove one integrated vertical slice before investing in a permanent fork, general-purpose video engine, full desktop shell or expanded monorepo. Use React + TypeScript in four workspace packages only. OpenFilm supplied format and isolated rendering feasibility; Kator owns the React timeline/editor (ADR-G4-01) and authoritative FFmpeg export (ADR-G6-01). T3 Code informs Kator's native provider adapters; UI SDK supplies selected behaviors. Start with a minimal project contract and explicit approval, not a complete agent control plane.

The following tasks are acceptance requirements, not a progress report. See the [launch checklist](launch-checklist.md) for current gate status, evidence and blockers. Each gate records exact commit(s), environment, command, output, result and unresolved findings. A failure should trigger a bounded decision: fix, narrow scope, select a supported adapter, or stop and revise the baseline. Do not bypass hard safety or integrity gates.

| Gate | Deliverable and acceptance evidence |
| --- | --- |
| 1. Upstream baseline | Public documentation-only repository after preflight; basic CI; pin exact upstream refs; license/dependency inventory; reproduce minimal upstream build/test; inspect integration APIs and constraints; choose direct package vs narrow vendoring |
| 2. OpenFilm feasibility (historical) | Load one existing composition, import three clips, manually trim/select, play and export; verify round-trip, IDs, timing, stream metadata and asset paths; prove no original modification |
| 3. T3 Code integration | Real Codex session through local server, auth via supported local method, typed tool result and persistent thread; cancel/reconnect; try second provider against same tools; document extraction costs and permission limitations |
| 4. UI SDK integration | Pinned React adapter via thin wrappers: resize panels, multi-select media, property control; test keyboard/focus; exercise agent UI actions through a scoped client bridge; establish minimal shared shell/tokens and initial UI screenshot fixtures |
| 5. Shared editing and economy workflow | Common core command path, minimal context analysis, three templates, semantic rough cut, structural linter, proposal/review/apply, manual lock conflict, checkpoint/restore; run real economy model on fixture |
| 6. Performance and security | Reproducible media benchmarks, preview/export checks, sampled determinism, security negative tests, failure recovery and evidence-based architecture decision |

## Gate-by-gate work items

**Gate 1 — Reuse audit.** Inspect current repository files and exact licenses, package exports, lockfiles, runtime requirements, provider protocols and renderer entry points. Test smallest independent entry point for each. Record provenance and upstream modifications. Set up formatting, typecheck, unit test and minimal integration checks; pin Node/package manager and browser/FFmpeg builds as needed. Avoid installing all optional providers and plugins by default.

**Gate 2 — Creative vertical slice.** Evaluate the upstream format and isolated renderer, as recorded in Gate 2 evidence. Subsequent ADR-G4-01 and ADR-G6-01 replace the runtime editor and exporter; Gate 2 evidence remains historical and is not Kator export acceptance. Adopt `film.html` as a single source of truth after testing stable serialization. Import local fixture assets through a minimal registry; verify clips, tracks, trims, source bounds, preview and MP4 export. Test correct time conversion at 29.97 fps and at least one variable-rate input, even if unsupported cases must be refused. Document which OpenFilm features are retained and exposed.

**Gate 3 — Real agent.** Prove one provider before generalizing. Adapt session start/stop, streamed events, tool calls, permission/review and SQLite session persistence. Expose read-only summary first, then staged proposal tool. Do not hand unrestricted host/project write access to an untrusted process. Use mock provider for CI and real provider for opt-in tests. Second provider is a feasibility requirement to test; if blocked by access, do not claim provider independence.

**Gate 4 — Interaction.** Keep local wrappers around UI SDK beta APIs. Add resizable panels, media selection, property controls, keyboard/focus and scoped UI tools for seek/select/inspector. Existing editor controls may stay in place. Test two client windows: UI commands target the selected client and project; a disconnected client returns unavailable. Follow [UX/UI guidelines](09-ux-ui-guidelines.md): establish the minimal persistent shell, shared tokens and needed wrappers; capture initial deterministic workspace fixtures with explicit baseline approval. Do not rewrite the timeline to Canvas yet.

**Gate 5 — Domain core.** Implement a small validated edit command union, revision-aware atomic apply, staged proposals, lock/override behavior and structural diagnostics. Build local metadata + candidate ranges + labeled contact sheet; implement three tested parameterized templates. Add `assemble_rough_cut` and simple trim/move/split operations, compile plan to existing format, allow one bounded repair. Human and agent mutations share validation. Show proposal before/after summary and accept/reject; add representative review/conflict UI fixtures; restore a checkpoint as a new revision. Keep full transcription/beat analysis, automated routing and parallel worktrees out of scope unless already trivial and necessary to the test.

**Gate 6 — Evidence and exit.** Run tests in document 07, security tests in document 05, and the complete demonstration below. Benchmark the implemented Kator preview, adopted proxy/contact-sheet pipeline and Kator FFmpeg exporter against the [performance specification](gate-6-performance-spec.md). Keep optimization features frozen until acceptance evidence warrants a specific change. Document unsupported media formats, renderer limitations and actual integration effort. Record go/no-go/conditional result for each upstream. A conditional result is not a passed gate.

## Cross-cutting operational requirements

Use [telemetry and diagnostics](10-telemetry-diagnostics.md), [project lifecycle](11-project-lifecycle.md) and [release and maintenance](12-release-maintenance.md) throughout the six existing gates. Gate 1 inventories upstream licensing, provenance and egress; Gate 2 tests import/relink/offline local editing; Gate 3 checks explicit provider consent and separation of diagnostics; Gate 4 retains the minimal shell and fixtures; Gate 5 records bounded local measurements and recovery; Gate 6 tests network behavior, redaction, retention, basic local support export, resource failures and applicable schema-version/recovery behavior. No hosted telemetry, installer/updater, backup scheduler, localization expansion or additional package. Evidence or explicit blockers are required; no claim of passed privacy/recovery gates from documentation alone.

## Demonstration script

1. Start server and web client locally from a clean environment using documented commands.
2. Import three permitted source videos; record hashes and metadata.
3. Start a real Codex session and request a 30-second showcase with a simple title and calm pacing.
4. Agent retrieves summary/contact sheet as supported, selects candidates, invokes semantic tools and creates a proposal.
5. Structural lint passes; preview and inspect duration/clip changes. Reject one proposal in a separate test, proving no accepted changes.
6. Accept proposal, manually trim a clip or adjust title position; set a property lock.
7. Submit a stale proposal and an attempted locked-property change; both must be refused or surfaced as explicit conflicts.
8. Export accepted revision to 1080p MP4. Verify duration, decode, stream presence and sync using fixtures; compare original media hashes.
9. Restart and reopen project/session, restore a checkpoint and demonstrate accepted history remains intact.
10. Record model usage where exposed, latency, local compute, render time, logs, and known issues. Repeat representative edit with an economy model and second provider when available.

## Phase 0 exit criteria

- All hard project integrity and security tests pass; no silent loss of originals, locks or accepted edits.
- Manual and agent edits share the same authoritative composition and validation path.
- Working preview/review/export demonstration with reproducible setup.
- Provider, UI SDK and Kator export integration paths proven or explicit blockers documented for decision; preserve historical OpenFilm feasibility evidence and ADR-G6-01.
- Performance measured against reference workloads, not inferred; unresolved performance limitations classified.
- At least one economy-model baseline evaluated, with cost/usage availability stated; no claim of 90/10 success without evidence.
- Updated decision register with keep/replace/defer for each dependency and a small v0.1 backlog.

Complete the outstanding acceptance work listed in the launch checklist before Phase 0 exit. Do not create the full future package tree, implement speculative features or launch a public release while feasibility remains unproven.
