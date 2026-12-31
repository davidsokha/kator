import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PHASE_0_PROJECT_SCHEMA_VERSION,
  type MediaAssetRecord,
  type ProjectMetadata,
} from '@kator/contracts';
import { createRationalTime, parseFilmComposition } from '@kator/core';
import {
  ProjectManager,
  SessionManager,
  createDefaultServerConfig,
  createLoopbackCapabilityToken,
  startLocalServer,
  type ProviderAdapter,
  type ProviderTurnContext,
  type ProviderTurnResult,
} from './index.js';

const tempDirs: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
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

function sha256File(filePath: string): string {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function generateSyntheticClip(filePath: string, durationSec: number, color: string): void {
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-f',
      'lavfi',
      '-i',
      `color=c=${color}:s=320x180:r=30:d=${String(durationSec)}`,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-t',
      String(durationSec),
      filePath,
    ],
    { stdio: 'ignore' },
  );
}

class ScriptedOfflineProvider implements ProviderAdapter {
  readonly kind = 'mock' as const;
  readonly supportsNativeResume = true;

  constructor(
    private readonly handler: (ctx: ProviderTurnContext) => Promise<ProviderTurnResult>,
  ) {}

  runTurn(ctx: ProviderTurnContext): Promise<ProviderTurnResult> {
    return this.handler(ctx);
  }
}

