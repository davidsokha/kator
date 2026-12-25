import type {
  DiagnosticEntry,
  EditCommand,
  MediaAssetRecord,
  ProjectMetadata,
  RationalTime,
  SafeScalar,
  TemplateId,
} from '@kator/contracts';
import { isCaptionTrack } from './captions.js';
import { validateAndCompileEditBatch, type CompiledEditResult } from './commands.js';
import {
  clipTimelineDuration,
  parseFilmComposition,
  type ParsedClip,
  type ParsedFilmDocument,
} from './film.js';
import { inferTrackKind } from './media-kind.js';
import {
  CoreValidationError,
  addRationalTime,
  compareRationalTime,
  convertRationalTime,
  createRationalTime,
  intervalsOverlap,
  rationalTimeToSeconds,
  secondsToRationalTime,
  subtractRationalTime,
} from './timing.js';

export type RoughCutMode = 'append' | 'replace_track';

export interface RoughCutSegmentPlan {
  readonly clipId: string;
  readonly mediaId: string;
  readonly selectedIn: RationalTime;
  readonly selectedOut: RationalTime;
  readonly durationSeconds?: number | undefined;
  readonly sourceKey: string;
}

export interface RoughCutOverlayPlan {
  readonly clipId: string;
  readonly templateId: TemplateId;
  readonly props: Readonly<Record<string, SafeScalar>>;
  readonly atSeconds: number;
  readonly durationSeconds: number;
}

export interface AssembleRoughCutPlan {
  readonly projectId: string;
  readonly baseRevision: string;
  readonly requestId: string;
  readonly mode: RoughCutMode;
  readonly trackId?: string | undefined;
  readonly targetDurationSeconds?: number | undefined;
  readonly segments: readonly RoughCutSegmentPlan[];
  readonly overlays?: readonly RoughCutOverlayPlan[] | undefined;
}

export interface RoughCutRepairSummary {
  readonly attempted: boolean;
  readonly applied: boolean;
  readonly notes: readonly string[];
}

export interface RoughCutAssemblyResult {
  readonly commands: readonly EditCommand[];
  readonly compiled: CompiledEditResult;
  readonly warnings: readonly DiagnosticEntry[];
  readonly repair: RoughCutRepairSummary;
}

interface LintResult {
  readonly hardErrors: readonly DiagnosticEntry[];
  readonly warnings: readonly DiagnosticEntry[];
}

function exactClipSpan(clip: ParsedClip): { start: RationalTime; end: RationalTime } {
  return {
    start: clip.at,
    end: addRationalTime(clip.at, clipTimelineDuration(clip)),
  };
}

function resolveTargetTrack(doc: ParsedFilmDocument, requestedTrackId?: string) {
  if (requestedTrackId !== undefined) {
    const found = doc.tracks.find((t) => t.id === requestedTrackId);
    if (!found) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        `Unknown target track "${requestedTrackId}"`,
      );
    }
    if (inferTrackKind(found.id, found.clips[0]?.tag) !== 'video') {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        `Target track "${found.id}" is not a picture track`,
      );
    }
    return found;
  }
  const primary = doc.tracks.find((t) => inferTrackKind(t.id, t.clips[0]?.tag) === 'video');
  if (!primary) {
    throw new CoreValidationError('UNSUPPORTED_MUTATION', 'Project has no picture track');
  }
  return primary;
}

/**
 * Where the overlays go: the first unlocked overlay track with room for all of them, or a new one.
 * They never share the footage's track, the same as titles a person adds.
 */
function resolveOverlayTrack(
  doc: ParsedFilmDocument,
  spans: readonly { readonly start: RationalTime; readonly end: RationalTime }[],
): { readonly trackId: string; readonly isNew: boolean } {
  const free = doc.tracks.find(
    (track) =>
      !track.locked &&
      !isCaptionTrack(track) &&
      inferTrackKind(track.id, track.clips[0]?.tag) === 'overlay' &&
      !track.clips.some((clip) => {
        const { start, end } = exactClipSpan(clip);
        return spans.some((span) => intervalsOverlap(span.start, span.end, start, end));
      }),
  );
  if (free) return { trackId: free.id, isNew: false };
  const used = new Set(doc.tracks.map((track) => track.id));
  let number = 1;
  while (used.has(`t${String(number)}`)) number += 1;
  return { trackId: `t${String(number)}`, isNew: true };
}

