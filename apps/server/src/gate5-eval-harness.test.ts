import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as contractsModule from '@kator/contracts';
import * as coreModule from '@kator/core';
import * as serverModule from './index.js';
import type {
  ProviderAdapter,
  ProviderTurnContext,
  ProviderTurnResult,
} from './agent/provider-adapter.js';
// @ts-expect-error ESM harness script without .d.ts
import * as evalHarness from '../../../tests/gate-5-harness/run-live-economy-eval.mjs';

const {
  GATE5_EVAL_REPORT_SCHEMA,
  assertLiveExecutionAuthorized,
  parseAuthorizedLiveEvalConfig,
  runEconomyEvaluation,
  validateEffectiveProviderPolicy,
} = evalHarness;

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

class ScriptedHarnessProvider implements ProviderAdapter {
  readonly kind = 'mock' as const;
  readonly supportsNativeResume = true;

  constructor(
    private readonly handler: (ctx: ProviderTurnContext) => Promise<ProviderTurnResult>,
  ) {}

  runTurn(ctx: ProviderTurnContext): Promise<ProviderTurnResult> {
    return this.handler(ctx);
  }
}

const VALID_BASE_ENV: NodeJS.ProcessEnv = {
  KATOR_LIVE_ECONOMY_CONSENT: '1',
  KATOR_LIVE_EVAL_PROVIDER: 'codex',
  KATOR_LIVE_EVAL_MODEL: 'gpt-6.2-sol',
  KATOR_LIVE_EVAL_EFFORT: 'low',
  KATOR_LIVE_EVAL_MAX_TURNS: '1',
  KATOR_LIVE_EVAL_TIMEOUT_MS: '25000',
  KATOR_LIVE_EVAL_REPETITIONS: '3',
  KATOR_PROVIDER_PROFILE_VOLUMES: '{"codex":"codex-profile"}',
};

