# Publication and Phase 0 acceptance checklist

This is the current gate-status index. Historical evidence retains its original commit, environment and scope. Implementation is not a gate pass; an unrun or blocked check remains outstanding.

- [ ] Review documents, MIT copyright notice, [trademark and brand usage policy](../TRADEMARK.md), and supplied logo rights for public distribution.
- [ ] Check name and logo clearance in intended markets; verify domain and npm scope separately.
- [x] Create public `davidsokha/kator` repository with `main` (initial empty README).
- [x] Review and merge documentation baseline (PR #1, commit `ec4d352`), confirm baseline CI passes on `main`, and enable Issues.
- [x] Generate and include PNG/ICO brand icons (`assets/brand/icons/`) from `assets/brand/logo.svg`, configure `main` branch protection (status checks without solo-maintainer review lock), secret scanning, Dependabot security updates, Discussions, and private vulnerability reporting.
- [x] Create six gate issues (#2–#7) and publication follow-up issue (#8) from [Phase 0](06-phase-0.md).
- [x] Create `Phase 0` milestone and attach issues #2–#7.
- [ ] Review [privacy commitments](../PRIVACY.md), establish a dedicated confidential security/conduct contact channel before inviting broader contributions, and review community issue templates.
- [x] Gate 1: pin exact upstream revisions, inventory license/dependency obligations and outbound network behavior, reproduce minimal tests and record reuse decisions (audit & workspace baseline in [Gate 1 audit](gate-1-audit.md), merged in PR #9; Issue #2 closed).
- [x] Gate 2 isolated runtime feasibility: execute hardened `--network none` Docker matrix (`openfilm@0.5.4`, full `30s` showcase, `29.97` fps, VFR PTS frame verification, repeated fractional multi-clip regression checks, SHA-256 fingerprint relink recovery, fail-closed host orchestration, and ADR-G2-01 preserved in [Gate 2 evidence](gate-2-evidence.md); merged in PR #9, Issue #3 closed).
- [x] Gate 3 hermetic runtime, persistence, and CLI isolation suite: verified `film.html` rational reopen timing, typed edits, staged proposal review, permission gating, detached `-pgid` cancellation/orphan cleanup, SQLite/Git crash recovery, and offline CLI sandbox/restricted checks (`25/25` workspace tests in [Gate 3 evidence](gate-3-evidence.md); opt-in live Codex/Claude external API runs remain explicitly consent-gated behind `KATOR_LIVE_PROVIDER_CONSENT=1`).

- [x] Gate 3 authenticated feasibility accepted by the owner on 2026-12-08: Codex App Server and Claude Code CLI passed their native sign-in acceptance and application-path checks with scoped staged edits, approval and native resume ([ADR-G3-02](08-roadmap-decisions.md#adr-g3-02--first-validated-provider-and-gate-3-feasibility), [live application evidence](evidence/gate-3/native-app-live.json)). Issue [#4](https://github.com/davidsokha/kator/issues/4) closed. This is not production containment or release approval.
- [x] Gate 4 accepted by the owner on 2026-12-10 ([#5](https://github.com/davidsokha/kator/issues/5) closed): Kator-owned shell, manual editing, UI SDK wrappers, client-scoped transient UI routing with two-window/disconnect tests, normal-project thumbnails/filmstrips and 24 owner-approved visual baselines, merged in #24, #27 and #25; full suite at `210fa53` ([Gate 4 evidence](gate-4-evidence.md)). Real-provider UI commands remain a Gate 5 check. See ADR-G4-01 and ADR-G4-02. This is not production release approval.
- [ ] Gate 5 ([#6](https://github.com/davidsokha/kator/issues/6)): shared command path and proposal/recovery primitives exist; insert/remove slice has local verification (not gate acceptance) ([Gate 5 evidence](gate-5-evidence.md), ADR-G5-01); complete compact analysis, templates and semantic rough-cut acceptance, real economy evaluation with consent, and bounded local diagnostics/review fixtures.
- [ ] Gate 6 ([#7](https://github.com/davidsokha/kator/issues/7)): complete integrated project/agent/manual edit/export demonstration, performance and reference hardware evidence, security/privacy/egress, failure recovery and exit decision.

## Remaining release blockers

- Native provider adapters are validated only in controlled application runs. The source launcher can register native profiles through the Gate 3 gateway. Verify authenticated runs from the launcher, production containment and applicable Anthropic Commercial Terms acceptance/clarification before release.
- Integrated editor MP4 export and track mute/hide render parity are not established by Gate 2's isolated renderer tests.
- Legal name/logo/artwork clearance and confidential community contact remain publication follow-ups ([#8](https://github.com/davidsokha/kator/issues/8)).
- No installer, updater, hosted telemetry, or new runtime architecture in Phase 0. Electron packaging stays post-Phase 0; Rust/Tauri/Canvas changes require measured evidence and an accepted decision.
