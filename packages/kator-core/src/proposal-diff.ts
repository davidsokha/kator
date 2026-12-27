import type {
  CaptionCue,
  EditCommand,
  ProjectMetadata,
  ProposalRecord,
  RationalTime,
  SafeScalar,
  TemplateId,
  TransitionType,
} from '@kator/contracts';
import { validateAndCompileEditBatch } from './commands.js';
import {
  SPEED_ATTR,
  clipSpeed,
  clipTimelineDuration,
  computeCompositionDuration,
  isGroupClip,
  parseFilmComposition,
  type ParsedClip,
  type ParsedFilmDocument,
} from './film.js';
import {
  CAPTION_STYLE_ATTR,
  captionTrackStyle,
  clipToCaptionCue,
  isCaptionClip,
  isCaptionTrack,
} from './captions.js';
import { GROUP_NAME_ATTR, filmGroups, flattenGroups, groupMiddle } from './groups.js';
import {
  KEYFRAMES_ATTR,
  KEYFRAME_PROPERTIES,
  clipKeyframes,
  type KeyframeProperty,
} from './keyframes.js';
import {
  DUCK_ATTR,
  BLEND_ATTR,
  FADES_ATTR,
  FRAMING_ATTR,
  LOOK_ATTR,
  clipBlend,
  clipFades,
  clipLook,
  MASKS_ATTR,
  VOLUME_ATTR,
  clipDuckOthers,
  clipFraming,
  clipMasks,
  clipVolume,
} from './reel.js';
import { SHAPE_ATTR, clipShape } from './shape.js';
import { parseTemplateShot } from './templates.js';
import { transitionAt, transitionFilm, type TransitionFilm } from './transitions.js';
import { CoreValidationError, compareRationalTime, rationalTimeToSeconds } from './timing.js';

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

/** A changed clip setting, in words a person reviewing the proposal can read. */
export interface ProposalSettingChange {
  readonly clipId: string;
  readonly setting:
    | 'group'
    | 'transition'
    | 'framing'
    | 'masks'
    | 'shape'
    | 'volume'
    | 'ducking'
    | 'speed'
    | 'look'
    | 'blend'
    | 'fades'
    | 'keyframes';
  readonly before: string;
  readonly after: string;
}

/** Both cues for an edited caption, one for an added or removed caption. */
export interface ProposalCaptionChange {
  readonly clipId: string;
  readonly before?: CaptionCue | undefined;
  readonly after?: CaptionCue | undefined;
}

export interface ProposalTrackListChange {
  readonly trackId: string;
  readonly kind: 'added' | 'removed' | 'caption_style';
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
  readonly settingChanges: readonly ProposalSettingChange[];
  readonly captionChanges: readonly ProposalCaptionChange[];
  readonly trackListChanges: readonly ProposalTrackListChange[];
  readonly lockConflicts: readonly ProposalLockConflict[];
  readonly validationErrors: readonly string[];
  readonly proposedDocument: ParsedFilmDocument | null;
}

/** Whether review has anything to show. An edit it cannot show is never applied unasked. */
export function hasVisibleChanges(comparison: ProposalComparison): boolean {
  return (
    comparison.stageChange !== null ||
    [
      comparison.addedClips,
      comparison.removedClips,
      comparison.movedClips,
      comparison.trimmedClips,
      comparison.templateChanges,
      comparison.trackChanges,
      comparison.overrideChanges,
      comparison.settingChanges,
      comparison.captionChanges,
      comparison.trackListChanges,
    ].some((changes) => changes.length > 0)
  );
}

interface IndexedClip {
  readonly trackId: string;
  /** With its time on the film's timeline. */
  readonly clip: ParsedClip;
  /** The group it is in, and when it starts there. */
  readonly groupId: string | null;
  readonly ownAt: RationalTime;
}

