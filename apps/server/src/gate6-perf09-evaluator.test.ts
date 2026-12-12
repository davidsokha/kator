import { describe, expect, it } from 'vitest';
import {
  computeRulerViewportMapping,
  distributeTimelineTargets,
  evaluatePerf09Checks,
  percentile,
  renderPerf09MarkdownReport,
  // @ts-expect-error ESM harness helper without .d.ts
} from '../../tests/gate-6-harness/perf09-evaluator.mjs';

function validFullPhysicalReport(overrides: Record<string, unknown> = {}) {
  return {
    provenance: {
      recordedAt: '2026-12-12T00:00:00.000Z',
      mode: 'full',
      gitSha: 'deadbeef',
      platform: 'win32',
      chromeVersion: 'Chrome/131.0.0.0',
      chromeArgs: ['--remote-debugging-port=9422', '--window-size=1440,900'],
      hardware: {
        os: 'Microsoft Windows 11 Home',
        cpu: 'Intel(R) Core(TM) i5-8250U CPU @ 1.60GHz',
        ramGb: 8,
        gpus: [{ name: 'Intel(R) UHD Graphics 620', driver: '31.0.101.2111' }],
      },
    },
    config: {
      MODE: 'full',
      SEEDED_SEEKS: 10000,
      DRAG_SECONDS: 300,
      PLAYBACK_SECONDS: 60,
      STARTUP_RUNS: 3,
      LIFECYCLE_CYCLES: 3,
      ENDURANCE_SECONDS: 7200,
    },
    startup: {
      coldStartupRunsMs: [1400, 1500, 1600],
      coldStartupMedianMs: 1500,
    },
    cohortRuns: [{ run: 1 }, { run: 2 }, { run: 3 }],
    memoryPrivateWorkingSetMb: {
      source: 'win32_WorkingSetPrivate',
      idleMedianMb: 240,
      singleTrackEditPeakMb: 850,
      multiTrackEditPeakMb: 1120,
    },
    seeks: {
      mediaErrors: 0,
      stuckSeeks: 0,
      undispatchedCommits: 0,
      assetMismatchCount: 0,
      playheadFeedbackCount: 50,
      playheadFeedbackP95Ms: 18,
      warmIntraCount: 102,
      warmIntraP95Ms: 140,
      warmCrossCount: 108,
      warmCrossP95Ms: 280,
      presentedFrameCount: 210,
      presentedFrameMaxErrorSec: 0.008,
    },
    playbackSingleTrack: {
      elapsedSec: 60.1,
      fps: 29.8,
      compositorFps: 30.0,
      droppedPct: 0.2,
      occluded: false,
      visibleThroughout: true,
    },
    playbackMultiTrack: {
      elapsedSec: 60.1,
      fps: 29.5,
      compositorFps: 30.0,
      droppedPct: 0.5,
      occluded: false,
      visibleThroughout: true,
    },
    sync: {
      sampleCount: 100,
      skippedFollowerSamples: 0,
      skippedMasterAfterSettle: 0,
      maxAbsDriftMs: 38.4,
    },
    crashes: {
      browserCrashed: false,
      targetCrashed: false,
      gpuProcessRestarts: 0,
      serverExitedEarly: false,
    },
    lifecycleRecovery: { cyclesRequested: 3, cyclesCompleted: 3, failures: 0 },
    endurance: {
      configuredSec: 7200,
      actualDurationSec: 7205,
      cyclesCompleted: 20,
      sampleCount: 1200,
      failures: 0,
      crashes: 0,
      earlyWindowMedianMb: 300,
      lateWindowMedianMb: 340,
      memoryGrowthMb: 40,
    },
    ...overrides,
  };
}

