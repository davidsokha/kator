import type {
  DiagnosticEntry,
  EditCommand,
  EditRequest,
  MediaAssetRecord,
  ProjectMetadata,
  ProposalDiffSummary,
} from '@kator/contracts';
import {
  computeCompositionDuration,
  parseFilmComposition,
  renderParameterizedTemplate,
  serializeFilmComposition,
  type ParsedClip,
  type ParsedFilmDocument,
  type ParsedTrack,
} from './film.js';
import {
  CoreValidationError,
  addRationalTime,
  assertHalfOpenInterval,
  assertWithinSourceBounds,
  compareRationalTime,
  createRationalTime,
  rationalTimeToSeconds,
  subtractRationalTime,
} from './timing.js';

export interface CompiledEditResult {
  readonly nextHtml: string;
  readonly shotFiles: Readonly<Record<string, string>>;
  readonly diff: ProposalDiffSummary;
  readonly document: ParsedFilmDocument;
}

interface MutableTrack {
  id: string;
  locked: boolean;
  attrs: Record<string, string | true>;
  clips: ParsedClip[];
}

function findClipLocation(
  tracks: readonly MutableTrack[],
  clipId: string,
): { trackIndex: number; clipIndex: number; track: MutableTrack; clip: ParsedClip } | null {
  for (let t = 0; t < tracks.length; t += 1) {
    const track = tracks[t];
    if (!track) continue;
    for (let c = 0; c < track.clips.length; c += 1) {
      const clip = track.clips[c];
      if (clip && clip.id === clipId) {
        return { trackIndex: t, clipIndex: c, track, clip };
      }
    }
  }
  return null;
}

function assertNotLocked(
  metadata: ProjectMetadata,
  track: MutableTrack,
  clipId: string,
  property: string,
  elementId?: string,
): void {
  if (track.locked) {
    throw new CoreValidationError(
      'LOCKED_PROPERTY',
      `Track "${track.id}" is locked against edits to clip "${clipId}"`,
    );
  }
  for (const lock of metadata.locks) {
    if (lock.clipId !== clipId) continue;
    if (lock.elementId && elementId && lock.elementId !== elementId) continue;
    if (lock.property === '*' || lock.property === property) {
      throw new CoreValidationError(
        'LOCKED_PROPERTY',
        `Property "${property}" on clip "${clipId}" is manually locked`,
      );
    }
  }
}

function resolveAssetForClip(
  metadata: ProjectMetadata,
  clip: ParsedClip,
): MediaAssetRecord | undefined {
  if (clip.tag === 'iframe') return undefined;
  return metadata.assets.find(
    (a) => a.aliasPath === clip.sourcePath || a.locator === clip.sourcePath,
  );
}

function canonicalSortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalSortValue);
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = canonicalSortValue(v);
    }
    return out;
  }
  return value;
}

