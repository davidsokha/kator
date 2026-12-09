# Kator

<img src="assets/brand/logo.svg" alt="Kator icon" width="96" />

**កាត់ត · Cut. Join. Create.**

**The agent-native video editing IDE.** Local-first. Human-controlled. Agent-powered.

**Documentation baseline:** 2026-12-08 · v0.2-draft · Phase 0 Gate 1 readiness

Kator is a desktop-oriented video editing workspace where people and locally authenticated AI agents share an editable, non-destructive project. It combines the agent orchestration patterns of T3 Code, OpenFilm's creative runtime and project format, and UI SDK's interaction behaviors. Kator Core supplies deterministic editing commands, compact media context, validation, and reviewable revisions so routine work does not depend on expensive models.

This repository currently holds the baseline specifications, static Gate 1 upstream audit, and a minimal four-package Phase 0 TypeScript/React workspace skeleton. No application runtime, benchmark, or upstream runtime integration has passed Phase 0 gates yet.

## Project status

Experimental, pre-implementation. Intended public GitHub repository: `davidsokha/kator`. No binaries or application are available yet. See [Gate 1 audit](docs/gate-1-audit.md), [launch checklist](docs/launch-checklist.md), [brand guidelines](BRAND.md), [contributing](CONTRIBUTING.md), [security](SECURITY.md), and [third-party notices](THIRD_PARTY_NOTICES.md).

## Read in this order

| Document | Purpose |
| --- | --- |
| [01 — Product brief](docs/01-product.md) | Vision, workflows, boundaries and user experience |
| [02 — Architecture](docs/02-architecture.md) | Four-package prototype, ownership, upstream reuse and evolution |
| [03 — Editing and data contracts](docs/03-editing-contract.md) | Canonical project, timing, commands, revisions and overrides |
| [04 — Agent and model efficiency](docs/04-agent-intelligence.md) | Provider runtime, semantic tools, analysis, templates and budgets |
| [05 — Security and reliability](docs/05-security-reliability.md) | Threat model, isolation, persistence, linting and render verification |
| [06 — Phase 0 implementation plan](docs/06-phase-0.md) | Sequencing, deliverables, gates, reference corpus and exit decision |
| [07 — Testing and evaluation](docs/07-testing-evaluation.md) | Test matrix, model benchmark, performance and visual regression |
| [08 — Roadmap and decision register](docs/08-roadmap-decisions.md) | Scope, decisions, risks, unresolved questions and upstream references |
| [09 — UX/UI guidelines](docs/09-ux-ui-guidelines.md) | Workspace design, interaction patterns, component rules, accessibility and visual acceptance |
| [10 — Telemetry and diagnostics](docs/10-telemetry-diagnostics.md) | Local metrics, consent, retention, egress and support exports |
| [11 — Project lifecycle](docs/11-project-lifecycle.md) | Portability, relinking, migration, recovery and resources |
| [12 — Release and maintenance](docs/12-release-maintenance.md) | Upstream governance, packaging, updates and support |
| [AGENTS.md](AGENTS.md) | Working rules for coding agents implementing this specification |

## Privacy and community

Local editing and rendering must not require a Kator account or telemetry service. Phase 0 uses bounded local diagnostics and no remote product analytics or automatic crash reporting. Remote AI providers may receive explicitly approved context. See [privacy commitments](PRIVACY.md) and [community code of conduct](CODE_OF_CONDUCT.md). These are pre-implementation requirements, not verified application behavior.

## License and branding

Kator's original software, documentation and editing templates are available under the [MIT License](LICENSE), unless otherwise noted. Commercial use, modification and redistribution are welcome. Third-party materials retain their applicable licenses; see [third-party notices](THIRD_PARTY_NOTICES.md).

The Kator name, logo and wordmark identify the official project. See [trademark and brand usage policy](TRADEMARK.md) and [brand guidelines](BRAND.md) for accurate attribution and independent fork branding. MIT copyright permissions are unchanged; no trademark registration or clearance is claimed.

## Status vocabulary

- **Baseline:** agreed direction from the product discussions; change only with a documented decision.
- **Proposed:** a concrete engineering default to evaluate, not a commitment or measured fact.
- **Gate:** acceptance condition to verify with reproducible evidence.
- **Deferred:** deliberately outside the Phase 0 scope.

If a feasibility gate contradicts a baseline assumption, record evidence and amend the decision before expanding implementation. Favor a smaller working integration over a new abstraction or a permanent upstream fork.

## First milestone

Import three local clips, ask Codex for a 30-second showcase, inspect and accept a proposed edit, manually adjust a clip or title, then export a playable MP4. A second provider should exercise the same editing contract if adapter reuse is feasible. The prototype must preserve originals, reject stale edits, isolate generated content and report resource usage.


### Open a project in the editor

Requires Node.js 22, pnpm, Git and ffmpeg (for `ffprobe`). From the repository root:

```sh
pnpm install
pnpm kator "path/to/My Film.kator" --media path/to/footage   # create a project
pnpm kator "path/to/My Film.kator"                           # reopen it later
```

The command prints how to start the editor page in a second terminal; open the printed address in a browser. A new project must go into an empty or new folder. Video and image files directly inside the media folder are linked in place, never copied or changed. They are placed end to end on the timeline at the first video's frame rate. Audio files are registered but not placed yet. On reopen, Kator checks each original against its recorded hash; missing or changed media stays in the project and shows as unavailable. Runtime and recovery state is kept outside the project folder (`KATOR_STATE_DIR` overrides the location). Agent sessions are not connected in this mode yet, and importing into an existing project is not supported yet. In the editor, drag clips to move them, drag their edges to trim, and press `S` to split at the playhead; Ctrl/Cmd+Z undoes the last edit on the clips it changed, keeping other changes made since. Every edit, undo and redo is a new project revision checked by the server.

### Gate 3 provider work

The [Gate 3 scope review](docs/gate-3-scope-review.md) records the pinned T3 Code comparison and corrective plan. Prove the smallest local Codex App Server conversation with scoped editing tools first, then validate Claude against the same contract where officially supported. Existing provider-managed sign-in is preferred when it can be used inside the security boundary. API keys are optional. Docker and the gateway serve as test infrastructure. Both providers passed the nine authenticated acceptance checks with their own native sign-in. Claude Code passed first, through the documented CLI and MCP interfaces ([evidence](docs/gate-3-claude-preflight.md)). Codex passed through the App Server ([evidence](docs/gate-3-evidence.md#authenticated-codex-acceptance-2026-12-08)). The application adapters now use these native routes with the providers' own sign-in and pass offline and live ([evidence](docs/evidence/gate-3/native-app-live.json)). Production containment remains pending.
