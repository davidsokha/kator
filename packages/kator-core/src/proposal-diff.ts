import type {
  EditCommand,
  ProjectMetadata,
  ProposalRecord,
  RationalTime,
  SafeScalar,
  TemplateId,
} from '@kator/contracts';
import { validateAndCompileEditBatch } from './commands.js';
import {
  computeCompositionDuration,
  parseFilmComposition,
  type ParsedClip,
  type ParsedFilmDocument,
} from './film.js';
import { parseTemplateShot } from './templates.js';
import {
  CoreValidationError,
  compareRationalTime,
  rationalTimeToSeconds,
  subtractRationalTime,
} from './timing.js';

export interface ProposalClipSummary {
  readonly clipId: string;
  readonly trackId: string;
  readonly tag: ParsedClip['tag'];
  readonly sourcePath: string;
  readonly at: RationalTime;
  readonly duration: RationalTime;
  readonly templateId?: TemplateId | undefined;
}

export interface ProposalMovedClip {
  readonly clipId: string;
  readonly fromTrackId: string;
  readonly toTrackId: string;
  readonly beforeAt: RationalTime;
  readonly afterAt: RationalTime;
}

export interface ProposalTrimmedClip {
  readonly clipId: string;
  readonly trackId: string;
  readonly beforeSourceIn: RationalTime;
  readonly beforeSourceOut: RationalTime;
  readonly afterSourceIn: RationalTime;
  readonly afterSourceOut: RationalTime;
}

export interface ProposalTemplateChange {
  readonly clipId: string;
  readonly kind: 'added' | 'removed' | 'updated';
  readonly templateId: TemplateId | string;
  readonly beforeProps?: Readonly<Record<string, SafeScalar>> | undefined;
  readonly afterProps?: Readonly<Record<string, SafeScalar>> | undefined;
}

export interface ProposalTrackChange {
  readonly trackId: string;
  readonly kind: 'muted' | 'hidden' | 'locked';
  readonly before: boolean;
  readonly after: boolean;
}

export interface ProposalOverrideChange {
  readonly clipId: string;
  readonly elementId: string;
  readonly property: string;
  readonly beforeValue?: string | undefined;
  readonly afterValue: string;
}

export interface ProposalLockConflict {
  readonly clipId: string;
  readonly trackId?: string | undefined;
  readonly property?: string | undefined;
  readonly reason: string;
}

export interface ProposalComparison {
  readonly proposalId: string;
  readonly baseRevision: string;
  readonly currentRevision: string;
  readonly stale: boolean;
  readonly beforeDuration: RationalTime;
  readonly afterDuration: RationalTime;
  readonly deltaSeconds: number;
  readonly beforeClipCount: number;
  readonly afterClipCount: number;
  readonly stageChange: {
    readonly before: { readonly width: number; readonly height: number };
    readonly after: { readonly width: number; readonly height: number };
  } | null;
  readonly addedClips: readonly ProposalClipSummary[];
  readonly removedClips: readonly ProposalClipSummary[];
  readonly movedClips: readonly ProposalMovedClip[];
  readonly trimmedClips: readonly ProposalTrimmedClip[];
  readonly templateChanges: readonly ProposalTemplateChange[];
  readonly trackChanges: readonly ProposalTrackChange[];
  readonly overrideChanges: readonly ProposalOverrideChange[];
  readonly lockConflicts: readonly ProposalLockConflict[];
  readonly validationErrors: readonly string[];
  readonly proposedDocument: ParsedFilmDocument | null;
}

function indexClips(doc: ParsedFilmDocument): Map<string, { trackId: string; clip: ParsedClip }> {
  const map = new Map<string, { trackId: string; clip: ParsedClip }>();
  for (const track of doc.tracks) {
    for (const clip of track.clips) {
      map.set(clip.id, { trackId: track.id, clip });
    }
  }
  return map;
}

function toClipSummary(trackId: string, clip: ParsedClip): ProposalClipSummary {
  const tpl = clip.attrs['data-kator-template'];
  return {
    clipId: clip.id,
    trackId,
    tag: clip.tag,
    sourcePath: clip.sourcePath,
    at: clip.at,
    duration: subtractRationalTime(clip.sourceOut, clip.sourceIn),
    ...(typeof tpl === 'string' ? { templateId: tpl as TemplateId } : {}),
  };
}

