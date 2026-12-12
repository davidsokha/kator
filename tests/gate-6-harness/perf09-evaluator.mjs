/**
 * Pure PERF-09 threshold evaluation and Markdown report formatting.
 * Shared by `run-perf09-acceptance.mjs` and `apps/server/src/gate6-perf09-evaluator.test.ts`.
 */

export function buildPerf09Thresholds(mode) {
  const isQuick = mode === 'quick';
  return {
    coldStartupMedianMs: 2000,
    idleMemoryMb: 300,
    editPeakMemoryMb: 1000, // 1 GB decimal (1,000 MB)
    playheadFeedbackP95Ms: 33,
    warmIntraSeekP95Ms: 250,
    warmCrossSeekP95Ms: 500,
    maxPresentedFrameErrorSec: 0.05,
    playbackMinFps: 29,
    playbackMaxDroppedPct: 1,
    syncMaxAbsDriftMs: 60,
    enduranceMaxMemoryGrowthMb: 150,
    minStartupRuns: isQuick ? 1 : 3,
    minWarmIntraSamples: isQuick ? 5 : 100,
    minWarmCrossSamples: isQuick ? 2 : 100,
    minPlayheadSamples: isQuick ? 5 : 20,
    minSyncSamples: isQuick ? 5 : 20,
  };
}

