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
    maxPresentedFrameErrorSec: 0.017, // < 0.5 of a 33.33 ms (30 fps) frame
    playbackMinFps: 29,
    playbackMaxDroppedPct: 1,
    syncMaxAbsDriftMs: 60,
    minPlaybackElapsedSec: isQuick ? 3 : 58,
    minSeededSeeks: isQuick ? 20 : 10000,
    minDragSeconds: isQuick ? 3 : 300,
    minEnduranceSeconds: isQuick ? 0 : 7200,
    minEnduranceCycles: isQuick ? 0 : 10,
    minEnduranceSamples: isQuick ? 0 : 100,
    minStartupRuns: isQuick ? 1 : 3,
    minCohortRuns: isQuick ? 1 : 3,
    minWarmIntraSamples: isQuick ? 5 : 100,
    minWarmCrossSamples: isQuick ? 2 : 100,
    minPlayheadSamples: isQuick ? 5 : 20,
    minSyncSamples: isQuick ? 5 : 20,
    minLifecycleCycles: isQuick ? 1 : 3,
  };
}

export function computeRulerViewportMapping({ rulerRect, viewportWidth, ticks }) {
  const marginPx = 2;
  const visibleLeft = Math.ceil(Math.max(marginPx, (rulerRect?.left ?? 0) + marginPx));
  const visibleRight = Math.floor(
    Math.min((viewportWidth ?? 1440) - marginPx, (rulerRect?.right ?? 1440) - marginPx),
  );
  let pxPerSec = 0;
  let originSec = 0;
  let originX = (rulerRect?.left ?? 0) + 8;

  if (Array.isArray(ticks) && ticks.length >= 2) {
    const first = ticks[0];
    const last = ticks[ticks.length - 1];
    pxPerSec = (last.leftPx - first.leftPx) / Math.max(1, last.sec - first.sec);
    originSec = first.sec;
    originX = (rulerRect?.left ?? 0) + first.leftPx;
  } else {
    pxPerSec = Math.max(1, ((rulerRect?.width ?? 1000) - 20) / 40);
  }

  const minReachableSec = Number((originSec + (visibleLeft - originX) / pxPerSec).toFixed(3));
  const maxReachableSec = Number((originSec + (visibleRight - originX) / pxPerSec).toFixed(3));
  const secToX = (sec) => {
    const x = Math.round(originX + (sec - originSec) * pxPerSec);
    if (x < visibleLeft || x > visibleRight) {
      return null;
    }
    return x;
  };

  return { visibleLeft, visibleRight, minReachableSec, maxReachableSec, pxPerSec, secToX };
}