/** Deterministic canonical JSON serialization used to compute content and proposal hashes. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalSortValue(value));
}

function updateClipRecord(
  clip: ParsedClip,
  patch: Partial<Omit<ParsedClip, 'rawElement'>>,
): ParsedClip {
  const { rawElement: _removed, ...rest } = clip;
  return {
    ...rest,
    ...patch,
  };
}

function applySingleCommand(
  tracks: MutableTrack[],
  metadata: ProjectMetadata,
  cmd: EditCommand,
  shotFiles: Record<string, string>,
  affected: Set<string>,
): void {
  if (cmd.kind === 'trim') {
    const loc = findClipLocation(tracks, cmd.clipId);
    if (!loc) {
      throw new CoreValidationError('MISSING_ASSET', `Unknown clip "${cmd.clipId}"`);
    }
    assertNotLocked(metadata, loc.track, cmd.clipId, 'trim');
    assertHalfOpenInterval(cmd.sourceIn, cmd.sourceOut);
    const asset = resolveAssetForClip(metadata, loc.clip);
    if (loc.clip.tag !== 'iframe') {
      if (!asset) {
        throw new CoreValidationError(
          'MISSING_ASSET',
          `No registered media asset matches clip "${cmd.clipId}" (${loc.clip.sourcePath})`,
        );
      }
      assertWithinSourceBounds(cmd.sourceIn, cmd.sourceOut, asset.duration);
    }
    loc.track.clips[loc.clipIndex] = updateClipRecord(loc.clip, {
      sourceIn: cmd.sourceIn,
      sourceOut: cmd.sourceOut,
    });
    affected.add(cmd.clipId);
    return;
  }

  if (cmd.kind === 'split') {
    const loc = findClipLocation(tracks, cmd.clipId);
    if (!loc) {
      throw new CoreValidationError('MISSING_ASSET', `Unknown clip "${cmd.clipId}"`);
    }
    if (findClipLocation(tracks, cmd.newClipId)) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        `Split target clip id "${cmd.newClipId}" already exists`,
      );
    }
    assertNotLocked(metadata, loc.track, cmd.clipId, 'split');

    const offsetIntoClip = subtractRationalTime(cmd.at, loc.clip.at);
    const clipDuration = subtractRationalTime(loc.clip.sourceOut, loc.clip.sourceIn);
    const zero = createRationalTime('0', cmd.at.rateNumerator, cmd.at.rateDenominator);
    if (
      compareRationalTime(offsetIntoClip, zero) <= 0 ||
      compareRationalTime(offsetIntoClip, clipDuration) >= 0
    ) {
      throw new CoreValidationError(
        'SOURCE_RANGE_OUT_OF_BOUNDS',
        `Split point for clip "${cmd.clipId}" must lie strictly inside active clip span`,
      );
    }

    const splitSourceTime = addRationalTime(loc.clip.sourceIn, offsetIntoClip);
    const firstHalf = updateClipRecord(loc.clip, { sourceOut: splitSourceTime });
    const secondHalf = updateClipRecord(loc.clip, {
      id: cmd.newClipId,
      sourceIn: splitSourceTime,
      at: cmd.at,
    });
    loc.track.clips.splice(loc.clipIndex, 1, firstHalf, secondHalf);
    affected.add(cmd.clipId);
    affected.add(cmd.newClipId);
    return;
  }

  if (cmd.kind === 'move') {
    const loc = findClipLocation(tracks, cmd.clipId);
    if (!loc) {
      throw new CoreValidationError('MISSING_ASSET', `Unknown clip "${cmd.clipId}"`);
    }
    const targetTrack = tracks.find((t) => t.id === cmd.trackId);
    if (!targetTrack) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        `Unknown target track "${cmd.trackId}"`,
      );
    }
    assertNotLocked(metadata, loc.track, cmd.clipId, 'move');
    assertNotLocked(metadata, targetTrack, cmd.clipId, 'move');
    if (rationalTimeToSeconds(cmd.at) < 0) {
      throw new CoreValidationError('SOURCE_RANGE_OUT_OF_BOUNDS', 'Clip position at cannot be < 0');
    }

    const updated = updateClipRecord(loc.clip, { at: cmd.at });
    if (loc.track.id === targetTrack.id) {
      loc.track.clips[loc.clipIndex] = updated;
    } else {
      loc.track.clips.splice(loc.clipIndex, 1);
      targetTrack.clips.push(updated);
    }
    affected.add(cmd.clipId);
    return;
  }

  if (cmd.kind === 'applyTemplate') {
    const targetTrack = tracks.find((t) => t.id === cmd.trackId);
    if (!targetTrack) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        `Unknown target track "${cmd.trackId}"`,
      );
    }
    assertNotLocked(metadata, targetTrack, cmd.clipId, 'applyTemplate');

    const durSec = rationalTimeToSeconds(cmd.duration);
    if (rationalTimeToSeconds(cmd.at) < 0 || durSec <= 0) {
      throw new CoreValidationError(
        'SOURCE_RANGE_OUT_OF_BOUNDS',
        'Template placement requires non-negative at and positive duration',
      );
    }

    const shotRelPath = `shots/${cmd.clipId}.html`;
    shotFiles[shotRelPath] = renderParameterizedTemplate(
      cmd.templateId,
      cmd.version,
      durSec,
      cmd.props,
    );

    const existingIdx = targetTrack.clips.findIndex((c) => c.id === cmd.clipId);
    const clipRecord: ParsedClip = {
      id: cmd.clipId,
      tag: 'iframe',
      src: `${shotRelPath}#t=0,${String(Number(durSec.toFixed(3)))}`,
      sourcePath: shotRelPath,
      sourceIn: createRationalTime('0', cmd.duration.rateNumerator, cmd.duration.rateDenominator),
      sourceOut: cmd.duration,
      at: cmd.at,
      disabled: false,
      attrs: {
        'data-kator-template': cmd.templateId,
        'data-kator-template-version': String(cmd.version),
      },
    };
    if (existingIdx >= 0) {
      targetTrack.clips[existingIdx] = clipRecord;
    } else {
      targetTrack.clips.push(clipRecord);
    }
    affected.add(cmd.clipId);
    return;
  }

  // setOverride
  const loc = findClipLocation(tracks, cmd.clipId);
  if (!loc) {
    throw new CoreValidationError('MISSING_ASSET', `Unknown clip "${cmd.clipId}"`);
  }
  assertNotLocked(metadata, loc.track, cmd.clipId, cmd.property, cmd.elementId);
  if (!/^[a-zA-Z][a-zA-Z0-9-]*$/.test(cmd.property)) {
    throw new CoreValidationError(
      'UNSUPPORTED_MUTATION',
      `Invalid override property name "${cmd.property}"`,
    );
  }
  const attrKey = `data-override-${cmd.elementId}-${cmd.property}`;
  const nextAttrs: Record<string, string | true> = {
    ...loc.clip.attrs,
    [attrKey]: String(cmd.value),
  };
  loc.track.clips[loc.clipIndex] = updateClipRecord(loc.clip, { attrs: nextAttrs });
  affected.add(cmd.clipId);
}

/**
 * Validates and compiles an EditRequest against current canonical film.html and project metadata
 * atomically. Partial batches never produce partial state.
 */
