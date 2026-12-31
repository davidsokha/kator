# Kator — coding agent instructions

Read `README.md` and the twelve specifications in `docs/` before proposing implementation. Follow the [current gate status and evidence](docs/launch-checklist.md), the specifications and the accepted decision register. Distinguish requirements, implemented paths, isolated feasibility and accepted gates. If upstream evidence contradicts a decision, document the finding and propose a narrow ADR instead of silently changing direction.

## Non-negotiable rules

- Phase 0 has four workspace packages: `apps/server`, `apps/web`, `packages/contracts`, `packages/kator-core`. Use React and TypeScript. Do not scaffold the future package tree. Follow [ADR-D01](docs/adr-d01-native-desktop.md) for post-Phase 0 native infrastructure and [ADR-D02](docs/adr-d02-playback-feasibility.md) for isolated, timeboxed playback research; do not integrate a new renderer or runtime into Phase 0.
- Preserve one canonical composition (`film.html` initially); no independent writable timeline database or JSON timeline. Derived analysis and plans are allowed.
- All persistent edits pass through the same revision-aware validated command path. Transient UI tools do not create project revisions. Do not allow silent stale writes, locked-property overwrites or partial accepted mutations.
- Preserve originals; use approved media IDs, read-only access and scoped staging. Never copy large media into Git worktrees. Never change/delete user originals as cleanup.
- Keep models responsible for creative choices, not frame arithmetic. Prefer compact context, semantic tools, tested templates and deterministic validation. No unapproved paid escalation or external media transfer.
- Do not expose provider credentials, unrestricted shell/filesystem tools or privileged renderer APIs to generated content. If isolation cannot be enforced, disable the unsafe feature.
- Keep Kator's MIT license intact; follow [trademark and brand policy](TRADEMARK.md), preserve upstream copyright/license notices and do not import assets or code without provenance and compatible terms. Do not claim trademark clearance or registration.
- Reuse upstream code selectively; pin provenance, preserve notices, and record deviations. Avoid speculative rewrites, unrelated refactors and permanent forks before feasibility evidence.
- Do not fabricate test results, costs, benchmarks, provider capabilities or licenses. Unavailable metrics are unavailable, not zero.

## Privacy, lifecycle and maintenance rules (mandatory)

Read [privacy commitments](PRIVACY.md), [telemetry and diagnostics](docs/10-telemetry-diagnostics.md), [project lifecycle](docs/11-project-lifecycle.md) and [release and maintenance](docs/12-release-maintenance.md). No undisclosed outbound requests, remote analytics SDKs, automatic crash uploads, session recording or fingerprinting. Local optional diagnostics are bounded and allowlisted; never log raw private content, credentials, paths or tool payloads. Provider consent is separate from telemetry; verify actual upstream egress. Export diagnostics locally with explicit review/share, and never clear project or recovery state as analytics. Reject unsupported project versions; preserve original media and recovery snapshots; clean only verified owned derived files. Document upstream pins, patches, notices and release evidence. No installer, updater or hosted telemetry in Phase 0.

## UI design rules (mandatory)

Read [UX/UI guidelines](docs/09-ux-ui-guidelines.md) and [brand guidelines](BRAND.md) before any UI change. The guideline owns workspace and interaction standards; BRAND.md owns identity. Use shared semantic tokens and on-demand primitives in apps/web/src/ui/; adapt existing upstream controls before creating replacements. No decorative colored border stripes, gratuitous gradients/glass effects, AI motifs, redundant cards/controls, hardcoded repeated UI colors or mixed icon styles. Functional timeline lines and visible focus outlines are allowed. Keep preview/timeline central and preserve keyboard, focus, recovery and real backend authority. No hover-only required actions or fake progress. Transient workspace state never creates project revisions. Follow the UI PR checklist and record screenshot evidence or explicit gaps; new visual baselines require review. No new package or timeline rewrite is implied by these guidelines.

## UI SDK (mandatory)

This project uses React and ui-sdk (`@ui-sdk/react` and `@ui-sdk/core`, pinned in `apps/web/package.json` and wrapped in `apps/web/src/ui/`). Before using or changing ui-sdk components or the agent bridge:

- Follow the installed ui-sdk skill, or read the shipped copy at `apps/web/node_modules/@ui-sdk/core/skills/ui-sdk/SKILL.md` (version-matched to the pinned package).
- Read `apps/web/node_modules/@ui-sdk/react/docs/llms.txt` for the available components, then the docs page for each component you touch. To build a custom component, search `apps/web/node_modules/@ui-sdk/react/docs/core.md` by heading and read `rendering.md` next to it.
- Prefer shipped components and behaviors over hand-rolled `role=` controls, keep every control named, and write the agent-readiness test described in the skill's `agent-ready.md`. Put `data-agent-confirm` on destructive or persistent actions and keep generic page `act` refused unless a reviewed policy opts it in.

## Workflow for implementation tasks

1. Identify the active gate and relevant decisions. Inspect existing code/upstream refs before adding dependencies.
2. Define smallest vertical slice, acceptance tests and known risks; keep changes scoped to one purpose.
3. Implement and test happy path plus failure/negative paths. Use mock providers in routine CI; real model tests require configured access and budget.
4. Run focused checks for the changed behavior (see [Development checks](README.md#development-checks)). Prefer affected Vitest files, touched-file formatting and relevant package typechecks. Retain applicable media/security checks. For browser risks, run a matching smoke case or spec. Routine edits and PRs do not require Docker, full Playwright runs, clean-main comparison runs or screenshot regeneration. Reserve full E2E for release qualification, explicit requests or broad browser risk. Report unrelated failures separately. Record exact commit, commands, outcomes and skipped tests. Do not change visual baselines without explicit review.
5. Update the README when user-visible capabilities or run instructions change, the relevant specification when contracts change, and the decision register for decisions and rationale. Keep gate status in the launch checklist and exact results in gate evidence; link rather than duplicate status. Preserve historical evidence, surface blockers and unsupported cases, and do not mark a gate passed unless its evidence supports it.
6. Seek owner approval for repository visibility changes, destructive operations, public releases, major architecture changes and budget escalation. Do not deploy or publish merely because a test passed.
7. Use GitHub-generated release notes (`--generate-notes`) for every release, including prereleases. Preserve **What's Changed**, PR links, contributor credits and **Full Changelog**. Do not manually replace the generated notes. Keep recurring warnings and known limitations in the README.

Follow the [commit and PR title convention](CONTRIBUTING.md#commit-and-pull-request-titles) and squash merge into `main`.

## Definition of done for Phase 0

A user can import three clips, manually edit, start a real agent session, create and inspect a staged edit, accept or reject it, manually refine the project, preserve locks/originals, restore a checkpoint and export a valid MP4. The server rejects stale revisions and unsafe access. Test and benchmark evidence documents the exact integration paths, limitations, security status and economy model baseline. No extra feature is required to prove the concept.
