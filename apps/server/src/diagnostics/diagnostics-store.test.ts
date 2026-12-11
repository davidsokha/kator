import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DIAGNOSTIC_BUNDLE_SCHEMA_VERSION, PHASE_0_PROJECT_SCHEMA_VERSION } from '@kator/contracts';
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
  it('enforces closed allowlist projection and rejects unknown or sensitive fields', () => {
    const nowIso = '2026-12-11T10:00:00.000Z';
    expect(
      projectDiagnosticRecord(
        {
          type: 'tool.completed',
          provider: 'mock',
          toolName: 'find_shots',
          durationMs: 12,
        },
        1,
        nowIso,
      ),
    ).toEqual({
      seq: 1,
      timestamp: nowIso,
      type: 'tool.completed',
      provider: 'mock',
      toolName: 'find_shots',
      durationMs: 12,
    });

    // Rejects raw prompts, exception messages, paths, tool args, project names, or tokens.
    expect(
      projectDiagnosticRecord(
        {
          type: 'turn.failed',
          prompt: 'secret creative prompt',
        },
        2,
        nowIso,
      ),
    ).toBeNull();

    expect(
      projectDiagnosticRecord(
        {
          type: 'turn.failed',
          errorMessage: 'sk-canary-1234567890 failed at /home/david/secret.mp4',
        },
        3,
        nowIso,
      ),
    ).toBeNull();

    expect(
      projectDiagnosticRecord(
        {
          type: 'tool.completed',
          toolName: 'raw_shell_exec',
        },
        4,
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
      5,
      nowIso,
    );
    expect(unavailableCost?.usage?.estimatedCostUsd).toBeNull();
    expect(unavailableCost?.usage?.costProvenance).toBe('unavailable');
  });

  it('prunes records older than 30 days and enforces byte cap without blocking', () => {
    let fakeNowMs = Date.parse('2026-12-11T12:00:00.000Z');
    const dir = makeTempDir('kator-diag-retention-');
    const store = new DiagnosticsStore({
      diagnosticsDir: dir,
      maxRetentionDays: 30,
      maxStorageBytes: 400,
      now: () => fakeNowMs,
    });

    // Write an event 31 days in the past.
    store.record({
      type: 'tool.completed',
      provider: 'mock',
      toolName: 'get_project_summary',
      durationMs: 5,
      timestamp: new Date(fakeNowMs - 31 * 24 * 60 * 60 * 1000).toISOString(),
    });
    expect(store.exportBundle().events).toHaveLength(0);

    // Write 10 recent events; byte cap (400 bytes) keeps only the newest subset.
    for (let i = 0; i < 10; i += 1) {
      fakeNowMs += 1000;
      store.record({
        type: 'tool.completed',
        provider: 'mock',
        toolName: 'find_shots',
        durationMs: i,
      });
    }
    const bundle = store.exportBundle();
    expect(bundle.events.length).toBeGreaterThan(0);
    expect(bundle.events.length).toBeLessThan(10);
    expect(bundle.storageBytes).toBeLessThanOrEqual(400);
  });

  it('isolates unwritable storage, malformed events, and exhausted capacity', () => {
    const dir = makeTempDir('kator-diag-fault-');
    // Place a regular file where diagnosticsDir expects a directory -> mkdirSync/writeFileSync fails.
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
    expect(unwritableStore.exportBundle().writeErrorCount).toBeGreaterThan(0);

    // Malformed event dropped cleanly without throwing.
    const validStore = new DiagnosticsStore({
      diagnosticsDir: path.join(dir, 'ok-diag'),
      maxStorageBytes: 10, // Exhausted capacity for any JSON record
    });
    expect(() =>
      validStore.record({
        type: 'tool.completed',
        provider: 'mock',
        toolName: 'get_revision',
        durationMs: 1,
      }),
    ).not.toThrow();
    expect(validStore.exportBundle().writeErrorCount).toBe(1);

    // Corrupted NDJSON line on disk is dropped on read without leaking.
    const corruptDir = path.join(dir, 'corrupt-diag');
    fs.mkdirSync(corruptDir, { recursive: true });
    fs.writeFileSync(
      path.join(corruptDir, 'events.ndjson'),
      '{"type":"tool.completed","prompt":"SECRET_CANARY"}\nnot-json\n',
      'utf8',
    );
    const corruptStore = new DiagnosticsStore({ diagnosticsDir: corruptDir });
    const exported = corruptStore.exportBundle();
    expect(exported.events).toHaveLength(0);
    expect(exported.droppedMalformedCount).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(exported)).not.toContain('SECRET_CANARY');
  });

  it('computes precise summary metrics including unavailable usage as null', () => {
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
        errorCode: 'SOURCE_RANGE_OUT_OF_BOUNDS',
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
          isResumedTurn: false,
        },
      },
    ]);

    expect(summary).toEqual({
      turnCount: 1,
      totalTurnElapsedMs: 250,
      toolAttempts: 2,
      toolSuccesses: 1,
      toolFailures: 1,
      repairAttempts: 1,
      repairSuccesses: 1,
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
    });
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
      expect(await disableRes.json()).toEqual({ enabled: false });

      const clearRes = await fetch(`${server.url}/api/diagnostics/clear`, {
        method: 'POST',
        headers,
      });
      expect(clearRes.status).toBe(200);
      const cleared = (await clearRes.json()) as {
        cleared: boolean;
        bundle: { events: unknown[]; enabled: boolean };
      };
      expect(cleared.cleared).toBe(true);
      expect(cleared.bundle.events).toHaveLength(0);
      expect(cleared.bundle.enabled).toBe(false);
    } finally {
      await server.close();
      pm.close();
    }
  });
});