export function distributeTimelineTargets(minSec, maxSec, desiredMinSec, desiredMaxSec) {
  const lo = Math.max(minSec, desiredMinSec);
  const hi = Math.min(maxSec, desiredMaxSec);
  return {
    minSec: Number(lo.toFixed(3)),
    maxSec: Number(Math.max(lo, hi).toFixed(3)),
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
  const isQuick = mode === 'quick';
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

  // 1. Reference-hardware provenance (required for full physical acceptance)
  const hw = report?.provenance?.hardware;
  const chromeArgs = Array.isArray(report?.provenance?.chromeArgs)
    ? report.provenance.chromeArgs
    : [];
  const hasPhysicalProvenance =
    report?.provenance?.platform === 'win32' &&
    !chromeArgs.includes('--headless=new') &&
    Boolean(hw?.os) &&
    Boolean(hw?.cpu) &&
    Array.isArray(hw?.gpus) &&
    hw.gpus.length > 0 &&
    Boolean(report?.provenance?.chromeVersion);
  checks.referenceHardwareProvenance = isQuick
    ? hw?.os && hw?.cpu
      ? 'SMOKE_ONLY'
      : 'UNAVAILABLE'
    : hasPhysicalProvenance
      ? 'PASS'
      : 'FAIL';

  // 2. Cold startup median
  const startupRuns = report.startup?.coldStartupRunsMs?.length ?? 0;
  checks.coldStartupMedianMs = evalMax(
    report.startup?.coldStartupMedianMs,
    thresholds.coldStartupMedianMs,
    startupRuns >= thresholds.minStartupRuns,
  );

  // 3. Private resident memory (idle <= 300 MB; single-track proxy editing peak <= 1,000 MB)
  // Initial idle must be measured on an uninterrupted small paused project (no active jobs).
  const interruptedWorkloads = Array.isArray(report.interruptedWorkloads)
    ? report.interruptedWorkloads
    : [];
  const idleInterrupted = interruptedWorkloads.includes('idle');
  checks.idleMemoryMb = idleInterrupted
    ? 'UNAVAILABLE'
    : evalMax(report.memoryPrivateWorkingSetMb?.idleMedianMb, thresholds.idleMemoryMb);
  checks.editPeakMemoryMb = evalMax(
    report.memoryPrivateWorkingSetMb?.singleTrackEditPeakMb,
    thresholds.editPeakMemoryMb,
  );

  // 4. Playhead feedback & warm seek cohorts across comparable runs
  checks.comparableCohortRuns = evalMin(report.cohortRuns?.length, thresholds.minCohortRuns);
  const playheadInvalid = (report.seeks?.playheadAccounting?.invalidCoordinates ?? 0) > 0;
  const playheadFailedFinal = (report.seeks?.playheadAccounting?.failedFinalTargets ?? 0) > 0;
  checks.playheadFeedbackP95Ms =
    playheadInvalid || playheadFailedFinal
      ? 'FAIL'
      : evalMax(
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

  // 5. Committed source-frame identity (< 0.5 frame at 30 fps) & zero undispatched commits
  const minPresented = thresholds.minWarmIntraSamples + thresholds.minWarmCrossSamples;
  const assetMismatch = (report.seeks?.assetMismatchCount ?? 0) > 0;
  const undispatched = (report.seeks?.undispatchedCommits ?? 0) > 0;
  checks.presentedFrameIdentity =
    assetMismatch || undispatched
      ? 'FAIL'
      : evalMax(
          report.seeks?.presentedFrameMaxErrorSec,
          thresholds.maxPresentedFrameErrorSec,
          (report.seeks?.presentedFrameCount ?? 0) >= minPresented,
        );

  // 6. Stress counts & durations
  checks.seededSeekStressCount = evalMin(report.config?.SEEDED_SEEKS, thresholds.minSeededSeeks);
  checks.continuousDragDuration = evalMin(report.config?.DRAG_SECONDS, thresholds.minDragSeconds);

  // 7. Separated single-track (unobscured) & multi-track (visibility-aware) 540p/30fps playback.
  // Require valid rVFC compositor evidence and explicit visibility attribution; contradictory or missing evidence fails closed as UNAVAILABLE.
  const evalPlayback = (layer) => {
    const duration = evalMin(layer?.elapsedSec, thresholds.minPlaybackElapsedSec);
    const fpsVal = layer?.fps;
    const droppedVal = layer?.droppedPct;
    const compFps = layer?.compositorFps;
    const hasComp = typeof compFps === 'number' && Number.isFinite(compFps);
    const hasCounter =
      typeof fpsVal === 'number' &&
      Number.isFinite(fpsVal) &&
      typeof droppedVal === 'number' &&
      Number.isFinite(droppedVal);
    const hasExplicitVisibility =
      typeof layer?.occluded === 'boolean' &&
      layer.occluded === false &&
      layer?.visibleThroughout === true &&
      layer?.interrupted !== true;

    if (!hasComp || !hasCounter || !hasExplicitVisibility) {
      return { duration, fps: 'UNAVAILABLE', droppedPct: 'UNAVAILABLE' };
    }

    const contradictory =
      (compFps >= thresholds.playbackMinFps && droppedVal > thresholds.playbackMaxDroppedPct) ||
      (compFps < thresholds.playbackMinFps && fpsVal >= thresholds.playbackMinFps);

    if (contradictory) {
      return { duration, fps: 'UNAVAILABLE', droppedPct: 'UNAVAILABLE' };
    }

    const effectiveFps = Math.min(fpsVal, compFps);
    return {
      duration,
      fps: evalMin(effectiveFps, thresholds.playbackMinFps),
      droppedPct: evalMax(droppedVal, thresholds.playbackMaxDroppedPct),
    };
  };

  const singleEval = evalPlayback(report.playbackSingleTrack);
  checks.singleTrackDuration = singleEval.duration;
  checks.singleTrackPlaybackFps = singleEval.fps;
  checks.singleTrackDroppedPct = singleEval.droppedPct;

  const multiVisible = report.playbackMultiTrack?.visibleLayer ?? report.playbackMultiTrack;
  const multiEval = evalPlayback(multiVisible);
  checks.multiTrackDuration = multiEval.duration;
  checks.multiTrackPlaybackFps = multiEval.fps;
  checks.multiTrackDroppedPct = multiEval.droppedPct;

  // 8. Multi-layer synchronization
  checks.syncMaxAbsDriftMs =
    (report.sync?.skippedFollowerSamples ?? 0) > 0 ||
    (report.sync?.skippedMasterAfterSettle ?? 0) > 0 ||
    interruptedWorkloads.includes('multiTrackPlayback')
      ? 'FAIL'
      : evalMax(
          report.sync?.maxAbsDriftMs,
          thresholds.syncMaxAbsDriftMs,
          (report.sync?.sampleCount ?? 0) >= thresholds.minSyncSamples,
        );

  // 9. Complete crash observations (missing/null counters fail closed)
  const crashes = report.crashes;
  const crashCountersComplete =
    crashes !== undefined &&
    crashes !== null &&
    typeof crashes.browserCrashed === 'boolean' &&
    typeof crashes.targetCrashed === 'boolean' &&
    typeof crashes.serverExitedEarly === 'boolean' &&
    typeof crashes.gpuProcessRestarts === 'number' &&
    Number.isFinite(crashes.gpuProcessRestarts);
  checks.zeroCrashesAndStuckSeeks = !crashCountersComplete
    ? 'UNAVAILABLE'
    : crashes.browserCrashed ||
        crashes.targetCrashed ||
        crashes.gpuProcessRestarts > 0 ||
        crashes.serverExitedEarly ||
        (report.seeks?.stuckSeeks ?? 0) > 0 ||
        (report.seeks?.mediaErrors ?? 0) > 0
      ? 'FAIL'
      : 'PASS';

  // 10. Repeated project open/close lifecycle recovery
  checks.lifecycleRecovery =
    (report.lifecycleRecovery?.cyclesRequested ?? 0) >= thresholds.minLifecycleCycles &&
    report.lifecycleRecovery?.cyclesCompleted === report.lifecycleRecovery?.cyclesRequested &&
    (report.lifecycleRecovery?.failures ?? 0) === 0
      ? 'PASS'
      : 'FAIL';

  // 11. 2-hour endurance (minutes 10-20 vs 110-120 equivalent-phase medians; max(50 MB, 10%))
  if (isQuick && (report.endurance?.configuredSec ?? 0) === 0) {
    checks.endurance = 'SMOKE_NOT_RUN';
  } else {
    const e = report.endurance ?? {};
    const earlyMb = e.earlyWindowMedianMb;
    const lateMb = e.lateWindowMedianMb;
    const growthMb =
      typeof earlyMb === 'number' && typeof lateMb === 'number'
        ? Number((lateMb - earlyMb).toFixed(1))
        : null;
    const allowedGrowthMb =
      typeof earlyMb === 'number' ? Number(Math.max(50, earlyMb * 0.1).toFixed(1)) : null;

    if (
      (e.actualDurationSec ?? 0) < thresholds.minEnduranceSeconds ||
      (e.cyclesCompleted ?? 0) < thresholds.minEnduranceCycles ||
      (e.sampleCount ?? 0) < thresholds.minEnduranceSamples ||
      growthMb === null ||
      allowedGrowthMb === null
    ) {
      checks.endurance = 'UNAVAILABLE';
    } else if ((e.failures ?? 0) > 0 || (e.crashes ?? 0) > 0 || growthMb > allowedGrowthMb) {
      checks.endurance = 'FAIL';
    } else {
      checks.endurance = 'PASS';
    }
  }

  // 12. Interrupted workloads fail closed as UNAVAILABLE (never an automatic PASS)
  checks.workloadIntegrity = interruptedWorkloads.length > 0 ? 'UNAVAILABLE' : 'PASS';

  const statuses = Object.values(checks);
  const hasFail = statuses.includes('FAIL');
  const hasUnavailable = statuses.includes('UNAVAILABLE');
  const overall = isQuick
    ? hasFail
      ? 'FAIL'
      : hasUnavailable
        ? 'INCOMPLETE'
        : 'SMOKE_PASS'
    : hasFail || hasUnavailable
      ? 'FAIL'
      : 'PASS';

  return { checks, thresholds, overall };
}

export function renderPerf09MarkdownReport(report) {
  const rows = Object.entries(report.evaluation.checks)
    .map(([k, v]) => `| \`${k}\` | **${v}** |`)
    .join('\n');
  const occluded = report.playbackMultiTrack?.occludedPrimary;
  const occlusionNote = occluded
    ? `\n- **Occluded Primary Video (Multi-Track):** \`${occluded.droppedFrames ?? 'unavailable'}/${occluded.totalFrames ?? 'unavailable'}\` (${occluded.droppedPct ?? 'unavailable'}%) reported drops while occluded by \`${occluded.occludedBy ?? 'overlay'}\`.\n`
    : '';
  const mem = report.memoryPrivateWorkingSetMb ?? {};
  const retentionNote =
    mem.postSeekIdleMedianMb !== undefined ||
    mem.postCloseMedianMb !== undefined ||
    mem.postReopenMedianMb !== undefined
      ? `\n- **Resource Retention Evidence:** Initial idle \`${mem.idleMedianMb ?? 'unavailable'} MB\`, post-seek idle \`${mem.postSeekIdleMedianMb ?? 'unavailable'} MB\`, post-close \`${mem.postCloseMedianMb ?? 'unavailable'} MB\`, post-reopen \`${mem.postReopenMedianMb ?? 'unavailable'} MB\`.\n`
      : '';
  const interrupted = Array.isArray(report.interruptedWorkloads) ? report.interruptedWorkloads : [];
  const interruptedNote =
    interrupted.length > 0
      ? `\n- **Interrupted Workloads (Incomplete):** ${interrupted.join(', ')}\n`
      : '';
  const acct = report.seeks?.playheadAccounting;
  const playheadNote =
    acct || report.seeks?.playheadCdpToRafP95Ms !== undefined
      ? `\n- **Playhead Feedback Attribution (rAF = rendering opportunity, not physical scanout):** Pointer→rAF p95 \`${report.seeks?.playheadFeedbackP95Ms ?? 'unavailable'} ms\`, Pointer→mutation p95 \`${report.seeks?.playheadPointerToMutationP95Ms ?? 'unavailable'} ms\`, Input delay p95 \`${report.seeks?.playheadInputDelayP95Ms ?? 'unavailable'} ms\`, CDP→rAF p95 \`${report.seeks?.playheadCdpToRafP95Ms ?? 'unavailable'} ms\`, Display refresh \`${report.provenance?.displayRefreshHz ?? 'unavailable'} Hz\`${acct ? ` (dispatched=${acct.dispatched ?? 0}, verified=${acct.verified ?? 0}, noOp=${acct.noOpTargets ?? 0}, superseded=${acct.supersededDragTargets ?? 0}, mismatchedAtRaf=${acct.mismatchedAtRaf ?? 0}, invalid=${acct.invalidCoordinates ?? 0}, missing=${acct.missingObservations ?? 0}, failedFinal=${acct.failedFinalTargets ?? 0})` : ''}.\n`
      : '';
  return `# Gate 6 / PERF-09 Acceptance Report (${report.provenance.mode})

- **Recorded At:** ${report.provenance.recordedAt}
- **Git SHA:** \`${report.provenance.gitSha}\`
- **OS / CPU / RAM:** ${report.provenance.hardware.os} / ${report.provenance.hardware.cpu} / ${report.provenance.hardware.ramGb} GB
- **Browser:** ${report.provenance.chromeVersion ?? 'unknown'}
- **Overall Result:** **${report.evaluation.overall}**
- **Playback Attribution Note:** \`requestVideoFrameCallback\` establishes frame submission to the compositor, not independently verified physical screen presentation.${occlusionNote}${retentionNote}${interruptedNote}${playheadNote}

| Check | Status |
| --- | --- |
${rows}
`;
}
