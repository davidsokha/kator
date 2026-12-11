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
  it('fails closed on missing consent, invalid budget bounds, or missing Gate 3 gateway env', () => {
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
      parseAuthorizedLiveEvalConfig({ ...VALID_BASE_ENV, KATOR_LIVE_EVAL_TIMEOUT_MS: '90000' }),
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

    expect(() =>
      assertLiveExecutionAuthorized({ ...VALID_BASE_ENV, KATOR_LIVE_PROVIDER_CONSENT: '1' }),
    ).toThrow(/KATOR_LIVE_EVAL_EXECUTE=1/);

    expect(() =>
      assertLiveExecutionAuthorized({
        ...VALID_BASE_ENV,
        KATOR_LIVE_EVAL_EXECUTE: '1',
        KATOR_LIVE_PROVIDER_CONSENT: '1',
      }),
    ).toThrow(/KATOR_PROVIDER_NETWORK_ID/);

    const parsed = parseAuthorizedLiveEvalConfig(VALID_BASE_ENV);
    expect(parsed.maxTurns).toBe(1);
    expect(parsed.timeoutMs).toBe(25_000);
    expect(parsed.maxTotalTurns).toBe(3);
    expect(parsed.repetitions).toBe(3);
    expect(parsed.automaticRetries).toBe(0);
  });

  it('executes blind 3-rep permutation fixtures with zero metadata leakage and separated metrics', async () => {
    const workDir = makeTempDir('kator-g5-harness-pass-');
    const config = parseAuthorizedLiveEvalConfig(VALID_BASE_ENV);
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
          // Verify zero visual color leakage in exposed project assets.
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
    // All 3 repetitions used distinct permutations.
    expect(new Set(seenOrders.map((o) => o.join(','))).size).toBe(3);
    for (const rep of report.repetitions) {
      expect(rep.passed).toBe(true);
      expect(rep.visualSelection.passed).toBe(true);
      expect(rep.editingCorrectness.templateRendered).toBe(true);
      expect(rep.editingCorrectness.noMutationBeforeApproval).toBe(true);
      expect(rep.economy.contactSheetCount).toBe(3);
      expect(rep.economy.contactSheetBytes).toBeGreaterThan(0);
    }
  }, 30_000);

  it('rejects wrong visual selections even when contact sheets are inspected', async () => {
    const workDir = makeTempDir('kator-g5-harness-wrong-order-');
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
      createOfflineAdapter: () =>
        new ScriptedHarnessProvider(async (ctx) => {
          const shotsRes = (await ctx.callTool('find_shots', {})) as {
            assets: Array<{ assetId: string; candidates: Array<{ shotId: string }> }>;
          };
          const shotByAsset = new Map(
            shotsRes.assets.map((a) => [a.assetId, a.candidates[0]!.shotId]),
          );
          await ctx.callTool('get_contact_sheet', { assetId: 'asset-01' });
          await ctx.requestPermission('assemble_rough_cut', 'Assemble naive order', 'propose');
          // Naive asset-01 -> asset-02 -> asset-03 guess does not match rep 1 permutation.
          const staged = (await ctx.callTool('assemble_rough_cut', {
            baseRevision: ctx.baseRevision,
            summary: 'Wrong order rough cut',
            mode: 'append',
            segments: [
              { assetId: 'asset-01', shotId: shotByAsset.get('asset-01')! },
              { assetId: 'asset-02', shotId: shotByAsset.get('asset-02')! },
              { assetId: 'asset-03', shotId: shotByAsset.get('asset-03')! },
            ],
            overlays: [
              {
                templateId: 'editorial_title',
                atSeconds: 0.5,
                durationSeconds: 1.5,
                props: { text: 'Eval', subtitle: 'Wrong Order' },
              },
            ],
          })) as { proposal: { proposalId: string } };
          return {
            message: 'Staged naive rough cut',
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
    expect(report.repetitions[0]!.passed).toBe(false);
    expect(report.repetitions[0]!.visualSelection.orderMatches).toBe(false);
    expect(report.repetitions[0]!.visualSelection.usedContactSheets).toBe(true);
  }, 30_000);

  it('rejects trials that skip contact-sheet inspection even if asset order matches', async () => {
    const workDir = makeTempDir('kator-g5-harness-no-sheet-');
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
          await ctx.requestPermission('assemble_rough_cut', 'Assemble without sheet', 'propose');
          const staged = (await ctx.callTool('assemble_rough_cut', {
            baseRevision: ctx.baseRevision,
            summary: 'Lucky order without contact sheet',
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
                props: { text: 'Eval', subtitle: 'No Sheet' },
              },
            ],
          })) as { proposal: { proposalId: string } };
          return {
            message: 'Staged without contact sheet',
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
    expect(report.repetitions[0]!.passed).toBe(false);
    expect(report.repetitions[0]!.visualSelection.orderMatches).toBe(true);
    expect(report.repetitions[0]!.visualSelection.usedContactSheets).toBe(false);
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

  it('counts failed trials against reserved budget and never produces a passing report', async () => {
    const workDir = makeTempDir('kator-g5-harness-failed-trial-');
    const config = parseAuthorizedLiveEvalConfig({
      ...VALID_BASE_ENV,
      KATOR_LIVE_EVAL_REPETITIONS: '1',
    });

    let invocations = 0;
    const report = await runEconomyEvaluation({
      config,
      workDir,
      serverModule,
      coreModule,
      contractsModule,
      createOfflineAdapter: () =>
        new ScriptedHarnessProvider(async () => {
          invocations += 1;
          throw new Error('Simulated provider turn failure');
        }),
    });

    expect(invocations).toBe(1);
    expect(report.budget.totalTurnsReserved).toBe(1);
    expect(report.summary.passed).toBe(false);
    expect(report.summary.repetitionsPassed).toBe(0);
    expect(report.repetitions[0]!.status).toBe('failed');
    expect(report.repetitions[0]!.passed).toBe(false);
  }, 30_000);
});
