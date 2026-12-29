import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_TELEMETRY_ENDPOINT,
  TELEMETRY_SCHEMA_VERSION,
  projectTelemetryBatch,
  type TelemetryBatch,
} from '@kator/contracts';
import { defaultProjectLibrary } from '../project-library.js';
import {
  DiagnosticsStore,
  SessionManager,
  TelemetryClient,
  createDefaultServerConfig,
  createLoopbackCapabilityToken,
  startLocalServer,
  type TelemetryFetch,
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

describe('TelemetryClient (ADR-T01 PR 2)', () => {
  it('defaults to off and sends zero network requests', async () => {
    const dir = makeTempDir('kator-telemetry-off-');
    const diagnostics = new DiagnosticsStore({ diagnosticsDir: dir });
    diagnostics.record({ type: 'export.completed', outcome: 'success', durationMs: 1200 });
    await diagnostics.flush();

    const fetchSpy = vi.fn<TelemetryFetch>(async () => ({ ok: true, status: 202 }));
    const client = new TelemetryClient({
      diagnosticsDir: dir,
      diagnostics,
      env: {},
      fetchImpl: fetchSpy,
    });

    expect(client.getLevel()).toBe('off');
    expect(client.getEffectiveLevel()).toBe('off');
    expect(await client.flushIfDue()).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('enforces DO_NOT_TRACK=1 and KATOR_TELEMETRY_ENABLED=false even when persisted as full', async () => {
    const dir = makeTempDir('kator-telemetry-env-');
    const diagnostics = new DiagnosticsStore({ diagnosticsDir: dir });
    const fetchSpy = vi.fn<TelemetryFetch>(async () => ({ ok: true, status: 202 }));

    const dntClient = new TelemetryClient({
      diagnosticsDir: dir,
      diagnostics,
      env: { DO_NOT_TRACK: '1' },
      fetchImpl: fetchSpy,
    });
    dntClient.setLevel('full');
    expect(dntClient.getEffectiveLevel()).toBe('off');
    const dntStatus = await dntClient.getStatus();
    expect(dntStatus.lockedByEnv).toBe(true);
    expect(dntStatus.envReason).toBe('DO_NOT_TRACK');
    expect(await dntClient.flushIfDue()).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();

    const envDisabledClient = new TelemetryClient({
      diagnosticsDir: dir,
      diagnostics,
      env: { KATOR_TELEMETRY_ENABLED: 'false' },
      fetchImpl: fetchSpy,
    });
    expect(envDisabledClient.getEffectiveLevel()).toBe('off');
    const envStatus = await envDisabledClient.getStatus();
    expect(envStatus.lockedByEnv).toBe(true);
    expect(envStatus.envReason).toBe('KATOR_TELEMETRY_ENABLED');
    expect(await envDisabledClient.flushIfDue()).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('sends one daily basic aggregate without fullOnly, rotates dailyId across UTC days, and never persists dailyId', async () => {
    const dir = makeTempDir('kator-telemetry-basic-');
    let nowMs = Date.parse('2026-12-29T10:00:00.000Z');
    const diagnostics = new DiagnosticsStore({
      diagnosticsDir: dir,
      now: () => nowMs,
    });
    diagnostics.record({
      type: 'turn.completed',
      provider: 'opencode',
      durationMs: 4200,
    });
    diagnostics.record({
      type: 'tool.completed',
      agentOrigin: 'mcp',
      toolName: 'propose_revision',
      durationMs: 45,
    });
    diagnostics.record({
      type: 'export.failed',
      outcome: 'failure',
      errorCode: 'EXPORT_FFMPEG_FAILED',
      durationMs: 6500,
    });
    diagnostics.record({
      type: 'local_ai.download.completed',
      modelId: 'krama-km',
      outcome: 'success',
      durationMs: 12000,
    });
    await diagnostics.flush();

    const sentPayloads: TelemetryBatch[] = [];
    const fetchSpy = vi.fn<TelemetryFetch>(async (_url, init) => {
      sentPayloads.push(JSON.parse(String(init?.body)) as TelemetryBatch);
      return { ok: true, status: 202 };
    });

    const client = new TelemetryClient({
      diagnosticsDir: dir,
      diagnostics,
      env: {},
      now: () => nowMs,
      fetchImpl: fetchSpy,
      readHardware: async () => ({
        gpuVendor: 'nvidia',
        vramBucket: '6-8gb',
        cudaInstalled: true,
      }),
    });

    client.setLevel('basic');
    expect(await client.flushIfDue()).toBe(true);
    // Second flush on the same UTC day is skipped.
    expect(await client.flushIfDue()).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]?.[0]).toBe(DEFAULT_TELEMETRY_ENDPOINT);

    const day1 = sentPayloads[0]!;
    expect(day1.schemaVersion).toBe(TELEMETRY_SCHEMA_VERSION);
    expect(day1.utcDay).toBe('2026-12-29');
    expect(day1.dailyId).toMatch(/^[0-9a-f]{32}$/);
    expect(day1.level).toBe('basic');
    expect(day1.fullOnly).toBeUndefined();
    expect(day1.env.gpuVendor).toBe('nvidia');
    expect(day1.env.cudaInstalled).toBe(true);
    expect(day1.counts.exports.failed).toBe(1);
    expect(day1.counts.modelDownloads.completed).toBe(1);
    expect(day1.counts.modelDownloads.byModel['krama-km']).toBe(1);
    expect(day1.counts.agentTurns.byProvider['opencode']).toBe(1);
    expect(day1.counts.agentTurns.byOrigin.mcp).toBe(1);
    expect(day1.counts.errorsByCode['EXPORT_FFMPEG_FAILED']).toBe(1);

    // Persisted config never contains dailyId.
    const rawConfig = fs.readFileSync(path.join(dir, 'telemetry.json'), 'utf8');
    expect(rawConfig).not.toContain(day1.dailyId);

    // Advance to next UTC day: dailyId rotates to a fresh random token and full includes histograms.
    nowMs = Date.parse('2026-12-30T01:00:00.000Z');
    diagnostics.record({ type: 'export.completed', outcome: 'success', durationMs: 2500 });
    await diagnostics.flush();
    client.setLevel('full');
    expect(await client.flushIfDue()).toBe(true);
    expect(sentPayloads).toHaveLength(2);

    const day2 = sentPayloads[1]!;
    expect(day2.utcDay).toBe('2026-12-30');
    expect(day2.dailyId).toMatch(/^[0-9a-f]{32}$/);
    expect(day2.dailyId).not.toBe(day1.dailyId);
    expect(day2.level).toBe('full');
    expect(day2.fullOnly?.durationBuckets.exports['1-5s']).toBe(1);
  });

  it('aborts in-flight requests and sends zero opt-out ping when switched to off', async () => {
    const dir = makeTempDir('kator-telemetry-abort-');
    const diagnostics = new DiagnosticsStore({ diagnosticsDir: dir });

    let aborted = false;
    let releaseFetch!: () => void;
    const fetchSpy = vi.fn<TelemetryFetch>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('aborted'));
          });
          releaseFetch = () => reject(new Error('timeout'));
        }),
    );

    const client = new TelemetryClient({
      diagnosticsDir: dir,
      diagnostics,
      env: {},
      fetchImpl: fetchSpy,
    });
    client.setLevel('basic');
    const firstStatus = await client.getStatus();
    const initialDailyId = firstStatus.preview.dailyId;

    const flushPromise = client.flushIfDue();
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));

    // Switching off aborts the in-flight request, sends no opt-out event, and discards dailyId.
    client.setLevel('off');
    expect(await flushPromise).toBe(false);
    expect(aborted).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const afterOff = await client.getStatus();
    expect(afterOff.preview.dailyId).not.toBe(initialDailyId);
    releaseFetch();
  });

  it('fail-closes projectTelemetryBatch against unknown keys, secrets, paths, and basic+fullOnly', () => {
    const valid: TelemetryBatch = {
      schemaVersion: TELEMETRY_SCHEMA_VERSION,
      utcDay: '2026-12-29',
      dailyId: 'a'.repeat(32),
      level: 'basic',
      env: {
        appVersion: '0.1.0-alpha.9',
        channel: 'stable',
        os: 'win11',
        arch: 'x64',
        locale: 'km',
        ramBucket: '16gb',
        gpuVendor: 'nvidia',
        vramBucket: '6-8gb',
        cudaInstalled: true,
      },
      counts: {
        exports: { completed: 2, failed: 0, cancelled: 0 },
        modelDownloads: { completed: 1, failed: 0, cancelled: 0, byModel: { 'krama-km': 1 } },
        agentTurns: { total: 1, byProvider: { claude: 1 }, byOrigin: { builtin: 1, mcp: 0 } },
        proposals: { staged: 1, applied: 1, rejected: 0, stale: 0 },
        toolCalls: { total: 3, failed: 0 },
        errorsByCode: {},
      },
    };
    expect(projectTelemetryBatch(valid)).toEqual(valid);

    // Rejects unknown fields (prompts, paths, custom model/agent names).
    expect(projectTelemetryBatch({ ...valid, prompt: 'secret Khmer script' })).toBeNull();
    expect(
      projectTelemetryBatch({
        ...valid,
        counts: {
          ...valid.counts,
          modelDownloads: {
            ...valid.counts.modelDownloads,
            byModel: { 'C:/Users/david/private.gguf': 1 },
          },
        },
      }),
    ).toBeNull();

    // Rejects fullOnly on a basic batch.
    expect(
      projectTelemetryBatch({
        ...valid,
        fullOnly: {
          crashes: [],
          durationBuckets: {
            exports: { '<1s': 0, '1-5s': 0, '5-30s': 0, '30s-2m': 0, '2m+': 0 },
            turns: { '<1s': 0, '1-5s': 0, '5-30s': 0, '30s-2m': 0, '2m+': 0 },
          },
        },
      }),
    ).toBeNull();
  });

  it('serves authenticated /api/telemetry and /api/telemetry/settings with no open project', async () => {
    const stateDir = makeTempDir('kator-telemetry-http-');
    const diagnosticsDir = path.join(stateDir, 'diagnostics');
    const diagnostics = new DiagnosticsStore({ diagnosticsDir });
    const fetchSpy = vi.fn<TelemetryFetch>(async () => ({ ok: true, status: 202 }));
    const telemetry = new TelemetryClient({
      diagnosticsDir,
      diagnostics,
      env: {},
      fetchImpl: fetchSpy,
    });

    const config = createDefaultServerConfig(0, createLoopbackCapabilityToken());
    const server = await startLocalServer(config, undefined, {
      library: defaultProjectLibrary(stateDir),
      diagnostics,
      telemetry,
      createSessionManager: (pm) => new SessionManager(pm, { adapters: [], diagnostics }),
    });
    try {
      const headers = {
        authorization: `Bearer ${config.capabilityToken}`,
        'content-type': 'application/json',
      };

      expect((await fetch(`${server.url}/api/telemetry`)).status).toBe(401);

      const getRes = await fetch(`${server.url}/api/telemetry`, { headers });
      expect(getRes.status).toBe(200);
      const status = (await getRes.json()) as {
        level: string;
        effectiveLevel: string;
        preview: TelemetryBatch;
      };
      expect(status.level).toBe('off');
      expect(status.effectiveLevel).toBe('off');
      expect(status.preview.schemaVersion).toBe(TELEMETRY_SCHEMA_VERSION);

      const badRes = await fetch(`${server.url}/api/telemetry/settings`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ level: 'everything' }),
      });
      expect(badRes.status).toBe(400);

      const setRes = await fetch(`${server.url}/api/telemetry/settings`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ level: 'basic' }),
      });
      expect(setRes.status).toBe(200);
      expect(await setRes.json()).toEqual({
        level: 'basic',
        effectiveLevel: 'basic',
        lockedByEnv: false,
        persisted: true,
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      await server.close();
    }
  });
});
