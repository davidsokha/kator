# Gate 6 qualification preflight, 2026-12-15

The source candidate for this preflight was clean `d8c9786a1b1da429a25c9c55d1e35eadf4d5e9e4` (local `origin/main`). It includes PR #102 after `1d51bdd5`. See the [launch checklist](../../launch-checklist.md) for the gate decision and the [performance specification](../../gate-6-performance-spec.md) for the acceptance workload.

## Windows diagnostics

Host: Windows 11 Home build 26300, Ryzen 9 5900HS, RTX 3080 Laptop GPU plus AMD integrated graphics, 15.4 GB RAM reported by the harness. Node `22.21.1`, pnpm `11.20.0`, FFmpeg `8.1.1`. This hardware differs from the physical reference configuration.

| Command or suite | Outcome |
| --- | --- |
| `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm typecheck` | Passed. Vite emitted a bundle-size warning. |
| `node --test tests/gate-2-harness/test-fail-closed.mjs` | 7 passed. Host-verdict regression tests only. |
| `pnpm --filter @kator/server exec vitest run --config ../../vitest.config.ts src/gate5-offline-eval.test.ts src/gate3-mock.test.ts src/gate6-reliability-security.test.ts src/gate6-perf09-evaluator.test.ts src/diagnostics/diagnostics-store.test.ts` | 27 passed, 1 failed. The Gate 3 undo-by-clip test reported `EBUSY` removing its fixture SQLite file. The mock crash reconciliation test and the Gate 5 offline matrix passed. |
| `pnpm --filter @kator/server exec vitest run src/media-access.test.ts src/media-proxy.test.ts --no-file-parallelism` | 11 passed, 2 failed. The media-grant suite reported `EBUSY` removing its fixture SQLite file. The proxy suite reported `spawn EFTYPE` executing its POSIX `ffprobe-shim.sh` on Windows. Both failures also occurred in a parallel run. |
| `pnpm --filter @kator/server exec vitest run --config ../../vitest.config.ts src/gate3-providers.test.ts src/agent/launcher-providers.test.ts src/proxy-scrub-sheet.test.ts` | 18 passed, 8 failed, 1 skipped. The launcher and scrub-sheet suites passed. The provider suite reported Windows SQLite cleanup, symlink permission, timeout and provider outcome failures. |

The first parallel run also attempted the Gate 3 provider fixture directly and stopped at missing explicit model configuration. No live provider consent was enabled.

The clean candidate's production harness aborted at `Editor ruler or primary video did not mount` under Chrome `158.0.8127.108`, with idle memory and playback measurements unavailable. Command: `node tests/gate-6-harness/run-perf09-acceptance.mjs --mode quick --headless --idle-stabilize-sec 60 --idle-sample-sec 30 --out-dir <temporary-directory>`. The archived local partial report records the failed startup. The production build strips the development auto-connect effect, and the old automation attempted to populate fields before opening Settings.

The rerun used the same command, a disposable `KATOR_STATE_DIR`, and the working-tree harness update that opens Settings → Agents, submits the connection, and closes the dialog. The report records `gitDirty=true` and the same application build. On-disk harness SHA-256: `7a073e2228ff4899fa74b1c626dea33809a1c42466a79d5885d85e1eb2bedd0a`. Lockfile SHA-256: `c40ca0a18947b2081125fd64732d1fceac0002c1b70aaa2077444bc683c6e4ee`.

| Quick smoke measurement | Result |
| --- | --- |
| Initial idle private working set, 60 s stabilization and 30 s sampling | **240.4 MB median**, below the 300 MB threshold on this host. |
| Post-seek idle, post-close, post-reopen medians | 241.9 MB, 325.9 MB, 344.9 MB. One lifecycle cycle completed. |
| Cold startup, one run including automated connection | **3,534 ms**, above the 2,000 ms threshold. The evaluator reported overall `FAIL`. |
| Quick interaction and playback | 100 configured seeded seeks, zero stuck seeks or browser crashes, 13 confirmed frame observations with zero timestamp error, and 29.79 ms maximum sampled drift. |

This was a headless smoke run using synthetic fixtures on non-reference hardware while other diagnostic tests ran. The raw reports remain local. The 240.4 MB result cannot establish physical acceptance or a like-for-like improvement over the historical 355.7 MB run.

## WSL2 diagnostics

Ubuntu on WSL2 (`6.18.58.1-microsoft-standard-WSL2`) on the same host, using a Git archive of the clean candidate with a fresh frozen-lockfile install. Node `22.21.1`, pnpm `11.20.0`, FFmpeg `6.1.1-3ubuntu5`. The production build passed.

`pnpm --filter @kator/server exec vitest run --config ../../vitest.config.ts src/media-proxy.test.ts src/media-access.test.ts src/gate3-mock.test.ts` yielded 17 passes and one failure. The proxy suite reached the shifted-PTS fixture and got `PROXY_PTS_FRAME_COUNT_MISMATCH` where it expected `PROXY_PTS_DRIFT`. Media-grant and mock recovery suites passed. Neither OS run reproduced the previously reported five-second timeout.

`pnpm --filter @kator/server exec vitest run --config ../../vitest.config.ts src/gate3-providers.test.ts src/agent/launcher-providers.test.ts src/diagnostics/diagnostics-store.test.ts` yielded 24 passes and one skip. These are regression results for the exercised paths.

`pnpm --filter @kator/web exec playwright test reliability-drift.e2e.ts --repeat-each=12` yielded 11 passes and one failure with one Chromium worker. Repeat 12 measured secondary audio (`a2`) **105.711 ms behind** the master at 0.618543 s and **72.861 ms behind** at 0.720483 s, both after the 0.6 s settling window and beyond the 60 ms ceiling. Each follower supplied 10 observations, and the master had zero skipped post-settle observations. The run reproduced the intermittent synchronization failure in WSL2 with a short workload. The root cause and sustained-load behavior remain open.

## Acceptance gaps

Physical reference hardware, the canonical physical fixture, hardware decode evidence, 10,000 seeded seeks, two-hour endurance, long-duration resource retention and verification of the original browser crash remain open. Synthetic regression checks supply partial evidence for security and recovery. Full runtime egress capture, production provider containment verification and the live canonical demonstration remain pending. Live inference requires fresh owner consent, and issue #7 requires the owner's GO.
