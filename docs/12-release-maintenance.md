# 12 — Release, maintenance and upstream governance

Status: operating baseline for the Phase 0 prototype; upstream pins are recorded in the [Gate 1 audit](gate-1-audit.md) and [third-party notices](../THIRD_PARTY_NOTICES.md). No supported application release exists. The four-package Phase 0 scope remains unchanged.

## 1. Upstream and dependency governance

Gate 1 records exact commit SHA/tag, package versions and lockfile, upstream URLs, license and notices, runtime/toolchain versions, imported file paths, integration method, patch ownership, known vulnerabilities and outbound-network behavior for T3 Code, OpenFilm, UI SDK and relevant transitive dependencies. Prefer narrow adapters and supported exports; keep patches small and traceable. No permanent fork, opportunistic library expansion or unreviewed dependency upgrades. Document why each new dependency is needed, alternatives, security/maintenance and license impact.

Review dependency changes against exact pinned versions, run affected compatibility, security, privacy and visual tests, retain rollback path. Use dependency/security alerts where available, triage supported versions and apply focused fixes. Record exceptions with rationale and review trigger; do not claim license or vulnerability clearance before audit. Maintain [third-party notices](../THIRD_PARTY_NOTICES.md); generate a release dependency inventory/SBOM when packaging is introduced.

## 2. Versioning and channels

The official public identity is `kator.app`, GitHub organization `kator-app`, and npm scope `@kator-app/*` (owner-confirmed 2026-12-12; see [brand guidelines](../BRAND.md)). Until the [identity cutover](https://github.com/davidsokha/kator/issues/53) is verified, `davidsokha/kator` remains the canonical source repository and existing `@kator/*` workspace packages remain private. A minimal static site after Gate 6 is separate from application release; no hosted runtime, package publication or automatic updates are authorized by the identity decision.

Phase 0 has no downloadable production app. Use Git commit IDs for prototype evidence. Proposed installable alpha after feasibility: SemVer prerelease versions (for example v0.1.0-alpha.1), Windows first, explicit experimental/support status and release notes. Stable channels, automatic update and additional platforms are separate later decisions. Avoid implying compatibility guarantees during alpha; version project schema, tool contracts and template versions independently from application version.

## 3. Packaging and updates (post-Phase 0)

Review exact Tauri, WebView2, bundled Node.js 22, FFmpeg/ffprobe and other distributed binaries, licenses, signatures/provenance, native dependencies, supported OS/architecture and media codecs before release. Follow [ADR-D01](adr-d01-native-desktop.md) for sidecar packaging and [ADR-D02](adr-d02-playback-feasibility.md) for any renderer candidate. Pin builds and record source commit, toolchain/lockfile, CI results, checksums and release artifacts. Signing keys stay outside source, logs and artifacts; verify installer/update signatures and hashes before installation. If signing is unavailable, disclose and do not enable unattended automatic updates. Code signing and updater signatures serve distinct purposes. Keep update origin and channel explicit; reject tampered or wrong-channel artifacts, prevent accidental downgrades and protect against rollback to known unsafe builds.

A release must be explicitly authorized. Update checks and downloads follow [privacy commitments](../PRIVACY.md); no project data attached. Never force an update while a project has unsaved work or an export is active. Verify installation, upgrade, uninstall, failed update and recovery; uninstall must not silently delete user projects or originals. Rollback must respect project schema compatibility; preserve recovery snapshots and block unsupported downgrade writes. Do not promise one-click rollback until tested.

The [split-update design](split-update-design.md) proposes small app updates with separately versioned tools. The updater is implemented and can go back one version. Raise `DATA_FORMAT_VERSION` in `packages/contracts` when the previous release could not use data that the new one saves.

## 4. Release acceptance

- Exact release commit, required checks and reviewed changes; no silent baseline replacement.
- End-to-end import, manual/agent edits, review, restart/recovery and export on supported Windows build.
- Bundled programs are checked for known vulnerabilities, because Dependabot does not cover them. Compare every pin in `scripts/runtime-pins.mjs` with its newest release and published advisories, and run `cargo audit` on each shipped `Cargo.lock` and `pnpm audit --prod`. Update or record a reason for each finding. Pin FFmpeg to a month-end build: daily builds are deleted after about two weeks.
- Project integrity, sandbox, egress/redaction and applicable accessibility/visual tests pass; document unsupported formats and provider constraints.
- Dependency/license/brand rights review, signed artifact or explicit experimental distribution decision, reproducible install/update evidence and verified recovery path.
- Release notes include known issues, privacy behavior, migration/backup instructions and supported version policy.
- No secrets, personal footage, private sessions or real user logs in release fixtures, build artifacts or public reports.

Heavy benchmarks and real-provider checks may be manual to control CI cost; record exact results and skipped coverage. No public release if required safety gates fail.

## 5. Support and community

Use structured GitHub issue templates for bug reports and proposals; provide version/commit, OS, reproduction steps, expected/actual behavior and sanitized error code. Encourage synthetic repros and manually reviewed [diagnostic reports](10-telemetry-diagnostics.md), not raw logs or project uploads. Security reports use [SECURITY.md](../SECURITY.md); ordinary conduct concerns follow [CODE_OF_CONDUCT.md](../CODE_OF_CONDUCT.md). Maintain a clear supported-version and vulnerability disclosure process before public binaries.

Maintainers decide scope, review gates, roadmap and releases transparently; contributions are welcome but feature requests are not commitments. Avoid a separate hosted support platform, cloud account or paid telemetry service before a demonstrated need.

## 6. Future extension boundaries

Templates and skills are versioned, declarative and permission-scoped; validate typed props, provenance and supported contract versions. Executable extensions or plugins require explicit capability manifests, isolation, review, revocation and compatibility testing before support. No unrestricted filesystem/network/provider credentials, implicit installation, marketplace or additional workspace packages in Phase 0. Revisit only with evidence.

## 7. Phase 0 scope

Gate 1 establishes provenance and minimal CI; Gate 6 records limitations and release recommendation. No installer, updater, SBOM automation, hosted infrastructure, marketplace or full support dashboard is required for Phase 0. Publication of source and documentation is not application distribution.