function extractOverrideChanges(
  clipId: string,
  beforeAttrs: Readonly<Record<string, string | true>>,
  afterAttrs: Readonly<Record<string, string | true>>,
): ProposalOverrideChange[] {
  const changes: ProposalOverrideChange[] = [];
  const prefix = 'data-override-';
  for (const [key, val] of Object.entries(afterAttrs)) {
    if (!key.startsWith(prefix) || typeof val !== 'string') continue;
    const prev = typeof beforeAttrs[key] === 'string' ? (beforeAttrs[key] as string) : undefined;
    if (prev === val) continue;
    const rest = key.slice(prefix.length);
    const dashIdx = rest.indexOf('-');
    const elementId = dashIdx > 0 ? rest.slice(0, dashIdx) : rest;
    const property = dashIdx > 0 ? rest.slice(dashIdx + 1) : 'value';
    changes.push({
      clipId,
      elementId,
      property,
      ...(prev !== undefined ? { beforeValue: prev } : {}),
      afterValue: val,
    });
  }
  return changes;
}

function findLockConflicts(
  doc: ParsedFilmDocument,
  metadata: ProjectMetadata,
  commands: readonly EditCommand[],
): ProposalLockConflict[] {
  const conflicts: ProposalLockConflict[] = [];
  const seen = new Set<string>();
  const add = (c: ProposalLockConflict) => {
    const key = `${c.clipId}:${c.trackId ?? ''}:${c.property ?? ''}:${c.reason}`;
    if (!seen.has(key)) {
      seen.add(key);
      conflicts.push(c);
    }
  };
  const clipTrack = new Map<string, { locked: boolean; id: string }>();
  for (const track of doc.tracks) {
    for (const clip of track.clips) {
      clipTrack.set(clip.id, { locked: track.locked, id: track.id });
    }
  }
  const trackById = new Map(doc.tracks.map((t) => [t.id, t]));

  for (const cmd of commands) {
    if (cmd.kind === 'setStage') continue;
    if (cmd.kind === 'setTrack') {
      const tr = trackById.get(cmd.trackId);
      if (tr?.locked || cmd.locked !== undefined) {
        add({
          clipId: cmd.trackId,
          trackId: cmd.trackId,
          property: 'locked',
          reason: `Track "${cmd.trackId}" is locked against agent lock/state changes`,
        });
      }
      continue;
    }
    const targetTrackId = 'trackId' in cmd ? cmd.trackId : clipTrack.get(cmd.clipId)?.id;
    const targetTrack = targetTrackId ? trackById.get(targetTrackId) : undefined;
    if (targetTrack?.locked) {
      add({
        clipId: cmd.clipId,
        trackId: targetTrack.id,
        reason: `Track "${targetTrack.id}" is locked`,
      });
    }
    const currentTrack = clipTrack.get(cmd.clipId);
    if (currentTrack?.locked) {
      add({
        clipId: cmd.clipId,
        trackId: currentTrack.id,
        reason: `Track "${currentTrack.id}" is locked`,
      });
    }
    for (const lock of metadata.locks) {
      if (lock.clipId !== cmd.clipId) continue;
      const prop = cmd.kind === 'setOverride' ? cmd.property : cmd.kind;
      if (
        cmd.kind === 'removeClip' ||
        cmd.kind === 'insertClip' ||
        lock.property === '*' ||
        lock.property === prop
      ) {
        add({
          clipId: cmd.clipId,
          property: lock.property,
          reason: `Property "${lock.property}" on clip "${cmd.clipId}" is manually locked`,
        });
      }
    }
  }
  return conflicts;
}

/**
 * Derives a structured comparison directly from the base film.html and the compiled proposed
 * composition, never from the agent's summary text.
 */