function indexClips(doc: ParsedFilmDocument): Map<string, IndexedClip> {
  const inGroups = new Map(
    [...filmGroups(doc)].flatMap(([groupId, group]) =>
      group.tracks.flatMap((track) =>
        track.clips.map((clip) => [clip.id, { groupId, ownAt: clip.at }] as const),
      ),
    ),
  );
  return new Map(
    flattenGroups(doc).tracks.flatMap((track) =>
      track.clips.map((clip) => {
        const { groupId, ownAt } = inGroups.get(clip.id) ?? { groupId: null, ownAt: clip.at };
        return [clip.id, { trackId: track.id, clip, groupId, ownAt }] as const;
      }),
    ),
  );
}

/** The film and the contents of each group, as places where one clip can follow another. */
function transitionFilms(doc: ParsedFilmDocument, metadata: ProjectMetadata) {
  const films = new Map<string | null, TransitionFilm>([[null, transitionFilm(doc, metadata)]]);
  for (const { id, tracks } of doc.groups ?? []) {
    films.set(id, transitionFilm({ ...doc, tracks }, metadata));
  }
  return films;
}

function toClipSummary(trackId: string, clip: ParsedClip): ProposalClipSummary {
  const tpl = clip.attrs['data-kator-template'];
  return {
    clipId: clip.id,
    trackId,
    tag: clip.tag,
    sourcePath: clip.sourcePath,
    at: clip.at,
    duration: clipTimelineDuration(clip),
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

function diffCaptions(
  before: ParsedFilmDocument,
  after: ParsedFilmDocument,
): ProposalCaptionChange[] {
  const cuesOf = (doc: ParsedFilmDocument) =>
    new Map(
      doc.tracks.flatMap((track) =>
        track.clips.filter(isCaptionClip).map((clip) => [clip.id, clipToCaptionCue(clip)] as const),
      ),
    );
  const old = cuesOf(before);
  const next = cuesOf(after);
  const changes: ProposalCaptionChange[] = [];
  for (const [clipId, cue] of next) {
    const prev = old.get(clipId);
    if (!prev) changes.push({ clipId, after: cue });
    else if (
      prev.text !== cue.text ||
      prev.startMs !== cue.startMs ||
      prev.endMs !== cue.endMs ||
      prev.originalText !== cue.originalText ||
      prev.translatedText !== cue.translatedText ||
      prev.speaker !== cue.speaker
    ) {
      changes.push({ clipId, before: prev, after: cue });
    }
  }
  for (const [clipId, cue] of old) if (!next.has(clipId)) changes.push({ clipId, before: cue });
  const start = (c: ProposalCaptionChange) => (c.after ?? c.before)!.startMs;
  return changes.sort((a, b) => start(a) - start(b));
}

function diffTrackList(
  before: ParsedFilmDocument,
  after: ParsedFilmDocument,
): ProposalTrackListChange[] {
  const old = new Map(flattenGroups(before).tracks.map((t) => [t.id, t]));
  const next = new Map(flattenGroups(after).tracks.map((t) => [t.id, t]));
  const changes: ProposalTrackListChange[] = [];
  for (const [trackId, track] of next) {
    const prev = old.get(trackId);
    if (!prev) changes.push({ trackId, kind: 'added' });
    else if (
      isCaptionTrack(track) &&
      prev.attrs[CAPTION_STYLE_ATTR] !== track.attrs[CAPTION_STYLE_ATTR] &&
      JSON.stringify(captionTrackStyle(prev)) !== JSON.stringify(captionTrackStyle(track))
    ) {
      changes.push({ trackId, kind: 'caption_style' });
    }
  }
  for (const trackId of old.keys())
    if (!next.has(trackId)) changes.push({ trackId, kind: 'removed' });
  return changes;
}

const percent = (value: number) => `${String(Math.round(value * 100))}%`;

function describeFraming(clip: ParsedClip): string {
  const framing = clipFraming(clip);
  if (!framing) return 'Fit';
  const parts = [framing.mode === 'fill' ? 'Fill' : 'Fit'];
  if (framing.zoom !== 1) parts.push(`zoom ${percent(framing.zoom)}`);
  if (framing.x !== 0 || framing.y !== 0) {
    parts.push(`moved ${percent(framing.x)} × ${percent(framing.y)}`);
  }
  if (framing.crop) {
    const { top, right, bottom, left } = framing.crop;
    parts.push(`cropped ${[top, right, bottom, left].map(percent).join(' ')}`);
  }
  if (framing.angle) parts.push(`turned ${String(framing.angle)}°`);
  return parts.join(', ');
}

function describeLook(clip: ParsedClip): string {
  const look = clipLook(clip);
  if (!look) return 'As recorded';
  const parts: string[] = [];
  if (look.rotate) parts.push(`rotated ${String(look.rotate)}°`);
  if (look.flipX) parts.push('flipped left–right');
  if (look.flipY) parts.push('flipped up–down');
  if (look.opacity !== 100) parts.push(`opacity ${String(look.opacity)}%`);
  for (const key of ['brightness', 'contrast', 'saturation'] as const) {
    if (look[key]) parts.push(`${key} ${look[key] > 0 ? '+' : ''}${String(look[key])}`);
  }
  return parts.join(', ');
}

function describeBlend(clip: ParsedClip): string {
  const blend = clipBlend(clip);
  return blend ? `${blend[0]!.toUpperCase()}${blend.slice(1)}` : 'Normal';
}

function describeFades(clip: ParsedClip): string {
  const fades = clipFades(clip);
  return fades ? `In ${String(fades.inMs / 1000)} s, out ${String(fades.outMs / 1000)} s` : 'None';
}

/** What each setting does over the clip, such as "zoom 100% → 120%". */
function describeKeyframes(clip: ParsedClip): string {
  const keyframes = clipKeyframes(clip);
  const names = {
    x: 'across',
    y: 'down',
    shapeX: 'mask across',
    shapeY: 'mask down',
    shapeWidth: 'mask width',
    shapeHeight: 'mask height',
    shapeAngle: 'mask angle',
    shapeOpen: 'mask open',
  } as Partial<Record<KeyframeProperty, string>>;
  const show = (key: KeyframeProperty, value: number) =>
    key === 'angle' || key === 'shapeAngle'
      ? `${String(value)}°`
      : key === 'opacity' || key === 'volume' || key === 'shapeOpen'
        ? `${String(value)}%`
        : percent(value);
  const parts = KEYFRAME_PROPERTIES.flatMap((key) => {
    const values = keyframes.flatMap((item) => {
      const value = item[key];
      return value === undefined ? [] : [show(key, value)];
    });
    if (!values.length) return [];
    const shown = values.length > 4 ? [...values.slice(0, 3), '…', values.at(-1)!] : values;
    return [`${names[key] ?? key} ${shown.join(' → ')}`];
  });
  return parts.join(', ') || 'None';
}

function describeShape(clip: ParsedClip): string {
  const shape = clipShape(clip);
  if (!shape) return 'None';
  const { kind, text, width, height, x, y, angle, round, feather, invert, open } = shape;
  const equal = height === undefined;
  const parts = [
    kind === 'text'
      ? `Text “${(text ?? '').replaceAll('\n', ' ')}”`
      : kind === 'ellipse'
        ? equal
          ? 'Circle'
          : 'Ellipse'
        : equal
          ? 'Square'
          : 'Rectangle',
    equal ? `${percent(width)} wide` : `${percent(width)} × ${percent(height)}`,
    `at ${percent(x)} × ${percent(y)}`,
  ];
  if (angle) parts.push(`turned ${String(angle)}°`);
  if (round) parts.push(`round ${String(round)}%`);
  if (feather) parts.push(`soft ${String(feather)}%`);
  if (invert) parts.push('hides the inside');
  if (open) parts.push(`shows ${String(open)}% of the rest`);
  return parts.join(', ');
}

function describeMasks(clip: ParsedClip): string {
  const masks = clipMasks(clip);
  return masks.length
    ? masks.map((m) => (m.mode === 'blur' ? 'Blur' : 'Solid')).join(' + ')
    : 'None';
}

function diffSettings(before: ParsedClip | undefined, after: ParsedClip): ProposalSettingChange[] {
  const describe = {
    framing: { attr: FRAMING_ATTR, text: describeFraming, initial: 'Fit' },
    keyframes: { attr: KEYFRAMES_ATTR, text: describeKeyframes, initial: 'None' },
    shape: { attr: SHAPE_ATTR, text: describeShape, initial: 'None' },
    masks: { attr: MASKS_ATTR, text: describeMasks, initial: 'None' },
    look: { attr: LOOK_ATTR, text: describeLook, initial: 'As recorded' },
    blend: { attr: BLEND_ATTR, text: describeBlend, initial: 'Normal' },
    fades: { attr: FADES_ATTR, text: describeFades, initial: 'None' },
    volume: {
      attr: VOLUME_ATTR,
      text: (clip: ParsedClip) => `${String(clipVolume(clip))}%`,
      initial: '100%',
    },
    ducking: {
      attr: DUCK_ATTR,
      text: (clip: ParsedClip) => {
        const duck = clipDuckOthers(clip);
        return duck === null ? 'Off' : `Others at ${String(duck)}%`;
      },
      initial: 'Off',
    },
    speed: {
      attr: SPEED_ATTR,
      text: (clip: ParsedClip) => `${String(Number((clipSpeed(clip) * 100).toFixed(2)))}%`,
      initial: '100%',
    },
  } as const;
  return Object.entries(describe).flatMap(([setting, { attr, text, initial }]) =>
    before?.attrs[attr] === after.attrs[attr]
      ? []
      : [
          {
            clipId: after.id,
            setting: setting as ProposalSettingChange['setting'],
            before: before ? text(before) : initial,
            after: text(after),
          },
        ],
  );
}

const TRANSITION_NAMES: Readonly<Record<TransitionType, string>> = {
  dissolve: 'Dissolve',
  fade_black: 'Fade through black',
  slide: 'Slide',
  push: 'Push',
  wipe: 'Wipe',
  circle: 'Circle',
  zoom: 'Zoom',
};

function describeGroup(doc: ParsedFilmDocument, clip: ParsedClip): string {
  const pieces = (filmGroups(doc).get(clip.id)?.tracks ?? []).flatMap((track) => track.clips);
  const { x, y } = groupMiddle(clip);
  const name = clip.attrs[GROUP_NAME_ATTR];
  return [
    ...(typeof name === 'string' ? [`“${name}”`] : []),
    `${String(pieces.length)} ${pieces.length === 1 ? 'piece' : 'pieces'}`,
    ...(x === 0.5 && y === 0.5 ? [] : [`around ${percent(x)} × ${percent(y)}`]),
  ].join(', ');
}

/** What is between a clip and the one before it, in words. */
function describeTransition(film: TransitionFilm | undefined, clipId: string): string {
  const transition = film && transitionAt(film, clipId)?.transition;
  if (!transition) return 'None';
  const { type, from, durationMs } = transition;
  return `${TRANSITION_NAMES[type]}${from ? ` from the ${from}` : ''}, ${String(Number((durationMs / 1000).toFixed(2)))} s`;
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
  const { tracks } = flattenGroups(doc);
  for (const track of tracks) {
    for (const clip of track.clips) {
      clipTrack.set(clip.id, { locked: track.locked, id: track.id });
    }
  }
  const trackById = new Map(tracks.map((t) => [t.id, t]));

  for (const cmd of commands) {
    if (
      cmd.kind === 'setStage' ||
      cmd.kind === 'setMarkers' ||
      cmd.kind === 'removeMarker' ||
      cmd.kind === 'removeMarkers'
    )
      continue;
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
    if ('clipIds' in cmd) {
      for (const clipId of cmd.clipIds) {
        const tr = clipTrack.get(clipId);
        if (tr?.locked) {
          add({ clipId, trackId: tr.id, reason: `Track "${tr.id}" is locked` });
        }
        const property = cmd.kind === 'setLink' ? cmd.kind : 'move';
        for (const lock of metadata.locks) {
          if (lock.clipId !== clipId || (lock.property !== '*' && lock.property !== property)) {
            continue;
          }
          add({
            clipId,
            property: lock.property,
            reason: `Property "${lock.property}" on clip "${clipId}" is manually locked`,
          });
        }
      }
      continue;
    }
    if (cmd.kind === 'ungroup' || cmd.kind === 'nameGroup') {
      const tr = clipTrack.get(cmd.groupId);
      if (tr?.locked) {
        add({ clipId: cmd.groupId, trackId: tr.id, reason: `Track "${tr.id}" is locked` });
      }
      continue;
    }
    if (!('clipId' in cmd)) {
      const tr = trackById.get(cmd.trackId);
      if (tr?.locked) {
        add({ clipId: tr.id, trackId: tr.id, reason: `Track "${tr.id}" is locked` });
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
  /** The project's shot files. Without them the edit can come out unlike the one that is saved. */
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
      settingChanges: [],
      captionChanges: [],
      trackListChanges: [],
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
      readShot: (sourcePath) => baseShotFiles[sourcePath],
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
  const ownTracks = (doc: ParsedFilmDocument) => [
    ...doc.tracks,
    ...(doc.groups ?? []).flatMap((group) => group.tracks),
  ];
  const baseTracksById = new Map(ownTracks(baseDoc).map((t) => [t.id, t]));
  for (const nextTrack of ownTracks(proposedDoc)) {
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
  const [baseFilm, nextFilm] = [
    transitionFilms(baseDoc, metadata),
    transitionFilms(proposedDoc, metadata),
  ];

  const addedClips: ProposalClipSummary[] = [];
  const removedClips: ProposalClipSummary[] = [];
  const movedClips: ProposalMovedClip[] = [];
  const trimmedClips: ProposalTrimmedClip[] = [];
  const templateChanges: ProposalTemplateChange[] = [];
  const overrideChanges: ProposalOverrideChange[] = [];
  const settingChanges: ProposalSettingChange[] = [];
  const captionChanges = diffCaptions(baseDoc, proposedDoc);
  const trackListChanges = diffTrackList(baseDoc, proposedDoc);

  for (const [clipId, nextEntry] of nextMap) {
    if (isCaptionClip(nextEntry.clip)) continue;
    const baseEntry = baseMap.get(clipId);
    // Named first; the settings it is made of follow.
    const before = describeTransition(baseFilm.get(baseEntry?.groupId ?? null), clipId);
    const after = describeTransition(nextFilm.get(nextEntry.groupId), clipId);
    if (before !== after) {
      settingChanges.push({ clipId, setting: 'transition', before, after });
    }
    if (isGroupClip(nextEntry.clip)) {
      const was = baseEntry ? describeGroup(baseDoc, baseEntry.clip) : 'None';
      const is = describeGroup(proposedDoc, nextEntry.clip);
      if (was !== is) settingChanges.push({ clipId, setting: 'group', before: was, after: is });
    }
    settingChanges.push(...diffSettings(baseEntry?.clip, nextEntry.clip));
    if (!baseEntry) {
      const summary = toClipSummary(nextEntry.trackId, nextEntry.clip);
      addedClips.push(summary);
      if (nextEntry.clip.tag === 'iframe' && !isGroupClip(nextEntry.clip)) {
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

    // The pieces of a group that is moved stay where they are in it.
    const sameGroup = baseEntry.groupId === nextEntry.groupId;
    if (
      baseEntry.trackId !== nextEntry.trackId ||
      (sameGroup
        ? compareRationalTime(baseEntry.ownAt, nextEntry.ownAt) !== 0
        : compareRationalTime(baseEntry.clip.at, nextEntry.clip.at) !== 0)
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
    if (nextMap.has(clipId) || isCaptionClip(baseEntry.clip)) continue;
    const summary = toClipSummary(baseEntry.trackId, baseEntry.clip);
    removedClips.push(summary);
    if (baseEntry.clip.tag === 'iframe' && !isGroupClip(baseEntry.clip)) {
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
      settingChanges,
      captionChanges,
      trackListChanges,
      lockConflicts,
      validationErrors: [],
      proposedDocument: proposedDoc,
    },
  };
}
