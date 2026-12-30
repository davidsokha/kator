# 05 — Security and reliability

## Threat model and trust boundaries

Kator executes media parsers, external agent processes and potentially agent-generated web code. Treat imported media, project HTML, provider output, transcripts, templates from third parties and arbitrary procedural code as untrusted. An agent with direct terminal/filesystem access may bypass MCP permissions; an iframe alone is not a sufficient security boundary for hostile code.

| Risk | Required control |
| --- | --- |
| Source media modified or deleted | Brokered/read-only access; separate writable staging/cache/output directories; test original fingerprints |
| Agent overwrites accepted project or user edits | Scoped staged proposal; server-only canonical mutation; base revision check and lock validation |
| Generated shot reads credentials or host files | [ADR-GC-01](08-roadmap-decisions.md#adr-gc-01--generated-clips-drawn-by-a-sandboxed-browser-owner-approved-2026-12-26); isolated renderer/process and OS-level access restrictions appropriate to threat model; no privileged APIs or credential inheritance |
| Local RPC hijack or cross-project access | Loopback binding, authenticated session/capability, origin checks and project authorization for all RPC/MCP/job operations |
| Path traversal, symlink escape, asset substitution | Canonical path checks, approved roots/IDs, containment at open, reject unexpected link targets; test symlink/junction races |
| Provider prompt injection from content | Separate instructions from untrusted media-derived text; enforce permissions at tool execution |
| Resource exhaustion | Bounded tool output, media size/job limits, worker concurrency, cancellation/timeouts and disk quotas |
| Secrets in logs | Minimize environment inheritance, redact credentials and avoid recording raw sensitive payloads by default |
| Unapproved external upload | Explicit provider and media-context policy; no network in generated shots by default |

An imported SVG is never shown to the editor as SVG. The server checks it, FFmpeg's librsvg draws it without running scripts or opening other files, and only the resulting PNG is used. A file with scripts or outside links is refused, and size, unfolded entities and drawing time are limited.

When packaging Tauri under [ADR-D01](adr-d01-native-desktop.md), restrict capabilities, validate invoking window/origin and IPC inputs, limit navigation, use restrictive CSP, and expose no unrestricted shell, filesystem or sidecar invocation to content. Render custom compositions in a separate unprivileged worker with restricted file and network access; do not rely solely on Tauri or WebView2 settings to contain arbitrary provider shell execution. Use trusted pinned WebView2/Node/FFmpeg and other binary distributions; patch and audit dependencies. If isolation fails, disable raw code execution and advanced file-edit tools until fixed.
Phase 0 should not bind to public interfaces. Remote/Tailscale capability is deferred; tailnet access by itself is not application authorization. No public share links or account federation yet.

### Project lock, command key and agent key

- **One server per project.** A server or `kator` command holds an operating-system file lock (`open-projects/` in the state folder) while a project is open. A second one is refused with `PROJECT_IN_USE`. The system drops the lock when the process ends, also after a crash, so no process ID is trusted and no stale lock needs clearing. Releases before this one do not take the lock.
- **Finding an open project.** The holder writes its loopback address and a separate command key beside the lock, readable only by the user. Clients accept only loopback addresses. The file is removed when the project closes, and by the next holder after a crash.
- **What the command key can do.** It reaches only the routes in `apps/server/src/command-access.ts`: project information, media import and export. It cannot edit, approve proposals, restore checkpoints, browse folders or use provider accounts. New routes are closed to it by default.
- **Typed paths.** Import and output paths from a command are not limited to browsable folders, because the person typed them. The editor's token keeps the browse limits. `--overwrite` never replaces an original of the project.
- **What the agent key can do.** `kator mcp` has a third key. It reaches only two routes: connect, and call one of the tools in `KATOR_NATIVE_TOOLS` through the same router as Kator's own agent. An agent holding it cannot accept its own proposal, invoke the export endpoint directly, import, or see or disconnect other agents.
- **Export from Kator's own chat (amended 2026-12-30).** `export_sequence` takes no arguments. After the user or Full access allows it, the server asks the chat's own editor window, which exports the saved project to the user's export folder with the editor's token. The agent cannot name a file or folder, overwrite a file or learn the path. A staged edit defers export until that exact edit is applied. Staging in progress blocks export.
- **Outside export.** The server refuses an agent with a reviewable proposal and labels other requests as outside. The active editor must enforce Full access. No editor means no export.
- **Agent connections.** Connecting opens a response that stays open for as long as the agent runs, so Kator notices at once when it ends. **Disconnect** ends it and refuses that connection from then on. A restarted agent can connect again, because the user configured it. An edit is checked against the revision the agent last read with `get_project_summary`; without such a read, it is refused.
- **Agent edits and the edit mode.** The editor window, not the agent or its key, decides whether a staged edit is applied. It uses the user's edit mode, rechecks the edit and accepts it with the editor's token. Without an open window, the edit waits.
- **Agent limits.** There is no limit on calls, agents or waiting proposals. A text result stays under 32 KiB and a message under 1 MiB.
- **Limit.** Any program running as the same user can read these files, as it can read the project itself. The keys prevent mistakes; they are not a sandbox.

## Lint layers

| Rule | Layer | Default |
| --- | --- | --- |
| Missing media, invalid IDs, invalid timestamps or trims | Structural | Error |
| Unsupported attributes lost during serialization | Structural | Error |
| Broken locked elements, stale revision, invalid template props | Structural | Error |
| Gap/overlap inconsistent with declared intent | Structural | Warning, or error if invalid track semantics |
| Black frames, unsafe text, high audio peaks/clipping | Sampled media | Warning; blocking if configured/confirmed as invalid |
| Caption timing or text overflow | Structural + sampled media | Warning; explicit acceptance if intended |
| Non-deterministic procedural output in pinned environment | Render verification | Error for supported deterministic shots |
| Export missing stream, wrong duration, failed decode or sync test | Export verification | Error |
| Similar/repeated footage or questionable pacing | Heuristic | Suggestion only |

Run structural lint synchronously on candidate commands. Run media/frame lint on affected sections after an agent turn when practical, with an explicit pending status until results arrive. Pre-export validate required assets, streams, dimensions, frame rate, duration, approved revision and renderer config; after export use FFprobe plus decode/sync fixtures or appropriate media checks. A metadata check alone does not prove absence of drift. Allow intentional gaps, fades, silence and creative overlaps. User can acknowledge warnings, not bypass fundamental integrity or security errors.

## Deterministic render contract

Use the Kator-owned FFmpeg export path (ADR-G6-01) with versioned, trusted media tools and validated declarative template parameters. The three approved templates are the Phase 0 boundary; arbitrary procedural code execution is not required. For supported time-dependent shots, require deterministic behavior at independently sampled and out-of-order times. Randomness must be seeded, fonts/assets pinned, animations based on requested time rather than wall-clock or accumulated prior state. Wait for declared readiness rather than arbitrary sleeps. Compare hashes or pixel differences in a controlled renderer/OS/font/GPU environment; use documented tolerances where needed. Cross-machine pixel identity is not assumed.

Preview may use proxies; export resolves approved originals and the exact accepted revision, template version, assets and render settings. Generate into a temporary destination, validate, then publish atomically where possible. Refuse overwrite unless the user explicitly approves. Cancellation removes only temporary files owned by the job. A render failure leaves the accepted project intact.

## Recovery and observability

Record structured events for project revision, provider start/exit, proposals, approvals, analysis/render jobs, validation errors, crash recovery and resource usage. Logs are bounded and privacy-aware. Keep user-visible failure messages concise and include an identifier for debugging. Capture a project snapshot before migration or risky edits; a restore must be non-destructive to source assets. Document recovery after partial file commits, SQLite/Git mismatch and application restart. Keep derived data disposable/rebuildable. Do not assume that Git alone is a backup of original footage.

See [telemetry and diagnostics](10-telemetry-diagnostics.md) for egress controls, allowlisted events, consent, retention and redaction; see [project lifecycle](11-project-lifecycle.md) for safe cleanup, portability and migration. Recovery records are not optional telemetry.

## Release checklist (later than Phase 0)

Verify license obligations for each pinned dependency and distributed binary; preserve MIT notices and any applicable Apache notices. Inspect T3 Code branding policy; rebrand any distributed derivative as required. FFmpeg distribution obligations depend on the compiled configuration, codecs and linked libraries; review exact binary before packaging. Review fonts, stock footage, music, third-party templates, provider terms and telemetry. No public distribution until this is documented. This pack does not perform the audit or grant legal clearance.
