# PR E — Cleanup and quality gate verification

**Workstream:** Issue #68, UI foundation (PR E, final quality gate).
**Tested tree:** `604010a27ae471e86b7864d7f29aed840d9bfb2c` plus the PR E documentation commit that adds this record; no production code changed after the runs below. Linux Chromium 1243, Node `22.x`, pnpm `11.20.0`, FFmpeg from the E2E global setup. Unavailable measurements are not recorded as zero. These runs do not claim Gate 6 acceptance or production release approval.

## Scope completed

- Deleted `apps/web/src/ui/shell.css` and removed its import from `main.tsx`; migrated the base reset and active `.kator-muted`, `.kator-num`, `.kator-stack`, `.kator-row` and `.kator-field` helpers into `primitives.css`; removed `.kator-surface-box`.
- Removed the remaining unconsumed selectors and tokens: `.kator-agent-section*`, `.kator-chat-settings`, `.kator-preview-transport__fps`, `.kator-empty-state--centered` and `--kator-graphite` from `apps/web/src/ui/tokens.css` (the brand source `assets/brand/tokens.css` is unchanged).
- Migrated `.kator-chat-proposal__status` onto shared `<StatusBadge>` and removed its obsolete CSS and client-side icon import.
- Added guardrail assertions in `apps/web/src/ui/design-system.test.tsx` for the removed selectors/tokens and `shell.css`.
- Reconciled `docs/09-ux-ui-guidelines.md` with the implemented primitive inventory, the `22×22px` compact track-row toggle exception (`F-11`), the dev-only `?gallery=1` playground and the CSS guardrails.
- Reconciled `docs/design-system-audit.md` with the implementation status and the `.kator-chat-proposal__status` vs `.kator-chat-context-pill` distinction.

## Commands and observed results

| Check | Result |
| --- | --- |
| `pnpm fmt:check` | Passed |
| `pnpm check:baseline` | Passed |
| `pnpm typecheck` | Passed |
| `pnpm build` | Passed; production bundle grep confirms `Kator Design System Gallery` is absent from `apps/web/dist` |
| `node apps/web/e2e/check-baselines.mjs --require-approved` | Passed; `40` screenshot files match and are approved |
| `pnpm --filter @kator/web test` | Passed: 43 files, 295 tests; manifest matches 40 screenshots |
| `pnpm --filter @kator/server exec vitest run --config ../../vitest.config.ts --root . --maxWorkers=4` | Passed: 37 files passed, 3 skipped; 363 passed, 5 skipped |
| `pnpm --filter @kator/contracts test` | Passed: 1 file, 1 test |
| `pnpm --filter @kator/core test` | Passed: 12 files, 155 tests |
| `KATOR_E2E_RUN_DIR=/tmp/kator-e2e-pre pnpm --filter @kator/web exec playwright test` | Passed: 75/75 Chromium tests across all 21 spec files |

An initial parallel `pnpm test` run hit load-sensitive 5-second timeouts in `apps/web/src/editor/context-menu.test.tsx`, `apps/server/src/media-proxy.test.ts` and `apps/server/src/gate6-reliability-security.test.ts`. Each failed file passed in isolation and in the clean sequential/server runs recorded above; no product change was made to accommodate those timeouts.

## Coverage notes

- **Themes:** the gallery E2E asserts light/dark switching and the approved workspace/transcript/settings baselines cover both themes.
- **Khmer typography:** `workspace-consolidation.e2e.ts` checks mixed Khmer/English text in the Captions panel `Find` input at `1280×800` and `900×670` without clipping or horizontal overflow; the gallery also renders Khmer/English samples.
- **Compact layouts and target spacing:** `workspace-consolidation.e2e.ts` checks the `22×22px` track toggles (`>= 2px` gap) and compact Captions rows at `900×670`; `visual.e2e.ts` covers compact/standard/wide workspace baselines; `ui-critical-fixes.e2e.ts` covers the `900×670` stress cases.
- **Playback/export parity:** `composition-parity.e2e.ts`, `seek-frame-boundary.e2e.ts`, `reel-workflow.e2e.ts`, `canonical-demo.e2e.ts` and the long-source/timeline regressions from `main` all passed in the 75-test Chromium run. These are correctness checks, not physical reference-hardware performance qualification.
- **Accessibility:** keyboard/focus checks remain in `interaction.e2e.ts`, `gallery.e2e.ts`, `ui-critical-fixes.e2e.ts` and `workspace-consolidation.e2e.ts`; no full screen-reader or physical-hardware accessibility audit was performed.
