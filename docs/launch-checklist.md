# Publication and Gate 1 handoff

- [ ] Review documents, MIT copyright notice, [trademark and brand usage policy](../TRADEMARK.md), and supplied logo rights for public distribution.
- [ ] Check name and logo clearance in intended markets; verify domain and npm scope separately.
- [x] Create public `davidsokha/kator` repository with `main` (initial empty README).
- [x] Review and merge documentation baseline (PR #1, commit `ec4d352`), confirm baseline CI passes on `main`, and enable Issues.
- [x] Generate and include PNG/ICO brand icons (`assets/brand/icons/`) from `assets/brand/logo.svg`, configure `main` branch protection (status checks without solo-maintainer review lock), secret scanning, Dependabot security updates, Discussions, and private vulnerability reporting.
- [x] Create six gate issues (#2–#7) and publication follow-up issue (#8) from [Phase 0](06-phase-0.md).
- [x] Create `Phase 0` milestone and attach issues #2–#7.
- [ ] Review [privacy commitments](../PRIVACY.md), establish a dedicated confidential security/conduct contact channel before inviting broader contributions, and review community issue templates.
- [ ] Gate 1: pin exact upstream revisions, inventory license/dependency obligations and outbound network behavior, reproduce minimal tests and record reuse decisions (audit & workspace baseline in [Gate 1 audit](gate-1-audit.md) and PR #9).
- [x] Gate 2 isolated runtime feasibility: execute hardened `--network none` Docker matrix (`openfilm@0.5.4`, full `30s` showcase, `29.97` fps, VFR PTS frame verification, repeated fractional multi-clip regression checks, SHA-256 fingerprint relink recovery, fail-closed host orchestration, and ADR-G2-01 preserved in [Gate 2 evidence](gate-2-evidence.md)).

Repository governance, `Phase 0` milestone, branch protection, brand icon exports, static Gate 1 audit, four-package workspace baseline, Docker-isolated Gate 2 feasibility evidence (`GO`), and Gate 3 preparation ([Gate 3 readiness](gate-3-readiness.md)) are in place; legal name/logo/artwork clearance, a dedicated confidential community contact channel, owner PR #9 review/merge, and Gate 3–6 workspace implementation remain pending.