export function percentile(values, p) {
  if (!values || values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Number(sorted[idx].toFixed(2));
}

export function evaluatePerf09Checks(report) {
  const mode = report?.provenance?.mode ?? 'full';
  const thresholds = buildPerf09Thresholds(mode);
  const checks = {};

  const evalMax = (actual, limit, countOk = true) => {
    if (actual === null || actual === undefined || !Number.isFinite(actual) || !countOk) {
      return 'UNAVAILABLE';
    }
    return actual <= limit ? 'PASS' : 'FAIL';
  };
  const evalMin = (actual, limit, countOk = true) => {
    if (actual === null || actual === undefined || !Number.isFinite(actual) || !countOk) {
      return 'UNAVAILABLE';
    }
    return actual >= limit ? 'PASS' : 'FAIL';
  };

  const startupRuns = report.startup?.coldStartupRunsMs?.length ?? 0;
  checks.coldStartupMedianMs = evalMax(
    report.startup?.coldStartupMedianMs,
    thresholds.coldStartupMedianMs,
    startupRuns >= thresholds.minStartupRuns,
  );
  checks.idleMemoryMb = evalMax(
    report.memoryPrivateWorkingSetMb?.idleMedianMb,
    thresholds.idleMemoryMb,
  );
  checks.editPeakMemoryMb = evalMax(
    report.memoryPrivateWorkingSetMb?.editPeakTotalMb,
    thresholds.editPeakMemoryMb,
  );
  checks.playheadFeedbackP95Ms = evalMax(
    report.seeks?.playheadFeedbackP95Ms,
    thresholds.playheadFeedbackP95Ms,
    (report.seeks?.playheadFeedbackCount ?? 0) >= thresholds.minPlayheadSamples,
  );
  checks.warmIntraSeekP95Ms = evalMax(
    report.seeks?.warmIntraP95Ms,
    thresholds.warmIntraSeekP95Ms,
    (report.seeks?.warmIntraCount ?? 0) >= thresholds.minWarmIntraSamples,
  );
  checks.warmCrossSeekP95Ms = evalMax(
    report.seeks?.warmCrossP95Ms,
    thresholds.warmCrossSeekP95Ms,
    (report.seeks?.warmCrossCount ?? 0) >= thresholds.minWarmCrossSamples,
  );
  const minPresented = thresholds.minWarmIntraSamples + thresholds.minWarmCrossSamples;
  checks.presentedFrameIdentity = evalMax(
    report.seeks?.presentedFrameMaxErrorSec,
    thresholds.maxPresentedFrameErrorSec,
    (report.seeks?.presentedFrameCount ?? 0) >= minPresented,
  );

  checks.singleTrackPlaybackFps = evalMin(
    report.playbackSingleTrack?.fps,
    thresholds.playbackMinFps,
  );
  checks.singleTrackDroppedPct = evalMax(
    report.playbackSingleTrack?.droppedPct,
    thresholds.playbackMaxDroppedPct,
  );
  checks.multiTrackPlaybackFps = evalMin(report.playbackMultiTrack?.fps, thresholds.playbackMinFps);
  checks.multiTrackDroppedPct = evalMax(
    report.playbackMultiTrack?.droppedPct,
    thresholds.playbackMaxDroppedPct,
  );

  checks.syncMaxAbsDriftMs =
    (report.sync?.skippedFollowerSamples ?? 0) > 0
      ? 'FAIL'
      : evalMax(
          report.sync?.maxAbsDriftMs,
          thresholds.syncMaxAbsDriftMs,
          (report.sync?.sampleCount ?? 0) >= thresholds.minSyncSamples,
        );

  checks.zeroCrashesAndStuckSeeks =
    report.crashes?.browserCrashed ||
    report.crashes?.targetCrashed ||
    (report.crashes?.gpuProcessRestarts ?? 0) > 0 ||
    report.crashes?.serverExitedEarly ||
    (report.seeks?.stuckSeeks ?? 0) > 0 ||
    (report.seeks?.mediaErrors ?? 0) > 0
      ? 'FAIL'
      : 'PASS';

  const reqCycles = report.lifecycleRecovery?.cyclesRequested ?? 0;
  checks.lifecycleRecovery =
    reqCycles > 0 &&
    report.lifecycleRecovery?.cyclesCompleted === reqCycles &&
    (report.lifecycleRecovery?.failures ?? 0) === 0
      ? 'PASS'
      : 'FAIL';

  if (mode === 'endurance' || (report.endurance?.configuredSec ?? 0) > 0) {
    if ((report.endurance?.cyclesCompleted ?? 0) <= 0) {
      checks.endurance = 'UNAVAILABLE';
    } else if (
      (report.endurance?.failures ?? 0) > 0 ||
      (report.endurance?.crashes ?? 0) > 0 ||
      report.endurance?.memoryGrowthMb === null ||
      report.endurance?.memoryGrowthMb === undefined ||
      report.endurance.memoryGrowthMb > thresholds.enduranceMaxMemoryGrowthMb
    ) {
      checks.endurance = 'FAIL';
    } else {
      checks.endurance = 'PASS';
    }
  } else {
    checks.endurance = 'NOT_RUN';
  }

  const requiredStatuses = Object.entries(checks)
    .filter(([, v]) => v !== 'NOT_RUN')
    .map(([, v]) => v);
  const overall = requiredStatuses.includes('FAIL')
    ? 'FAIL'
    : mode !== 'quick' && requiredStatuses.includes('UNAVAILABLE')
      ? 'FAIL'
      : requiredStatuses.includes('UNAVAILABLE')
        ? 'INCOMPLETE'
        : 'PASS';

  return { checks, thresholds, overall };
}

export function renderPerf09MarkdownReport(report) {
  const rows = Object.entries(report.evaluation.checks)
    .map(([k, v]) => `| \`${k}\` | **${v}** |`)
    .join('\n');
  return `# Gate 6 / PERF-09 Acceptance Report (${report.provenance.mode})

- **Recorded At:** ${report.provenance.recordedAt}
- **Git SHA:** \`${report.provenance.gitSha}\`
- **OS / CPU / RAM:** ${report.provenance.hardware.os} / ${report.provenance.hardware.cpu} / ${report.provenance.hardware.ramGb} GB
- **Browser:** ${report.provenance.chromeVersion ?? 'unknown'}
- **Overall Result:** **${report.evaluation.overall}**

| Check | Status |
| --- | --- |
${rows}
`;
}
