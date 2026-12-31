# Contributing to Kator

Kator is experimental and documentation-first. Read [README](README.md), [AGENTS](AGENTS.md), and [Phase 0](docs/06-phase-0.md). Open a scoped issue before substantial changes. Use focused PRs, document exact checks and provenance, and do not include personal media, secrets, session data or unlicensed fixtures. By submitting original contributions for inclusion, contributors agree to license them under the [MIT License](LICENSE), unless an alternative license is explicitly agreed and documented. Only contribute material you have rights to submit; preserve third-party notices and record provenance. Follow the [brand usage policy](TRADEMARK.md) for independent distributions. Do not add dependencies or rewrite upstream systems without evidence. Real model calls are opt-in and never a CI requirement. Follow [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) and [privacy commitments](PRIVACY.md). Use issue templates with synthetic reproductions and reviewed sanitized diagnostics; never attach private projects or raw logs. Report vulnerabilities privately using [SECURITY.md](SECURITY.md).

## Commit and pull request titles

Use `type(scope): summary` for commit subjects and PR titles. Choose the scope by the area changed and start the summary with a verb. For example, use `fix(preview): clear stale frames when switching projects`, `test(web): remove real waits from polling tests`, or `ci(ubuntu): bound FFmpeg package downloads`.

Squash merge into `main` and use the PR title as the squash commit subject. Keep the PR number when GitHub appends it.
