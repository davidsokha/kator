# Publication and Gate 1 handoff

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

Repository governance, `Phase 0` milestone, branch protection, brand icon exports, merged Gate 1 & Gate 2 baselines (PR #9, `a000209`), and hermetic Gate 3 workspace evidence ([Gate 3 evidence](gate-3-evidence.md)) are in place; legal name/logo/artwork clearance and confidential community contact follow-ups (Issue #8), opt-in live provider evaluation, and Gates 4–6 remain pending.