/** Deterministic local lint over the round-tripped compiled composition using exact rational intervals. */
export function lintRoughCutComposition(
  document: ParsedFilmDocument,
  options: {
    readonly targetTrackId: string;
    readonly newSegmentClipIds: ReadonlySet<string>;
    readonly newOverlayClipIds: ReadonlySet<string>;
    readonly targetDurationSeconds?: number | undefined;
    readonly sourceKeys: readonly string[];
    readonly selectedBounds?: ReadonlyMap<
      string,
      { readonly sourceIn: RationalTime; readonly sourceOut: RationalTime }
    >;
  },
): LintResult {
  const hardErrors: DiagnosticEntry[] = [];
  const warnings: DiagnosticEntry[] = [];

  const targetTrack = document.tracks.find((t) => t.id === options.targetTrackId);
  if (!targetTrack) {
    hardErrors.push({
      code: 'UNSUPPORTED_MUTATION',
      message: `Target track "${options.targetTrackId}" missing from compiled composition`,
      severity: 'error',
    });
    return { hardErrors, warnings };
  }

  // Verify every round-tripped segment remains inside its selected source interval.
  if (options.selectedBounds) {
    for (const clip of targetTrack.clips) {
      const bound = options.selectedBounds.get(clip.id);
      if (!bound) continue;
      if (
        compareRationalTime(clip.sourceIn, bound.sourceIn) < 0 ||
        compareRationalTime(clip.sourceOut, bound.sourceOut) > 0 ||
        compareRationalTime(clip.sourceIn, clip.sourceOut) >= 0
      ) {
        hardErrors.push({
          code: 'SOURCE_RANGE_OUT_OF_BOUNDS',
          clipId: clip.id,
          message: `Persisted source range for "${clip.id}" extends outside selected interval`,
          severity: 'error',
        });
      }
    }
  }

  // Templates (`iframe`) already on the footage track may overlap it.
  // Only non-template picture clips are checked for sequential footage overlap using exact
  // rational intervals, and only when at least one clip in the pair is a newly assembled segment.
  const pictureClips = targetTrack.clips
    .filter((c) => c.tag !== 'iframe')
    .map((clip) => ({ clip, ...exactClipSpan(clip) }))
    .sort((a, b) => compareRationalTime(a.start, b.start));

  for (let i = 0; i < pictureClips.length; i += 1) {
    const a = pictureClips[i]!;
    for (let j = i + 1; j < pictureClips.length; j += 1) {
      const b = pictureClips[j]!;
      const involvesNew =
        options.newSegmentClipIds.has(a.clip.id) || options.newSegmentClipIds.has(b.clip.id);
      if (!involvesNew) continue;
      if (intervalsOverlap(a.start, a.end, b.start, b.end)) {
        const offending = options.newSegmentClipIds.has(b.clip.id) ? b.clip.id : a.clip.id;
        hardErrors.push({
          code: 'TIMELINE_OVERLAP',
          clipId: offending,
          message: `Sequential picture clip "${b.clip.id}" overlaps "${a.clip.id}" on track "${targetTrack.id}"`,
          severity: 'error',
        });
      }
    }
  }

  // Editorial warnings (non-blocking).
  for (const item of pictureClips) {
    if (!options.newSegmentClipIds.has(item.clip.id)) continue;
    const durSec = rationalTimeToSeconds(subtractRationalTime(item.end, item.start));
    if (durSec < 0.5) {
      warnings.push({
        code: 'VERY_SHORT_CLIP',
        clipId: item.clip.id,
        message: `Clip "${item.clip.id}" is very short (${durSec.toFixed(2)}s)`,
        severity: 'warning',
      });
    }
  }

  for (let i = 1; i < pictureClips.length; i += 1) {
    const prev = pictureClips[i - 1]!;
    const curr = pictureClips[i]!;
    if (
      !options.newSegmentClipIds.has(prev.clip.id) &&
      !options.newSegmentClipIds.has(curr.clip.id)
    ) {
      continue;
    }
    const gapSec = rationalTimeToSeconds(subtractRationalTime(curr.start, prev.end));
    if (gapSec > 0.05) {
      warnings.push({
        code: 'TIMELINE_GAP',
        clipId: curr.clip.id,
        message: `Gap of ${gapSec.toFixed(2)}s before "${curr.clip.id}" on track "${targetTrack.id}"`,
        severity: 'warning',
      });
    }
  }

  const seenKeys = new Set<string>();
  const warnedKeys = new Set<string>();
  for (const key of options.sourceKeys) {
    if (seenKeys.has(key) && !warnedKeys.has(key)) {
      warnedKeys.add(key);
      warnings.push({
        code: 'DUPLICATE_SHOT_USE',
        message: `Footage selection "${key}" is used multiple times in the rough cut`,
        severity: 'warning',
      });
    }
    seenKeys.add(key);
  }

  if (options.targetDurationSeconds !== undefined) {
    const assembled = pictureClips.filter((item) => options.newSegmentClipIds.has(item.clip.id));
    const assembledSec =
      assembled.length === 0
        ? 0
        : rationalTimeToSeconds(
            subtractRationalTime(assembled[assembled.length - 1]!.end, assembled[0]!.start),
          );
    const diff = Math.abs(assembledSec - options.targetDurationSeconds);
    const tolerance = Math.max(2, options.targetDurationSeconds * 0.15);
    if (diff > tolerance) {
      warnings.push({
        code: 'DURATION_MISMATCH',
        message: `Assembled rough-cut duration (${assembledSec.toFixed(2)}s) differs from target (${options.targetDurationSeconds.toFixed(2)}s)`,
        severity: 'warning',
      });
    }
  }

  const pictureEndSec = pictureClips.reduce(
    (max, item) => Math.max(max, rationalTimeToSeconds(item.end)),
    0,
  );
  for (const clip of document.tracks.flatMap((track) => track.clips)) {
    if (!options.newOverlayClipIds.has(clip.id)) continue;
    const span = exactClipSpan(clip);
    const endSec = rationalTimeToSeconds(span.end);
    if (pictureEndSec > 0 && endSec > pictureEndSec + 0.05) {
      warnings.push({
        code: 'TEMPLATE_OUTSIDE_COMPOSITION',
        clipId: clip.id,
        message: `Template overlay "${clip.id}" extends past picture end (${endSec.toFixed(2)}s > ${pictureEndSec.toFixed(2)}s)`,
        severity: 'warning',
      });
    }
  }

  return { hardErrors, warnings };
}