function createEvalProject(root: string): {
  pm: ProjectManager;
  assetA: MediaAssetRecord;
  assetB: MediaAssetRecord;
} {
  const cacheTmp = path.join(root, 'tmp');
  fs.mkdirSync(cacheTmp, { recursive: true });
  vi.stubEnv('TMPDIR', cacheTmp);
  vi.stubEnv('TMP', cacheTmp);
  vi.stubEnv('TEMP', cacheTmp);
  const mediaDir = path.join(root, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  const clipA = path.join(mediaDir, 'clip_a.mp4');
  const clipB = path.join(mediaDir, 'clip_b.mp4');
  generateSyntheticClip(clipA, 4, 'red');
  generateSyntheticClip(clipB, 4, 'blue');

  const assetA: MediaAssetRecord = {
    assetId: 'asset-a',
    aliasPath: 'assets/originals/clip_a.mp4',
    locator: clipA,
    sha256: sha256File(clipA),
    duration: createRationalTime('120', 30, 1),
    codec: 'h264',
    width: 320,
    height: 180,
    readOnly: true,
  };
  const assetB: MediaAssetRecord = {
    assetId: 'asset-b',
    aliasPath: 'assets/originals/clip_b.mp4',
    locator: clipB,
    sha256: sha256File(clipB),
    duration: createRationalTime('120', 30, 1),
    codec: 'h264',
    width: 320,
    height: 180,
    readOnly: true,
  };

  const metadata: ProjectMetadata = {
    schemaVersion: PHASE_0_PROJECT_SCHEMA_VERSION,
    projectId: 'proj-gate5-eval',
    name: 'Gate5EvalSecretProjectName',
    activeRevision: 'rev-0001',
    defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
    assets: [assetA, assetB],
    locks: [],
  };

  const pm = ProjectManager.initialize({
    projectDir: path.join(root, 'project'),
    runtimeDir: path.join(root, 'runtime'),
    metadata,
    initialFilmHtml:
      '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=1920, height=1080"></head><body><section id="v1"></section><section id="a1"></section></body></html>',
  });
  return { pm, assetA, assetB };
}

describe('Gate 5 PR G offline evaluation matrix (zero live provider calls)', () => {
  it('evaluates shot selection, template rough cut + PNG render, bounded repair, approval/rejection, and unavailable metrics', async () => {
    const root = makeTempDir('kator-g5-eval-1-');
    const { pm, assetA, assetB } = createEvalProject(root);
    try {
      const sm = new SessionManager(pm, {
        adapters: [
          new ScriptedOfflineProvider(async (ctx) => {
            if (ctx.prompt.includes('UNAVAILABLE_METRICS_AND_TEMPLATES')) {
              await ctx.callTool('get_project_summary', {});
              const shotsRes = (await ctx.callTool('find_shots', {})) as {
                assets: Array<{
                  assetId: string;
                  candidates: Array<{ shotId: string; endSeconds: number }>;
                }>;
              };
              const shotA = shotsRes.assets.find((a) => a.assetId === assetA.assetId)!
                .candidates[0]!.shotId;
              const shotB = shotsRes.assets.find((a) => a.assetId === assetB.assetId)!
                .candidates[0]!.shotId;
              await ctx.callTool('get_contact_sheet', { assetId: assetA.assetId });
              await ctx.requestPermission('assemble_rough_cut', 'Assemble rough cut', 'propose');
              const staged = (await ctx.callTool('assemble_rough_cut', {
                baseRevision: ctx.baseRevision,
                summary: 'Offline eval template rough cut',
                mode: 'append',
                segments: [
                  { assetId: assetA.assetId, shotId: shotA },
                  { assetId: assetB.assetId, shotId: shotB },
                ],
                overlays: [
                  {
                    templateId: 'editorial_title',
                    atSeconds: 0.5,
                    durationSeconds: 1.5,
                    props: { text: 'Opening', subtitle: 'Offline eval' },
                  },
                ],
              })) as { proposal: { proposalId: string } };
              return {
                message: 'Staged template rough cut',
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
            }

            // Oversized segment triggers bounded repair once.
            const shotsRes = (await ctx.callTool('find_shots', {
              assetId: assetA.assetId,
            })) as {
              assets: Array<{
                assetId: string;
                candidates: Array<{ shotId: string; endSeconds: number }>;
              }>;
            };
            const firstShot = shotsRes.assets[0]!.candidates[0]!;
            await ctx.requestPermission('assemble_rough_cut', 'Assemble oversized', 'propose');
            const staged = (await ctx.callTool('assemble_rough_cut', {
              baseRevision: ctx.baseRevision,
              summary: 'Oversized segment repair eval',
              mode: 'append',
              segments: [
                {
                  assetId: assetA.assetId,
                  shotId: firstShot.shotId,
                  durationSeconds: firstShot.endSeconds + 10,
                },
              ],
            })) as { proposal: { proposalId: string } };
            return {
              message: 'Staged repaired rough cut',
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
        ],
        autoApprovePermissions: true,
      });

      // Scenario 1, 2, 6, 8: Shot selection + contact sheet + template rough cut + approval + template PNG render.
      const s1 = sm.startSession({
        provider: 'mock',
        model: 'offline-eval',
        prompt: 'UNAVAILABLE_METRICS_AND_TEMPLATES',
        consentGranted: true,
      });
      const settled1 = await sm.waitForSessionSettled(s1.sessionId);
      expect(settled1.status, settled1.errorMessage).toBe('completed');
      const proposals1 = pm.store.listProposals(pm.readState().metadata.projectId);
      expect(proposals1).toHaveLength(1);
      const prop1 = proposals1[0]!;
      const revBeforeApprove = pm.readState().metadata.activeRevision;
      const applied = await pm.approveProposal(prop1.proposalId, revBeforeApprove);
      // Repeated idempotent approval must not double-count proposalsApplied.
      await pm.approveProposal(prop1.proposalId, revBeforeApprove);
      expect(applied.revisionId).not.toBe(revBeforeApprove);

      const parsedAfterApprove = parseFilmComposition(
        pm.readState().filmHtml,
        pm.readState().metadata.defaultTimebase,
      );
      const templateClip = parsedAfterApprove.tracks
        .flatMap((t) => t.clips)
        .find((c) => c.tag === 'iframe' && c.attrs['data-kator-template'] === 'editorial_title');
      expect(templateClip).toBeDefined();

      // Verify actual template rasterization via the server route.
      const serverConfig = createDefaultServerConfig(0, createLoopbackCapabilityToken());
      const server = await startLocalServer(serverConfig, {
        projectManager: pm,
        sessionManager: sm,
      });
      try {
        const pngRes = await fetch(
          `${server.url}/api/projects/${pm.readState().metadata.projectId}/templates/${templateClip!.id}`,
          { headers: { authorization: `Bearer ${serverConfig.capabilityToken}` } },
        );
        expect(pngRes.status).toBe(200);
        expect(pngRes.headers.get('content-type')).toBe('image/png');
        const pngBytes = Buffer.from(await pngRes.arrayBuffer());
        expect(pngBytes.subarray(0, 4).toString('hex')).toBe('89504e47');
      } finally {
        await server.close();
      }

      // Scenario 3 & 7: Oversized segment -> 1 bounded repair, then human rejection leaves state unchanged.
      const s2 = sm.startSession({
        provider: 'mock',
        model: 'offline-eval',
        prompt: 'OVERSIZED_REPAIR',
        consentGranted: true,
      });
      const settled2 = await sm.waitForSessionSettled(s2.sessionId);
      expect(settled2.status, settled2.errorMessage).toBe('completed');
      const proposals2 = pm.store.listProposals(pm.readState().metadata.projectId);
      const prop2 = proposals2.find((p) => p.proposalId !== prop1.proposalId)!;
      await pm.rejectProposal(prop2.proposalId, 'Rejected in eval');
      expect(pm.readState().metadata.activeRevision).toBe(applied.revisionId);

      const bundle = await sm.diagnostics.exportBundle();
      expect(bundle.summary.turnCount).toBe(2);
      expect(bundle.summary.contactSheetCount).toBe(1);
      expect(bundle.summary.contactSheetBytes).toBeGreaterThan(0);
      expect(bundle.summary.repairAttempts).toBe(1);
      expect(bundle.summary.repairSuccesses).toBe(1);
      expect(bundle.summary.repairSuccessRate).toBe(1);
      expect(bundle.summary.proposalsStaged).toBe(2);
      expect(bundle.summary.proposalsApplied).toBe(1);
      expect(bundle.summary.proposalsRejected).toBe(1);
      expect(bundle.summary.proposalAcceptanceRate).toBe(0.5);
      expect(bundle.summary.providerTokensAvailable).toBe(false);
      expect(bundle.summary.inputTokens).toBeNull();
      expect(bundle.summary.outputTokens).toBeNull();
      expect(bundle.summary.estimatedCostUsd).toBeNull();
      expect(bundle.summary.costProvenance).toBe('unavailable');
      expect(fs.existsSync(path.join(root, 'tmp', 'kator-derived-cache', 'proj-gate5-eval'))).toBe(
        true,
      );
    } finally {
      pm.close();
    }
  }, 30_000);

  it('evaluates valid-contract invalid range refusal, locked & stale refusals, secret-canary redaction, and safe clear/disable', async () => {
    const root = makeTempDir('kator-g5-eval-2-');
    const { pm, assetA } = createEvalProject(root);
    const canaryToken = 'sk-CANARY-SECRET-TOKEN-998877';
    const canaryPrompt = `Edit with ${canaryToken} and path ${root}`;
    try {
      const sm = new SessionManager(pm, {
        adapters: [
          new ScriptedOfflineProvider(async (ctx) => {
            if (ctx.prompt.includes('UNREPAIRABLE_RANGE')) {
              await ctx.requestPermission(
                'assemble_rough_cut',
                'Assemble invalid range',
                'propose',
              );
              // Frozen contract: (mediaId, sourceIn, sourceOut) with inverted interval sourceIn > sourceOut.
              await expect(
                ctx.callTool('assemble_rough_cut', {
                  baseRevision: ctx.baseRevision,
                  summary: 'Invalid explicit range',
                  mode: 'append',
                  segments: [
                    {
                      mediaId: assetA.assetId,
                      sourceIn: createRationalTime('90', 30, 1),
                      sourceOut: createRationalTime('60', 30, 1),
                    },
                  ],
                }),
              ).rejects.toMatchObject({ code: 'SOURCE_RANGE_OUT_OF_BOUNDS' });
              return {
                message: 'Refused cleanly',
                threadId: ctx.threadId,
                usage: {
                  available: false,
                  inputTokens: null,
                  outputTokens: null,
                  estimatedCostUsd: null,
                  latencyMs: 2,
                },
              };
            }

            if (ctx.prompt.includes('STALE_REVISION_EVAL')) {
              await ctx.requestPermission('assemble_rough_cut', 'Assemble stale', 'propose');
              await expect(
                ctx.callTool('assemble_rough_cut', {
                  baseRevision: 'rev-0000-stale',
                  summary: 'Stale revision attempt',
                  mode: 'append',
                  segments: [
                    {
                      mediaId: assetA.assetId,
                      sourceIn: createRationalTime('0', 30, 1),
                      sourceOut: createRationalTime('30', 30, 1),
                    },
                  ],
                }),
              ).rejects.toMatchObject({ code: 'STALE_REVISION' });
              return {
                message: 'Stale refusal',
                threadId: ctx.threadId,
                usage: {
                  available: false,
                  inputTokens: null,
                  outputTokens: null,
                  estimatedCostUsd: null,
                  latencyMs: 2,
                },
              };
            }

            // Locked track refusal
            await ctx.requestPermission(
              'assemble_rough_cut',
              'Assemble on locked track',
              'propose',
            );
            await expect(
              ctx.callTool('assemble_rough_cut', {
                baseRevision: ctx.baseRevision,
                summary: 'Locked track attempt',
                mode: 'replace_track',
                segments: [
                  {
                    mediaId: assetA.assetId,
                    sourceIn: createRationalTime('0', 30, 1),
                    sourceOut: createRationalTime('30', 30, 1),
                  },
                ],
              }),
            ).rejects.toMatchObject({ code: 'LOCKED_PROPERTY' });
            return {
              message: 'Locked refusal',
              threadId: ctx.threadId,
              usage: {
                available: false,
                inputTokens: null,
                outputTokens: null,
                estimatedCostUsd: null,
                latencyMs: 2,
              },
            };
          }),
        ],
        autoApprovePermissions: true,
      });

      // Scenario 4: Unrepairable source range -> refusal, no proposal persisted.
      const s1 = sm.startSession({
        provider: 'mock',
        model: 'offline-eval',
        prompt: `UNREPAIRABLE_RANGE ${canaryPrompt}`,
        consentGranted: true,
      });
      const settled1 = await sm.waitForSessionSettled(s1.sessionId);
      expect(settled1.status, settled1.errorMessage).toBe('completed');
      expect(pm.store.listProposals(pm.readState().metadata.projectId)).toHaveLength(0);

      // Scenario 5a: Genuine stale-revision refusal.
      const sStale = sm.startSession({
        provider: 'mock',
        model: 'offline-eval',
        prompt: `STALE_REVISION_EVAL ${canaryPrompt}`,
        consentGranted: true,
      });
      const settledStale = await sm.waitForSessionSettled(sStale.sessionId);
      expect(settledStale.status, settledStale.errorMessage).toBe('completed');
      expect(pm.store.listProposals(pm.readState().metadata.projectId)).toHaveLength(0);

      // Scenario 5b: Locked track -> refusal, canonical state preserved.
      await pm.applyHumanEdit({
        projectId: pm.readState().metadata.projectId,
        baseRevision: pm.readState().metadata.activeRevision,
        requestId: 'lock-v1-eval',
        actor: 'human',
        commands: [{ kind: 'setTrack', trackId: 'v1', locked: true }],
      });
      const revLocked = pm.readState().metadata.activeRevision;
      const s2 = sm.startSession({
        provider: 'mock',
        model: 'offline-eval',
        prompt: `LOCKED_TRACK ${canaryPrompt}`,
        consentGranted: true,
      });
      const settled2 = await sm.waitForSessionSettled(s2.sessionId);
      expect(settled2.status, settled2.errorMessage).toBe('completed');
      expect(pm.readState().metadata.activeRevision).toBe(revLocked);
      expect(pm.store.listProposals(pm.readState().metadata.projectId)).toHaveLength(0);

      // Scenario 9: Secret canary redaction check across exported diagnostic bundle.
      const bundle = await sm.diagnostics.exportBundle();
      const jsonText = JSON.stringify(bundle);
      expect(jsonText).not.toContain(canaryToken);
      expect(jsonText).not.toContain(root);
      expect(jsonText).not.toContain('Gate5EvalSecretProjectName');
      expect(jsonText).not.toContain(assetA.sha256);
      expect(bundle.summary.toolFailures).toBe(3);

      // Scenario 10: Disable and clear diagnostics -> project and recovery state preserved.
      const filmBeforeClear = pm.readState().filmHtml;
      expect(sm.diagnostics.setEnabled(false)).toEqual({ enabled: false, persisted: true });
      expect(await sm.diagnostics.clear()).toEqual({ cleared: true });
      expect((await sm.diagnostics.exportBundle()).events).toHaveLength(0);
      expect(pm.readState().metadata.activeRevision).toBe(revLocked);
      expect(pm.readState().filmHtml).toBe(filmBeforeClear);
      expect(pm.store.listCheckpoints().length).toBeGreaterThan(0);
    } finally {
      pm.close();
    }
  }, 30_000);
});
