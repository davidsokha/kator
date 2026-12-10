# Gate 4 — Interaction evidence

**Status: GO — accepted by the owner on 2026-12-10.** The owner approved all 24 screenshot baselines and accepted this evidence. The acceptance relies on the results recorded here and the owner's visual approval, not on an independent test run. PRs #24, #27 and #25 are merged into `main`; the tested code is `210fa53`, and the evidence was merged as `f93fc74` (#26). Issue #5 is closed. This is a Phase 0 milestone acceptance, not production release approval. The limitations in section 6 still apply.

**Merged result on `main`: `210fa53`.** The merges were squash merges, in this order:

| PR | Purpose | Merged as |
| --- | --- | --- |
| A, #24 | Scoped agent UI transport | `d05bbcd` |
| C, #27 | Real-project media parity (server thumbnails and filmstrips, missing-media state) | `7fb0314` |
| B, #25 | Browser and visual regression, including the approved baselines | `210fa53` |

Before merging, each branch was brought up to date with `main`, which by then included Gate 6 PRs #22 and #28. The tree of `210fa53` is identical to the trial merge described in section 2.

Acceptance was first recorded at **`55b6d96`** (branch `t3/gate-4-final-acceptance`: PR A `e896e09` + PR C `674253d` + PR B `894ee44`, before the Gate 6 changes on `main`).

All results were recorded by the implementing agent on Linux. The owner has not run them independently.

Gate 4 requirement, from [Phase 0](06-phase-0.md): keep local wrappers around UI SDK beta APIs; add resizable panels, media selection, property controls, keyboard/focus and scoped UI tools for seek/select/inspector; test two client windows (UI commands target the selected client and project; a disconnected client returns unavailable); follow the [UX/UI guidelines](09-ux-ui-guidelines.md) with a minimal persistent shell, shared tokens and deterministic workspace fixtures with explicit baseline approval; no Canvas timeline rewrite.

## 1. Requirement status