/** Quantizes [sourceIn, sourceOut] inward onto project ticks; steps inward by 1 tick if needed after 3-decimal serialization. */
function quantizeInward(
  sourceIn: RationalTime,
  sourceOut: RationalTime,
  timebase: ParsedFilmDocument['timebase'],
  nudgeIn = false,
  nudgeOut = false,
): { sourceIn: RationalTime; sourceOut: RationalTime } {
  const baseIn = convertRationalTime(
    sourceIn,
    timebase.rateNumerator,
    timebase.rateDenominator,
    'ceil',
  );
  const baseOut = convertRationalTime(
    sourceOut,
    timebase.rateNumerator,
    timebase.rateDenominator,
    'floor',
  );
  const inTicks = BigInt(baseIn.ticks) + (nudgeIn ? 1n : 0n);
  const outTicks = BigInt(baseOut.ticks) - (nudgeOut ? 1n : 0n);
  const nextIn = createRationalTime(inTicks, timebase.rateNumerator, timebase.rateDenominator);
  const nextOut = createRationalTime(outTicks, timebase.rateNumerator, timebase.rateDenominator);
  if (compareRationalTime(nextIn, nextOut) >= 0) {
    throw new CoreValidationError(
      'SOURCE_RANGE_OUT_OF_BOUNDS',
      'No positive source interval remains within the selected range after quantization',
    );
  }
  return { sourceIn: nextIn, sourceOut: nextOut };
}

/**
 * Translates an editorial rough-cut plan into existing EditCommands, validates via
 * validateAndCompileEditBatch, runs deterministic lint on the round-tripped composition,
 * and performs at most one bounded repair attempt when safe.
 */
