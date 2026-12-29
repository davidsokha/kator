import type { ProposalRecord, RationalTime } from '@kator/contracts';
import { rationalTimeToSeconds, secondsToRationalTime, type ProposalComparison } from '@kator/core';
import type { TimelineClipView, WorkspaceProjectView } from './workspace-store.js';

export type ProposalPreviewMode = 'before' | 'after';

export interface ProposalChangeStop {
  readonly id: string;
  readonly mode: ProposalPreviewMode;
  readonly time: RationalTime;
  readonly clipId?: string | undefined;
}

function buildClipLookup(
  project: Pick<WorkspaceProjectView, 'clips' | 'groups'> | null,
): ReadonlyMap<string, TimelineClipView> {
  const map = new Map<string, TimelineClipView>();
  if (!project) return map;
  for (const clip of project.clips) map.set(clip.id, clip);
  for (const group of project.groups ?? []) {
    const parentClip = map.get(group.id);
    for (const child of group.clips) {
      if (!map.has(child.id)) {
        // Use parent group's timeline placement when a child inside a closed group is referenced.
        map.set(child.id, parentClip ?? child);
      }
    }
  }
  return map;
}

/**
 * Builds chronologically ordered, grouped navigable change stops shared by the Review rows and the
 * timeline change stepper. Linked clips and multiple edits on one clip collapse into one stop;
 * nearby caption changes collapse into one range; stage/track-only changes are excluded.
 */