describe('PERF-09 strict acceptance evaluator', () => {
  it('passes only when every full-mode physical criterion, endurance, and provenance pass', () => {
    const res = evaluatePerf09Checks(validFullPhysicalReport());
    expect(res.overall).toBe('PASS');
    expect(res.checks.endurance).toBe('PASS');
    expect(res.checks.referenceHardwareProvenance).toBe('PASS');
  });

  it('distinguishes quick Linux smoke runs (SMOKE_PASS, never PASS) from physical acceptance', () => {
    const base = validFullPhysicalReport();
    const smoke = evaluatePerf09Checks({
      ...base,
      provenance: {
        ...base.provenance,
        mode: 'quick',
        platform: 'linux',
        chromeArgs: ['--headless=new'],
        hardware: { os: 'linux', cpu: 'test', ramGb: 16, gpus: [] },
      },
      config: { MODE: 'quick', SEEDED_SEEKS: 30, DRAG_SECONDS: 4, PLAYBACK_SECONDS: 4 },
      startup: { coldStartupRunsMs: [1500], coldStartupMedianMs: 1500 },
      cohortRuns: [{ run: 1 }],
      seeks: {
        ...base.seeks,
        warmIntraCount: 6,
        warmCrossCount: 3,
        presentedFrameCount: 9,
      },
      playbackSingleTrack: {
        elapsedSec: 4,
        fps: 29.8,
        compositorFps: 30.0,
        droppedPct: 0,
        occluded: false,
        visibleThroughout: true,
      },
      playbackMultiTrack: {
        elapsedSec: 4,
        fps: 29.5,
        compositorFps: 30.0,
        droppedPct: 0,
        occluded: false,
        visibleThroughout: true,
      },
      lifecycleRecovery: { cyclesRequested: 1, cyclesCompleted: 1, failures: 0 },
      endurance: { configuredSec: 0 },
    });
    expect(smoke.overall).toBe('SMOKE_PASS');
    expect(smoke.checks.referenceHardwareProvenance).toBe('SMOKE_ONLY');
    expect(smoke.checks.endurance).toBe('SMOKE_NOT_RUN');
  });

  it('rejects full runs without endurance, with only 1 endurance cycle, or exceeding max(50 MB, 10%) growth', () => {
    const base = validFullPhysicalReport();

    const noEndurance = evaluatePerf09Checks({
      ...base,
      endurance: { configuredSec: 0, actualDurationSec: 0, cyclesCompleted: 0, sampleCount: 0 },
    });
    expect(noEndurance.checks.endurance).toBe('UNAVAILABLE');
    expect(noEndurance.overall).toBe('FAIL');

    const oneCycle = evaluatePerf09Checks({
      ...base,
      endurance: { ...base.endurance, cyclesCompleted: 1 },
    });
    expect(oneCycle.checks.endurance).toBe('UNAVAILABLE');
    expect(oneCycle.overall).toBe('FAIL');

    // 300 MB baseline -> max(50, 30) = 50 MB allowed; 51 MB growth must fail
    const over50 = evaluatePerf09Checks({
      ...base,
      endurance: { ...base.endurance, earlyWindowMedianMb: 300, lateWindowMedianMb: 351 },
    });
    expect(over50.checks.endurance).toBe('FAIL');
    expect(over50.overall).toBe('FAIL');

    // 600 MB baseline -> max(50, 60) = 60 MB allowed; 60 MB passes, 61 MB fails
    const at10Pct = evaluatePerf09Checks({
      ...base,
      endurance: { ...base.endurance, earlyWindowMedianMb: 600, lateWindowMedianMb: 660 },
    });
    expect(at10Pct.checks.endurance).toBe('PASS');

    const over10Pct = evaluatePerf09Checks({
      ...base,
      endurance: { ...base.endurance, earlyWindowMedianMb: 600, lateWindowMedianMb: 661 },
    });
    expect(over10Pct.checks.endurance).toBe('FAIL');
    expect(over10Pct.overall).toBe('FAIL');
  });

  it('rejects missing reference-hardware provenance, shortened stress/playback, and missing crash counters', () => {
    const base = validFullPhysicalReport();

    const linuxFull = evaluatePerf09Checks({
      ...base,
      provenance: { ...base.provenance, platform: 'linux', chromeArgs: ['--headless=new'] },
    });
    expect(linuxFull.checks.referenceHardwareProvenance).toBe('FAIL');
    expect(linuxFull.overall).toBe('FAIL');

    const shortStress = evaluatePerf09Checks({
      ...base,
      config: { ...base.config, SEEDED_SEEKS: 500, DRAG_SECONDS: 60 },
      playbackSingleTrack: { elapsedSec: 10, fps: 29.8, droppedPct: 0 },
    });
    expect(shortStress.checks.seededSeekStressCount).toBe('FAIL');
    expect(shortStress.checks.continuousDragDuration).toBe('FAIL');
    expect(shortStress.checks.singleTrackDuration).toBe('FAIL');
    expect(shortStress.overall).toBe('FAIL');

    const missingCrashes = evaluatePerf09Checks({
      ...base,
      crashes: {
        browserCrashed: false,
        targetCrashed: false,
        serverExitedEarly: false,
        gpuProcessRestarts: null,
      },
    });
    expect(missingCrashes.checks.zeroCrashesAndStuckSeeks).toBe('UNAVAILABLE');
    expect(missingCrashes.overall).toBe('FAIL');
  });

  it('enforces adjacent-frame rejection (<= 17 ms), asset identity, undispatched commits, and 1,000 MB memory', () => {
    const base = validFullPhysicalReport();

    const adjacentFrame = evaluatePerf09Checks({
      ...base,
      seeks: { ...base.seeks, presentedFrameMaxErrorSec: 0.0333 },
    });
    expect(adjacentFrame.checks.presentedFrameIdentity).toBe('FAIL');
    expect(adjacentFrame.overall).toBe('FAIL');

    const mismatch = evaluatePerf09Checks({
      ...base,
      seeks: { ...base.seeks, assetMismatchCount: 1 },
    });
    expect(mismatch.checks.presentedFrameIdentity).toBe('FAIL');
    expect(mismatch.overall).toBe('FAIL');

    const undispatched = evaluatePerf09Checks({
      ...base,
      seeks: { ...base.seeks, undispatchedCommits: 1 },
    });
    expect(undispatched.checks.presentedFrameIdentity).toBe('FAIL');
    expect(undispatched.overall).toBe('FAIL');

    const overMem = evaluatePerf09Checks({
      ...base,
      memoryPrivateWorkingSetMb: { ...base.memoryPrivateWorkingSetMb, singleTrackEditPeakMb: 1001 },
    });
    expect(overMem.checks.editPeakMemoryMb).toBe('FAIL');
    expect(overMem.overall).toBe('FAIL');
  });

  it('computes percentiles accurately', () => {
    expect(percentile([], 95)).toBeNull();
    expect(percentile([10, 20, 30, 40, 50], 50)).toBe(30);
  });

  it('enforces visibility-aware playback attribution and fails closed on contradictions', () => {
    const base = validFullPhysicalReport();

    // Contradictory unobscured measurement: rVFC says 30 fps while droppedPct is 98.5%.
    const contradictory = evaluatePerf09Checks({
      ...base,
      playbackSingleTrack: {
        elapsedSec: 60.1,
        fps: 0.45,
        compositorFps: 30.0,
        droppedPct: 98.5,
        occluded: false,
        visibleThroughout: true,
      },
    });
    expect(contradictory.checks.singleTrackPlaybackFps).toBe('UNAVAILABLE');
    expect(contradictory.checks.singleTrackDroppedPct).toBe('UNAVAILABLE');
    expect(contradictory.overall).toBe('FAIL');

    // Occluded single-track control must fail closed as UNAVAILABLE.
    const occludedSingle = evaluatePerf09Checks({
      ...base,
      playbackSingleTrack: {
        elapsedSec: 60.1,
        fps: 29.8,
        compositorFps: 30.0,
        droppedPct: 0.2,
        occluded: true,
        visibleThroughout: true,
      },
    });
    expect(occludedSingle.checks.singleTrackPlaybackFps).toBe('UNAVAILABLE');
    expect(occludedSingle.checks.singleTrackDroppedPct).toBe('UNAVAILABLE');
    expect(occludedSingle.overall).toBe('FAIL');

    // Multi-track evaluates visibleLayer and preserves occludedPrimary attribution.
    const multiWithOccludedPrimary = {
      ...base,
      playbackSingleTrack: {
        elapsedSec: 60.1,
        fps: 29.8,
        compositorFps: 30.0,
        droppedPct: 0.2,
        occluded: false,
        visibleThroughout: true,
      },
      playbackMultiTrack: {
        elapsedSec: 60.1,
        fps: 29.5,
        compositorFps: 30.0,
        droppedPct: 0.5,
        occluded: false,
        visibleThroughout: true,
        visibleLayer: {
          elapsedSec: 60.1,
          fps: 29.5,
          compositorFps: 30.0,
          droppedPct: 0.5,
          occluded: false,
          visibleThroughout: true,
        },
        occludedPrimary: {
          elapsedSec: 60.1,
          totalFrames: 1800,
          droppedFrames: 1776,
          droppedPct: 98.67,
          occluded: true,
          occludedBy: 'video[data-preview-layer="overlay"]',
        },
      },
    };
    const multiEval = evaluatePerf09Checks(multiWithOccludedPrimary);
    expect(multiEval.checks.multiTrackPlaybackFps).toBe('PASS');
    expect(multiEval.checks.multiTrackDroppedPct).toBe('PASS');
    expect(multiEval.overall).toBe('PASS');

    const md = renderPerf09MarkdownReport({
      ...multiWithOccludedPrimary,
      evaluation: multiEval,
    });
    expect(md).toContain('requestVideoFrameCallback');
    expect(md).toContain('Occluded Primary Video (Multi-Track)');
    expect(md).toContain('1776/1800');
  });

  it('rejects missing rVFC compositor evidence, missing visibility attribution, and skipped post-settle master observations', () => {
    const base = validFullPhysicalReport();

    const missingRvfc = evaluatePerf09Checks({
      ...base,
      playbackSingleTrack: {
        elapsedSec: 60.1,
        fps: 29.8,
        droppedPct: 0.2,
        occluded: false,
        visibleThroughout: true,
      },
    });
    expect(missingRvfc.checks.singleTrackPlaybackFps).toBe('UNAVAILABLE');
    expect(missingRvfc.checks.singleTrackDroppedPct).toBe('UNAVAILABLE');
    expect(missingRvfc.overall).toBe('FAIL');

    const missingVisibility = evaluatePerf09Checks({
      ...base,
      playbackMultiTrack: {
        elapsedSec: 60.1,
        fps: 29.5,
        compositorFps: 30.0,
        droppedPct: 0.5,
        occluded: false,
        visibleThroughout: false,
      },
    });
    expect(missingVisibility.checks.multiTrackPlaybackFps).toBe('UNAVAILABLE');
    expect(missingVisibility.checks.multiTrackDroppedPct).toBe('UNAVAILABLE');
    expect(missingVisibility.overall).toBe('FAIL');

    const skippedMaster = evaluatePerf09Checks({
      ...base,
      sync: {
        sampleCount: 100,
        skippedFollowerSamples: 0,
        skippedMasterAfterSettle: 1,
        maxAbsDriftMs: 25.0,
      },
    });
    expect(skippedMaster.checks.syncMaxAbsDriftMs).toBe('FAIL');
    expect(skippedMaster.overall).toBe('FAIL');
  });

  it('retains post-seek/close/reopen evidence and fails closed when any workload is interrupted', () => {
    const base = validFullPhysicalReport();
    const withRetention = evaluatePerf09Checks({
      ...base,
      memoryPrivateWorkingSetMb: {
        ...base.memoryPrivateWorkingSetMb,
        idleMedianMb: 220,
        postSeekIdleMedianMb: 355.7,
        postCloseMedianMb: 240,
        postReopenMedianMb: 250.7,
      },
      interruptedWorkloads: [],
    });
    expect(withRetention.checks.idleMemoryMb).toBe('PASS');
    expect(withRetention.checks.workloadIntegrity).toBe('PASS');
    expect(withRetention.overall).toBe('PASS');

    const interruptedIdle = evaluatePerf09Checks({
      ...base,
      interruptedWorkloads: ['idle'],
    });
    expect(interruptedIdle.checks.idleMemoryMb).toBe('UNAVAILABLE');
    expect(interruptedIdle.checks.workloadIntegrity).toBe('UNAVAILABLE');
    expect(interruptedIdle.overall).toBe('FAIL');
  });

  it('bounds ruler coordinates inside the viewport and enforces playhead input accounting', () => {
    const mapper = computeRulerViewportMapping({
      rulerRect: { left: 260, right: 1427, width: 1167 },
      viewportWidth: 1427,
      ticks: [
        { sec: 0, leftPx: 12 },
        { sec: 30, leftPx: 1292 },
      ],
    });
    expect(mapper.visibleLeft).toBe(262);
    expect(mapper.visibleRight).toBe(1425);
    // 28 s would map to x = 260 + 12 + 28 * (1280/30) = 1467 > 1425, so it must be rejected.
    expect(mapper.secToX(28)).toBeNull();
    expect(mapper.maxReachableSec).toBeLessThan(28);

    const range = distributeTimelineTargets(mapper.minReachableSec, mapper.maxReachableSec, 1, 28);
    expect(mapper.secToX(range.minSec)).toBeGreaterThanOrEqual(mapper.visibleLeft);
    expect(mapper.secToX(range.maxSec)).toBeLessThanOrEqual(mapper.visibleRight);
    expect(range.maxSec).toBeGreaterThan(25);

    // Restricting maxHitRight to exclude the right-side audio meter keeps all targets on the ruler.
    const meterExcluded = computeRulerViewportMapping({
      rulerRect: { left: 260, right: 1427, width: 1167 },
      viewportWidth: 1378,
      ticks: [
        { sec: 0, leftPx: 12 },
        { sec: 30, leftPx: 1292 },
      ],
    });
    expect(meterExcluded.visibleRight).toBe(1376);
    expect(meterExcluded.secToX(meterExcluded.maxReachableSec)).toBeLessThanOrEqual(1376);

    const base = validFullPhysicalReport();
    const invalidCoord = evaluatePerf09Checks({
      ...base,
      seeks: {
        ...base.seeks,
        playheadAccounting: {
          dispatched: 50,
          verified: 49,
          noOpTargets: 0,
          supersededDragTargets: 0,
          mismatchedAtRaf: 0,
          offRuler: 0,
          invalidCoordinates: 1,
          failedFinalTargets: 0,
        },
      },
    });
    expect(invalidCoord.checks.playheadFeedbackP95Ms).toBe('FAIL');
    expect(invalidCoord.overall).toBe('FAIL');

    const failedFinal = evaluatePerf09Checks({
      ...base,
      seeks: {
        ...base.seeks,
        playheadAccounting: {
          dispatched: 50,
          verified: 49,
          noOpTargets: 0,
          supersededDragTargets: 0,
          mismatchedAtRaf: 1,
          offRuler: 0,
          invalidCoordinates: 0,
          failedFinalTargets: 1,
        },
      },
    });
    expect(failedFinal.checks.playheadFeedbackP95Ms).toBe('FAIL');
    expect(failedFinal.overall).toBe('FAIL');
  });
});