export function validateAndCompileEditBatch(input: {
  readonly html: string;
  readonly metadata: ProjectMetadata;
  readonly currentRevision: string;
  readonly request: EditRequest;
}): CompiledEditResult {
  const { html, metadata, currentRevision, request } = input;
  if (request.projectId !== metadata.projectId) {
    throw new CoreValidationError(
      'UNSUPPORTED_MUTATION',
      `Project id mismatch: expected "${metadata.projectId}", got "${request.projectId}"`,
    );
  }
  if (request.baseRevision !== currentRevision) {
    throw new CoreValidationError(
      'STALE_REVISION',
      `Base revision "${request.baseRevision}" is stale; current revision is "${currentRevision}"`,
    );
  }
  if (request.commands.length === 0) {
    throw new CoreValidationError('UNSUPPORTED_MUTATION', 'EditRequest must contain >=1 command');
  }

  const parsed = parseFilmComposition(html, metadata.defaultTimebase);
  const beforeDuration = computeCompositionDuration(parsed);
  const mutableTracks: MutableTrack[] = parsed.tracks.map((track) => ({
    id: track.id,
    locked: track.locked,
    attrs: { ...track.attrs },
    clips: [...track.clips],
  }));

  const shotFiles: Record<string, string> = {};
  const affected = new Set<string>();
  const diagnostics: DiagnosticEntry[] = [];

  for (const cmd of request.commands) {
    applySingleCommand(mutableTracks, metadata, cmd, shotFiles, affected);
  }

  const nextTracks: ParsedTrack[] = mutableTracks.map((t) => ({
    id: t.id,
    locked: t.locked,
    attrs: t.attrs,
    clips: t.clips,
  }));
  const nextDoc: ParsedFilmDocument = {
    width: parsed.width,
    height: parsed.height,
    timebase: parsed.timebase,
    tracks: nextTracks,
  };

  const afterDuration = computeCompositionDuration(nextDoc);
  const nextHtml = serializeFilmComposition(nextDoc);

  return {
    nextHtml,
    shotFiles,
    document: nextDoc,
    diff: {
      baseRevision: currentRevision,
      affectedClipIds: [...affected],
      beforeDuration,
      afterDuration,
      deltaSeconds: Number(
        (rationalTimeToSeconds(afterDuration) - rationalTimeToSeconds(beforeDuration)).toFixed(6),
      ),
      diagnostics,
    },
  };
}