export function buildProposalChangeStops(
  comparison: ProposalComparison,
  afterProject: Pick<
    WorkspaceProjectView,
    'clips' | 'groups' | 'fpsNumerator' | 'fpsDenominator'
  > | null,
  beforeProject: Pick<
    WorkspaceProjectView,
    'clips' | 'groups' | 'fpsNumerator' | 'fpsDenominator'
  > | null,
): readonly ProposalChangeStop[] {
  const fpsNumerator = afterProject?.fpsNumerator ?? beforeProject?.fpsNumerator ?? 30;
  const fpsDenominator = afterProject?.fpsDenominator ?? beforeProject?.fpsDenominator ?? 1;
  const afterById = buildClipLookup(afterProject);
  const beforeById = buildClipLookup(beforeProject);

  const stopsByKey = new Map<
    string,
    { readonly sortSec: number; readonly stop: ProposalChangeStop }
  >();

  const registerClipStop = (
    mode: ProposalPreviewMode,
    clipId: string,
    fallbackAt?: RationalTime,
    fallbackDuration?: RationalTime,
  ) => {
    const map = mode === 'after' ? afterById : beforeById;
    const clip = map.get(clipId);
    const groupKey = `${mode}:${clip?.linkId ?? clipId}`;
    if (stopsByKey.has(groupKey)) return;
    const startSec = clip
      ? rationalTimeToSeconds(clip.startTime)
      : fallbackAt
        ? rationalTimeToSeconds(fallbackAt)
        : 0;
    const durSec = clip
      ? rationalTimeToSeconds(clip.durationTime)
      : fallbackDuration
        ? rationalTimeToSeconds(fallbackDuration)
        : 0;
    const time = seekTimeInsideRange(
      startSec,
      durSec,
      clip?.fades?.inMs ?? 0,
      fpsNumerator,
      fpsDenominator,
    );
    stopsByKey.set(groupKey, {
      sortSec: startSec,
      stop: { id: groupKey, mode, time, clipId },
    });
  };

  for (const c of comparison.addedClips) {
    registerClipStop('after', c.clipId, c.at, c.duration);
  }
  for (const c of comparison.trimmedClips) {
    registerClipStop('after', c.clipId);
  }
  for (const c of comparison.templateChanges) {
    if (c.kind === 'removed') registerClipStop('before', c.clipId);
    else registerClipStop('after', c.clipId);
  }
  for (const c of comparison.settingChanges) {
    registerClipStop('after', c.clipId);
  }
  for (const c of comparison.movedClips) {
    registerClipStop('after', c.clipId, c.afterAt);
  }
  for (const c of comparison.removedClips) {
    registerClipStop('before', c.clipId, c.at, c.duration);
  }

  // Group consecutive caption changes within 2 seconds into one stop.
  const captionEvents = comparison.captionChanges
    .map((cc) => {
      const cue = cc.after ?? cc.before;
      if (!cue) return null;
      return {
        clipId: cc.clipId,
        mode: (cc.after ? 'after' : 'before') as ProposalPreviewMode,
        startSec: cue.startMs / 1000,
        endSec: cue.endMs / 1000,
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)
    .sort((a, b) => a.startSec - b.startSec);

  let lastCapEnd = -Infinity;
  let lastCapMode: ProposalPreviewMode | null = null;
  for (const cap of captionEvents) {
    if (cap.mode === lastCapMode && cap.startSec <= lastCapEnd + 2) {
      lastCapEnd = Math.max(lastCapEnd, cap.endSec);
      continue;
    }
    lastCapMode = cap.mode;
    lastCapEnd = cap.endSec;
    const key = `caption:${cap.mode}:${cap.clipId}`;
    stopsByKey.set(key, {
      sortSec: cap.startSec,
      stop: {
        id: key,
        mode: cap.mode,
        time: seekTimeInsideRange(
          cap.startSec,
          Math.max(0, cap.endSec - cap.startSec),
          0,
          fpsNumerator,
          fpsDenominator,
        ),
        clipId: cap.clipId,
      },
    });
  }

  return [...stopsByKey.values()].sort((a, b) => a.sortSec - b.sortSec).map((entry) => entry.stop);
}

function seekTimeInsideRange(
  startSec: number,
  durationSec: number,
  fadeInMs: number,
  fpsNumerator: number,
  fpsDenominator: number,
): RationalTime {
  const safeStart = Math.max(0, startSec);
  const safeDuration = Math.max(0, durationSec);
  const fadeInSec = Math.max(0, fadeInMs) / 1000;
  const insetSec =
    safeDuration > 0
      ? Math.min(
          safeDuration * 0.5,
          Math.max(Math.min(0.25, safeDuration * 0.25), fadeInSec + 0.05),
        )
      : 0;
  return secondsToRationalTime(safeStart + insetSec, fpsNumerator, fpsDenominator, 'round');
}

/**
 * Picks one sensible seek target for the first previewable proposal of a turn.
 * Prefers content changes (added, trimmed, template, caption, settings), then removals, and pure
 * moves last (since ripple edits move every later clip). Returns null for stage/track-only edits.
 */
export function findFirstProposalChangeTime(
  comparison: ProposalComparison,
  project: Pick<WorkspaceProjectView, 'clips' | 'groups' | 'fpsNumerator' | 'fpsDenominator'>,
): RationalTime | null {
  const { fpsNumerator, fpsDenominator } = project;
  const clipById = buildClipLookup(project);

  const pickEarliest = (
    candidates: readonly { readonly startSec: number; readonly time: RationalTime }[],
  ): RationalTime | null => {
    if (candidates.length === 0) return null;
    let best = candidates[0]!;
    for (let i = 1; i < candidates.length; i += 1) {
      if (candidates[i]!.startSec < best.startSec) best = candidates[i]!;
    }
    return best.time;
  };

  const clipCandidate = (
    clipId: string,
    fallback?: { readonly at: RationalTime; readonly duration?: RationalTime },
  ) => {
    const clip = clipById.get(clipId);
    if (clip) {
      const startSec = rationalTimeToSeconds(clip.startTime);
      const durationSec = rationalTimeToSeconds(clip.durationTime);
      return {
        startSec,
        time: seekTimeInsideRange(
          startSec,
          durationSec,
          clip.fades?.inMs ?? 0,
          fpsNumerator,
          fpsDenominator,
        ),
      };
    }
    if (fallback) {
      const startSec = rationalTimeToSeconds(fallback.at);
      const durationSec = fallback.duration ? rationalTimeToSeconds(fallback.duration) : 0;
      return {
        startSec,
        time: seekTimeInsideRange(startSec, durationSec, 0, fpsNumerator, fpsDenominator),
      };
    }
    return null;
  };

  // 1. Direct content changes: added, trimmed, template, caption, settings.
  const primary: { readonly startSec: number; readonly time: RationalTime }[] = [];
  for (const added of comparison.addedClips) {
    const c = clipCandidate(added.clipId, { at: added.at, duration: added.duration });
    if (c) primary.push(c);
  }
  for (const trimmed of comparison.trimmedClips) {
    const c = clipCandidate(trimmed.clipId);
    if (c) primary.push(c);
  }
  for (const tpl of comparison.templateChanges) {
    if (tpl.kind === 'removed') continue;
    const c = clipCandidate(tpl.clipId);
    if (c) primary.push(c);
  }
  for (const cap of comparison.captionChanges) {
    if (!cap.after) continue;
    const startSec = cap.after.startMs / 1000;
    const durationSec = Math.max(0, (cap.after.endMs - cap.after.startMs) / 1000);
    primary.push({
      startSec,
      time: seekTimeInsideRange(startSec, durationSec, 0, fpsNumerator, fpsDenominator),
    });
  }
  for (const setting of comparison.settingChanges) {
    const c = clipCandidate(setting.clipId);
    if (c) primary.push(c);
  }
  const primaryTarget = pickEarliest(primary);
  if (primaryTarget) return primaryTarget;

  // 2. Removals: seek to the earliest cut point, clamped to the new duration.
  if (comparison.removedClips.length > 0) {
    const afterDurSec = Math.max(0, rationalTimeToSeconds(comparison.afterDuration));
    const removals = comparison.removedClips.map((removed) => {
      const startSec = Math.min(afterDurSec, Math.max(0, rationalTimeToSeconds(removed.at)));
      return {
        startSec,
        time: secondsToRationalTime(startSec, fpsNumerator, fpsDenominator, 'round'),
      };
    });
    const removalTarget = pickEarliest(removals);
    if (removalTarget) return removalTarget;
  }

  // 3. Pure moves last (ripple edits mark every downstream clip as moved).
  const moves: { readonly startSec: number; readonly time: RationalTime }[] = [];
  for (const moved of comparison.movedClips) {
    const c = clipCandidate(moved.clipId, { at: moved.afterAt });
    if (c) moves.push(c);
  }
  return pickEarliest(moves);
}

/** Whether a staged proposal has a clean, up-to-date comparison that can be previewed non-destructively. */
export function isProposalPreviewable(
  proposal: ProposalRecord | null,
  comparison: ProposalComparison | null,
  activeRevision: string,
): boolean {
  return Boolean(
    proposal &&
    proposal.status === 'reviewable' &&
    proposal.baseRevision === activeRevision &&
    comparison &&
    !comparison.stale &&
    comparison.proposedDocument &&
    comparison.lockConflicts.length === 0 &&
    comparison.validationErrors.length === 0,
  );
}

/**
 * The active preview mode for the timeline and monitor. Staged proposals preview as "after"
 * immediately (including mid-turn) unless the user explicitly chose "before", and fall back to
 * "before" whenever no valid reviewable proposal is loaded.
 */
export function effectiveProposalPreviewMode(
  preferredMode: ProposalPreviewMode,
  canPreview: boolean,
): ProposalPreviewMode {
  return canPreview ? preferredMode : 'before';
}

/** Picks the proposal to review/preview, letting a live reviewable edit supersede a settled selection. */
export function selectActiveProposal(input: {
  readonly allProposals: readonly ProposalRecord[];
  readonly selectedProposalId: string | null;
  readonly sessionProposals: readonly ProposalRecord[] | undefined;
  readonly projectProposals: readonly ProposalRecord[] | undefined;
  readonly activeRevision: string | undefined;
}): ProposalRecord | null {
  const { allProposals, selectedProposalId, sessionProposals, projectProposals, activeRevision } =
    input;
  const latestSession = sessionProposals?.[0]
    ? allProposals.find((p) => p.proposalId === sessionProposals[0]?.proposalId)
    : undefined;
  const liveSessionProposal =
    latestSession?.status === 'reviewable' && latestSession.baseRevision === activeRevision
      ? latestSession
      : undefined;
  // An outside agent can propose at any time, also after the chat's own edit was settled.
  const waitingOutside = allProposals.find(
    (p) =>
      p.agentName !== undefined && p.status === 'reviewable' && p.baseRevision === activeRevision,
  );
  const selected = selectedProposalId
    ? allProposals.find((p) => p.proposalId === selectedProposalId)
    : undefined;
  const hasWaiting = Boolean(liveSessionProposal || waitingOutside);
  const keepIfOpen = (p: ProposalRecord | undefined) =>
    hasWaiting && p?.status !== 'reviewable' ? undefined : p;

  return (
    keepIfOpen(selected) ??
    liveSessionProposal ??
    keepIfOpen(latestSession) ??
    waitingOutside ??
    projectProposals?.[0] ??
    null
  );
}