| Requirement | Status | Evidence |
| --- | --- | --- |
| Local wrappers around UI SDK beta APIs | Met | `apps/web/src/ui/agent-bridge.ts` (`KatorUiBridgeRegistry`, `createKatorUiBridge`); ADR-G4-01 |
| Resizable panels | Met | `visual.e2e.ts` "panels resized"; layout stays transient (`rev-0001` asserted) |
| Media selection, property controls | Met | Inspector and media panel; "selected clip" fixture; unit tests in `apps/web` |
| Keyboard and focus | Met | `interaction.e2e.ts`: keyboard split, nudge, undo, redo; visible focus order; no shortcuts while typing |
| Scoped UI tools (seek, select, inspector) | Met with the mock provider | `ui_seek`, `ui_select_clip`, `ui_select_media`, `ui_open_tab` ([ADR-G4-02](08-roadmap-decisions.md#adr-g4-02--scoped-agent-ui-transport), D25) |
| Two windows: commands reach the selected client and project | Met | `two-window.e2e.ts` |
| Disconnected client returns unavailable | Met | `two-window.e2e.ts`; `apps/server/src/ui-transport.test.ts` |
| Transient UI actions create no revision | Met | Asserted in `two-window.e2e.ts`, `visual.e2e.ts` and `interaction.e2e.ts` |
| Minimal shell and shared tokens | Met | PRs #13, #20, #21; approved baselines |
| Deterministic fixtures with explicit baseline approval | Met | 24 baselines reproduce; **24 of 24 approved by the owner** (`baselines.json`, `check-baselines.mjs --require-approved` passes) |
| No Canvas timeline rewrite | Met | Timeline remains DOM ([ADR-G4-01](08-roadmap-decisions.md#adr-g4-01--kator-owned-editor-workspace-instead-of-openfilms-editor-ui)) |

## 2. Commands and results

Environment: Node v22.23.2, pnpm 11.20.0, `@playwright/test` 1.63.0 (Chromium revision 1243 only), ffmpeg 8.0.1, Linux.

Results at the acceptance commit `55b6d96`:

| Command | Result |
| --- | --- |
| `pnpm install --frozen-lockfile` | Pass |
| `pnpm fmt:check` | Pass |
| `pnpm typecheck` (includes `apps/web/e2e`) | Pass |
| `pnpm check:baseline` | Pass |
| `pnpm build` | Pass |
| `pnpm test` | 241 passed, 5 skipped: contracts 1; core 33; server 93 passed, 5 skipped; web 114. Manifest check: 24 baselines match |
| `node apps/web/e2e/check-baselines.mjs --require-approved` | Pass: 24 of 24 approved |
| `pnpm --filter @kator/web test:e2e`, run 1 against the approved baselines | 32 passed, 0 failed, 0 skipped, 0 flaky |
| `pnpm --filter @kator/web test:e2e`, run 2 against the approved baselines | 32 passed, 0 failed, 0 skipped, 0 flaky |

The browser suite never writes a baseline (`updateSnapshots: 'none'`); the working tree was clean after both runs. The 5 skipped server tests are opt-in live-provider tests that need configured credentials and budget. They were not run.

Browser suite (`apps/web/e2e`, 32 tests in 3 files):

- `interaction.e2e.ts` (7): drag-move and edge trim each add exactly one server revision; Escape during a drag adds none; keyboard split, nudge, undo and redo; no shortcuts while typing in search or chat; visible focus moves through the header in reading order; a locked track refuses drag, split, nudge and a direct `POST /commands`.
- `two-window.e2e.ts` (1): see section 3.
- `visual.e2e.ts` (24): the screenshot fixtures in section 5.

Revisions are read from the server's loopback API, not from the page. Each test starts a real server through `apps/server/src/e2e-server.ts`, which uses the same project create and open functions as `pnpm kator` and registers only the deterministic mock provider. Media is synthetic, generated by ffmpeg at test time outside the repository.

### Integration with `main` and results at `210fa53`

`main` has moved since these PRs branched: it now includes Gate 6 PRs #22 and #28 (`3a3bd24`), which change `apps/server/src/index.ts`, `PreviewMonitor.tsx`, `TimelinePanel.tsx` and `EditorShell.tsx`. A trial merge of `55b6d96` into `3a3bd24` checked that the approved baselines still hold. The final merged commit `210fa53` has the same tree as that trial merge.

- One conflict, in `apps/server/src/index.ts`. Both sides were kept: the Gate 6 `proxyManagerFor` helper next to the Gate 4 frame service and `originalIsPresent`, and in `close()` the proxy `cancelAll()` followed by the frame-service close, session close and idle-connection sweep. Git also kept a duplicate `import path from 'node:path'`, which had to be removed. While updating PR C, an automatic merge duplicated `KatorRpcError` in `apps/web/src/agent-client.ts`; that push was replaced within minutes by a commit with the already-tested tree, and it never reached `main`.
Results on `main` at `210fa53`:

| Command | Result |
| --- | --- |
| `pnpm install --frozen-lockfile`, `fmt:check`, `typecheck`, `check:baseline`, `build` | Pass |
| `pnpm --filter @kator/web test` | 126 passed; manifest matches 24 baselines |
| `pnpm --filter @kator/server test` (3 runs) | 100 passed, 5 skipped, each run |
| `pnpm --filter @kator/core --filter @kator/contracts test` | 33 and 1 passed |
| `node apps/web/e2e/check-baselines.mjs --require-approved` | Pass: 24 of 24 approved |
| `pnpm --filter @kator/web test:e2e`, run 1 | 32 passed, 0 failed |
| `pnpm --filter @kator/web test:e2e`, run 2 | 32 passed, 0 failed |
| GitHub CI on the PR heads (`baseline`, `workspace`) | Pass for #24, #27 (after one rerun) and #25 |

**Gate 6 timing tests.** Two Gate 6 tests have a 5 s timeout that they sometimes exceed under load: `media-proxy.test.ts` ("generates and ffprobe-validates a 540p short-GOP proxy…") and `perf-baseline.test.tsx` ("measures baseline video mounts…", 5,024 ms on CI). They pass when run alone and when each package is tested separately. When the root `pnpm test` runs all packages in parallel on the loaded development machine, the media-proxy test failed in 3 of 3 runs at `210fa53` and in 1 of 2 runs on `main` before Gate 4 (`3a3bd24`). On CI the perf test failed once on #27 and passed on rerun. These tests were not changed (feature freeze); raising their timeouts is a Gate 6 follow-up.

## 3. Agent UI transport (PR A, #24)

Design: [ADR-G4-02](08-roadmap-decisions.md#adr-g4-02--scoped-agent-ui-transport). Owner safeguards and where they are tested:

| Safeguard | Behavior | Tests |
| --- | --- | --- |
| Client identity | Random `win-<uuid>` per window, in memory; never in `localStorage` | `ui-command-loop.test.tsx`; distinct ids asserted in `two-window.e2e.ts` |
| Authorization | The bearer capability token is still required on every route; the client id grants nothing | `ui-transport.test.ts` |
| Session binding | The server binds a session to the window and project that started it; tool arguments cannot name either | `ui-transport.test.ts`, `two-window.e2e.ts` |
| Command validation | Strict allowlist of four typed commands with exact argument keys; no script, selector or generic SDK action | `parseUiToolCall` tests |
| Lifecycle | Unique command id, 8 pending per window, 5 s deadline; duplicate, late and cross-window results rejected (409) | `ui-transport.test.ts` |
| Project switching | Pending commands for the previous project are invalidated | `ui-transport.test.ts` |
| Disconnection | Stale windows expire; pending commands resolve `UNAVAILABLE` | `ui-transport.test.ts`, `two-window.e2e.ts` |
| Reconnection | No replay of expired commands; never retargeted to another window | `ui-command-loop.test.tsx`, `two-window.e2e.ts` |
| Persistence | In memory only; no SQLite, Git or durable queue | Code review; no revision asserted |
| Cleanup | Shutdown resolves held polls and pending commands and closes idle connections | `ui-transport.test.ts`; shutdown results below |

Two-window browser result: window 1's mock session seeks to 2 s, selects "pattern c" and opens the inspector, in window 1 only. Window 2's playhead and selection do not change and the revision does not change. After window 1 closes, a session bound to it receives `UNAVAILABLE` ("The editor window for this session is not connected.") for every UI command, and window 2 is not affected.

Shutdown: in one instrumented full run at `cc02b79` (instrumentation not committed), every server exited on `SIGTERM` without the harness's 3 s force-kill; most exits took 7–44 ms, the slowest about 1 s. Before PR A, a page holding a connection could make shutdown hang.

## 4. Real-project media parity (PR C, #27)

Verified through the real `pnpm kator` command, not the e2e launcher, at an earlier combined commit (`67bc671`, A + B + C before the final P0 fixes). The script drove the real app with a temporary project and was not committed. 23 of 23 checks passed:

- **Authorization:** `401` for a grant request without the token, a thumbnail without a grant, an altered grant, and a grant reused for another asset.
- **Media bin and timeline:** 4 media cards show 480×270 thumbnails; 3 timeline clips show filmstrips.
- **Filmstrip mapping:** correct initially, after a 2 s trim (`rev-0001` → `rev-0002`), after zoom and after resize.
- **Cache:** a repeated filmstrip request was byte-identical (126 ms, then 5 ms) and left cache files unchanged. Frames are cached under the machine-local runtime directory, never in the project.
- **Missing and corrupt originals:** missing returned `404`, corrupt `422`, a healthy asset `200`; no page errors.
- **Shutdown during a real ffmpeg job** (10-minute 720p source, 60-frame filmstrip): the server exited in 28 ms without being forced, with 0 orphan ffmpeg processes, the pending request answered `503` and no partial files.
- **Originals and revisions:** originals unchanged byte for byte; frame requests created no revision.

Fixes made during acceptance, each with a unit test that fails without it:

| Commit | Fix |
| --- | --- |
| `08c5e7a` (C) | The preview showed the 0.5 s thumbnail as a poster at 00:00 instead of the first frame |
| `fa8887e` (C) | A missing or corrupt original showed a broken-image icon in the media bin; it now falls back to the media-type icon |
| `674253d` (C) | Missing originals were marked only in the preview. Media grants now report whether the original exists, and the media card, timeline clip and preview are all marked "Missing" |
| `0dcdc79` (B) | At 900 px the preview footer's zoom select lost its "Fit" label and "30 fps" wrapped |
| `0b54628` (B) | A failed agent turn showed its last progress note as the reply; it now shows the error message, styled as an error |

## 5. Visual baselines (PR B, #25)

24 baselines under `apps/web/e2e/__screenshots__/visual.e2e.ts/`, listed with SHA-256 in `apps/web/e2e/baselines.json`. Viewports: compact 900×670, standard 1280×800, wide 1920×1080.

| Fixture | Viewports |
| --- | --- |
| Empty workspace; populated, panels expanded; panels collapsed; panels resized | compact, standard, wide |
| Selected clip; locked track; missing media | compact, standard |
| Agent tab idle, running and error (fixed page clock) | compact, standard |

Tolerance: `maxDiffPixelRatio 0.002` with a per-pixel `threshold 0.2`; no masked regions. Fonts are pinned to DejaVu Sans and DejaVu Sans Mono; device scale 1, `en-US`, UTC, dark scheme, reduced motion.

**Approval.** The owner reviewed the full-resolution candidates generated at `314fbfb` (A + B + C before the merge of the approval commit), with before, after and difference images and per-fixture changed-pixel counts, and approved all 24 on 2026-12-10. Against the previous 18 baselines: 16 changed, 2 identical (kept byte for byte), 6 new. The committed files are the reviewed images: the same pixels as the raw capture, with different PNG encoding. Two candidate runs differed by at most 2/255 per channel.

Owner decisions on the observations raised in review:

| Observation | Decision |
| --- | --- |
| The "Missing" badge truncates the clip name on the timeline | Acceptable; the full name is in the clip's accessible name and the inspector |
| At 900 px the last media card sits partly below the panel edge | Acceptable; the panel scrolls |
| The agent error shows the server's technical message | Keep; improve error presentation in Gate 5 |
| Duration badges over thumbnails | Keep |
| Frame rate hidden in the preview footer below 480 px | Acceptable; the timeline header shows it |
| Preview frame moves 1 px at 900 px | Acceptable |

Other observations recorded, not blocking: the collapsed fixtures may capture a hover state on the inspector toggle; at time zero the playhead handle covers the "00:00" ruler label; in the resized compact frame the inspector text is cut off at the panel edge (the panel scrolls).

## 6. Known gaps and limitations

- **Real providers and UI tools:** only the mock provider has driven the `ui_*` tools in a browser. Codex and Claude compatibility with these tools is unverified; it is an explicit Gate 5 check.
- **`pnpm kator` with a provider:** not verified; the start command registers no provider yet (Gate 5).
- **Agent states:** fixtures cover idle, running and error. Proposal and conflict states are not captured (Gate 5).
- **Deferred to Gate 5:** delete, import into an existing project, drag from the media bin to the timeline.
- **Changed originals:** a missing original is detected when the project opens; a changed but present original is detected only on reopen, not while the project is open.
- **Clip-level locks:** no UI; the locked fixture uses a track lock.
- **Accessibility:** the timeline ruler and trim handles have no accessible roles.
- **Shortcut list:** `shortcuts.ts` lists Alt+Arrow for nudge; the working keys are `,` and `.`.
- **Platform and CI:** baselines are Linux and Chromium only; the browser suite is not part of CI.
- **Gate 6 timing tests:** two Gate 6 tests can exceed their 5 s timeout under load (section 2).

## 7. Exit decision

| Item | State |
| --- | --- |
| PR #24 (transport) | Merged as `d05bbcd` |
| PR #27 (media parity) | Merged as `7fb0314` |
| PR #25 (browser and visual regression) | Merged as `210fa53` |
| Full suite on merged `main` | Pass at `210fa53` (section 2), with the Gate 6 timing caveat |
| Baseline approval | Approved by the owner, 24 of 24, 2026-12-10 |
| Evidence | Merged as `f93fc74` (#26) |
| Gate 4 | **GO — accepted by the owner on 2026-12-10.** Issue #5 closed. Gate 4 is frozen; further changes only for a genuine regression |
| Gate 6 follow-up | Make `media-proxy.test.ts` and `perf-baseline.test.tsx` reliable: investigate resource contention and set a justified timeout for the proxy test, and separate functional test timeouts from performance thresholds in the perf test. Do not weaken performance assertions to make CI pass |
