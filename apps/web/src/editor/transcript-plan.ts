import type { CaptionCue, RationalTime } from '@kator/contracts';
import {
  addRationalTime,
  compareRationalTime,
  createRationalTime,
  intervalsOverlap,
  planTranscriptCandidates,
  rationalTimeToSeconds,
  resolveTranscriptApply,
  transcriptEligibility,
  type ApplyCandidate,
  type ApplyPlacement,
  type EffectiveCue,
  type OverlapResolution,
  type SkippedCue,
  type TranscriptApplyResult,
} from '@kator/core';
import { captionCuesOf } from './edit-planning.js';
import type { WorkspaceProjectView } from './workspace-store.js';

/** A clip that plays the transcript's video or sound, with what a person needs to tell it apart. */
export interface PlacementChoice extends ApplyPlacement {
  readonly label: string;
  /** Where the clip starts on the timeline, in seconds, for display. */
  readonly startSeconds: number;
}

/** Returns true when a half-open cue `[cueStart, cueEnd)` overlaps any placed clip's source range. */
export function cueIntersectsPlacements(
  cueStart: RationalTime,
  cueEnd: RationalTime,
  placements: readonly Pick<ApplyPlacement, 'sourceIn' | 'sourceOut'>[],
): boolean {
  if (compareRationalTime(cueStart, cueEnd) >= 0) return false;
  return placements.some((placement) => {
    if (compareRationalTime(placement.sourceIn, placement.sourceOut) >= 0) return false;
    return intervalsOverlap(cueStart, cueEnd, placement.sourceIn, placement.sourceOut);
  });
}

/**
 * Clips that place `assetId`: on video tracks for a video, on sound tracks for a sound. Title and
 * subtitle clips are never placements. A clip without a recorded source range starts at source
 * zero and runs for its length on the timeline.
 */
export function transcriptPlacements(
  project: WorkspaceProjectView,
  assetId: string,
): readonly PlacementChoice[] {
  const media = project.media.find((item) => item.id === assetId);
  if (!media || media.kind === 'image') return [];
  const wanted = media.kind === 'audio' ? 'audio' : 'video';
  const trackKinds = new Map(project.tracks.map((track) => [track.id, track.kind]));
  return project.clips
    .filter(
      (clip) =>
        clip.mediaId === assetId &&
        !clip.template &&
        !clip.caption &&
        trackKinds.get(clip.trackId) === wanted,
    )
    .map((clip) => {
      const sourceIn =
        clip.sourceIn ??
        createRationalTime('0', clip.startTime.rateNumerator, clip.startTime.rateDenominator);
      return {
        clipId: clip.id,
        sourceIn,
        sourceOut: clip.sourceOut ?? addRationalTime(sourceIn, clip.durationTime),
        at: clip.startTime,
        ...(clip.speed ? { speed: clip.speed } : {}),
        label: clip.label,
        startSeconds: rationalTimeToSeconds(clip.startTime),
      };
    });
}

export interface TranscriptApplication {
  readonly candidates: readonly ApplyCandidate[];
  readonly skipped: readonly SkippedCue[];
  /** Lines the person marked as skipped in review. */
  readonly rejected: number;
  /** Lines not reviewed yet; still eligible, counted only to show review is optional. */
  readonly unreviewed: number;
  /** Lines that cannot be added as they are, with why; the person fixes the text or leaves them. */
  readonly leftOut: readonly ApplyCandidate[];
  /** Overlaps fitted automatically by trimming a boundary. */
  readonly autoFitted: number;
  /** New lines dropped automatically because no valid trim kept both usable. */
  readonly autoSkipped: number;
  readonly result: TranscriptApplyResult;
}

/**
 * What adding a transcript to the subtitles would do right now: the lines it would add, what is
 * left out and why, and every overlap that still needs a choice. Nothing is changed by planning.
 */
export function planTranscriptApplication(input: {
  readonly project: WorkspaceProjectView;
  readonly transcriptId: string;
  readonly assetId: string;
  readonly effective: readonly EffectiveCue[];
  /** Clips the person chose to add the lines to. */
  readonly chosenClipIds: ReadonlySet<string>;
  readonly resolutions: Readonly<Record<string, OverlapResolution>>;
  /** Default true: new-line overlaps are fitted rather than blocking on per-pair choices. */
  readonly autoFitNewOverlaps?: boolean | undefined;
}): TranscriptApplication {
  const existing: CaptionCue[] = captionCuesOf(input.project);
  const placements = transcriptPlacements(input.project, input.assetId).filter((placement) =>
    input.chosenClipIds.has(placement.clipId),
  );
  const { eligible: kept, unreviewed, rejected } = transcriptEligibility(input.effective);
  const { candidates, skipped } = planTranscriptCandidates({
    transcriptId: input.transcriptId,
    cues: kept.map((item) => item.cue),
    placements,
    timebase: {
      rateNumerator: input.project.fpsNumerator,
      rateDenominator: input.project.fpsDenominator,
    },
    existingCaptionIds: new Set(existing.map((cue) => cue.clipId)),
  });
  const leftOut = candidates.filter((candidate) => candidate.problem !== null);
  const include = new Set(
    candidates.filter((candidate) => candidate.problem === null).map((c) => c.candidateId),
  );
  const result = resolveTranscriptApply({
    candidates,
    include,
    existing,
    resolutions: input.resolutions,
    autoFitNewOverlaps: input.autoFitNewOverlaps ?? true,
  });
  // Lines that merely touch share one frame, because starts round down and ends round up. Closing
  // that gap is rounding, not an overlap worth reporting. Count surviving automatic adjustments.
  const frameMs = Math.ceil((1000 * input.project.fpsDenominator) / input.project.fpsNumerator);
  const skippedIds = new Set(
    result.resolutions.flatMap((item) =>
      item.resolution.kind === 'skip' ? [item.resolution.target] : [],
    ),
  );
  const autoFitted = result.resolutions.filter(
    (item) =>
      item.automatic &&
      item.resolution.kind === 'trim' &&
      !skippedIds.has(item.resolution.target) &&
      (item.overlapMs === undefined || item.overlapMs > frameMs),
  ).length;
  const autoSkipped = result.resolutions.filter(
    (item) => item.automatic && item.resolution.kind === 'skip',
  ).length;
  return {
    candidates,
    skipped,
    rejected,
    unreviewed,
    leftOut,
    autoFitted,
    autoSkipped,
    result,
  };
}