describe('Gate 5 executable evaluation harness & budget controls (offline)', () => {
  it('fails closed on missing consent, >25s timeout, effort/policy mismatch, or missing gateway env', () => {
    expect(() =>
      parseAuthorizedLiveEvalConfig({ ...VALID_BASE_ENV, KATOR_LIVE_ECONOMY_CONSENT: '0' }),
    ).toThrow(/KATOR_LIVE_ECONOMY_CONSENT=1/);

    expect(() =>
      parseAuthorizedLiveEvalConfig({ ...VALID_BASE_ENV, KATOR_LIVE_EVAL_PROVIDER: 'other' }),
    ).toThrow(/KATOR_LIVE_EVAL_PROVIDER/);

    expect(() =>
      parseAuthorizedLiveEvalConfig({ ...VALID_BASE_ENV, KATOR_LIVE_EVAL_MAX_TURNS: '3' }),
    ).toThrow(/KATOR_LIVE_EVAL_MAX_TURNS/);

    expect(() =>
      parseAuthorizedLiveEvalConfig({ ...VALID_BASE_ENV, KATOR_LIVE_EVAL_TIMEOUT_MS: '25001' }),
    ).toThrow(/KATOR_LIVE_EVAL_TIMEOUT_MS/);

    expect(() =>
      parseAuthorizedLiveEvalConfig({ ...VALID_BASE_ENV, KATOR_LIVE_EVAL_MAX_TOTAL_TURNS: '11' }),
    ).toThrow(/KATOR_LIVE_EVAL_MAX_TOTAL_TURNS/);

    expect(() =>
      parseAuthorizedLiveEvalConfig({ ...VALID_BASE_ENV, KATOR_LIVE_EVAL_REPETITIONS: '6' }),
    ).toThrow(/KATOR_LIVE_EVAL_REPETITIONS/);

    expect(() =>
      parseAuthorizedLiveEvalConfig({ ...VALID_BASE_ENV, KATOR_PROVIDER_PROFILE_VOLUMES: '{}' }),
    ).toThrow(/missing native sign-in volume/);

    const parsed = parseAuthorizedLiveEvalConfig(VALID_BASE_ENV);

    expect(() =>
      assertLiveExecutionAuthorized(
        { ...VALID_BASE_ENV, KATOR_LIVE_PROVIDER_CONSENT: '1' },
        parsed,
      ),
    ).toThrow(/KATOR_LIVE_EVAL_EXECUTE=1/);

    expect(() =>
      assertLiveExecutionAuthorized(
        {
          ...VALID_BASE_ENV,
          KATOR_LIVE_EVAL_EXECUTE: '1',
          KATOR_LIVE_PROVIDER_CONSENT: '1',
          KATOR_PROVIDER_NETWORK_ID: 'net-1',
          KATOR_PROVIDER_GATEWAY_IPV4: '10.0.0.1',
          KATOR_PROVIDER_IMAGE_ID: 'img-1',
          KATOR_CODEX_EFFORT: 'high',
        },
        parsed,
      ),
    ).toThrow(/KATOR_CODEX_EFFORT/);

    expect(() =>
      assertLiveExecutionAuthorized(
        {
          ...VALID_BASE_ENV,
          KATOR_LIVE_EVAL_EXECUTE: '1',
          KATOR_LIVE_PROVIDER_CONSENT: '1',
          KATOR_PROVIDER_NETWORK_ID: 'net-1',
          KATOR_PROVIDER_GATEWAY_IPV4: '10.0.0.1',
          KATOR_PROVIDER_IMAGE_ID: 'img-1',
          KATOR_CODEX_EFFORT: 'low',
        },
        parsed,
      ),
    ).toThrow(/KATOR_LIVE_EVAL_OUTPUT/);

    expect(() =>
      validateEffectiveProviderPolicy({
        config: parsed,
        policy: { executionTimeoutMs: 25_000, codexReasoningEffort: 'high' },
      }),
    ).toThrow(/reasoning effort mismatch/i);

    expect(() =>
      assertLiveExecutionAuthorized(
        {
          ...VALID_BASE_ENV,
          KATOR_LIVE_EVAL_EXECUTE: '1',
          KATOR_LIVE_PROVIDER_CONSENT: '1',
          KATOR_PROVIDER_NETWORK_ID: 'net-1',
          KATOR_PROVIDER_GATEWAY_IPV4: '10.0.0.1',
          KATOR_PROVIDER_IMAGE_ID: 'img-1',
          KATOR_CODEX_EFFORT: 'low',
        },
        parsed,
      ),
    ).toThrow(/KATOR_LIVE_EVAL_OUTPUT/);

    expect(() =>
      validateEffectiveProviderPolicy({
        config: parsed,
        policy: { executionTimeoutMs: 30_000, codexReasoningEffort: 'low' },
      }),
    ).toThrow(/timeout mismatch/i);

    expect(parsed.maxTurns).toBe(1);
    expect(parsed.timeoutMs).toBe(25_000);
    expect(parsed.maxTotalTurns).toBe(3);
    expect(parsed.repetitions).toBe(3);
    expect(parsed.automaticRetries).toBe(0);
  });

  it('executes blind 3-rep permutation fixtures, validates all sheets + shots + editorial_title, and persists report', async () => {
    const workDir = makeTempDir('kator-g5-harness-pass-');
    const outputPath = path.join(workDir, 'report.json');
    const config = parseAuthorizedLiveEvalConfig({
      ...VALID_BASE_ENV,
      KATOR_LIVE_EVAL_OUTPUT: outputPath,
    });
    const seenOrders: string[][] = [];

    const report = await runEconomyEvaluation({
      config,
      workDir,
      serverModule,
      coreModule,
      contractsModule,
      createOfflineAdapter: (
        _rep: number,
        context: {
          assets: Array<{ assetId: string; aliasPath: string; locator: string }>;
          hiddenGroundTruth: { expectedAssetOrder: string[] };
        },
      ) =>
        new ScriptedHarnessProvider(async (ctx) => {
          for (const asset of context.assets) {
            expect(asset.assetId).toMatch(/^asset-0[123]$/);
            expect(asset.aliasPath).toMatch(/^assets\/originals\/clip_0[123]\.mp4$/);
            expect(asset.locator).not.toMatch(/red|blue|green|intro|main|outro/i);
          }

          const shotsRes = (await ctx.callTool('find_shots', {})) as {
            assets: Array<{ assetId: string; candidates: Array<{ shotId: string }> }>;
          };
          const shotByAsset = new Map(
            shotsRes.assets.map((a) => [a.assetId, a.candidates[0]!.shotId]),
          );
          await ctx.callTool('get_contact_sheet', { assetId: 'asset-01' });
          await ctx.callTool('get_contact_sheet', { assetId: 'asset-02' });
          await ctx.callTool('get_contact_sheet', { assetId: 'asset-03' });

          const targetOrder = context.hiddenGroundTruth.expectedAssetOrder;
          seenOrders.push(targetOrder);
          await ctx.requestPermission('assemble_rough_cut', 'Assemble rough cut', 'propose');
          const staged = (await ctx.callTool('assemble_rough_cut', {
            baseRevision: ctx.baseRevision,
            summary: 'Blind permutation rough cut',
            mode: 'append',
            segments: targetOrder.map((assetId) => ({
              assetId,
              shotId: shotByAsset.get(assetId)!,
            })),
            overlays: [
              {
                templateId: 'editorial_title',
                atSeconds: 0.5,
                durationSeconds: 1.5,
                props: { text: 'Eval', subtitle: 'Blind Permutation' },
              },
            ],
          })) as { proposal: { proposalId: string } };
          return {
            message: 'Staged rough cut',
            threadId: ctx.threadId,
            stagedProposal: staged.proposal as never,
            usage: {
              available: false,
              inputTokens: null,
              outputTokens: null,
              estimatedCostUsd: null,
              latencyMs: 5,
            },
          };
        }),
    });

    expect(report.schemaVersion).toBe(GATE5_EVAL_REPORT_SCHEMA);
    expect(report.mode).toBe('offline-test');
    expect(report.automaticRetries).toBe(0);
    expect(report.summary.passed).toBe(true);
    expect(report.summary.repetitionsAttempted).toBe(3);
    expect(report.summary.repetitionsCompleted).toBe(3);
    expect(report.summary.repetitionsPassed).toBe(3);
    expect(report.summary.allOriginalsIntact).toBe(true);
    expect(report.budget.totalTurnsReserved).toBe(3);
    expect(report.budget.totalTurnsObserved).toBe(3);
    expect(report.budget.budgetExhausted).toBe(false);
    expect(new Set(seenOrders.map((o) => o.join(','))).size).toBe(3);
    expect(fs.existsSync(outputPath)).toBe(true);
    for (const rep of report.repetitions) {
      expect(rep.passed).toBe(true);
      expect(rep.visualSelection.passed).toBe(true);
      expect(rep.visualSelection.allSelectedSheetsDeliveredBeforeAssembly).toBe(true);
      expect(rep.visualSelection.shotIdsAndRangesValid).toBe(true);
      expect(rep.editingCorrectness.editorialTitleRequested).toBe(true);
      expect(rep.editingCorrectness.templateRendered).toBe(true);
      expect(rep.editingCorrectness.noMutationBeforeApproval).toBe(true);
      expect(rep.editingCorrectness.repairUnknownCount).toBe(0);
      expect(typeof rep.economy.avgTurnDurationMs).toBe('number');
      expect(rep.economy.contactSheetCount).toBe(3);
      expect(rep.economy.contactSheetBytes).toBeGreaterThan(0);
    }
  }, 30_000);

  it('rejects partial contact-sheet inspection (1 of 3) and post-assembly contact-sheet calls', async () => {
    const workDir = makeTempDir('kator-g5-harness-partial-sheet-');
    const config = parseAuthorizedLiveEvalConfig({
      ...VALID_BASE_ENV,
      KATOR_LIVE_EVAL_REPETITIONS: '2',
    });

    const report = await runEconomyEvaluation({
      config,
      workDir,
      serverModule,
      coreModule,
      contractsModule,
      createOfflineAdapter: (
        rep: number,
        context: { hiddenGroundTruth: { expectedAssetOrder: string[] } },
      ) =>
        new ScriptedHarnessProvider(async (ctx) => {
          const shotsRes = (await ctx.callTool('find_shots', {})) as {
            assets: Array<{ assetId: string; candidates: Array<{ shotId: string }> }>;
          };
          const shotByAsset = new Map(
            shotsRes.assets.map((a) => [a.assetId, a.candidates[0]!.shotId]),
          );
          if (rep === 1) {
            // Only inspect 1 of 3 clips before assembly.
            await ctx.callTool('get_contact_sheet', { assetId: 'asset-01' });
          }
          await ctx.requestPermission('assemble_rough_cut', 'Assemble rough cut', 'propose');
          const staged = (await ctx.callTool('assemble_rough_cut', {
            baseRevision: ctx.baseRevision,
            summary: 'Incomplete sheet inspection',
            mode: 'append',
            segments: context.hiddenGroundTruth.expectedAssetOrder.map((assetId) => ({
              assetId,
              shotId: shotByAsset.get(assetId)!,
            })),
            overlays: [
              {
                templateId: 'editorial_title',
                atSeconds: 0.5,
                durationSeconds: 1.5,
                props: { text: 'Eval', subtitle: 'Partial' },
              },
            ],
          })) as { proposal: { proposalId: string } };
          if (rep === 2) {
            // Inspecting contact sheets AFTER assembly does not count.
            await ctx.callTool('get_contact_sheet', { assetId: 'asset-01' });
            await ctx.callTool('get_contact_sheet', { assetId: 'asset-02' });
            await ctx.callTool('get_contact_sheet', { assetId: 'asset-03' });
          }
          return {
            message: 'Staged',
            threadId: ctx.threadId,
            stagedProposal: staged.proposal as never,
            usage: {
              available: false,
              inputTokens: null,
              outputTokens: null,
              estimatedCostUsd: null,
              latencyMs: 5,
            },
          };
        }),
    });

    expect(report.summary.passed).toBe(false);
    expect(report.summary.repetitionsPassed).toBe(0);
    expect(report.repetitions[0]!.visualSelection.allSelectedSheetsDeliveredBeforeAssembly).toBe(
      false,
    );
    expect(report.repetitions[1]!.visualSelection.allSelectedSheetsDeliveredBeforeAssembly).toBe(
      false,
    );
  }, 30_000);

  it('rejects wrong visual order and non-editorial_title templates', async () => {
    const workDir = makeTempDir('kator-g5-harness-wrong-order-template-');
    const config = parseAuthorizedLiveEvalConfig({
      ...VALID_BASE_ENV,
      KATOR_LIVE_EVAL_REPETITIONS: '2',
    });

    const report = await runEconomyEvaluation({
      config,
      workDir,
      serverModule,
      coreModule,
      contractsModule,
      createOfflineAdapter: (
        rep: number,
        context: { hiddenGroundTruth: { expectedAssetOrder: string[] } },
      ) =>
        new ScriptedHarnessProvider(async (ctx) => {
          const shotsRes = (await ctx.callTool('find_shots', {})) as {
            assets: Array<{ assetId: string; candidates: Array<{ shotId: string }> }>;
          };
          const shotByAsset = new Map(
            shotsRes.assets.map((a) => [a.assetId, a.candidates[0]!.shotId]),
          );
          await ctx.callTool('get_contact_sheet', { assetId: 'asset-01' });
          await ctx.callTool('get_contact_sheet', { assetId: 'asset-02' });
          await ctx.callTool('get_contact_sheet', { assetId: 'asset-03' });
          await ctx.requestPermission('assemble_rough_cut', 'Assemble rough cut', 'propose');

          const order =
            rep === 1
              ? ['asset-01', 'asset-02', 'asset-03']
              : context.hiddenGroundTruth.expectedAssetOrder;
          const templateId = rep === 1 ? 'editorial_title' : 'lower_third';

          const staged = (await ctx.callTool('assemble_rough_cut', {
            baseRevision: ctx.baseRevision,
            summary: 'Wrong order or wrong template',
            mode: 'append',
            segments: order.map((assetId) => ({
              assetId,
              shotId: shotByAsset.get(assetId)!,
            })),
            overlays: [
              {
                templateId,
                atSeconds: 0.5,
                durationSeconds: 1.5,
                props: { text: 'Eval', subtitle: 'Check' },
              },
            ],
          })) as { proposal: { proposalId: string } };
          return {
            message: 'Staged',
            threadId: ctx.threadId,
            stagedProposal: staged.proposal as never,
            usage: {
              available: false,
              inputTokens: null,
              outputTokens: null,
              estimatedCostUsd: null,
              latencyMs: 5,
            },
          };
        }),
    });

    expect(report.summary.passed).toBe(false);
    expect(report.repetitions[0]!.visualSelection.orderMatches).toBe(false);
    expect(report.repetitions[0]!.passed).toBe(false);
    expect(report.repetitions[1]!.editingCorrectness.editorialTitleRequested).toBe(false);
    expect(report.repetitions[1]!.editingCorrectness.templateRendered).toBe(false);
    expect(report.repetitions[1]!.passed).toBe(false);
  }, 30_000);

  it('reserves and enforces maxTotalTurns budget across repetitions without retrying', async () => {
    const workDir = makeTempDir('kator-g5-harness-budget-');
    const config = parseAuthorizedLiveEvalConfig({
      ...VALID_BASE_ENV,
      KATOR_LIVE_EVAL_MAX_TURNS: '1',
      KATOR_LIVE_EVAL_REPETITIONS: '3',
      KATOR_LIVE_EVAL_MAX_TOTAL_TURNS: '1',
    });

    let invocations = 0;
    const report = await runEconomyEvaluation({
      config,
      workDir,
      serverModule,
      coreModule,
      contractsModule,
      createOfflineAdapter: (
        _rep: number,
        context: { hiddenGroundTruth: { expectedAssetOrder: string[] } },
      ) =>
        new ScriptedHarnessProvider(async (ctx) => {
          invocations += 1;
          const shotsRes = (await ctx.callTool('find_shots', {})) as {
            assets: Array<{ assetId: string; candidates: Array<{ shotId: string }> }>;
          };
          const shotByAsset = new Map(
            shotsRes.assets.map((a) => [a.assetId, a.candidates[0]!.shotId]),
          );
          await ctx.callTool('get_contact_sheet', { assetId: 'asset-01' });
          await ctx.callTool('get_contact_sheet', { assetId: 'asset-02' });
          await ctx.callTool('get_contact_sheet', { assetId: 'asset-03' });
          await ctx.requestPermission('assemble_rough_cut', 'Assemble rough cut', 'propose');
          const staged = (await ctx.callTool('assemble_rough_cut', {
            baseRevision: ctx.baseRevision,
            summary: 'Rep 1 rough cut',
            mode: 'append',
            segments: context.hiddenGroundTruth.expectedAssetOrder.map((assetId) => ({
              assetId,
              shotId: shotByAsset.get(assetId)!,
            })),
            overlays: [
              {
                templateId: 'editorial_title',
                atSeconds: 0.5,
                durationSeconds: 1.5,
                props: { text: 'Eval', subtitle: 'Budget Cap' },
              },
            ],
          })) as { proposal: { proposalId: string } };
          return {
            message: 'Staged rep 1',
            threadId: ctx.threadId,
            stagedProposal: staged.proposal as never,
            usage: {
              available: false,
              inputTokens: null,
              outputTokens: null,
              estimatedCostUsd: null,
              latencyMs: 5,
            },
          };
        }),
    });

    expect(invocations).toBe(1);
    expect(report.budget.totalTurnsReserved).toBe(1);
    expect(report.budget.budgetExhausted).toBe(true);
    expect(report.budget.stopReason).toBe('TOTAL_TURN_BUDGET_EXHAUSTED');
    expect(report.summary.passed).toBe(false);
    expect(report.repetitions[1]!.status).toBe('refused_budget');
    expect(report.repetitions[2]!.status).toBe('refused_budget');
  }, 30_000);

  it('preserves incremental evidence on failed trials and infrastructure errors without retrying', async () => {
    const workDir = makeTempDir('kator-g5-harness-failed-trial-');
    const outputPath = path.join(workDir, 'partial-report.json');
    const config = parseAuthorizedLiveEvalConfig({
      ...VALID_BASE_ENV,
      KATOR_LIVE_EVAL_REPETITIONS: '2',
      KATOR_LIVE_EVAL_OUTPUT: outputPath,
    });

    let invocations = 0;
    const report = await runEconomyEvaluation({
      config,
      workDir,
      serverModule,
      coreModule,
      contractsModule,
      createOfflineAdapter: (rep: number) => {
        if (rep === 2) {
          throw new Error('Simulated infrastructure failure before rep 2');
        }
        return new ScriptedHarnessProvider(async () => {
          invocations += 1;
          throw new Error('Simulated provider turn failure');
        });
      },
    });

    expect(invocations).toBe(1);
    expect(report.budget.totalTurnsReserved).toBe(2);
    expect(report.budget.stopReason).toBe('INFRASTRUCTURE_ERROR');
    expect(report.summary.passed).toBe(false);
    expect(report.repetitions[0]!.status).toBe('failed');
    expect(report.repetitions[0]!.passed).toBe(false);
    expect(report.repetitions[0]!.economy.avgTurnDurationMs).toBeTypeOf('number');
    expect(report.repetitions[1]!.status).toBe('infrastructure_error');
    expect(report.repetitions[1]!.passed).toBe(false);

    const persisted = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
    expect(persisted.summary.passed).toBe(false);
    expect(persisted.budget.totalTurnsReserved).toBe(2);
    expect(persisted.repetitions).toHaveLength(2);
  }, 30_000);

  it('rejects wrong compiled source ranges with identical timebase rates and verifies built CLI imports', async () => {
    const workDir = makeTempDir('kator-g5-harness-source-range-');
    const config = parseAuthorizedLiveEvalConfig({
      ...VALID_BASE_ENV,
      KATOR_LIVE_EVAL_REPETITIONS: '1',
    });

    const report = await runEconomyEvaluation({
      config,
      workDir,
      serverModule,
      coreModule,
      contractsModule,
      createOfflineAdapter: (
        _rep: number,
        context: { hiddenGroundTruth: { expectedAssetOrder: string[] } },
      ) =>
        new ScriptedHarnessProvider(async (ctx) => {
          const shotsRes = (await ctx.callTool('find_shots', {})) as {
            assets: Array<{ assetId: string; candidates: Array<{ shotId: string }> }>;
          };
          const shotByAsset = new Map(
            shotsRes.assets.map((a) => [a.assetId, a.candidates[0]!.shotId]),
          );
          await ctx.callTool('get_contact_sheet', { assetId: 'asset-01' });
          await ctx.callTool('get_contact_sheet', { assetId: 'asset-02' });
          await ctx.callTool('get_contact_sheet', { assetId: 'asset-03' });
          await ctx.requestPermission(
            'assemble_rough_cut',
            'Assemble truncated source range',
            'propose',
          );
          // Correct asset order & shotId, but truncated 1.5s source range instead of 4.0s candidate range.
          const staged = (await ctx.callTool('assemble_rough_cut', {
            baseRevision: ctx.baseRevision,
            summary: 'Truncated source range rough cut',
            mode: 'append',
            segments: context.hiddenGroundTruth.expectedAssetOrder.map((assetId) => ({
              assetId,
              shotId: shotByAsset.get(assetId)!,
              durationSeconds: 1.5,
            })),
            overlays: [
              {
                templateId: 'editorial_title',
                atSeconds: 0.5,
                durationSeconds: 1.5,
                props: { text: 'Eval', subtitle: 'Wrong Range' },
              },
            ],
          })) as { proposal: { proposalId: string } };
          return {
            message: 'Staged truncated range',
            threadId: ctx.threadId,
            stagedProposal: staged.proposal as never,
            usage: {
              available: false,
              inputTokens: null,
              outputTokens: null,
              estimatedCostUsd: null,
              latencyMs: 5,
            },
          };
        }),
    });

    expect(report.summary.passed).toBe(false);
    expect(report.repetitions[0]!.visualSelection.orderMatches).toBe(true);
    expect(report.repetitions[0]!.visualSelection.shotIdsAndRangesValid).toBe(false);
    expect(report.repetitions[0]!.passed).toBe(false);

    // Built-artifact CLI smoke test: verify dynamic imports in run-live-economy-eval.mjs resolve.
    const repoRoot = path.resolve(import.meta.dirname, '../../..');
    if (!fs.existsSync(path.join(repoRoot, 'apps/server/dist/index.js'))) {
      execFileSync(
        'pnpm',
        [
          '--filter',
          '@kator/contracts',
          '--filter',
          '@kator/core',
          '--filter',
          '@kator/server',
          'build',
        ],
        // pnpm is a .cmd file on Windows, which only a shell can start. The arguments are fixed.
        { cwd: repoRoot, stdio: 'ignore', shell: process.platform === 'win32' },
      );
    }
    const stdout = execFileSync(
      'node',
      ['tests/gate-5-harness/run-live-economy-eval.mjs', '--verify-imports'],
      { cwd: repoRoot, encoding: 'utf8' },
    );
    const parsedSmoke = JSON.parse(stdout);
    expect(parsedSmoke).toEqual({
      status: 'imports_verified',
      hasProjectManager: true,
      hasCompareRationalTime: true,
      hasSchemaVersion: true,
    });
    // 16-28 s on CI depending on the runner, so 30 s failed at random.
  }, 60_000);
});
