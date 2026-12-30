import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DIAGNOSTIC_BUNDLE_SCHEMA_VERSION, PHASE_0_PROJECT_SCHEMA_VERSION } from '@kator/contracts';
import { callNativeKatorTool } from '../agent/cli-runner.js';
import { defaultProjectLibrary } from '../project-library.js';
import {
  DiagnosticsStore,
  MockProviderAdapter,
  ProjectManager,
  SessionManager,
  createDefaultServerConfig,
  createLoopbackCapabilityToken,
  projectDiagnosticRecord,
  startLocalServer,
  summarizeDiagnosticRecords,
} from '../index.js';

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

describe('DiagnosticsStore (PR G)', () => {
  it('enforces closed allowlist projection, strict ISO timestamps, and ui_select_media', () => {
    const nowIso = '2026-12-11T10:00:00.000Z';
    expect(
      projectDiagnosticRecord(
        {
          type: 'tool.completed',
          provider: 'mock',
          toolName: 'ui_select_media',
          timestamp: '2026-12-11T10:00:00Z',
          durationMs: 12,
        },
        1,
        nowIso,
      ),
    ).toEqual({
      seq: 1,
      timestamp: '2026-12-11T10:00:00.000Z',
      type: 'tool.completed',
      provider: 'mock',
      toolName: 'ui_select_media',
      durationMs: 12,
    });

    // Rejects arbitrary non-ISO timestamp strings even if Date.parse() would accept them.
    expect(
      projectDiagnosticRecord(
        {
          type: 'tool.completed',
          toolName: 'find_shots',
          timestamp: 'Dec 11 2026 10:00:00',
        },
        2,
        nowIso,
      ),
    ).toBeNull();

    // Rejects raw prompts, exception messages, paths, tool args, project names, or tokens.
    expect(
      projectDiagnosticRecord(
        {
          type: 'turn.failed',
          prompt: 'secret creative prompt',
        },
        3,
        nowIso,
      ),
    ).toBeNull();

    expect(
      projectDiagnosticRecord(
        {
          type: 'turn.failed',
          errorMessage: 'sk-canary-1234567890 failed at /home/david/secret.mp4',
        },
        4,
        nowIso,
      ),
    ).toBeNull();

    expect(
      projectDiagnosticRecord(
        {
          type: 'tool.completed',
          toolName: 'raw_shell_exec',
        },
        5,
        nowIso,
      ),
    ).toBeNull();

    // Unavailable cost provenance cannot report $0.
    const unavailableCost = projectDiagnosticRecord(
      {
        type: 'turn.completed',
        provider: 'claude',
        usage: {
          available: true,
          inputTokens: 120,
          outputTokens: 45,
          estimatedCostUsd: 0,
          costProvenance: 'unavailable',
          isResumedTurn: false,
        },
      },
      6,
      nowIso,
    );
    expect(unavailableCost?.usage?.estimatedCostUsd).toBeNull();
    expect(unavailableCost?.usage?.costProvenance).toBe('unavailable');
  });

  it('physically prunes expired records, bounds disk bytes, and reports configured limits', async () => {
    let fakeNowMs = Date.parse('2026-12-11T12:00:00.000Z');
    const dir = makeTempDir('kator-diag-retention-');
    const store = new DiagnosticsStore({
      diagnosticsDir: dir,
      maxRetentionDays: 14,
      maxStorageBytes: 1000,
      now: () => fakeNowMs,
    });

    // Write an event 15 days in the past.
    store.record({
      type: 'tool.completed',
      provider: 'mock',
      toolName: 'get_project_summary',
      durationMs: 5,
      timestamp: new Date(fakeNowMs - 15 * 24 * 60 * 60 * 1000).toISOString(),
    });
    await store.flush();

    const beforeExportRaw = fs.readFileSync(path.join(dir, 'events.ndjson'), 'utf8');
    expect(beforeExportRaw.length).toBeGreaterThan(0);

    const afterPruneBundle = await store.exportBundle();
    expect(afterPruneBundle.events).toHaveLength(0);
    expect(afterPruneBundle.retentionPolicy).toEqual({ maxDays: 14, maxBytes: 1000 });
    expect(afterPruneBundle.diskStorageBytes).toBe(0);
    expect(afterPruneBundle.exportedBytes).toBe(0);
    // Physically removed from disk.
    expect(fs.readFileSync(path.join(dir, 'events.ndjson'), 'utf8')).toBe('');

    // Write 10 recent events via append; async pruning enforces the 500-byte steady-state cap
    // (half of 1000-byte total physical cap including atomic rotation overhead).
    for (let i = 0; i < 10; i += 1) {
      fakeNowMs += 1000;
      store.record({
        type: 'tool.completed',
        provider: 'mock',
        toolName: 'find_shots',
        durationMs: i,
      });
    }
    await store.flush();
    const bundle = await store.exportBundle();
    expect(bundle.events.length).toBeGreaterThan(0);
    expect(bundle.events.length).toBeLessThan(10);
    expect(bundle.diskStorageBytes).toBeLessThanOrEqual(500);
    expect(bundle.exportedBytes).toBe(bundle.diskStorageBytes);

    // Idle retention: advance fake clock past 14 days and let periodic idle pruning remove records on disk.
    fakeNowMs += 15 * 24 * 60 * 60 * 1000;
    store.startIdleRetention(20);
    await new Promise((r) => setTimeout(r, 70));
    store.stopIdleRetention();
    await store.flush();
    expect(fs.readFileSync(path.join(dir, 'events.ndjson'), 'utf8')).toBe('');
  });

  it('isolates unwritable storage, malformed events, exhausted capacity, and failed settings writes', async () => {
    const dir = makeTempDir('kator-diag-fault-');
    const blockedPath = path.join(dir, 'blocked-file');
    fs.writeFileSync(blockedPath, 'not-a-dir', 'utf8');

    const unwritableStore = new DiagnosticsStore({
      diagnosticsDir: blockedPath,
    });
    expect(() =>
      unwritableStore.record({
        type: 'tool.completed',
        provider: 'mock',
        toolName: 'get_revision',
        durationMs: 1,
      }),
    ).not.toThrow();
    await unwritableStore.flush();
    expect((await unwritableStore.exportBundle()).writeErrorCount).toBeGreaterThan(0);
    expect(unwritableStore.setEnabled(false)).toEqual({ enabled: false, persisted: false });

    // Exhausted capacity for a single record reports writeErrorCount without throwing.
    const validStore = new DiagnosticsStore({
      diagnosticsDir: path.join(dir, 'ok-diag'),
      maxStorageBytes: 10,
    });
    expect(() =>
      validStore.record({
        type: 'tool.completed',
        provider: 'mock',
        toolName: 'get_revision',
        durationMs: 1,
      }),
    ).not.toThrow();
    expect((await validStore.exportBundle()).writeErrorCount).toBe(1);

    // Corrupted NDJSON line on disk is dropped and physically removed without leaking.
    const corruptDir = path.join(dir, 'corrupt-diag');
    fs.mkdirSync(corruptDir, { recursive: true });
    fs.writeFileSync(
      path.join(corruptDir, 'events.ndjson'),
      '{"type":"tool.completed","prompt":"SECRET_CANARY"}\nnot-json\n',
      'utf8',
    );
    const corruptStore = new DiagnosticsStore({ diagnosticsDir: corruptDir });
    const exported = await corruptStore.exportBundle();
    expect(exported.events).toHaveLength(0);
    expect(exported.droppedMalformedCount).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(exported)).not.toContain('SECRET_CANARY');
  });

  it('computes precise summary metrics including cancellation, resumed turns, and pre-router refusals', async () => {
    const summary = summarizeDiagnosticRecords([
      {
        seq: 1,
        timestamp: '2026-12-11T10:00:00.000Z',
        type: 'tool.completed',
        provider: 'mock',
        toolName: 'find_shots',
        durationMs: 10,
      },
      {
        seq: 2,
        timestamp: '2026-12-11T10:00:01.000Z',
        type: 'tool.failed',
        provider: 'mock',
        toolName: 'assemble_rough_cut',
        errorCode: 'PERMISSION_DENIED',
        durationMs: 15,
      },
      {
        seq: 3,
        timestamp: '2026-12-11T10:00:02.000Z',
        type: 'rough_cut.assembled',
        provider: 'mock',
        outcome: 'staged',
        repairAttempted: true,
        repairSucceeded: true,
        repairCount: 1,
      },
      {
        seq: 4,
        timestamp: '2026-12-11T10:00:03.000Z',
        type: 'proposal.committed',
        outcome: 'staged',
      },
      {
        seq: 5,
        timestamp: '2026-12-11T10:00:04.000Z',
        type: 'proposal.committed',
        outcome: 'applied',
      },
      {
        seq: 6,
        timestamp: '2026-12-11T10:00:05.000Z',
        type: 'turn.completed',
        provider: 'mock',
        outcome: 'success',
        durationMs: 250,
        usage: {
          available: false,
          inputTokens: null,
          outputTokens: null,
          estimatedCostUsd: null,
          costProvenance: 'unavailable',
          isResumedTurn: true,
        },
      },
      {
        seq: 7,
        timestamp: '2026-12-11T10:00:06.000Z',
        type: 'turn.cancelled',
        provider: 'mock',
        outcome: 'cancelled',
        durationMs: 40,
      },
      {
        seq: 8,
        timestamp: '2026-12-11T10:00:07.000Z',
        type: 'rough_cut.assembled',
        provider: 'mock',
        outcome: 'failure',
        errorCode: 'SOURCE_RANGE_OUT_OF_BOUNDS',
      },
    ]);

    expect(summary).toEqual({
      turnCount: 2,
      totalTurnElapsedMs: 290,
      toolAttempts: 2,
      toolSuccesses: 1,
      toolFailures: 1,
      repairAttempts: 1,
      repairSuccesses: 1,
      repairUnknownCount: 1,
      repairSuccessRate: 1,
      proposalsStaged: 1,
      proposalsApplied: 1,
      proposalsRejected: 0,
      proposalsStale: 0,
      proposalAcceptanceRate: 1,
      contactSheetCount: 0,
      contactSheetBytes: 0,
      providerTokensAvailable: false,
      inputTokens: null,
      outputTokens: null,
      estimatedCostUsd: null,
      costProvenance: 'unavailable',
      exportsCompleted: 0,
      exportsFailed: 0,
      exportsCancelled: 0,
      modelDownloadsCompleted: 0,
      modelDownloadsFailed: 0,
      modelDownloadsCancelled: 0,
      localAiTasksCompleted: 0,
      localAiTasksFailed: 0,
      localAiTasksCancelled: 0,
      localAiTasksByKind: {},
      localAiTasksByBackend: {},
      exportsByEncoder: {},
    });

    // Verify pre-router native refusal (permission denial) is counted at native tool boundary.
    const root = makeTempDir('kator-diag-native-refusal-');
    const pm = ProjectManager.initialize({
      projectDir: path.join(root, 'project'),
      runtimeDir: path.join(root, 'runtime'),
      metadata: {
        schemaVersion: PHASE_0_PROJECT_SCHEMA_VERSION,
        projectId: 'proj-native-refusal',
        name: 'Native Refusal',
        activeRevision: 'rev-0001',
        defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
        assets: [],
        locks: [],
      },
      initialFilmHtml:
        '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=1920, height=1080"></head><body><section id="v1"></section><section id="a1"></section></body></html>',
    });
    try {
      const sm = new SessionManager(pm, {
        adapters: [
          {
            kind: 'mock',
            supportsNativeResume: true,
            async runTurn(ctx) {
              await callNativeKatorTool(ctx, { toolCalls: 0 }, 'assemble_rough_cut', {
                summary: 'Denied by user',
              });
              return {
                message: 'Permission denied',
                threadId: ctx.threadId,
                usage: {
                  available: false,
                  inputTokens: null,
                  outputTokens: null,
                  estimatedCostUsd: null,
                  latencyMs: 1,
                },
              };
            },
          },
        ],
        autoApprovePermissions: false,
      });
      const sess = sm.startSession({
        provider: 'mock',
        model: 'mock',
        prompt: 'test permission denial',
        consentGranted: true,
      });
      // Decline permission as soon as it is requested.
      await new Promise((r) => setTimeout(r, 30));
      const pending = pm.store.listPendingPermissionsForSession(sess.sessionId);
      expect(pending).toHaveLength(1);
      sm.resolvePermission(pending[0]!.permissionId, false, 'human');
      await sm.waitForSessionSettled(sess.sessionId);
      await sm.diagnostics.flush();
      const b = await sm.diagnostics.exportBundle();
      expect(b.summary.toolAttempts).toBe(1);
      expect(b.summary.toolFailures).toBe(1);
      expect(
        b.events.some((e) => e.type === 'tool.failed' && e.errorCode === 'PERMISSION_DENIED'),
      ).toBe(true);
    } finally {
      pm.close();
    }
  });

  it('prevents in-flight append or prune from resurrecting cleared records and preserves concurrent post-clear writes', async () => {
    const dir = makeTempDir('kator-diag-race-');
    const nowMs = Date.parse('2026-12-11T12:00:00.000Z');
    const expiredTs = new Date(nowMs - 31 * 24 * 60 * 60 * 1000).toISOString();
    const recentTs = new Date(nowMs - 1000).toISOString();
    // Seed expired + recent records on disk so startup prune exercises actual file replacement.
    fs.writeFileSync(
      path.join(dir, 'events.ndjson'),
      [
        JSON.stringify({
          seq: 1,
          timestamp: expiredTs,
          type: 'tool.completed',
          provider: 'mock',
          toolName: 'get_project_summary',
          durationMs: 1,
        }),
        JSON.stringify({
          seq: 2,
          timestamp: recentTs,
          type: 'tool.completed',
          provider: 'mock',
          toolName: 'get_revision',
          durationMs: 2,
        }),
      ].join('\n') + '\n',
      'utf8',
    );

    let releaseAppend!: () => void;
    let appendPaused = false;
    let releasePrune!: () => void;
    let prunePaused = false;

    const store = new DiagnosticsStore({
      diagnosticsDir: dir,
      now: () => nowMs,
      onBeforeIo: async (phase) => {
        if (phase === 'append' && !appendPaused) {
          appendPaused = true;
          await new Promise<void>((resolve) => {
            releaseAppend = resolve;
          });
        }
        if (phase === 'prune' && !prunePaused) {
          prunePaused = true;
          await new Promise<void>((resolve) => {
            releasePrune = resolve;
          });
        }
      },
    });

    // Wait for startup prune (with seeded expired + recent records) to pause, then queue clear().
    await new Promise((r) => setTimeout(r, 20));
    expect(prunePaused).toBe(true);
    const clearAfterPrune = store.clear();
    releasePrune();
    expect(await clearAfterPrune).toEqual({ cleared: true });
    expect((await store.exportBundle()).events).toHaveLength(0);
    expect(fs.existsSync(path.join(dir, 'events.ndjson.tmp'))).toBe(false);

    // Trigger an append that pauses before writing, then call clear() while it is in flight.
    store.record({
      type: 'tool.completed',
      provider: 'mock',
      toolName: 'get_revision',
      durationMs: 1,
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(appendPaused).toBe(true);

    const clearPromise = store.clear();
    const postClearPromise = clearPromise.then(() => {
      store.record({
        type: 'tool.completed',
        provider: 'mock',
        toolName: 'find_shots',
        durationMs: 2,
      });
    });

    releaseAppend();
    expect(await clearPromise).toEqual({ cleared: true });
    await postClearPromise;

    const bundle = await store.exportBundle();
    expect(bundle.events).toHaveLength(1);
    expect(bundle.events[0]?.toolName).toBe('find_shots');
  });

  it('records non-throwing UI tool failures and post-router find_shots size refusals without double-counting', async () => {
    const root = makeTempDir('kator-diag-native-outcomes-');
    const dummyClip = path.join(root, 'clip.mp4');
    fs.writeFileSync(dummyClip, 'synthetic', 'utf8');
    const pm = ProjectManager.initialize({
      projectDir: path.join(root, 'project'),
      runtimeDir: path.join(root, 'runtime'),
      metadata: {
        schemaVersion: PHASE_0_PROJECT_SCHEMA_VERSION,
        projectId: 'proj-native-outcomes',
        name: 'Native Outcomes',
        activeRevision: 'rev-0001',
        defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
        assets: Array.from({ length: 32 }, (_, i) => ({
          assetId: `asset-${String(i).padStart(3, '0')}`,
          aliasPath: `assets/originals/${'x'.repeat(1200)}_${String(i).padStart(3, '0')}.mp4`,
          locator: dummyClip,
          sha256: 'a'.repeat(64),
          duration: { ticks: '300', rateNumerator: 30, rateDenominator: 1 },
          codec: 'h264',
          width: 1920,
          height: 1080,
          readOnly: true,
        })),
        locks: [],
      },
      initialFilmHtml:
        '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=1920, height=1080"></head><body><section id="v1"></section><section id="a1"></section></body></html>',
    });
    try {
      const sm = new SessionManager(pm, {
        adapters: [
          {
            kind: 'mock',
            supportsNativeResume: true,
            async runTurn(ctx) {
              const state = { toolCalls: 0 };
              const uiRes = await callNativeKatorTool(ctx, state, 'ui_open_tab', { tab: 'review' });
              expect(uiRes.isError).toBe(true);
              const shotsRes = await callNativeKatorTool(ctx, state, 'find_shots', {});
              expect(shotsRes.isError).toBe(true);
              return {
                message: 'Checked native boundaries',
                threadId: ctx.threadId,
                usage: {
                  available: false,
                  inputTokens: null,
                  outputTokens: null,
                  estimatedCostUsd: null,
                  latencyMs: 1,
                },
              };
            },
          },
        ],
        autoApprovePermissions: true,
      });
      const sess = sm.startSession({
        provider: 'mock',
        model: 'mock',
        prompt: 'test native outcomes',
        consentGranted: true,
      });
      const settled = await sm.waitForSessionSettled(sess.sessionId);
      expect(settled.status, settled.errorMessage).toBe('completed');
      const bundle = await sm.diagnostics.exportBundle();
      expect(bundle.summary.toolAttempts).toBe(2);
      expect(bundle.summary.toolSuccesses).toBe(0);
      expect(bundle.summary.toolFailures).toBe(2);
    } finally {
      pm.close();
    }
  });

  it('serves authenticated loopback diagnostic export, settings, and clear endpoints', async () => {
    const root = makeTempDir('kator-diag-http-');
    const pm = ProjectManager.initialize({
      projectDir: path.join(root, 'project'),
      runtimeDir: path.join(root, 'runtime'),
      metadata: {
        schemaVersion: PHASE_0_PROJECT_SCHEMA_VERSION,
        projectId: 'proj-diag-http',
        name: 'Diag HTTP',
        activeRevision: 'rev-0001',
        defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
        assets: [],
        locks: [],
      },
      initialFilmHtml:
        '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=1920, height=1080"></head><body><section id="v1"></section><section id="a1"></section></body></html>',
    });
    const sm = new SessionManager(pm, {
      adapters: [new MockProviderAdapter()],
      autoApprovePermissions: true,
    });
    sm.diagnostics.record({
      type: 'tool.completed',
      provider: 'mock',
      toolName: 'get_project_summary',
      durationMs: 4,
    });
    await sm.diagnostics.flush();

    const config = createDefaultServerConfig(0, createLoopbackCapabilityToken());
    const server = await startLocalServer(config, { projectManager: pm, sessionManager: sm });
    try {
      const headers = {
        authorization: `Bearer ${config.capabilityToken}`,
        'content-type': 'application/json',
      };
      const unauthRes = await fetch(`${server.url}/api/diagnostics`);
      expect(unauthRes.status).toBe(401);

      const getRes = await fetch(`${server.url}/api/diagnostics`, { headers });
      expect(getRes.status).toBe(200);
      const bundle = (await getRes.json()) as {
        schemaVersion: string;
        events: unknown[];
        enabled: boolean;
      };
      expect(bundle.schemaVersion).toBe(DIAGNOSTIC_BUNDLE_SCHEMA_VERSION);
      expect(bundle.enabled).toBe(true);
      expect(bundle.events).toHaveLength(1);

      const disableRes = await fetch(`${server.url}/api/diagnostics/settings`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ enabled: false }),
      });
      expect(disableRes.status).toBe(200);
      expect(await disableRes.json()).toEqual({ enabled: false, persisted: true });

      const clearRes = await fetch(`${server.url}/api/diagnostics/clear`, {
        method: 'POST',
        headers,
      });
      expect(clearRes.status).toBe(200);
      const cleared = (await clearRes.json()) as {
        cleared: boolean;
        bundle: { events: unknown[]; enabled: boolean; diskStorageBytes: number };
      };
      expect(cleared.cleared).toBe(true);
      expect(cleared.bundle.events).toHaveLength(0);
      expect(cleared.bundle.enabled).toBe(false);
      expect(cleared.bundle.diskStorageBytes).toBe(0);
    } finally {
      await server.close();
      pm.close();
    }
  });

  it('accepts opencode/antigravity providers, export and local AI events, and rejects unknown origins/models', () => {
    const nowIso = '2026-12-29T10:00:00.000Z';
    const opencodeTurn = projectDiagnosticRecord(
      { type: 'turn.completed', provider: 'opencode', durationMs: 320 },
      1,
      nowIso,
    );
    const antigravityTool = projectDiagnosticRecord(
      {
        type: 'tool.completed',
        provider: 'antigravity',
        agentOrigin: 'builtin',
        toolName: 'get_project_summary',
        durationMs: 14,
      },
      2,
      nowIso,
    );
    const mcpTool = projectDiagnosticRecord(
      {
        type: 'tool.completed',
        agentOrigin: 'mcp',
        toolName: 'propose_revision',
        durationMs: 42,
      },
      3,
      nowIso,
    );
    const exportDone = projectDiagnosticRecord(
      { type: 'export.completed', outcome: 'success', durationMs: 4200 },
      4,
      nowIso,
    );
    const exportFail = projectDiagnosticRecord(
      {
        type: 'export.failed',
        outcome: 'failure',
        errorCode: 'EXPORT_FFMPEG_FAILED',
        durationMs: 900,
      },
      5,
      nowIso,
    );
    const modelDone = projectDiagnosticRecord(
      {
        type: 'local_ai.download.completed',
        modelId: 'krama-km',
        outcome: 'success',
        durationMs: 1500,
      },
      6,
      nowIso,
    );
    const modelCancel = projectDiagnosticRecord(
      {
        type: 'local_ai.download.cancelled',
        modelId: 'voxcpm2',
        outcome: 'cancelled',
        errorCode: 'MODEL_CANCELLED',
        durationMs: 200,
      },
      7,
      nowIso,
    );

    expect(opencodeTurn?.provider).toBe('opencode');
    expect(antigravityTool?.provider).toBe('antigravity');
    expect(antigravityTool?.agentOrigin).toBe('builtin');
    expect(mcpTool?.agentOrigin).toBe('mcp');
    expect(exportDone?.type).toBe('export.completed');
    expect(exportFail?.errorCode).toBe('EXPORT_FFMPEG_FAILED');
    expect(modelDone?.modelId).toBe('krama-km');
    expect(modelCancel?.type).toBe('local_ai.download.cancelled');

    // Rejects arbitrary outside agent names and non-allowlisted model IDs/paths.
    expect(
      projectDiagnosticRecord(
        { type: 'tool.completed', agentOrigin: 'Claude Code', toolName: 'get_revision' },
        8,
        nowIso,
      ),
    ).toBeNull();
    expect(
      projectDiagnosticRecord(
        { type: 'local_ai.download.failed', modelId: 'C:/Users/secret/model.bin' },
        9,
        nowIso,
      ),
    ).toBeNull();

    const summary = summarizeDiagnosticRecords([
      opencodeTurn!,
      antigravityTool!,
      mcpTool!,
      exportDone!,
      exportFail!,
      modelDone!,
      modelCancel!,
    ]);
    expect(summary.turnCount).toBe(1);
    expect(summary.toolSuccesses).toBe(2);
    expect(summary.exportsCompleted).toBe(1);
    expect(summary.exportsFailed).toBe(1);
    expect(summary.exportsCancelled).toBe(0);
    expect(summary.modelDownloadsCompleted).toBe(1);
    expect(summary.modelDownloadsFailed).toBe(0);
    expect(summary.modelDownloadsCancelled).toBe(1);
  });

  it('serves installation-scoped /api/diagnostics even when no project is open', async () => {
    const stateDir = makeTempDir('kator-diag-home-');
    const diagnostics = new DiagnosticsStore({
      diagnosticsDir: path.join(stateDir, 'diagnostics'),
    });
    diagnostics.record({
      type: 'local_ai.download.completed',
      modelId: 'kokoro-82m',
      outcome: 'success',
      durationMs: 500,
    });
    await diagnostics.flush();

    const config = createDefaultServerConfig(0, createLoopbackCapabilityToken());
    const server = await startLocalServer(config, undefined, {
      library: defaultProjectLibrary(stateDir),
      diagnostics,
      createSessionManager: (pm) => new SessionManager(pm, { adapters: [], diagnostics }),
    });
    try {
      const headers = {
        authorization: `Bearer ${config.capabilityToken}`,
        'content-type': 'application/json',
      };
      const getRes = await fetch(`${server.url}/api/diagnostics`, { headers });
      expect(getRes.status).toBe(200);
      const bundle = (await getRes.json()) as {
        events: { type: string; modelId?: string }[];
        summary: { modelDownloadsCompleted: number };
      };
      expect(bundle.events).toHaveLength(1);
      expect(bundle.events[0]?.type).toBe('local_ai.download.completed');
      expect(bundle.events[0]?.modelId).toBe('kokoro-82m');
      expect(bundle.summary.modelDownloadsCompleted).toBe(1);

      const clearRes = await fetch(`${server.url}/api/diagnostics/clear`, {
        method: 'POST',
        headers,
      });
      expect(clearRes.status).toBe(200);
      const cleared = (await clearRes.json()) as {
        cleared: boolean;
        bundle: { events: unknown[] };
      };
      expect(cleared.cleared).toBe(true);
      expect(cleared.bundle.events).toHaveLength(0);
    } finally {
      await server.close();
    }
  });

  it('projects and summarizes Slice 2 local AI task and export encoder metadata fail-closed', () => {
    const nowIso = '2026-12-29T10:00:00.000Z';
    const ocrDone = projectDiagnosticRecord(
      {
        type: 'local_ai.task.completed',
        taskKind: 'ocr',
        modelId: 'pp-ocrv6-small',
        backend: 'cpu',
        outcome: 'success',
        durationMs: 420,
      },
      1,
      nowIso,
    );
    const ttsFail = projectDiagnosticRecord(
      {
        type: 'local_ai.task.failed',
        taskKind: 'tts',
        modelId: 'voxpocket-v6.3',
        backend: 'cpu-fallback',
        outcome: 'failure',
        localTaskErrorCode: 'TTS_FAILED',
        durationMs: 900,
      },
      2,
      nowIso,
    );
    const clipCancel = projectDiagnosticRecord(
      {
        type: 'local_ai.task.cancelled',
        taskKind: 'generated_clip',
        modelId: 'clip-browser',
        outcome: 'cancelled',
        durationMs: 150,
      },
      3,
      nowIso,
    );
    const clipFail = projectDiagnosticRecord(
      {
        type: 'local_ai.task.failed',
        taskKind: 'generated_clip',
        modelId: 'clip-browser',
        outcome: 'failure',
        localTaskErrorCode: 'CLIP_BROWSER_UNAVAILABLE',
        durationMs: 0,
      },
      4,
      nowIso,
    );
    const exportNvenc = projectDiagnosticRecord(
      {
        type: 'export.completed',
        outcome: 'success',
        durationMs: 1200,
        exportEncoder: 'h264_nvenc',
        exportResolutionBucket: '1080p',
        exportAspectBucket: 'landscape',
        exportSplit: false,
        exportHasCaptions: true,
        exportLoudnessWarning: false,
      },
      5,
      nowIso,
    );
    const exportFallback = projectDiagnosticRecord(
      {
        type: 'export.completed',
        outcome: 'success',
        durationMs: 3400,
        exportEncoder: 'libx264_fallback',
        exportResolutionBucket: '1440p+',
        exportAspectBucket: 'portrait',
        exportSplit: true,
        exportHasCaptions: false,
        exportLoudnessWarning: true,
      },
      6,
      nowIso,
    );

    expect(ocrDone).not.toBeNull();
    expect(ttsFail?.localTaskErrorCode).toBe('TTS_FAILED');
    expect(clipCancel?.taskKind).toBe('generated_clip');
    expect(clipFail?.localTaskErrorCode).toBe('CLIP_BROWSER_UNAVAILABLE');
    expect(exportNvenc?.exportEncoder).toBe('h264_nvenc');
    expect(exportFallback?.exportLoudnessWarning).toBe(true);

    // Fail-closed rejection of invalid enums, paths, secrets, and non-booleans.
    expect(
      projectDiagnosticRecord(
        { type: 'local_ai.task.completed', taskKind: 'C:/secret/task.exe' },
        7,
        nowIso,
      ),
    ).toBeNull();
    expect(
      projectDiagnosticRecord(
        { type: 'local_ai.task.failed', backend: 'nvidia-rtx-4090' },
        8,
        nowIso,
      ),
    ).toBeNull();
    expect(
      projectDiagnosticRecord(
        { type: 'local_ai.task.failed', localTaskErrorCode: 'sk-secret-token-123' },
        9,
        nowIso,
      ),
    ).toBeNull();
    expect(
      projectDiagnosticRecord(
        { type: 'export.completed', exportEncoder: '/usr/bin/ffmpeg' },
        10,
        nowIso,
      ),
    ).toBeNull();
    expect(
      projectDiagnosticRecord(
        { type: 'export.completed', exportResolutionBucket: '1920x1080' },
        11,
        nowIso,
      ),
    ).toBeNull();
    expect(
      projectDiagnosticRecord({ type: 'export.completed', exportAspectBucket: '16:9' }, 12, nowIso),
    ).toBeNull();
    expect(
      projectDiagnosticRecord({ type: 'export.completed', exportSplit: 'yes' }, 13, nowIso),
    ).toBeNull();
    expect(
      projectDiagnosticRecord({ type: 'export.completed', exportHasCaptions: 1 }, 14, nowIso),
    ).toBeNull();
    expect(
      projectDiagnosticRecord(
        { type: 'export.completed', exportLoudnessWarning: 'loud' },
        15,
        nowIso,
      ),
    ).toBeNull();

    const summary = summarizeDiagnosticRecords([
      ocrDone!,
      ttsFail!,
      clipCancel!,
      clipFail!,
      exportNvenc!,
      exportFallback!,
    ]);
    expect(summary.localAiTasksCompleted).toBe(1);
    expect(summary.localAiTasksFailed).toBe(2);
    expect(summary.localAiTasksCancelled).toBe(1);
    expect(summary.localAiTasksByKind).toEqual({
      ocr: 1,
      tts: 1,
      generated_clip: 2,
    });
    expect(summary.localAiTasksByBackend).toEqual({
      cpu: 1,
      'cpu-fallback': 1,
    });
    expect(summary.exportsCompleted).toBe(2);
    expect(summary.exportsByEncoder).toEqual({
      h264_nvenc: 1,
      libx264_fallback: 1,
    });
  });

  const drainMicrotasks = async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  };

  it('waits for queued shared appDiagnostics writes during handle.close()', async () => {
    const root = makeTempDir('kator-diag-close-shared-');
    const diagDir = path.join(root, 'diagnostics');
    let enteredResolve!: () => void;
    const enteredAppend = new Promise<void>((resolve) => {
      enteredResolve = resolve;
    });
    let releaseAppend!: () => void;
    const appendGate = new Promise<void>((resolve) => {
      releaseAppend = resolve;
    });
    let flushEnteredResolve!: () => void;
    const flushEntered = new Promise<void>((resolve) => {
      flushEnteredResolve = resolve;
    });
    const store = new DiagnosticsStore({
      diagnosticsDir: diagDir,
      onBeforeIo: async (phase) => {
        if (phase === 'append') {
          enteredResolve();
          await appendGate;
        }
      },
    });
    const realFlush = store.flush.bind(store);
    store.flush = () => {
      flushEnteredResolve();
      return realFlush();
    };
    const library = defaultProjectLibrary(path.join(root, 'state'));
    const srv = await startLocalServer(createDefaultServerConfig(0), undefined, {
      library,
      diagnostics: store,
      createSessionManager: (manager) =>
        new SessionManager(manager, { adapters: [new MockProviderAdapter()], diagnostics: store }),
    });
    let closing: Promise<void> | undefined;
    try {
      store.record({ type: 'export.completed', outcome: 'success', durationMs: 5 });
      await enteredAppend;

      let closeResolved = false;
      closing = srv.close().then(() => {
        closeResolved = true;
      });
      // Deterministic: unfixed handle.close() resolves without ever entering flush().
      const winner = await Promise.race([
        closing.then(() => 'closed' as const),
        flushEntered.then(() => 'flushing' as const),
      ]);
      expect(winner).toBe('flushing');
      await drainMicrotasks();
      expect(closeResolved).toBe(false);

      releaseAppend();
      await closing;
      expect(closeResolved).toBe(true);
      expect(fs.readFileSync(path.join(diagDir, 'events.ndjson'), 'utf8')).toContain(
        'export.completed',
      );
    } finally {
      releaseAppend();
      if (closing) await closing.catch(() => undefined);
      else await srv.close().catch(() => undefined);
    }
  });

  it('waits for queued non-shared runtime diagnostics writes during handle.close()', async () => {
    const root = makeTempDir('kator-diag-close-runtime-');
    const projectDir = path.join(root, 'Proj.kator');
    const runtimeDir = path.join(root, 'runtime');
    const pm = ProjectManager.initialize({
      projectDir,
      runtimeDir,
      metadata: {
        schemaVersion: PHASE_0_PROJECT_SCHEMA_VERSION,
        projectId: 'proj-diag-close',
        name: 'DiagClose',
        activeRevision: 'rev-0001',
        defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
        assets: [],
        locks: [],
      },
      initialFilmHtml:
        '<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body><section id="v1"></section></body></html>',
    });
    let enteredResolve!: () => void;
    const enteredAppend = new Promise<void>((resolve) => {
      enteredResolve = resolve;
    });
    let releaseAppend!: () => void;
    const appendGate = new Promise<void>((resolve) => {
      releaseAppend = resolve;
    });
    let flushEnteredResolve!: () => void;
    const flushEntered = new Promise<void>((resolve) => {
      flushEnteredResolve = resolve;
    });
    const runtimeDiagDir = path.join(runtimeDir, 'diagnostics');
    const runtimeStore = new DiagnosticsStore({
      diagnosticsDir: runtimeDiagDir,
      onBeforeIo: async (phase) => {
        if (phase === 'append') {
          enteredResolve();
          await appendGate;
        }
      },
    });
    const realFlush = runtimeStore.flush.bind(runtimeStore);
    runtimeStore.flush = () => {
      flushEnteredResolve();
      return realFlush();
    };
    const sm = new SessionManager(pm, {
      adapters: [new MockProviderAdapter()],
      diagnostics: runtimeStore,
    });
    const srv = await startLocalServer(createDefaultServerConfig(0), {
      projectManager: pm,
      sessionManager: sm,
    });
    let closing: Promise<void> | undefined;
    try {
      runtimeStore.record({ type: 'export.cancelled', outcome: 'cancelled', durationMs: 3 });
      await enteredAppend;

      let closeResolved = false;
      closing = srv.close().then(() => {
        closeResolved = true;
      });
      // Deterministic: unfixed handle.close() resolves without ever entering flush().
      const winner = await Promise.race([
        closing.then(() => 'closed' as const),
        flushEntered.then(() => 'flushing' as const),
      ]);
      expect(winner).toBe('flushing');
      await drainMicrotasks();
      expect(closeResolved).toBe(false);

      releaseAppend();
      await closing;
      expect(closeResolved).toBe(true);
      expect(fs.readFileSync(path.join(runtimeDiagDir, 'events.ndjson'), 'utf8')).toContain(
        'export.cancelled',
      );
    } finally {
      releaseAppend();
      if (closing) await closing.catch(() => undefined);
      else await srv.close().catch(() => undefined);
      pm.close();
    }
  });

  it('completes server cleanup cleanly when diagnostic I/O fails on flush', async () => {
    const root = makeTempDir('kator-diag-close-fail-');
    const store = new DiagnosticsStore({
      diagnosticsDir: path.join(root, 'diagnostics'),
      onBeforeIo: async (phase) => {
        if (phase === 'append') throw new Error('SIMULATED_DIAG_IO_FAILURE');
      },
    });
    const library = defaultProjectLibrary(path.join(root, 'state'));
    const srv = await startLocalServer(createDefaultServerConfig(0), undefined, {
      library,
      diagnostics: store,
      createSessionManager: (manager) =>
        new SessionManager(manager, { adapters: [new MockProviderAdapter()], diagnostics: store }),
    });
    store.record({
      type: 'export.failed',
      outcome: 'failure',
      errorCode: 'EXPORT_FFMPEG_FAILED',
      durationMs: 1,
    });
    await expect(srv.close()).resolves.toBeUndefined();
  });
});
