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
  MockProviderAdapter,
  ProjectManager,
  SessionManager,
  TelemetryClient,
  appendCrashRecord,
  createDefaultServerConfig,
  createLoopbackCapabilityToken,
  isTelemetryLocale,
  projectCrashRecord,
  readCrashCountsForDay,
  readTelemetryChannel,
  startLocalServer,
  type TelemetryFetch,
} from '../index.js';
import { appVersion } from '../runtime-tools.js';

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
  it('defaults to basic but sends nothing before the notice was shown', async () => {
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

    expect(client.getEffectiveLevel()).toBe('basic');
    expect(client.isNoticePending()).toBe(true);
    expect(await client.flushIfDue()).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(dir, 'telemetry.json'))).toBe(false);

    client.markNoticeShown();
    expect(await client.flushIfDue()).toBe(true);
    expect(JSON.parse(String(fetchSpy.mock.calls[0]![1]?.body))).toMatchObject({ level: 'basic' });
    // The notice stays until it is answered, also after a restart.
    const restarted = new TelemetryClient({ diagnosticsDir: dir, diagnostics, env: {} });
    expect(restarted.isNoticePending()).toBe(true);
    client.setLevel('off');
    expect(restarted.isNoticePending()).toBe(false);
    restarted.markNoticeShown();
    expect(restarted.getLevel()).toBe('off');
    expect(await client.flushIfDue()).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it.each(['{"level":"off"}', '{"level":"everything"}', 'not json', 'null'])(
    'stays off with the settings file %s',
    async (stored) => {
      const dir = makeTempDir('kator-telemetry-stored-');
      fs.writeFileSync(path.join(dir, 'telemetry.json'), stored);
      const fetchSpy = vi.fn<TelemetryFetch>(async () => ({ ok: true, status: 202 }));
      const client = new TelemetryClient({
        diagnosticsDir: dir,
        diagnostics: new DiagnosticsStore({ diagnosticsDir: dir }),
        env: {},
        fetchImpl: fetchSpy,
      });
      expect(client.getLevel()).toBe('off');
      expect(client.isNoticePending()).toBe(false);
      client.markNoticeShown();
      expect(await client.flushIfDue()).toBe(false);
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it('shows no notice when the environment turns telemetry off', () => {
    const dir = makeTempDir('kator-telemetry-locked-');
    const client = new TelemetryClient({
      diagnosticsDir: dir,
      diagnostics: new DiagnosticsStore({ diagnosticsDir: dir }),
      env: { DO_NOT_TRACK: '1' },
    });
    expect(client.isNoticePending()).toBe(false);
    client.markNoticeShown();
    expect(fs.existsSync(path.join(dir, 'telemetry.json'))).toBe(false);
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

  it('sends one daily basic aggregate without fullOnly, and rotates dailyId across UTC days', async () => {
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
      readHardware: async () => ({ computer: null, cudaInstalled: true }),
    });

    client.setLevel('basic');
    expect(await client.flushIfDue()).toBe(true);
    // Nothing changed, so a second check sends nothing.
    expect(await client.flushIfDue()).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]?.[0]).toBe(DEFAULT_TELEMETRY_ENDPOINT);

    const day1 = sentPayloads[0]!;
    expect(day1.schemaVersion).toBe(TELEMETRY_SCHEMA_VERSION);
    expect(day1.utcDay).toBe('2026-12-29');
    expect(day1.dailyId).toMatch(/^[0-9a-f]{32}$/);
    expect(day1.level).toBe('basic');
    expect(day1.fullOnly).toBeUndefined();
    expect(day1.env.gpuVendor).toBe('unknown');
    expect(day1.env.cudaInstalled).toBe(true);
    expect(day1.counts.exports.failed).toBe(1);
    expect(day1.counts.modelDownloads.completed).toBe(1);
    expect(day1.counts.modelDownloads.byModel['krama-km']).toBe(1);
    expect(day1.counts.agentTurns.byProvider['opencode']).toBe(1);
    expect(day1.counts.agentTurns.byOrigin.mcp).toBe(1);
    expect(day1.counts.errorsByCode['EXPORT_FFMPEG_FAILED']).toBe(1);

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

    // The finished day leaves no ID behind.
    const rawConfig = fs.readFileSync(path.join(dir, 'telemetry.json'), 'utf8');
    expect(rawConfig).not.toContain(day1.dailyId);
  });

  describe('send schedule', () => {
    function setup(start = '2026-12-29T10:00:00.000Z') {
      const dir = makeTempDir('kator-telemetry-schedule-');
      const clock = { ms: Date.parse(start) };
      const sent: TelemetryBatch[] = [];
      const response = { ok: true };
      const diagnostics = new DiagnosticsStore({ diagnosticsDir: dir, now: () => clock.ms });
      const open = (env: NodeJS.ProcessEnv = {}) =>
        new TelemetryClient({
          diagnosticsDir: dir,
          diagnostics,
          env,
          now: () => clock.ms,
          fetchImpl: async (_url, init) => {
            if (response.ok) sent.push(JSON.parse(String(init?.body)) as TelemetryBatch);
            return { ok: response.ok, status: response.ok ? 202 : 503 };
          },
        });
      const exportOnce = () =>
        diagnostics.record({ type: 'export.completed', outcome: 'success', durationMs: 2500 });
      const config = () => fs.readFileSync(path.join(dir, 'telemetry.json'), 'utf8');
      return { clock, sent, response, open, exportOnce, config };
    }

    it('sends new totals for the same day with the same ID, also after a restart', async () => {
      const { sent, open, exportOnce } = setup();
      const first = open();
      first.setLevel('basic');
      const preview = (await first.getStatus()).preview;
      exportOnce();
      expect(await first.flushIfDue()).toBe(true);
      exportOnce();
      expect(await first.flushIfDue()).toBe(true);
      first.close();

      exportOnce();
      expect(await open().flushIfDue()).toBe(true);
      expect(sent.map((batch) => batch.counts.exports.completed)).toEqual([1, 2, 3]);
      expect(new Set(sent.map((batch) => batch.dailyId))).toEqual(new Set([preview.dailyId]));
    });

    it('sends the final totals of the day before at the next start, then forgets its ID', async () => {
      const { clock, sent, response, open, exportOnce, config } = setup();
      const first = open();
      first.setLevel('basic');
      await first.flushIfDue();
      exportOnce();
      first.close();

      clock.ms = Date.parse('2026-12-30T08:00:00.000Z');
      const second = open();
      second.setLevel('full');
      response.ok = false;
      expect(await second.flushIfDue()).toBe(false);
      expect(config()).toContain(sent[0]!.dailyId);

      response.ok = true;
      expect(await second.flushIfDue()).toBe(true);
      expect(sent.map((batch) => batch.utcDay)).toEqual(['2026-12-29', '2026-12-29', '2026-12-30']);
      expect(sent[1]).toMatchObject({ dailyId: sent[0]!.dailyId, level: 'basic' });
      expect(sent[1]!.counts.exports.completed).toBe(1);
      expect(sent[1]!.fullOnly).toBeUndefined();
      expect(sent[2]!.dailyId).not.toBe(sent[0]!.dailyId);
      expect(config()).not.toContain(sent[0]!.dailyId);
    });

    it('drops a day the collector no longer accepts', async () => {
      const { clock, sent, open, config } = setup();
      const client = open();
      client.setLevel('basic');
      await client.flushIfDue();
      clock.ms = Date.parse('2027-01-01T08:00:00.000Z');
      await open().flushIfDue();
      expect(sent.map((batch) => batch.utcDay)).toEqual(['2026-12-29', '2027-01-01']);
      expect(config()).not.toContain(sent[0]!.dailyId);
    });

    it('deletes the saved ID on off and does not count the same day twice when turned on again', async () => {
      const { clock, sent, open, exportOnce, config } = setup();
      const client = open();
      client.setLevel('basic');
      await client.flushIfDue();
      client.setLevel('off');
      expect(config()).not.toContain(sent[0]!.dailyId);

      client.setLevel('basic');
      exportOnce();
      expect(await client.flushIfDue()).toBe(false);
      clock.ms = Date.parse('2026-12-30T08:00:00.000Z');
      expect(await client.flushIfDue()).toBe(true);
      expect(sent.map((batch) => batch.utcDay)).toEqual(['2026-12-29', '2026-12-30']);
    });

    it('deletes the saved ID when the environment turns telemetry off', async () => {
      const { sent, open, config } = setup();
      const client = open();
      client.setLevel('basic');
      await client.flushIfDue();
      open({ DO_NOT_TRACK: '1' });
      expect(config()).not.toContain(sent[0]!.dailyId);
    });

    it('follows a choice made in another Kator on this computer', async () => {
      const { sent, open } = setup();
      const one = open();
      one.setLevel('basic');
      const two = open();
      await one.flushIfDue();
      await two.flushIfDue();
      expect(new Set(sent.map((batch) => batch.dailyId)).size).toBe(1);
      one.setLevel('off');
      expect(await two.flushIfDue()).toBe(false);
      expect(two.getLevel()).toBe('off');
    });

    it('checks one minute after start or after opting in, then every hour, until closed', async () => {
      vi.useFakeTimers();
      try {
        const client = setup().open();
        const flush = vi.spyOn(client, 'flushIfDue').mockResolvedValue(false);
        client.startPeriodicFlush();
        vi.advanceTimersByTime(60_000);
        expect(flush).toHaveBeenCalledTimes(1);
        client.setLevel('basic');
        vi.advanceTimersByTime(60_000);
        expect(flush).toHaveBeenCalledTimes(2);
        vi.advanceTimersByTime(2 * 60 * 60 * 1000);
        expect(flush).toHaveBeenCalledTimes(4);
        client.close();
        vi.advanceTimersByTime(24 * 60 * 60 * 1000);
        expect(flush).toHaveBeenCalledTimes(4);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('reports the app version and the update channel', async () => {
    const stateDir = makeTempDir('kator-telemetry-channel-');
    expect(readTelemetryChannel(stateDir, false, {})).toBe('source');
    expect(readTelemetryChannel(stateDir, true, {})).toBe('stable');
    expect(readTelemetryChannel(stateDir, true, { KATOR_UPDATE_CHANNEL: 'test' })).toBe('test');
    fs.mkdirSync(path.join(stateDir, 'updates'));
    fs.writeFileSync(path.join(stateDir, 'updates', 'test-channel'), '');
    expect(readTelemetryChannel(stateDir, true, {})).toBe('test');

    const client = new TelemetryClient({
      diagnosticsDir: stateDir,
      diagnostics: new DiagnosticsStore({ diagnosticsDir: stateDir }),
      env: {},
      channel: () => readTelemetryChannel(stateDir, true, {}),
    });
    const { env } = (await client.getStatus()).preview;
    expect(env.channel).toBe('test');
    expect(env.appVersion).toBe(appVersion());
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
      expect(status.level).toBe('basic');
      expect(status.effectiveLevel).toBe('basic');
      expect(status.preview.schemaVersion).toBe(TELEMETRY_SCHEMA_VERSION);

      expect((await fetch(`${server.url}/api/telemetry/notice`)).status).toBe(401);
      for (const method of ['GET', 'POST']) {
        const notice = await fetch(`${server.url}/api/telemetry/notice`, { method, headers });
        expect(await notice.json()).toEqual({ pending: true });
      }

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
      const answered = await fetch(`${server.url}/api/telemetry/notice`, { headers });
      expect(await answered.json()).toEqual({ pending: false });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      await server.close();
    }
  });

  it('rolls up local AI task and export breakdown counts into kator.telemetry.v1 and rejects invalid fields fail-closed', async () => {
    const dir = makeTempDir('kator-telemetry-rollup-');
    const now = Date.parse('2026-12-29T12:00:00.000Z');
    const diagnostics = new DiagnosticsStore({ diagnosticsDir: dir, now: () => now });
    diagnostics.record({
      type: 'local_ai.task.completed',
      taskKind: 'ocr',
      modelId: 'pp-ocrv6-small',
      backend: 'cpu',
      outcome: 'success',
      durationMs: 420,
    });
    diagnostics.record({
      type: 'local_ai.task.failed',
      taskKind: 'generated_clip',
      modelId: 'clip-browser',
      outcome: 'failure',
      localTaskErrorCode: 'CLIP_BROWSER_UNAVAILABLE',
      durationMs: 0,
    });
    diagnostics.record({
      type: 'local_ai.task.cancelled',
      taskKind: 'tts',
      backend: 'cpu-fallback',
      outcome: 'cancelled',
      durationMs: 900,
    });
    diagnostics.record({
      type: 'export.completed',
      outcome: 'success',
      durationMs: 2500,
      exportEncoder: 'libx264_fallback',
      exportResolutionBucket: '1080p',
      exportAspectBucket: 'landscape',
      exportSplit: true,
      exportHasCaptions: true,
      exportLoudnessWarning: true,
    });
    await diagnostics.flush();

    const client = new TelemetryClient({
      diagnosticsDir: dir,
      diagnostics,
      now: () => now,
      fetchImpl: async () => ({ ok: true, status: 202 }),
    });
    const batch = await client.buildBatch('full');
    expect(batch.counts.exports).toEqual({ completed: 1, failed: 0, cancelled: 0 });
    expect(batch.counts.errorsByCode).toEqual({});
    expect(batch.counts.localAiTasks).toEqual({
      completed: 1,
      failed: 1,
      cancelled: 1,
      byKind: { ocr: 1, generated_clip: 1, tts: 1 },
      byBackend: { cpu: 1, 'cpu-fallback': 1 },
      errorsByCode: { CLIP_BROWSER_UNAVAILABLE: 1 },
    });
    expect(batch.counts.exportBreakdown).toEqual({
      byEncoder: { libx264_fallback: 1 },
      byResolution: { '1080p': 1 },
      byAspect: { landscape: 1 },
      splitCount: 1,
      captionedCount: 1,
      loudnessWarningCount: 1,
    });

    // Reject unknown local task kinds, backends, error codes, encoders, and extra keys fail-closed.
    expect(
      projectTelemetryBatch({
        ...batch,
        counts: {
          ...batch.counts,
          localAiTasks: { ...batch.counts.localAiTasks, byKind: { custom: 1 } },
        },
      }),
    ).toBeNull();
    expect(
      projectTelemetryBatch({
        ...batch,
        counts: {
          ...batch.counts,
          localAiTasks: { ...batch.counts.localAiTasks, byBackend: { rocm: 1 } },
        },
      }),
    ).toBeNull();
    expect(
      projectTelemetryBatch({
        ...batch,
        counts: {
          ...batch.counts,
          exportBreakdown: { ...batch.counts.exportBreakdown, byEncoder: { libx265: 1 } },
        },
      }),
    ).toBeNull();
    expect(
      projectTelemetryBatch({
        ...batch,
        counts: {
          ...batch.counts,
          exportBreakdown: { ...batch.counts.exportBreakdown, extra: 1 },
        },
      }),
    ).toBeNull();
  });

  it('persists closed-allowlist env.locale across restarts and handles invalid values safely', async () => {
    const dir = makeTempDir('kator-telemetry-locale-');
    const diagnostics = new DiagnosticsStore({ diagnosticsDir: dir });
    const fetchSpy = vi.fn<TelemetryFetch>(async () => ({ ok: true, status: 202 }));

    expect(isTelemetryLocale('en')).toBe(true);
    expect(isTelemetryLocale('km')).toBe(true);
    expect(isTelemetryLocale('fr')).toBe(false);
    expect(isTelemetryLocale('km-KH')).toBe(false);

    const client = new TelemetryClient({
      diagnosticsDir: dir,
      diagnostics,
      env: {},
      fetchImpl: fetchSpy,
    });
    expect(client.setLocale('km')).toEqual({ locale: 'km', persisted: true });
    expect((await client.getStatus()).preview.env.locale).toBe('km');
    expect(fetchSpy).not.toHaveBeenCalled();

    // Invalid locale fails closed without overwriting valid persisted locale.
    expect(client.setLocale('fr' as 'en')).toEqual({ locale: 'km', persisted: false });
    expect((await client.getStatus()).preview.env.locale).toBe('km');

    // Restart preserves persisted locale.
    const restarted = new TelemetryClient({
      diagnosticsDir: dir,
      diagnostics,
      env: {},
      fetchImpl: fetchSpy,
    });
    expect((await restarted.getStatus()).preview.env.locale).toBe('km');

    // Switching telemetry off keeps sending zero requests.
    restarted.setLevel('off');
    restarted.setLocale('en');
    expect(await restarted.flushIfDue()).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Invalid locale stored on disk falls back safely to 'en'.
    fs.writeFileSync(
      path.join(dir, 'telemetry.json'),
      JSON.stringify({ level: 'basic', locale: 'de-DE' }),
      'utf8',
    );
    const fallback = new TelemetryClient({ diagnosticsDir: dir, diagnostics, env: {} });
    expect((await fallback.getStatus()).preview.env.locale).toBe('en');
  });

  it('wires closed-allowlist crashes into fullOnly.crashes and clears them with DiagnosticsStore', async () => {
    const dir = makeTempDir('kator-telemetry-crashes-');
    const nowMs = Date.parse('2026-12-29T12:00:00.000Z');
    const diagnostics = new DiagnosticsStore({ diagnosticsDir: dir, now: () => nowMs });

    // Privacy canary: reject records with stack traces, stderr, paths, or unknown codes.
    expect(
      projectCrashRecord({ utcDay: '2026-12-29', code: 'shell_panic', stack: 'C:/secret' }),
    ).toBeNull();
    expect(projectCrashRecord({ utcDay: '2026-12-29', code: 'arbitrary_crash' })).toBeNull();
    expect(projectCrashRecord({ utcDay: 'not-a-date', code: 'unknown' })).toBeNull();

    expect(appendCrashRecord(dir, 'server_timeout', '2026-12-29', nowMs)).toBe(true);
    expect(appendCrashRecord(dir, 'server_timeout', '2026-12-29', nowMs)).toBe(true);
    expect(appendCrashRecord(dir, 'server_exit_nonzero', '2026-12-29', nowMs)).toBe(true);
    // Different UTC day must not leak into today's batch.
    expect(appendCrashRecord(dir, 'shell_panic', '2026-12-28', nowMs)).toBe(true);
    // Malformed line with secret canary is ignored fail-closed.
    fs.appendFileSync(
      path.join(dir, 'crashes.ndjson'),
      '{"utcDay":"2026-12-29","code":"unknown","stderr":"sk-canary-secret"}\nnot-json\n',
      'utf8',
    );

    expect(readCrashCountsForDay(dir, '2026-12-29')).toEqual([
      { code: 'server_exit_nonzero', count: 1 },
      { code: 'server_timeout', count: 2 },
    ]);

    const client = new TelemetryClient({
      diagnosticsDir: dir,
      diagnostics,
      env: {},
      now: () => nowMs,
    });
    const basicBatch = await client.buildBatch('basic');
    expect(basicBatch.fullOnly).toBeUndefined();
    expect(JSON.stringify(basicBatch)).not.toContain('sk-canary-secret');

    const fullBatch = await client.buildBatch('full');
    expect(fullBatch.fullOnly?.crashes).toEqual([
      { code: 'server_exit_nonzero', count: 1 },
      { code: 'server_timeout', count: 2 },
    ]);
    expect(JSON.stringify(fullBatch)).not.toContain('sk-canary-secret');

    // DiagnosticsStore.clear() removes crash records too.
    await diagnostics.clear();
    expect(fs.existsSync(path.join(dir, 'crashes.ndjson'))).toBe(false);
    expect((await client.buildBatch('full')).fullOnly?.crashes).toEqual([]);
  });

  it('serves /api/telemetry/locale, notice locale, and /api/diagnostics/crash fail-closed', async () => {
    const stateDir = makeTempDir('kator-telemetry-routes-');
    const diagnosticsDir = path.join(stateDir, 'diagnostics');
    const diagnostics = new DiagnosticsStore({ diagnosticsDir });
    const telemetry = new TelemetryClient({
      diagnosticsDir,
      diagnostics,
      env: {},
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

      expect((await fetch(`${server.url}/api/telemetry/locale`, { method: 'POST' })).status).toBe(
        401,
      );
      expect((await fetch(`${server.url}/api/diagnostics/crash`, { method: 'POST' })).status).toBe(
        401,
      );

      // Invalid / extra fields fail closed.
      expect(
        (
          await fetch(`${server.url}/api/telemetry/locale`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ locale: 'km', extra: true }),
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await fetch(`${server.url}/api/telemetry/locale`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ locale: 'es' }),
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await fetch(`${server.url}/api/diagnostics/crash`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ code: 'unknown', stack: 'secret trace' }),
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await fetch(`${server.url}/api/diagnostics/crash`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ code: 'invalid_code' }),
          })
        ).status,
      ).toBe(400);

      // Valid locale update + notice locale update.
      const localeRes = await fetch(`${server.url}/api/telemetry/locale`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ locale: 'km' }),
      });
      expect(localeRes.status).toBe(200);
      expect(await localeRes.json()).toEqual({ locale: 'km', persisted: true });
      expect((await telemetry.getStatus()).preview.env.locale).toBe('km');

      const noticeRes = await fetch(`${server.url}/api/telemetry/notice`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ locale: 'en' }),
      });
      expect(noticeRes.status).toBe(200);
      expect((await telemetry.getStatus()).preview.env.locale).toBe('en');

      // Valid crash report respects diagnostics.isEnabled().
      const crashOk = await fetch(`${server.url}/api/diagnostics/crash`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ code: 'unknown' }),
      });
      expect(crashOk.status).toBe(200);
      expect(await crashOk.json()).toEqual({ recorded: true });

      diagnostics.setEnabled(false);
      const crashDisabled = await fetch(`${server.url}/api/diagnostics/crash`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ code: 'shell_panic' }),
      });
      expect(crashDisabled.status).toBe(200);
      expect(await crashDisabled.json()).toEqual({ recorded: false });

      const today = new Date().toISOString().slice(0, 10);
      expect(readCrashCountsForDay(diagnosticsDir, today)).toEqual([{ code: 'unknown', count: 1 }]);
    } finally {
      await server.close();
    }
  });

  it('attributes SessionManager.recordToolAttempt to builtin or mcp in agentTurns.byOrigin', async () => {
    const dir = makeTempDir('kator-telemetry-origin-');
    const diagnostics = new DiagnosticsStore({ diagnosticsDir: dir });
    const manager = new SessionManager(
      {
        readState: () => ({ metadata: { projectId: 'proj-1' } }),
        setProposalTransitionListener: () => undefined,
        store: { listSessions: () => [] },
      } as unknown as ProjectManager,
      { adapters: [new MockProviderAdapter()], diagnostics },
    );

    const recordAttempt = (
      manager as unknown as {
        recordToolAttempt: (
          caller: { sessionId: string; provider?: 'codex' },
          entry: { toolName: string; ok: boolean; durationMs: number },
        ) => void;
      }
    ).recordToolAttempt.bind(manager);

    recordAttempt(
      { sessionId: 's-1', provider: 'codex' },
      { toolName: 'get_revision', ok: true, durationMs: 5 },
    );
    recordAttempt({ sessionId: 'mcp-1' }, { toolName: 'find_shots', ok: false, durationMs: 12 });
    await diagnostics.flush();

    const client = new TelemetryClient({ diagnosticsDir: dir, diagnostics, env: {} });
    const batch = await client.buildBatch('basic');
    expect(batch.counts.agentTurns.byOrigin).toEqual({ builtin: 1, mcp: 1 });
    expect(batch.counts.toolCalls).toEqual({ total: 2, failed: 1 });
  });

  it('flushBeforeClose flushes dirty totals and bounds hanging requests without throwing', async () => {
    const dir = makeTempDir('kator-telemetry-shutdown-');
    const diagnostics = new DiagnosticsStore({ diagnosticsDir: dir });

    // Off or notice pending returns false immediately with zero requests.
    const pendingFetch = vi.fn<TelemetryFetch>(async () => ({ ok: true, status: 202 }));
    const pendingClient = new TelemetryClient({
      diagnosticsDir: dir,
      diagnostics,
      env: {},
      fetchImpl: pendingFetch,
    });
    expect(await pendingClient.flushBeforeClose(50)).toBe(false);
    expect(pendingFetch).not.toHaveBeenCalled();

    // Env lock returns false immediately.
    const lockedClient = new TelemetryClient({
      diagnosticsDir: dir,
      diagnostics,
      env: { DO_NOT_TRACK: '1' },
      fetchImpl: pendingFetch,
    });
    lockedClient.setLevel('basic');
    expect(await lockedClient.flushBeforeClose(50)).toBe(false);
    expect(pendingFetch).not.toHaveBeenCalled();

    // Opted-in client flushes dirty totals cleanly.
    const okFetch = vi.fn<TelemetryFetch>(async () => ({ ok: true, status: 202 }));
    const okClient = new TelemetryClient({
      diagnosticsDir: dir,
      diagnostics,
      env: {},
      fetchImpl: okFetch,
    });
    okClient.setLevel('basic');
    diagnostics.record({ type: 'export.completed', outcome: 'success', durationMs: 500 });
    await diagnostics.flush();
    expect(await okClient.flushBeforeClose(500)).toBe(true);
    expect(okFetch).toHaveBeenCalledTimes(1);

    // Hanging request is aborted at timeoutMs and resolves false without throwing.
    let aborted = false;
    const hangingFetch = vi.fn<TelemetryFetch>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('aborted'));
          });
        }),
    );
    const hangingClient = new TelemetryClient({
      diagnosticsDir: dir,
      diagnostics,
      env: {},
      fetchImpl: hangingFetch,
    });
    hangingClient.setLevel('basic');
    diagnostics.record({ type: 'export.completed', outcome: 'success', durationMs: 750 });
    await diagnostics.flush();
    const start = Date.now();
    expect(await hangingClient.flushBeforeClose(40)).toBe(false);
    expect(aborted).toBe(true);
    expect(Date.now() - start).toBeLessThan(1_000);
  });

  it('sends nothing on shutdown while a new choice or unanswered notice has its first delay', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    try {
      const open = (dir: string) => {
        const fetchSpy = vi.fn<TelemetryFetch>(async () => ({ ok: true, status: 202 }));
        const client = new TelemetryClient({
          diagnosticsDir: dir,
          diagnostics: new DiagnosticsStore({ diagnosticsDir: dir }),
          env: {},
          fetchImpl: fetchSpy,
        });
        client.startPeriodicFlush();
        return { client, fetchSpy };
      };
      const dir = makeTempDir('kator-telemetry-quick-quit-');
      const first = open(dir);
      first.client.markNoticeShown();
      expect(await first.client.flushBeforeClose()).toBe(false);
      first.client.close();
      // Still unanswered at the next start, which is as short.
      const second = open(dir);
      expect(await second.client.flushBeforeClose()).toBe(false);
      second.client.setLevel('basic');
      expect(await second.client.flushBeforeClose()).toBe(false);
      second.client.close();
      expect(first.fetchSpy).not.toHaveBeenCalled();
      expect(second.fetchSpy).not.toHaveBeenCalled();
      // The choice is settled, so a short session counts.
      const third = open(dir);
      expect(await third.client.flushBeforeClose()).toBe(true);
      expect(third.fetchSpy).toHaveBeenCalledTimes(1);
      third.client.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps an Off saved by another Kator when the locale changes', () => {
    const dir = makeTempDir('kator-telemetry-locale-off-');
    const open = () =>
      new TelemetryClient({
        diagnosticsDir: dir,
        diagnostics: new DiagnosticsStore({ diagnosticsDir: dir }),
        env: {},
      });
    const one = open();
    one.setLevel('basic');
    const two = open();
    one.setLevel('off');
    two.setLocale('km');
    expect(two.getLevel()).toBe('off');
    expect(open().getLevel()).toBe('off');
  });

  it('removes crash records after 30 days', async () => {
    const dir = makeTempDir('kator-telemetry-crash-age-');
    const file = path.join(dir, 'crashes.ndjson');
    const fresh = '{"utcDay":"2026-12-20","code":"shell_panic"}\n';
    fs.writeFileSync(file, `{"utcDay":"2026-11-01","code":"unknown"}\n${fresh}`);
    const store = new DiagnosticsStore({
      diagnosticsDir: dir,
      now: () => Date.parse('2026-12-29T10:00:00.000Z'),
    });
    await store.flush();
    expect(fs.readFileSync(file, 'utf8')).toBe(fresh);
  });
});