export function buildProposalComparison(input: {
  readonly baseHtml: string;
  readonly metadata: ProjectMetadata;
  readonly currentRevision: string;
  readonly proposal: ProposalRecord;
  readonly baseShotFiles?: Readonly<Record<string, string>> | undefined;
}): {
  readonly comparison: ProposalComparison;
  readonly shotFiles: Readonly<Record<string, string>>;
} {
  const { baseHtml, metadata, currentRevision, proposal, baseShotFiles = {} } = input;
  const baseDoc = parseFilmComposition(baseHtml, metadata.defaultTimebase);
  const beforeDuration = computeCompositionDuration(baseDoc);
  const beforeClipCount = baseDoc.tracks.reduce((sum, t) => sum + t.clips.length, 0);
  const stale = proposal.baseRevision !== currentRevision;
  const lockConflicts = findLockConflicts(baseDoc, metadata, proposal.commands);

  const emptyResult = (
    validationErrors: readonly string[] = [],
  ): {
    readonly comparison: ProposalComparison;
    readonly shotFiles: Readonly<Record<string, string>>;
  } => ({
    shotFiles: {},
    comparison: {
      proposalId: proposal.proposalId,
      baseRevision: proposal.baseRevision,
      currentRevision,
      stale,
      beforeDuration,
      afterDuration: proposal.diff.afterDuration,
      deltaSeconds: proposal.diff.deltaSeconds,
      beforeClipCount,
      afterClipCount: beforeClipCount,
      stageChange: null,
      addedClips: [],
      removedClips: [],
      movedClips: [],
      trimmedClips: [],
      templateChanges: [],
      trackChanges: [],
      overrideChanges: [],
      lockConflicts,
      validationErrors,
      proposedDocument: null,
    },
  });

  if (stale || proposal.status === 'invalid') {
    return emptyResult(
      proposal.status === 'invalid' ? proposal.diff.diagnostics.map((d) => d.message) : [],
    );
  }

  let compiled;
  try {
    compiled = validateAndCompileEditBatch({
      html: baseHtml,
      metadata,
      currentRevision,
      request: {
        projectId: metadata.projectId,
        baseRevision: proposal.baseRevision,
        requestId: proposal.requestId,
        actor: 'agent',
        commands: proposal.commands,
      },
    });
  } catch (err) {
    const reason = err instanceof CoreValidationError ? err.message : String(err);
    return emptyResult(lockConflicts.length > 0 ? [] : [reason]);
  }

  const proposedDoc = parseFilmComposition(compiled.nextHtml, metadata.defaultTimebase);
  const afterDuration = computeCompositionDuration(proposedDoc);
  const afterClipCount = proposedDoc.tracks.reduce((sum, t) => sum + t.clips.length, 0);
  const deltaSeconds = Number(
    (rationalTimeToSeconds(afterDuration) - rationalTimeToSeconds(beforeDuration)).toFixed(6),
  );

  const stageChange =
    baseDoc.width !== proposedDoc.width || baseDoc.height !== proposedDoc.height
      ? {
          before: { width: baseDoc.width, height: baseDoc.height },
          after: { width: proposedDoc.width, height: proposedDoc.height },
        }
      : null;

  const trackChanges: ProposalTrackChange[] = [];
  const baseTracksById = new Map(baseDoc.tracks.map((t) => [t.id, t]));
  for (const nextTrack of proposedDoc.tracks) {
    const prevTrack = baseTracksById.get(nextTrack.id);
    if (!prevTrack) continue;
    if (prevTrack.locked !== nextTrack.locked) {
      trackChanges.push({
        trackId: nextTrack.id,
        kind: 'locked',
        before: prevTrack.locked,
        after: nextTrack.locked,
      });
    }
    const prevMuted = Boolean(prevTrack.attrs['muted']);
    const nextMuted = Boolean(nextTrack.attrs['muted']);
    if (prevMuted !== nextMuted) {
      trackChanges.push({
        trackId: nextTrack.id,
        kind: 'muted',
        before: prevMuted,
        after: nextMuted,
      });
    }
    const prevHidden = Boolean(prevTrack.attrs['hidden']);
    const nextHidden = Boolean(nextTrack.attrs['hidden']);
    if (prevHidden !== nextHidden) {
      trackChanges.push({
        trackId: nextTrack.id,
        kind: 'hidden',
        before: prevHidden,
        after: nextHidden,
      });
    }
  }

  const baseMap = indexClips(baseDoc);
  const nextMap = indexClips(proposedDoc);

  const addedClips: ProposalClipSummary[] = [];
  const removedClips: ProposalClipSummary[] = [];
  const movedClips: ProposalMovedClip[] = [];
  const trimmedClips: ProposalTrimmedClip[] = [];
  const templateChanges: ProposalTemplateChange[] = [];
  const overrideChanges: ProposalOverrideChange[] = [];

  for (const [clipId, nextEntry] of nextMap) {
    const baseEntry = baseMap.get(clipId);
    if (!baseEntry) {
      const summary = toClipSummary(nextEntry.trackId, nextEntry.clip);
      addedClips.push(summary);
      if (nextEntry.clip.tag === 'iframe') {
        const shotHtml = compiled.shotFiles[nextEntry.clip.sourcePath];
        const parsedShot = shotHtml ? parseTemplateShot(shotHtml) : null;
        templateChanges.push({
          clipId,
          kind: 'added',
          templateId: summary.templateId ?? parsedShot?.templateId ?? 'template',
          ...(parsedShot
            ? { afterProps: parsedShot.props as unknown as Record<string, SafeScalar> }
            : {}),
        });
      }
      continue;
    }

    if (
      baseEntry.trackId !== nextEntry.trackId ||
      compareRationalTime(baseEntry.clip.at, nextEntry.clip.at) !== 0
    ) {
      movedClips.push({
        clipId,
        fromTrackId: baseEntry.trackId,
        toTrackId: nextEntry.trackId,
        beforeAt: baseEntry.clip.at,
        afterAt: nextEntry.clip.at,
      });
    }

    if (
      compareRationalTime(baseEntry.clip.sourceIn, nextEntry.clip.sourceIn) !== 0 ||
      compareRationalTime(baseEntry.clip.sourceOut, nextEntry.clip.sourceOut) !== 0
    ) {
      trimmedClips.push({
        clipId,
        trackId: nextEntry.trackId,
        beforeSourceIn: baseEntry.clip.sourceIn,
        beforeSourceOut: baseEntry.clip.sourceOut,
        afterSourceIn: nextEntry.clip.sourceIn,
        afterSourceOut: nextEntry.clip.sourceOut,
      });
    }

    overrideChanges.push(
      ...extractOverrideChanges(clipId, baseEntry.clip.attrs, nextEntry.clip.attrs),
    );

    if (nextEntry.clip.tag === 'iframe') {
      const shotHtml = compiled.shotFiles[nextEntry.clip.sourcePath];
      if (shotHtml) {
        const parsedAfter = parseTemplateShot(shotHtml);
        const beforeHtml = baseShotFiles[baseEntry.clip.sourcePath];
        const parsedBefore = beforeHtml ? parseTemplateShot(beforeHtml) : null;
        templateChanges.push({
          clipId,
          kind: 'updated',
          templateId:
            (nextEntry.clip.attrs['data-kator-template'] as string | undefined) ??
            parsedAfter.templateId,
          ...(parsedBefore
            ? { beforeProps: parsedBefore.props as unknown as Record<string, SafeScalar> }
            : {}),
          afterProps: parsedAfter.props as unknown as Record<string, SafeScalar>,
        });
      }
    }
  }

  for (const [clipId, baseEntry] of baseMap) {
    if (nextMap.has(clipId)) continue;
    const summary = toClipSummary(baseEntry.trackId, baseEntry.clip);
    removedClips.push(summary);
    if (baseEntry.clip.tag === 'iframe') {
      const beforeHtml = baseShotFiles[baseEntry.clip.sourcePath];
      const parsedBefore = beforeHtml ? parseTemplateShot(beforeHtml) : null;
      templateChanges.push({
        clipId,
        kind: 'removed',
        templateId: summary.templateId ?? 'template',
        ...(parsedBefore
          ? { beforeProps: parsedBefore.props as unknown as Record<string, SafeScalar> }
          : {}),
      });
    }
  }

  return {
    shotFiles: compiled.shotFiles,
    comparison: {
      proposalId: proposal.proposalId,
      baseRevision: proposal.baseRevision,
      currentRevision,
      stale,
      beforeDuration,
      afterDuration,
      deltaSeconds,
      beforeClipCount,
      afterClipCount,
      stageChange,
      addedClips,
      removedClips,
      movedClips,
      trimmedClips,
      templateChanges,
      trackChanges,
      overrideChanges,
      lockConflicts,
      validationErrors: [],
      proposedDocument: proposedDoc,
    },
  };
}
