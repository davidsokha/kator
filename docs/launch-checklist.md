# Publication and Gate 1 handoff

- [ ] Review documents, MIT copyright notice, [trademark and brand usage policy](../TRADEMARK.md), and supplied logo rights for public distribution.
- [ ] Check name and logo clearance in intended markets; verify domain and npm scope separately.
- [x] Create public `davidsokha/kator` repository with `main` (initial empty README).
- [x] Review and merge documentation baseline (PR #1, commit `ec4d352`), confirm baseline CI passes on `main`, and enable Issues.
- [x] Generate and include PNG/ICO brand icons (`assets/brand/icons/`) from `assets/brand/logo.svg`, configure `main` branch protection (status checks without solo-maintainer review lock), secret scanning, Dependabot security updates, Discussions, and private vulnerability reporting.
- [x] Create six gate issues (#2–#7) and publication follow-up issue (#8) from [Phase 0](06-phase-0.md).
- [x] Create `Phase 0` milestone and attach issues #2–#7.
- [ ] Review [privacy commitments](../PRIVACY.md), establish a dedicated confidential security/conduct contact channel before inviting broader contributions, and review community issue templates.
- [ ] Gate 1: pin exact upstream revisions, inventory license/dependency obligations and outbound network behavior, reproduce minimal tests and record reuse decisions (audit & workspace baseline in [Gate 1 audit](gate-1-audit.md) and Gate 1 PR).

Repository governance, `Phase 0` milestone, branch protection, brand icon exports, static Gate 1 audit, four-package workspace baseline, and isolated Gate 2 harness are in place; legal name/logo/artwork clearance, a dedicated confidential community contact channel, Gate 1 PR sign-off, and Gate 2–6 runtime implementation remain pending.