export function compileAndLintRoughCut(input: {
  readonly html: string;
  readonly metadata: ProjectMetadata;
  readonly currentRevision: string;
  readonly plan: AssembleRoughCutPlan;
}): RoughCutAssemblyResult {
  const { html, metadata, currentRevision, plan } = input;
  if (plan.baseRevision !== currentRevision) {
    throw new CoreValidationError(
      'STALE_REVISION',
      `Base revision "${plan.baseRevision}" is stale; current revision is "${currentRevision}"`,
    );
  }
  if (plan.segments.length === 0 || plan.segments.length > 32) {
    throw new CoreValidationError(
      'UNSUPPORTED_MUTATION',
      'Rough cut requires between 1 and 32 segments',
    );
  }
  if ((plan.overlays?.length ?? 0) > 8) {
    throw new CoreValidationError(
      'UNSUPPORTED_MUTATION',
      'Rough cut supports at most 8 template overlays',
    );
  }

  const initialDoc = parseFilmComposition(html, metadata.defaultTimebase);
  const timebase = initialDoc.timebase;
  const targetTrack = resolveTargetTrack(initialDoc, plan.trackId);

  if (targetTrack.locked) {
    throw new CoreValidationError('LOCKED_PROPERTY', `Target track "${targetTrack.id}" is locked`);
  }

  const removeCommands: EditCommand[] = [];
  let sequenceStart = createRationalTime('0', timebase.rateNumerator, timebase.rateDenominator);

  if (plan.mode === 'replace_track') {
    for (const existing of targetTrack.clips) {
      if (metadata.locks.some((lock) => lock.clipId === existing.id)) {
        throw new CoreValidationError(
          'LOCKED_PROPERTY',
          `Clip "${existing.id}" has property locks and cannot be replaced`,
        );
      }
      removeCommands.push({ kind: 'removeClip', clipId: existing.id });
    }
  } else {
    let maxEnd = sequenceStart;
    for (const existing of targetTrack.clips) {
      const { end } = exactClipSpan(existing);
      if (compareRationalTime(end, maxEnd) > 0) {
        maxEnd = end;
      }
    }
    sequenceStart = convertRationalTime(
      maxEnd,
      timebase.rateNumerator,
      timebase.rateDenominator,
      'ceil',
    );
  }

  const repairNotes: string[] = [];
  let repairAttempted = false;
  let repairApplied = false;

  const insertCommands: Extract<EditCommand, { kind: 'insertClip' }>[] = [];
  const selectedBounds = new Map<string, { sourceIn: RationalTime; sourceOut: RationalTime }>();
  let cursor = sequenceStart;

  for (let i = 0; i < plan.segments.length; i += 1) {
    const seg = plan.segments[i]!;
    const asset: MediaAssetRecord | undefined = metadata.assets.find(
      (a) => a.assetId === seg.mediaId,
    );
    if (!asset) {
      throw new CoreValidationError('MISSING_ASSET', `Unknown media asset "${seg.mediaId}"`);
    }

    const selectedDur = subtractRationalTime(seg.selectedOut, seg.selectedIn);
    let sourceOut = seg.selectedOut;

    if (seg.durationSeconds !== undefined) {
      if (!Number.isFinite(seg.durationSeconds) || seg.durationSeconds <= 0) {
        throw new CoreValidationError(
          'SOURCE_RANGE_OUT_OF_BOUNDS',
          `Segment ${String(i + 1)} durationSeconds must be positive`,
        );
      }
      const requestedDur = secondsToRationalTime(
        seg.durationSeconds,
        seg.selectedIn.rateNumerator,
        seg.selectedIn.rateDenominator,
        'round',
      );
      if (BigInt(requestedDur.ticks) <= 0n) {
        throw new CoreValidationError(
          'SOURCE_RANGE_OUT_OF_BOUNDS',
          `Segment ${String(i + 1)} durationSeconds quantizes to zero frames`,
        );
      }
      const requestedOut = addRationalTime(seg.selectedIn, requestedDur);
      if (compareRationalTime(requestedOut, seg.selectedOut) > 0) {
        sourceOut = seg.selectedOut;
        repairAttempted = true;
        repairApplied = true;
        repairNotes.push(
          `Clamped segment ${String(i + 1)} (${seg.clipId}) duration from ${seg.durationSeconds.toFixed(3)}s to selected source bound (${rationalTimeToSeconds(selectedDur).toFixed(3)}s)`,
        );
      } else {
        sourceOut = requestedOut;
      }
    }

    selectedBounds.set(seg.clipId, { sourceIn: seg.selectedIn, sourceOut });
    insertCommands.push({
      kind: 'insertClip',
      clipId: seg.clipId,
      mediaId: seg.mediaId,
      trackId: targetTrack.id,
      at: cursor,
      sourceIn: seg.selectedIn,
      sourceOut,
    });

    const segDurCeil = convertRationalTime(
      subtractRationalTime(sourceOut, seg.selectedIn),
      timebase.rateNumerator,
      timebase.rateDenominator,
      'ceil',
    );
    cursor = addRationalTime(cursor, segDurCeil);
  }

  const overlayClips: Omit<Extract<EditCommand, { kind: 'applyTemplate' }>, 'trackId'>[] = [];
  for (let i = 0; i < (plan.overlays?.length ?? 0); i += 1) {
    const ovl = plan.overlays![i]!;
    if (
      !Number.isFinite(ovl.atSeconds) ||
      ovl.atSeconds < 0 ||
      !Number.isFinite(ovl.durationSeconds) ||
      ovl.durationSeconds <= 0
    ) {
      throw new CoreValidationError(
        'SOURCE_RANGE_OUT_OF_BOUNDS',
        `Overlay ${String(i + 1)} requires non-negative atSeconds and positive durationSeconds`,
      );
    }
    const at = addRationalTime(
      sequenceStart,
      secondsToRationalTime(
        ovl.atSeconds,
        timebase.rateNumerator,
        timebase.rateDenominator,
        'round',
      ),
    );
    const duration = secondsToRationalTime(
      ovl.durationSeconds,
      timebase.rateNumerator,
      timebase.rateDenominator,
      'round',
    );
    overlayClips.push({
      kind: 'applyTemplate',
      clipId: ovl.clipId,
      at,
      duration,
      templateId: ovl.templateId,
      version: 1,
      props: ovl.props,
    });
  }

  const overlayCommands: EditCommand[] = [];
  if (overlayClips.length > 0) {
    const { trackId, isNew } = resolveOverlayTrack(
      initialDoc,
      overlayClips.map((clip) => ({
        start: clip.at,
        end: addRationalTime(clip.at, clip.duration),
      })),
    );
    if (isNew) overlayCommands.push({ kind: 'addTrack', trackId, trackKind: 'overlay' });
    overlayCommands.push(...overlayClips.map((clip) => ({ ...clip, trackId })));
  }

  const newSegmentClipIds = new Set(plan.segments.map((s) => s.clipId));
  const newOverlayClipIds = new Set((plan.overlays ?? []).map((o) => o.clipId));
  const sourceKeys = plan.segments.map((s) => s.sourceKey);

  const compileAndLint = (cmds: readonly EditCommand[]) => {
    const compiled = validateAndCompileEditBatch({
      html,
      metadata,
      currentRevision,
      request: {
        projectId: plan.projectId,
        baseRevision: plan.baseRevision,
        requestId: plan.requestId,
        actor: 'agent',
        commands: cmds,
      },
    });
    const roundTripped = parseFilmComposition(compiled.nextHtml, metadata.defaultTimebase);
    const lint = lintRoughCutComposition(roundTripped, {
      targetTrackId: targetTrack.id,
      newSegmentClipIds,
      newOverlayClipIds,
      targetDurationSeconds: plan.targetDurationSeconds,
      sourceKeys,
      selectedBounds,
    });
    return { compiled, roundTripped, lint };
  };

  let commands: EditCommand[] = [...removeCommands, ...insertCommands, ...overlayCommands];
  let attempt = compileAndLint(commands);

  if (attempt.lint.hardErrors.length > 0) {
    const repairable = attempt.lint.hardErrors.every(
      (e) =>
        (e.code === 'TIMELINE_OVERLAP' || e.code === 'SOURCE_RANGE_OUT_OF_BOUNDS') &&
        e.clipId &&
        newSegmentClipIds.has(e.clipId),
    );
    if (!repairable) {
      throw new CoreValidationError(
        attempt.lint.hardErrors[0]!.code,
        attempt.lint.hardErrors.map((e) => e.message).join('; '),
      );
    }

    // At most one bounded repair pass: quantize out-of-bounds persisted source ranges inward
    // and shift sequential placement using exact round-tripped end times.
    repairAttempted = true;
    const rtTrack = attempt.roundTripped.tracks.find((t) => t.id === targetTrack.id);
    let repairedCursor = sequenceStart;
    if (rtTrack) {
      for (const existing of rtTrack.clips) {
        if (existing.tag === 'iframe' || newSegmentClipIds.has(existing.id)) continue;
        const { end } = exactClipSpan(existing);
        const endCeil = convertRationalTime(
          end,
          timebase.rateNumerator,
          timebase.rateDenominator,
          'ceil',
        );
        if (compareRationalTime(endCeil, repairedCursor) > 0) {
          repairedCursor = endCeil;
        }
      }
    }

    let repairedBounds = false;
    let repairedPlacement = false;
    const repairedInserts = insertCommands.map((cmd) => {
      const rtClip = rtTrack?.clips.find((c) => c.id === cmd.clipId);
      const bound = selectedBounds.get(cmd.clipId)!;
      let nextIn = cmd.sourceIn;
      let nextOut = cmd.sourceOut;

      if (rtClip) {
        const inViolated = compareRationalTime(rtClip.sourceIn, bound.sourceIn) < 0;
        const outViolated = compareRationalTime(rtClip.sourceOut, bound.sourceOut) > 0;
        if (inViolated || outViolated) {
          const inward = quantizeInward(
            bound.sourceIn,
            bound.sourceOut,
            timebase,
            inViolated,
            outViolated,
          );
          nextIn = inward.sourceIn;
          nextOut = inward.sourceOut;
          repairedBounds = true;
        }
      }

      if (compareRationalTime(repairedCursor, cmd.at) !== 0) {
        repairedPlacement = true;
      }
      const nextCmd: Extract<EditCommand, { kind: 'insertClip' }> = {
        ...cmd,
        at: repairedCursor,
        sourceIn: nextIn,
        sourceOut: nextOut,
      };
      const durBase = convertRationalTime(
        subtractRationalTime(nextOut, nextIn),
        timebase.rateNumerator,
        timebase.rateDenominator,
        'ceil',
      );
      repairedCursor = addRationalTime(repairedCursor, durBase);
      return nextCmd;
    });

    commands = [...removeCommands, ...repairedInserts, ...overlayCommands];
    attempt = compileAndLint(commands);

    if (attempt.lint.hardErrors.length > 0) {
      throw new CoreValidationError(
        attempt.lint.hardErrors[0]!.code,
        `Rough cut failed after bounded repair: ${attempt.lint.hardErrors.map((e) => e.message).join('; ')}`,
      );
    }
    repairApplied = true;
    if (repairedBounds) {
      repairNotes.push('Quantized segment source range inward to remain inside selected bounds');
    }
    if (repairedPlacement) {
      repairNotes.push(
        'Adjusted sequential segment placement once to eliminate quantization overlap',
      );
    }
  }

  const repairDiagnostics: DiagnosticEntry[] = repairApplied
    ? repairNotes.map((note) => ({
        code: 'REPAIR_APPLIED',
        message: note,
        severity: 'info',
      }))
    : [];

  const compiledWithDiagnostics: CompiledEditResult = {
    ...attempt.compiled,
    diff: {
      ...attempt.compiled.diff,
      diagnostics: [
        ...attempt.compiled.diff.diagnostics,
        ...attempt.lint.warnings,
        ...repairDiagnostics,
      ],
    },
  };

  return {
    commands,
    compiled: compiledWithDiagnostics,
    warnings: attempt.lint.warnings,
    repair: {
      attempted: repairAttempted,
      applied: repairApplied,
      notes: repairNotes,
    },
  };
}
