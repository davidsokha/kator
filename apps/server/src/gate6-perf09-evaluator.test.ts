import { describe, expect, it } from 'vitest';
// @ts-expect-error ESM harness helper without .d.ts
import { evaluatePerf09Checks, percentile } from '../../tests/gate-6-harness/perf09-evaluator.mjs';

function validFullReport(overrides: Record<string, unknown> = {}) {
  return {
    provenance: {
      recordedAt: '2026-12-12T00:00:00.000Z',
      mode: 'full',
      gitSha: 'deadbeef',
      hardware: { os: 'Windows 11', cpu: 'i5-8250U', ramGb: 8 },
      chromeVersion: 'Chrome/131.0.0.0',
    },
    startup: {
      coldStartupRunsMs: [1400, 1500, 1600],
      coldStartupMedianMs: 1500,
    },
    memoryPrivateWorkingSetMb: {
      source: 'win32_WorkingSetPrivate',
      idleMedianMb: 240,
      editPeakTotalMb: 850,
    },
    seeks: {
      mediaErrors: 0,
      stuckSeeks: 0,
      playheadFeedbackCount: 50,
      playheadFeedbackP95Ms: 18,
      warmIntraCount: 102,
      warmIntraP95Ms: 140,
      warmCrossCount: 108,
      warmCrossP95Ms: 280,
      presentedFrameCount: 210,
      presentedFrameMaxErrorSec: 0.0333,
    },
    playbackSingleTrack: { fps: 29.8, droppedPct: 0.2 },
    playbackMultiTrack: { fps: 29.5, droppedPct: 0.5 },
    sync: { sampleCount: 100, skippedFollowerSamples: 0, maxAbsDriftMs: 38.4 },
    crashes: {
      browserCrashed: false,
      targetCrashed: false,
      gpuProcessRestarts: 0,
      serverExitedEarly: false,
    },
    lifecycleRecovery: { cyclesRequested: 3, cyclesCompleted: 3, failures: 0 },
    endurance: {
      configuredSec: 0,
      cyclesCompleted: 0,
      failures: 0,
      crashes: 0,
      memoryGrowthMb: null,
    },
    ...overrides,
  };
}

describe('PERF-09 strict acceptance evaluator', () => {
  it('passes only when every full-mode criterion meets thresholds and sample minimums', () => {
    const res = evaluatePerf09Checks(validFullReport());
    expect(res.overall).toBe('PASS');
    expect(res.checks.endurance).toBe('NOT_RUN');
  });

  it('enforces the 1,000 MB decimal editing memory ceiling (rejects 1,001 MB)', () => {
    const base = validFullReport();
    const res = evaluatePerf09Checks({
      ...base,
      memoryPrivateWorkingSetMb: { ...base.memoryPrivateWorkingSetMb, editPeakTotalMb: 1001 },
    });
    expect(res.checks.editPeakMemoryMb).toBe('FAIL');
    expect(res.overall).toBe('FAIL');
  });

  it('rejects insufficient warm seek counts (< 100) and insufficient startup runs (< 3) in full mode', () => {
    const base = validFullReport();
    const lowIntra = evaluatePerf09Checks({
      ...base,
      seeks: { ...base.seeks, warmIntraCount: 99 },
    });
    expect(lowIntra.checks.warmIntraSeekP95Ms).toBe('UNAVAILABLE');
    expect(lowIntra.overall).toBe('FAIL');

    const lowCross = evaluatePerf09Checks({
      ...base,
      seeks: { ...base.seeks, warmCrossCount: 99 },
    });
    expect(lowCross.checks.warmCrossSeekP95Ms).toBe('UNAVAILABLE');
    expect(lowCross.overall).toBe('FAIL');

    const lowStartup = evaluatePerf09Checks({
      ...base,
      startup: { coldStartupRunsMs: [1400, 1500], coldStartupMedianMs: 1450 },
    });
    expect(lowStartup.checks.coldStartupMedianMs).toBe('UNAVAILABLE');
    expect(lowStartup.overall).toBe('FAIL');
  });

  it('rejects presented-frame identity errors above 50 ms or missing presented frames', () => {
    const base = validFullReport();
    const badFrame = evaluatePerf09Checks({
      ...base,
      seeks: { ...base.seeks, presentedFrameMaxErrorSec: 0.08 },
    });
    expect(badFrame.checks.presentedFrameIdentity).toBe('FAIL');
    expect(badFrame.overall).toBe('FAIL');

    const missingFrames = evaluatePerf09Checks({
      ...base,
      seeks: { ...base.seeks, presentedFrameCount: 150 },
    });
    expect(missingFrames.checks.presentedFrameIdentity).toBe('UNAVAILABLE');
    expect(missingFrames.overall).toBe('FAIL');
  });

  it('rejects separated single-track or multi-track playback regressions and skipped sync followers', () => {
    const base = validFullReport();
    const badSingle = evaluatePerf09Checks({
      ...base,
      playbackSingleTrack: { fps: 28.5, droppedPct: 0.2 },
    });
    expect(badSingle.checks.singleTrackPlaybackFps).toBe('FAIL');
    expect(badSingle.overall).toBe('FAIL');

    const badMultiDrop = evaluatePerf09Checks({
      ...base,
      playbackMultiTrack: { fps: 29.5, droppedPct: 1.5 },
    });
    expect(badMultiDrop.checks.multiTrackDroppedPct).toBe('FAIL');
    expect(badMultiDrop.overall).toBe('FAIL');

    const skippedSync = evaluatePerf09Checks({
      ...base,
      sync: { sampleCount: 100, skippedFollowerSamples: 1, maxAbsDriftMs: 25 },
    });
    expect(skippedSync.checks.syncMaxAbsDriftMs).toBe('FAIL');
    expect(skippedSync.overall).toBe('FAIL');
  });

  it('enforces endurance failures, memory growth (> 150 MB), crashes, stuck seeks, and lifecycle failures', () => {
    const base = validFullReport();
    const enduranceBase = {
      ...base,
      provenance: { ...base.provenance, mode: 'endurance' },
      endurance: {
        configuredSec: 7200,
        cyclesCompleted: 20,
        failures: 0,
        crashes: 0,
        memoryGrowthMb: 40,
      },
    };
    expect(evaluatePerf09Checks(enduranceBase).overall).toBe('PASS');

    const memLeak = evaluatePerf09Checks({
      ...enduranceBase,
      endurance: { ...enduranceBase.endurance, memoryGrowthMb: 151 },
    });
    expect(memLeak.checks.endurance).toBe('FAIL');
    expect(memLeak.overall).toBe('FAIL');

    const stuckSeek = evaluatePerf09Checks({
      ...base,
      seeks: { ...base.seeks, stuckSeeks: 1 },
    });
    expect(stuckSeek.checks.zeroCrashesAndStuckSeeks).toBe('FAIL');
    expect(stuckSeek.overall).toBe('FAIL');

    const lifecycleFail = evaluatePerf09Checks({
      ...base,
      lifecycleRecovery: { cyclesRequested: 3, cyclesCompleted: 2, failures: 1 },
    });
    expect(lifecycleFail.checks.lifecycleRecovery).toBe('FAIL');
    expect(lifecycleFail.overall).toBe('FAIL');
  });

  it('computes percentiles accurately', () => {
    expect(percentile([], 95)).toBeNull();
    expect(percentile([10, 20, 30, 40, 50], 50)).toBe(30);
  });
});
