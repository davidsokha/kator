# 10 — Telemetry, diagnostics and privacy engineering

Status: proposed operational baseline, 2026-12-08 (extended by [ADR-T01](08-roadmap-decisions.md#adr-t01--privacy-first-diagnostics-and-opt-in-telemetry-architecture-2026-12-29) on 2026-12-29). Public commitments: [PRIVACY.md](../PRIVACY.md). Local observability is required for feasibility; remote analytics infrastructure is not.

## 1. Data classification and authority

| Class | Examples | Handling |
| --- | --- | --- |
| Secrets | API keys, auth tokens, cookies, environment credentials | Provider-supported secret storage; never diagnostics, telemetry or support bundles |
| Creative content | Media, frames, audio, transcripts, prompts, project names, paths, generated compositions | Local project/session stores; external provider only under explicit scoped consent |
| Operational recovery | Revision journal, approval records, job IDs, checkpoints | Durable local state, necessary for integrity; never treated as disposable analytics |
| Diagnostic metadata | Error codes, durations, counters, app version | Local allowlisted structured records with retention and size bounds |
| Optional shared metrics | Coarse feature or performance aggregates | On by default at **Basic** after a notice, with a reviewed closed schema; more detail (**Full**) is opt-in |

No third-party telemetry SDK, hosted collector, automatic crash upload or tracking identifier in Phase 0. Do not install upstream analytics packages merely because they are present in a reference app. The server owns diagnostics and usage measurement; client/worker emit bounded typed records through a narrow interface. Never create a second creative or job authority.

## 2. Minimal local schema and measurements

Illustrative event contract: schemaVersion, eventName (closed enum), timestamp, severity, component, appVersion, outcome, optional allowlisted numeric measurements, bounded errorCode, optional ephemeral operation correlation ID. Validate field types, sizes, units and enum values at ingestion; unknown fields fail or are discarded safely. No raw exception text, stack paths, arbitrary strings, URLs, command lines, environment dumps, prompts, transcript text, project/asset identifiers or content fingerprints in exportable diagnostic events. Correlation IDs are local random operation IDs, not stable user/device IDs; omit or remap on export. Structured errors shown in the project may contain project-specific context but are not automatically copied to diagnostics.

| Domain | Local measurements |
| --- | --- |
| Playback | Actual displayed FPS, dropped frames, seek/scrub latency; sampled or aggregated rather than logging every frame |
| Rendering | Queue/run duration, outcome, resolution/fps buckets, cancellation, decode/encode failures |
| Agent efficiency | Provider/model when available locally, token counts, tool calls/invalid calls, repair attempts, latency, usage/cost estimate with provenance |
| Resources | CPU/GPU/memory where available, cache/proxy bytes, disk pressure, analysis time |
| Reliability | Validation codes, job failures, startup/recovery outcomes and crash indicators when observable |

Record missing measurements as unavailable; never zero-fill unknown provider costs. Do not count subscriptions as free inference. Distinguish provider/network latency from local work. Use [evaluation](07-testing-evaluation.md) for benchmark evidence; private real-session metrics are not public CI fixtures.

## 3. Retention, redaction and support

Local defaults: 30 days and 50 MiB total physical diagnostic storage per installation (25 MiB steady-state log plus up to 25 MiB temporary atomic rotation file, so `events.ndjson` + `events.ndjson.tmp` never exceed 50 MiB), whichever limit is reached first; evict oldest diagnostic records in a single linear pass, with periodic idle pruning tied to the server lifecycle. Retention applies to diagnostic logs and optional metrics, not recovery journals, project history, user sessions or originals. All append, prune, export, and clear operations are serialized on a single async chain so cleared records cannot be resurrected. Crash dumps may contain memory secrets: do not automatically collect/upload full dumps; explicit debugging exceptions require separate informed consent and safe local handling.

Use allowlisting first, sanitization second. Test secrets and private content in nested provider errors, paths, Unicode, URLs, command output and malformed fields. Fail closed for unrecognized payloads; avoid logging the rejected payload. Logging failure must not block ordinary editing or compromise transactional recovery. Rate-limit and coalesce repetitive events. Never log raw tool arguments by default.

A basic Phase 0 diagnostic export may be a local command, not a full UI. Include sanitized recent events, app/runtime versions, feature capability flags, coarse environment details and reproducible error codes. No environment dumps, media, project content, SQLite/session copies or full stack traces. Generate locally, show a manifest and inspectable contents, allow cancellation and save to an explicit location; sharing/uploading is a separate user action. Remind users to inspect reports before public posting. No automatic attachment to issues.

Later Privacy & Diagnostics settings: local optional metrics toggles, retention information, view/export and clear diagnostic data. Required recovery records remain separately governed. Clearing or disabling optional diagnostics must not mutate projects. No misleading toggles for unavailable remote services.

## 4. Outbound network policy

Gate 1 inventories the exact pinned T3 Code, OpenFilm, UI SDK and transitive dependency analytics/crash SDKs, update checks, CDN/font requests, provider subprocess egress and telemetry defaults. Record process, destination, trigger, data category, purpose, consent mechanism and disablement evidence. Remove or disable unexpected behavior; do not assume environment variables alone prove suppression.

| Purpose | Policy |
| --- | --- |
| Local edit, playback, rendering, analysis | No application-originated external connections required; offline test after dependencies are installed |
| Selected remote provider | Explicitly authorized destination and scoped context; no unrelated upload; provider terms/limits disclosed |
| Dependency installation (development) | Documented developer action; not runtime telemetry |
| App updates | GitHub, only on **Check for updates** or the startup setting (off by default); downloads need a second action; never project content |
| Support report | Local generation; explicit user sharing |
| Usage totals (optional) | **Basic** by default, only after the first-run notice was shown; **Off** in the notice, Settings or environment; no session replay, ads or fingerprinting |
| Crash reporting (later, optional) | Off by default; separate opt-in |

Enforce network restrictions at the appropriate process/OS boundary for generated content and workers; UI preferences alone are not security enforcement. Provider subprocesses may have their own network dependencies; if actual behavior cannot be verified or bounded, record unsupported capability and disable unsafe integration. Revoke future transfers on consent withdrawal, cancel pending work where possible and disclose that already transmitted data cannot necessarily be recalled.

Any later remote analytics proposal must specify a concrete decision it supports, minimum event fields, coarse aggregation, collector/operator, transport metadata, storage/retention, access control, deletion and consent lifecycle, tests and public notice. No installation tracking ID by default; no claim of anonymity without evaluation. Automatic crash reporting needs a separate opt-in and threat review.

Under [ADR-T01](08-roadmap-decisions.md#adr-t01--privacy-first-diagnostics-and-opt-in-telemetry-architecture-2026-12-29), the remote telemetry contract (`kator.telemetry.v1` in `packages/contracts/src/telemetry.ts`) posts one `<= 16 KiB` closed-allowlist aggregate per UTC day, with cumulative totals that replace the day's earlier send, one minute after start, the first notice or turning it on, then hourly when changed and on graceful shutdown (not within the first-send delay of a new choice or an unanswered notice), to `POST https://telemetry.kator.app/v1/ingest` (standalone Cloudflare Worker collector in a separate repository), `basic` by default, overridable by `KATOR_TELEMETRY_ENABLED=false` and `DO_NOT_TRACK=1`, using a random `dailyId` per UTC day, saved locally only while telemetry is on and until that day's final totals are sent (two days at most), never reused for another day and never derived from provider auth files. Until the user chooses a level, the editor shows a notice (`/api/telemetry/notice`) and the client sends nothing before a visible window has reported it; a saved `off` is kept, and an unreadable settings file means `off`. Automated browser runs set `KATOR_TELEMETRY_ENABLED=false`. **Full** may add `fullOnly.hardware`: processor and graphics models of known makers, and sizes from closed lists of usual sizes, made by `apps/server/src/telemetry/telemetry-hardware.ts`; exact sizes and full driver versions are rejected by the contract. **Basic** carries only `gpuVendor` and `vramBucket` of one card. The collector accepts a new field before any client sends it. The collector discards IP and request headers before D1 storage and keeps rows until the owner deletes them.

Local `kator.diagnostics.v1` records also include closed local AI execution events (`local_ai.task.completed`, `local_ai.task.failed`, `local_ai.task.cancelled`) with `taskKind`, `backend`, `modelId`, `durationMs`, and `localTaskErrorCode` (kept separate from `KATOR_ERROR_CODES`), and enrich `export.*` records with `exportEncoder` (including `libx264_fallback`), `exportResolutionBucket`, `exportAspectBucket`, `exportSplit`, `exportHasCaptions`, and `exportLoudnessWarning`. When present on a UTC day, `kator.telemetry.v1` rolls them up into optional `counts.localAiTasks` and `counts.exportBreakdown` fields (strictly closed allowlists, accepted by `davidsokha/kator-telemetry` before client rollout). Crash codes are kept with their UTC day in `crashes.ndjson` for the same 30 days, only while local diagnostics are on, and are sent only with **Full**.

## 5. Phase 0 acceptance

Gate 1: static dependency/egress audit and runtime network capture plan. Gate 2–5: small local events, measurements and bounded store as needed for existing tests, no new package; minimal local diagnostic export. Gate 6: offline manual editing/export, runtime egress capture including workers, provider consent/denial and revocation, secret canaries in malformed events and support exports, rotation/size limits, diagnostics failure isolation, optional metrics disablement, no changes to project/recovery state on clear. Use synthetic data, record exact versions and commands. A missing test is not a privacy pass. Hosted telemetry and full settings UI remain deferred.
