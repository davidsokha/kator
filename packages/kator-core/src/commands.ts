import { MAX_EDIT_COMMANDS } from '@kator/contracts';
import type {
  ClipLook,
  DiagnosticEntry,
  EditCommand,
  EditRequest,
  MediaAssetRecord,
  ProjectMetadata,
  ProposalDiffSummary,
  RationalTime,
  SafeScalar,
  TemplateId,
  TimelineMarker,
} from '@kator/contracts';
import { assertAgentCommand } from './agent-commands.js';
import {
  CAPTION_STYLE_ATTR,
  DEFAULT_CAPTION_STYLE,
  MAX_CAPTION_CUES,
  MIN_CAPTION_CARD_CONTRAST,
  captionCardContrast,
  captionCueToClip,
  clipToCaptionCue as captionOf,
  isCaptionClip,
  isCaptionTrack,
  validateCaptionCue,
  validateCaptionCues,
  validateCaptionStyle,
} from './captions.js';
import {
  KEYFRAMES_ATTR,
  KEYFRAME_PROPERTIES,
  keyframesFromClipStart,
  validateKeyframes,
  type KeyframeProperty,
} from './keyframes.js';
import { EMBEDDED_AUDIO_ATTR, LINK_ATTR, linkedCommands } from './links.js';
import { MAX_MARKERS, sortMarkers, validateMarkerName } from './markers.js';
import {
  MAX_TRACKS,
  dropEmptyGroups,
  fitGroup,
  groupPlace,
  makeGroup,
  scopedCommands,
  scopesOf,
  ungroup,
  type MutableFilm,
  type MutableTrack,
} from './group-edits.js';
import {
  GROUP_NAME_ATTR,
  contentsEnd,
  middleOfBoxes,
  validateGroupMiddle,
  validateGroupName,
} from './groups.js';
import { inferMediaKind, inferTrackKind } from './media-kind.js';
import {
  MOTION_ATTR,
  planMotionSequence,
  serializeClipMotionSequence,
  validateClipMotionSequence,
} from './motion-sequence.js';
import {
  DEFAULT_LOOK,
  DUCK_ATTR,
  BLEND_ATTR,
  FADES_ATTR,
  FRAMING_ATTR,
  LOOK_ATTR,
  clipFades,
  validateBlend,
  validateFades,
  validateLook,
  MASKS_ATTR,
  VOLUME_ATTR,
  applyFramingEdit,
  clipFraming,
  validateFramingEdit,
  validateMasks,
  VOLUME_MAX,
  validatePercent,
} from './reel.js';
import { SHAPE_ATTR, validateShape } from './shape.js';
import { propsFrom, restingBox, type PropsOf, type ReadShot } from './title-props.js';
import { planBlending, planTransition, transitionFilm, validateTransition } from './transitions.js';
import {
  TEMPLATE_DURATION_ATTR,
  templateDurationSeconds,
  TEMPLATE_IDS,
  layoutTemplate,
  normalizeTemplateProps,
  renderTemplateShot,
} from './templates.js';
import {
  SPEED_ATTR,
  SPEED_DURATION_ATTR,
  clipSpeed,
  clipTimelineDuration,
  computeCompositionDuration,
  isGroupClip,
  parseFilmComposition,
  reconstructRationalSeconds,
  serializeFilmComposition,
  sourceTimeAtOffset,
  speedDuration,
  validateSpeed,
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
  formatMediaFragmentSeconds,
  rationalTimeToSeconds,
  subtractRationalTime,
} from './timing.js';

export interface CompiledEditResult {
  readonly nextHtml: string;
  readonly shotFiles: Readonly<Record<string, string>>;
  readonly diff: ProposalDiffSummary;
  readonly document: ParsedFilmDocument;
}

const SAFE_IDENTIFIER_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const HEADER_TOKEN_RE = /^[^\r\n\0]{1,128}$/;
const OVERRIDE_PROPERTY_RE = /^[a-zA-Z][a-zA-Z0-9-]{0,63}$/;
const TEMPLATE_PROP_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/;
const RATIONAL_TICKS_STR_RE = /^-?\d{1,40}$/;
const UNSAFE_SCALAR_MARKUP_RE = /<script\b|javascript:|on[a-z]+\s*=|<iframe\b|<object\b/i;
const VALID_TEMPLATE_IDS = new Set<TemplateId>(TEMPLATE_IDS);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function assertExactKeys(
  record: Record<string, unknown>,
  requiredKeys: readonly string[],
  label: string,
  optionalKeys: readonly string[] = [],
): void {
  const keys = Object.keys(record);
  const allowed = new Set([...requiredKeys, ...optionalKeys]);
  for (const key of keys) {
    if (!allowed.has(key) || key === '__proto__' || key === 'constructor' || key === 'prototype') {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        `Unexpected property "${key}" in ${label}`,
      );
    }
  }
  for (const req of requiredKeys) {
    if (!Object.prototype.hasOwnProperty.call(record, req)) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        `Missing required property "${req}" in ${label}`,
      );
    }
  }
}

function assertSafeIdentifier(value: unknown, label: string): string {
  if (typeof value !== 'string' || !SAFE_IDENTIFIER_RE.test(value)) {
    throw new CoreValidationError(
      'UNSUPPORTED_MUTATION',
      `Invalid identifier for ${label}: must match ${SAFE_IDENTIFIER_RE.source}`,
    );
  }
  return value;
}

/** Upper bound for a list of clip IDs in one command; a ripple can touch a whole timeline. */
const MAX_COMMAND_CLIP_IDS = 5000;

function validateClipIdList(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_COMMAND_CLIP_IDS) {
    throw new CoreValidationError(
      'UNSUPPORTED_MUTATION',
      `${label} must list between 1 and ${String(MAX_COMMAND_CLIP_IDS)} clips`,
    );
  }
  const ids = value.map((id: unknown) => assertSafeIdentifier(id, label));
  if (new Set(ids).size !== ids.length) {
    throw new CoreValidationError('UNSUPPORTED_MUTATION', `${label} names a clip twice`);
  }
  return ids;
}

function assertBoundedToken(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim() || !HEADER_TOKEN_RE.test(value)) {
    throw new CoreValidationError('UNSUPPORTED_MUTATION', `Invalid non-empty token for ${label}`);
  }
  return value;
}

function validateSafeScalarValue(
  value: unknown,
  label: string,
  errorCode: 'UNSUPPORTED_MUTATION' | 'TEMPLATE_PROPS_INVALID',
): SafeScalar {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new CoreValidationError(errorCode, `${label} number must be finite`);
    }
    return value;
  }
  if (typeof value === 'string') {
    if (value.length > 512) {
      throw new CoreValidationError(errorCode, `${label} string exceeds 512 characters`);
    }
    if (UNSAFE_SCALAR_MARKUP_RE.test(value)) {
      throw new CoreValidationError(
        errorCode,
        `Rejected unsafe markup or script expression in ${label}`,
      );
    }
    return value;
  }
  throw new CoreValidationError(errorCode, `${label} must be a string, finite number, or boolean`);
}

function validateRationalTimeField(value: unknown, label: string): RationalTime {
  if (!isPlainRecord(value)) {
    throw new CoreValidationError('INVALID_TIME_BASE', `${label} must be a RationalTime object`);
  }
  assertExactKeys(value, ['ticks', 'rateNumerator', 'rateDenominator'], label);
  const rawTicks = value['ticks'];
  if (typeof rawTicks !== 'string' || !RATIONAL_TICKS_STR_RE.test(rawTicks) || rawTicks === '-0') {
    throw new CoreValidationError(
      'INVALID_TIME_BASE',
      `${label}.ticks must be a canonical integer string`,
    );
  }
  return createRationalTime(
    rawTicks,
    value['rateNumerator'] as number,
    value['rateDenominator'] as number,
  );
}

/** Smallest and largest stage side in pixels. 7680 covers 8K UHD in either orientation. */
export const STAGE_SIDE_MIN = 16;
export const STAGE_SIDE_MAX = 7680;

/** Rounds a footage size to the nearest stage side the server accepts (even, within limits). */
export function toStageSide(pixels: number): number {
  const even = Math.round(pixels / 2) * 2;
  return Math.min(STAGE_SIDE_MAX, Math.max(STAGE_SIDE_MIN, even));
}

function validateStageSide(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new CoreValidationError(
      'UNSUPPORTED_MUTATION',
      `${label} must be a whole number of pixels`,
    );
  }
  if (value < STAGE_SIDE_MIN || value > STAGE_SIDE_MAX) {
    throw new CoreValidationError(
      'UNSUPPORTED_MUTATION',
      `${label} must be between ${String(STAGE_SIDE_MIN)} and ${String(STAGE_SIDE_MAX)} pixels`,
    );
  }
  // Common H.264/H.265 MP4 output uses 4:2:0 chroma, which needs even frame sides.
  if (value % 2 !== 0) {
    throw new CoreValidationError('UNSUPPORTED_MUTATION', `${label} must be an even number`);
  }
  return value;
}

function validateMarker(raw: unknown): TimelineMarker {
  if (!isPlainRecord(raw)) {
    throw new CoreValidationError('UNSUPPORTED_MUTATION', 'A marker must be an object');
  }
  assertExactKeys(raw, ['markerId', 'at', 'name'], 'marker');
  const at = validateRationalTimeField(raw['at'], 'marker.at');
  if (rationalTimeToSeconds(at) < 0) {
    throw new CoreValidationError('SOURCE_RANGE_OUT_OF_BOUNDS', 'A marker cannot be before zero');
  }
  return {
    markerId: assertSafeIdentifier(raw['markerId'], 'marker.markerId'),
    at,
    name: validateMarkerName(raw['name']),
  };
}

/** Validates a single discriminated EditCommand at runtime before staging or execution. */
export function validateEditCommand(raw: unknown): EditCommand {
  if (!isPlainRecord(raw)) {
    throw new CoreValidationError('UNSUPPORTED_MUTATION', 'EditCommand must be a plain object');
  }
  const kind = raw['kind'];
  if (kind === 'removeClip') {
    assertExactKeys(raw, ['kind', 'clipId'], 'removeClip command');
    return { kind, clipId: assertSafeIdentifier(raw['clipId'], 'removeClip.clipId') };
  }
  if (kind === 'insertClip') {
    assertExactKeys(
      raw,
      ['kind', 'clipId', 'mediaId', 'trackId', 'at', 'sourceIn', 'sourceOut'],
      'insertClip command',
      ['linkId', 'embeddedAudio', 'motion'],
    );
    const clipId = assertSafeIdentifier(raw['clipId'], 'insertClip.clipId');
    const mediaId = assertBoundedToken(raw['mediaId'], 'insertClip.mediaId');
    const trackId = assertBoundedToken(raw['trackId'], 'insertClip.trackId');
    const at = validateRationalTimeField(raw['at'], 'insertClip.at');
    const sourceIn = validateRationalTimeField(raw['sourceIn'], 'insertClip.sourceIn');
    const sourceOut = validateRationalTimeField(raw['sourceOut'], 'insertClip.sourceOut');
    assertHalfOpenInterval(sourceIn, sourceOut);
    if (rationalTimeToSeconds(at) < 0)
      throw new CoreValidationError(
        'SOURCE_RANGE_OUT_OF_BOUNDS',
        'Insertion position cannot be negative',
      );
    const embeddedAudio = raw['embeddedAudio'];
    if (embeddedAudio !== undefined && embeddedAudio !== false) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        'insertClip.embeddedAudio can only be false',
      );
    }
    return {
      kind,
      clipId,
      mediaId,
      trackId,
      at,
      sourceIn,
      sourceOut,
      ...(raw['linkId'] === undefined
        ? {}
        : { linkId: assertSafeIdentifier(raw['linkId'], 'insertClip.linkId') }),
      ...(embeddedAudio === false ? { embeddedAudio } : {}),
      ...(raw['motion'] === undefined ? {} : { motion: validateClipMotionSequence(raw['motion']) }),
    };
  }
  if (kind === 'trim') {
    assertExactKeys(raw, ['kind', 'clipId', 'sourceIn', 'sourceOut'], 'trim command');
    const clipId = assertSafeIdentifier(raw['clipId'], 'trim.clipId');
    const sourceIn = validateRationalTimeField(raw['sourceIn'], 'trim.sourceIn');
    const sourceOut = validateRationalTimeField(raw['sourceOut'], 'trim.sourceOut');
    assertHalfOpenInterval(sourceIn, sourceOut);
    return { kind: 'trim', clipId, sourceIn, sourceOut };
  }
  if (kind === 'split') {
    assertExactKeys(raw, ['kind', 'clipId', 'at', 'newClipId'], 'split command');
    const clipId = assertSafeIdentifier(raw['clipId'], 'split.clipId');
    const newClipId = assertSafeIdentifier(raw['newClipId'], 'split.newClipId');
    if (newClipId === clipId) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        'split.newClipId must differ from split.clipId',
      );
    }
    const at = validateRationalTimeField(raw['at'], 'split.at');
    if (rationalTimeToSeconds(at) < 0) {
      throw new CoreValidationError('SOURCE_RANGE_OUT_OF_BOUNDS', 'split.at cannot be negative');
    }
    return { kind: 'split', clipId, at, newClipId };
  }
  if (kind === 'join') {
    assertExactKeys(raw, ['kind', 'clipId', 'nextClipId'], 'join command');
    const clipId = assertSafeIdentifier(raw['clipId'], 'join.clipId');
    const nextClipId = assertSafeIdentifier(raw['nextClipId'], 'join.nextClipId');
    if (nextClipId === clipId) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        'join.nextClipId must differ from join.clipId',
      );
    }
    return { kind: 'join', clipId, nextClipId };
  }
  if (kind === 'move') {
    assertExactKeys(raw, ['kind', 'clipId', 'trackId', 'at'], 'move command');
    const clipId = assertSafeIdentifier(raw['clipId'], 'move.clipId');
    const trackId = assertSafeIdentifier(raw['trackId'], 'move.trackId');
    const at = validateRationalTimeField(raw['at'], 'move.at');
    if (rationalTimeToSeconds(at) < 0) {
      throw new CoreValidationError('SOURCE_RANGE_OUT_OF_BOUNDS', 'move.at cannot be negative');
    }
    return { kind: 'move', clipId, trackId, at };
  }
  if (kind === 'applyTemplate') {
    assertExactKeys(
      raw,
      ['kind', 'clipId', 'trackId', 'at', 'duration', 'templateId', 'version', 'props'],
      'applyTemplate command',
    );
    const clipId = assertSafeIdentifier(raw['clipId'], 'applyTemplate.clipId');
    const trackId = assertSafeIdentifier(raw['trackId'], 'applyTemplate.trackId');
    const at = validateRationalTimeField(raw['at'], 'applyTemplate.at');
    const duration = validateRationalTimeField(raw['duration'], 'applyTemplate.duration');
    if (rationalTimeToSeconds(at) < 0 || rationalTimeToSeconds(duration) <= 0) {
      throw new CoreValidationError(
        'SOURCE_RANGE_OUT_OF_BOUNDS',
        'applyTemplate requires non-negative at and positive duration',
      );
    }
    const rawTemplateId = raw['templateId'];
    if (typeof rawTemplateId !== 'string' || !VALID_TEMPLATE_IDS.has(rawTemplateId as TemplateId)) {
      throw new CoreValidationError(
        'TEMPLATE_PROPS_INVALID',
        `Unsupported templateId "${String(rawTemplateId)}"`,
      );
    }
    const version = raw['version'];
    if (typeof version !== 'number' || !Number.isInteger(version) || version !== 1) {
      throw new CoreValidationError(
        'TEMPLATE_PROPS_INVALID',
        `Unsupported template version "${String(version)}"`,
      );
    }
    const rawProps = raw['props'];
    if (!isPlainRecord(rawProps)) {
      throw new CoreValidationError(
        'TEMPLATE_PROPS_INVALID',
        'applyTemplate.props must be an object',
      );
    }
    const propKeys = Object.keys(rawProps);
    if (propKeys.length > 16) {
      throw new CoreValidationError(
        'TEMPLATE_PROPS_INVALID',
        'applyTemplate.props exceeds 16 keys',
      );
    }
    const props: Record<string, SafeScalar> = {};
    for (const key of propKeys) {
      if (!TEMPLATE_PROP_KEY_RE.test(key)) {
        throw new CoreValidationError(
          'TEMPLATE_PROPS_INVALID',
          `Invalid template prop key "${key}"`,
        );
      }
      props[key] = validateSafeScalarValue(
        rawProps[key],
        `template prop "${key}"`,
        'TEMPLATE_PROPS_INVALID',
      );
    }
    // Per-template schema: known keys, lengths and characters the template font can draw.
    normalizeTemplateProps(rawTemplateId as TemplateId, version, props);
    return {
      kind: 'applyTemplate',
      clipId,
      trackId,
      at,
      duration,
      templateId: rawTemplateId as TemplateId,
      version,
      props,
    };
  }
  if (kind === 'setStage') {
    assertExactKeys(raw, ['kind', 'width', 'height'], 'setStage command');
    const width = validateStageSide(raw['width'], 'setStage.width');
    const height = validateStageSide(raw['height'], 'setStage.height');
    return { kind: 'setStage', width, height };
  }
  if (kind === 'setTrack') {
    for (const key of Object.keys(raw)) {
      if (!['kind', 'trackId', 'locked', 'muted', 'hidden'].includes(key)) {
        throw new CoreValidationError(
          'UNSUPPORTED_MUTATION',
          `Unexpected property "${key}" in setTrack command`,
        );
      }
    }
    const trackId = assertBoundedToken(raw['trackId'], 'setTrack.trackId');
    const out: {
      kind: 'setTrack';
      trackId: string;
      locked?: boolean;
      muted?: boolean;
      hidden?: boolean;
    } = {
      kind: 'setTrack',
      trackId,
    };
    for (const flag of ['locked', 'muted', 'hidden'] as const) {
      const value = raw[flag];
      if (value === undefined) continue;
      if (typeof value !== 'boolean') {
        throw new CoreValidationError('UNSUPPORTED_MUTATION', `setTrack.${flag} must be a boolean`);
      }
      out[flag] = value;
    }
    if (out.locked === undefined && out.muted === undefined && out.hidden === undefined) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        'setTrack must change at least one of locked, muted or hidden',
      );
    }
    return out;
  }
  if (kind === 'setOverride') {
    assertExactKeys(
      raw,
      ['kind', 'clipId', 'elementId', 'property', 'value'],
      'setOverride command',
    );
    const clipId = assertSafeIdentifier(raw['clipId'], 'setOverride.clipId');
    const elementId = assertSafeIdentifier(raw['elementId'], 'setOverride.elementId');
    const property = raw['property'];
    if (typeof property !== 'string' || !OVERRIDE_PROPERTY_RE.test(property)) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        `Invalid override property name "${String(property)}"`,
      );
    }
    const value = validateSafeScalarValue(
      raw['value'],
      `override "${property}"`,
      'UNSUPPORTED_MUTATION',
    );
    return { kind: 'setOverride', clipId, elementId, property, value };
  }
  if (kind === 'setMarkers') {
    assertExactKeys(raw, ['kind', 'markers'], 'setMarkers command');
    const markers = raw['markers'];
    if (!Array.isArray(markers) || !markers.length || markers.length > MAX_MARKERS) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        `setMarkers must list between 1 and ${String(MAX_MARKERS)} markers`,
      );
    }
    return { kind, markers: markers.map(validateMarker) };
  }
  if (kind === 'removeMarker') {
    assertExactKeys(raw, ['kind', 'markerId'], 'removeMarker command');
    return { kind, markerId: assertSafeIdentifier(raw['markerId'], 'removeMarker.markerId') };
  }
  if (kind === 'removeMarkers') {
    assertExactKeys(raw, ['kind', 'markerIds'], 'removeMarkers command');
    const ids = raw['markerIds'];
    if (!Array.isArray(ids) || !ids.length || ids.length > MAX_MARKERS) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        `removeMarkers must list between 1 and ${String(MAX_MARKERS)} markers`,
      );
    }
    return {
      kind,
      markerIds: ids.map((id) => assertSafeIdentifier(id, 'removeMarkers.markerIds')),
    };
  }
  if (kind === 'addTrack') {
    assertExactKeys(raw, ['kind', 'trackId', 'trackKind'], 'addTrack command', [
      'groupId',
      'above',
    ]);
    const trackId = assertSafeIdentifier(raw['trackId'], 'addTrack.trackId');
    const trackKind = raw['trackKind'];
    if (
      trackKind !== 'video' &&
      trackKind !== 'audio' &&
      trackKind !== 'overlay' &&
      trackKind !== 'captions'
    ) {
      throw new CoreValidationError('UNSUPPORTED_MUTATION', 'addTrack.trackKind is not supported');
    }
    // A track's kind is read from its ID everywhere, so the ID must say the same thing.
    if (inferTrackKind(trackId) !== (trackKind === 'captions' ? 'overlay' : trackKind)) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        `Track id "${trackId}" does not name a ${trackKind} track (use v2, a2, t1 or t-captions)`,
      );
    }
    const place =
      raw['above'] === undefined
        ? {}
        : { above: assertSafeIdentifier(raw['above'], 'addTrack.above') };
    if (raw['groupId'] === undefined) return { kind, trackId, trackKind, ...place };
    if (trackKind === 'captions') {
      throw new CoreValidationError('UNSUPPORTED_MUTATION', 'A group cannot hold subtitles');
    }
    const groupId = assertSafeIdentifier(raw['groupId'], 'addTrack.groupId');
    return { kind, trackId, trackKind, groupId, ...place };
  }
  if (kind === 'makeGroup') {
    assertExactKeys(raw, ['kind', 'groupId', 'clipIds'], 'makeGroup command', [
      'name',
      'middle',
      'trackId',
    ]);
    return {
      kind,
      groupId: assertSafeIdentifier(raw['groupId'], 'makeGroup.groupId'),
      clipIds: validateClipIdList(raw['clipIds'], 'makeGroup.clipIds'),
      ...(raw['name'] === undefined ? {} : { name: validateGroupName(raw['name']) }),
      ...(raw['middle'] === undefined ? {} : { middle: validateGroupMiddle(raw['middle']) }),
      ...(raw['trackId'] === undefined
        ? {}
        : { trackId: assertSafeIdentifier(raw['trackId'], 'makeGroup.trackId') }),
    };
  }
  if (kind === 'ungroup') {
    assertExactKeys(raw, ['kind', 'groupId'], 'ungroup command');
    return { kind, groupId: assertSafeIdentifier(raw['groupId'], 'ungroup.groupId') };
  }
  if (kind === 'nameGroup') {
    assertExactKeys(raw, ['kind', 'groupId', 'name'], 'nameGroup command');
    return {
      kind,
      groupId: assertSafeIdentifier(raw['groupId'], 'nameGroup.groupId'),
      name: validateGroupName(raw['name']),
    };
  }
  if (kind === 'removeTrack') {
    assertExactKeys(raw, ['kind', 'trackId'], 'removeTrack command');
    return { kind, trackId: assertSafeIdentifier(raw['trackId'], 'removeTrack.trackId') };
  }
  if (kind === 'setFraming') {
    assertExactKeys(raw, ['kind', 'clipId', 'framing'], 'setFraming command');
    return {
      kind,
      clipId: assertSafeIdentifier(raw['clipId'], 'setFraming.clipId'),
      framing: raw['framing'] === null ? null : validateFramingEdit(raw['framing']),
    };
  }
  if (kind === 'setKeyframes') {
    const allowed = ['kind', 'clipId', 'keyframes'];
    assertExactKeys(raw, allowed, 'setKeyframes command', ['fromClipStart']);
    if (raw['fromClipStart'] !== undefined && raw['fromClipStart'] !== true) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        'setKeyframes.fromClipStart must be true or left out',
      );
    }
    return {
      kind,
      clipId: assertSafeIdentifier(raw['clipId'], 'setKeyframes.clipId'),
      keyframes: validateKeyframes(raw['keyframes'], raw['fromClipStart'] === true),
      ...(raw['fromClipStart'] ? { fromClipStart: true as const } : {}),
    };
  }
  if (kind === 'setMasks') {
    assertExactKeys(raw, ['kind', 'clipId', 'masks'], 'setMasks command');
    return {
      kind,
      clipId: assertSafeIdentifier(raw['clipId'], 'setMasks.clipId'),
      masks: validateMasks(raw['masks']),
    };
  }
  if (kind === 'setShape') {
    assertExactKeys(raw, ['kind', 'clipId', 'shape'], 'setShape command');
    return {
      kind,
      clipId: assertSafeIdentifier(raw['clipId'], 'setShape.clipId'),
      shape: validateShape(raw['shape']),
    };
  }
  if (kind === 'setClipLook') {
    assertExactKeys(raw, ['kind', 'clipId', 'look'], 'setClipLook command');
    return {
      kind,
      clipId: assertSafeIdentifier(raw['clipId'], 'setClipLook.clipId'),
      look: validateLook(raw['look']),
    };
  }
  if (kind === 'setClipBlend') {
    assertExactKeys(raw, ['kind', 'clipId', 'blend'], 'setClipBlend command');
    return {
      kind,
      clipId: assertSafeIdentifier(raw['clipId'], 'setClipBlend.clipId'),
      blend: validateBlend(raw['blend']),
    };
  }
  if (kind === 'setClipFades') {
    assertExactKeys(raw, ['kind', 'clipId', 'fades'], 'setClipFades command');
    return {
      kind,
      clipId: assertSafeIdentifier(raw['clipId'], 'setClipFades.clipId'),
      fades: validateFades(raw['fades']),
    };
  }
  if (kind === 'setClipAudio') {
    assertExactKeys(raw, ['kind', 'clipId', 'volume', 'duckOthers'], 'setClipAudio command');
    const duck = raw['duckOthers'];
    return {
      kind,
      clipId: assertSafeIdentifier(raw['clipId'], 'setClipAudio.clipId'),
      volume: validatePercent(raw['volume'], 'setClipAudio.volume', VOLUME_MAX),
      duckOthers: duck === null ? null : validatePercent(duck, 'setClipAudio.duckOthers'),
    };
  }
  if (kind === 'setSpeed') {
    assertExactKeys(raw, ['kind', 'clipId', 'speed'], 'setSpeed command', ['duration']);
    const clipId = assertSafeIdentifier(raw['clipId'], 'setSpeed.clipId');
    const speed = validateSpeed(raw['speed']);
    if (raw['duration'] === undefined) return { kind, clipId, speed };
    const duration = validateRationalTimeField(raw['duration'], 'setSpeed.duration');
    if (rationalTimeToSeconds(duration) <= 0) {
      throw new CoreValidationError(
        'SOURCE_RANGE_OUT_OF_BOUNDS',
        'setSpeed.duration must be positive',
      );
    }
    return { kind, clipId, speed, duration };
  }
  if (kind === 'setLink') {
    assertExactKeys(raw, ['kind', 'clipIds', 'linkId'], 'setLink command');
    return {
      kind,
      clipIds: validateClipIdList(raw['clipIds'], 'setLink.clipIds'),
      linkId: raw['linkId'] === null ? null : assertSafeIdentifier(raw['linkId'], 'setLink.linkId'),
    };
  }
  if (kind === 'setEmbeddedAudio') {
    assertExactKeys(raw, ['kind', 'clipId', 'enabled'], 'setEmbeddedAudio command');
    const enabled = raw['enabled'];
    if (typeof enabled !== 'boolean') {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        'setEmbeddedAudio.enabled must be a boolean',
      );
    }
    return {
      kind,
      clipId: assertSafeIdentifier(raw['clipId'], 'setEmbeddedAudio.clipId'),
      enabled,
    };
  }
  if (kind === 'setTransition') {
    assertExactKeys(raw, ['kind', 'clipId', 'transition'], 'setTransition command');
    return {
      kind,
      clipId: assertSafeIdentifier(raw['clipId'], 'setTransition.clipId'),
      transition: validateTransition(raw['transition']),
    };
  }
  if (kind === 'shiftClips') {
    assertExactKeys(raw, ['kind', 'clipIds', 'delta'], 'shiftClips command');
    return {
      kind,
      clipIds: validateClipIdList(raw['clipIds'], 'shiftClips.clipIds'),
      delta: validateRationalTimeField(raw['delta'], 'shiftClips.delta'),
    };
  }
  if (kind === 'setCaptions') {
    assertExactKeys(raw, ['kind', 'trackId', 'cues', 'style'], 'setCaptions command');
    return {
      kind,
      trackId: assertSafeIdentifier(raw['trackId'], 'setCaptions.trackId'),
      cues: validateCaptionCues(raw['cues']),
      style: validateCaptionStyle(raw['style']),
    };
  }
  if (kind === 'setCaption') {
    assertExactKeys(raw, ['kind', 'trackId', 'cue'], 'setCaption command');
    return {
      kind,
      trackId: assertSafeIdentifier(raw['trackId'], 'setCaption.trackId'),
      cue: validateCaptionCue(raw['cue']),
    };
  }
  if (kind === 'setCaptionStyle') {
    assertExactKeys(raw, ['kind', 'trackId', 'style'], 'setCaptionStyle command');
    return {
      kind,
      trackId: assertSafeIdentifier(raw['trackId'], 'setCaptionStyle.trackId'),
      style: validateCaptionStyle(raw['style']),
    };
  }
  throw new CoreValidationError(
    'UNSUPPORTED_MUTATION',
    `Unsupported EditCommand kind "${String(kind)}"`,
  );
}

/** Validates an incoming EditRequest object and every discriminated EditCommand at runtime. */
export function validateEditRequest(raw: unknown): EditRequest {
  if (!isPlainRecord(raw)) {
    throw new CoreValidationError('UNSUPPORTED_MUTATION', 'EditRequest must be a plain object');
  }
  assertExactKeys(
    raw,
    ['projectId', 'baseRevision', 'requestId', 'actor', 'commands'],
    'EditRequest',
  );
  const projectId = assertBoundedToken(raw['projectId'], 'EditRequest.projectId');
  const baseRevision = assertBoundedToken(raw['baseRevision'], 'EditRequest.baseRevision');
  const requestId = assertBoundedToken(raw['requestId'], 'EditRequest.requestId');
  const actor = raw['actor'];
  if (actor !== 'human' && actor !== 'agent') {
    throw new CoreValidationError(
      'UNSUPPORTED_MUTATION',
      `Invalid EditRequest actor "${String(actor)}"`,
    );
  }
  const rawCommands = raw['commands'];
  if (
    !Array.isArray(rawCommands) ||
    rawCommands.length === 0 ||
    rawCommands.length > MAX_EDIT_COMMANDS
  ) {
    throw new CoreValidationError(
      'UNSUPPORTED_MUTATION',
      `EditRequest.commands must contain between 1 and ${MAX_EDIT_COMMANDS} commands`,
    );
  }
  const commands = rawCommands.map((item) => {
    if (actor === 'agent') assertAgentCommand(item);
    return validateEditCommand(item);
  });
  return { projectId, baseRevision, requestId, actor, commands };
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
    if (lock.elementId && (!elementId || lock.elementId !== elementId)) continue;
    if (lock.property === '*' || lock.property === property) {
      throw new CoreValidationError(
        'LOCKED_PROPERTY',
        `Property "${property}" on clip "${clipId}" is manually locked`,
      );
    }
  }
}

/**
 * A template clip's source range stays inside the template: [0, recorded duration]. Clips
 * from the first template version have no recorded duration, so they may only shrink within
 * their current range, which is known to lie inside it.
 */
function assertTemplateTrim(clip: ParsedClip, sourceIn: RationalTime, sourceOut: RationalTime) {
  const inSec = rationalTimeToSeconds(sourceIn);
  const outSec = rationalTimeToSeconds(sourceOut);
  const duration = templateDurationSeconds(clip.attrs);
  const fits =
    duration !== null
      ? inSec >= 0 && outSec <= duration + 1e-6
      : compareRationalTime(sourceIn, clip.sourceIn) >= 0 &&
        compareRationalTime(sourceOut, clip.sourceOut) <= 0;
  if (!fits) {
    throw new CoreValidationError(
      'SOURCE_RANGE_OUT_OF_BOUNDS',
      duration !== null
        ? `Template clip "${clip.id}" cannot extend past its ${String(duration)} s template`
        : `Template clip "${clip.id}" has no recorded duration and can only be shortened`,
    );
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

/** Still images have no intrinsic end time, so they may be inserted or trimmed to any duration. */
function assertClipSourceBounds(
  sourceIn: RationalTime,
  sourceOut: RationalTime,
  asset: MediaAssetRecord,
): void {
  if (inferMediaKind(asset.codec, asset.aliasPath) === 'image') {
    const zero = createRationalTime(0, sourceIn.rateNumerator, sourceIn.rateDenominator);
    if (compareRationalTime(sourceIn, zero) < 0) {
      throw new CoreValidationError('SOURCE_RANGE_OUT_OF_BOUNDS', 'sourceIn cannot be negative');
    }
    assertHalfOpenInterval(sourceIn, sourceOut);
    return;
  }
  if (compareRationalTime(sourceOut, asset.duration) > 0) {
    const { ticks, rateNumerator, rateDenominator } = asset.duration;
    throw new CoreValidationError(
      'SOURCE_RANGE_OUT_OF_BOUNDS',
      `sourceOut runs past the end of ${asset.assetId}, which is ${ticks} ticks long at ${rateNumerator}/${rateDenominator}. Use that as the latest sourceOut.`,
    );
  }
  assertWithinSourceBounds(sourceIn, sourceOut, asset.duration);
}

/** Every clip of a film, those in groups included. */
function clipsOf(film: MutableFilm): { readonly track: MutableTrack; readonly clip: ParsedClip }[] {
  return scopesOf(film).flatMap(({ tracks }) =>
    tracks.flatMap((track) => track.clips.map((clip) => ({ track, clip }))),
  );
}

/** An agent that only zooms a clip does not mean to undo its crop or angle. */
function keepFraming(film: MutableFilm, cmd: EditCommand): EditCommand {
  if (cmd.kind !== 'setFraming' || !cmd.framing) return cmd;
  const clip = clipsOf(film).find((item) => item.clip.id === cmd.clipId)?.clip;
  return clip ? { ...cmd, framing: applyFramingEdit(cmd.framing, clipFraming(clip)) } : cmd;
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

/** The clip's attributes with these fades instead of its own. */
function withFades(
  attrs: Readonly<Record<string, string | true>>,
  inMs: number,
  outMs: number,
): Record<string, string | true> {
  const { [FADES_ATTR]: _fades, ...rest } = attrs;
  const fades = validateFades({ inMs, outMs });
  return fades ? { ...rest, [FADES_ATTR]: canonicalJson(fades) } : rest;
}

/** Clip attributes that must match for a join; identity and timing are compared separately. */
function joinComparableAttrs(clip: ParsedClip): Record<string, string | true> {
  const { id: _id, src: _src, at: _at, disabled: _disabled, ...rest } = clip.attrs;
  // A split piece may be linked to another clip than its first half, and has its own length.
  // Each piece keeps the fade at its own outer end; see `split`.
  const {
    [LINK_ATTR]: _link,
    [SPEED_DURATION_ATTR]: _duration,
    [FADES_ATTR]: _fades,
    ...comparable
  } = rest;
  return comparable;
}

/** The nearest whole millisecond, the same distance for a time and its opposite. */
function wholeMs(time: RationalTime): number {
  const seconds = rationalTimeToSeconds(time);
  return Math.sign(seconds) * Math.round(Math.abs(seconds) * 1000);
}

function requireTrack(tracks: readonly MutableTrack[], trackId: string): MutableTrack {
  const track = tracks.find((t) => t.id === trackId);
  if (!track) throw new CoreValidationError('UNSUPPORTED_MUTATION', `Unknown track "${trackId}"`);
  return track;
}

function assertTrackUnlocked(track: MutableTrack): void {
  if (track.locked) {
    throw new CoreValidationError('LOCKED_PROPERTY', `Track "${track.id}" is locked`);
  }
}

/**
 * Adds a track above the ones it must cover: pictures above pictures, titles above pictures and
 * captions above everything. Track order is drawing order.
 */
function insertTrack(
  tracks: MutableTrack[],
  track: MutableTrack,
  kind: string,
  above?: string,
): void {
  const kindOf = (t: MutableTrack) =>
    isCaptionTrack(t) ? 'captions' : inferTrackKind(t.id, t.clips[0]?.tag);
  if (above !== undefined) {
    const own = tracks.findIndex((t) => t.id === above);
    if (own < 0 || kindOf(tracks[own]!) !== kind) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        `There is no ${kind} track "${above}" to put a track above`,
      );
    }
    tracks.splice(own + 1, 0, track);
    return;
  }
  const below: Record<string, readonly string[]> = {
    video: ['video'],
    overlay: ['video', 'overlay'],
    captions: ['video', 'overlay', 'captions'],
    audio: ['video', 'overlay', 'captions', 'audio'],
  };
  const under = below[kind] ?? [];
  let index = 0;
  tracks.forEach((t, i) => {
    if (under.includes(kindOf(t))) index = i + 1;
  });
  tracks.splice(index, 0, track);
}

function addTrack(
  tracks: MutableTrack[],
  trackId: string,
  kind: string,
  { style, above }: { readonly style?: string; readonly above?: string | undefined } = {},
): void {
  if (tracks.some((t) => t.id === trackId)) {
    throw new CoreValidationError('UNSUPPORTED_MUTATION', `Track "${trackId}" already exists`);
  }
  if (tracks.length >= MAX_TRACKS) {
    throw new CoreValidationError(
      'UNSUPPORTED_MUTATION',
      `A project can hold at most ${String(MAX_TRACKS)} tracks`,
    );
  }
  if (kind === 'captions' && tracks.some(isCaptionTrack)) {
    throw new CoreValidationError('UNSUPPORTED_MUTATION', 'The project already has captions');
  }
  const attrs: Record<string, string | true> =
    kind === 'captions'
      ? { [CAPTION_STYLE_ATTR]: style ?? canonicalJson(DEFAULT_CAPTION_STYLE) }
      : {};
  insertTrack(tracks, { id: trackId, locked: false, attrs, clips: [] }, kind, above);
}

/** Settings of a title that are not part of its design. */
const TITLE_SETTING_ATTRS = [
  FRAMING_ATTR,
  LOOK_ATTR,
  BLEND_ATTR,
  KEYFRAMES_ATTR,
  SHAPE_ATTR,
] as const;

/** Replaces or removes attributes on a clip of one of the `kinds`. */
function setClipAttrs(
  tracks: MutableTrack[],
  metadata: ProjectMetadata,
  clipId: string,
  property: string,
  kinds: readonly (Exclude<ParsedClip['tag'], 'iframe'> | 'title' | 'group')[],
  values: Readonly<Record<string, string | null>>,
): void {
  const loc = findClipLocation(tracks, clipId);
  if (!loc) throw new CoreValidationError('MISSING_ASSET', `Unknown clip "${clipId}"`);
  assertNotLocked(metadata, loc.track, clipId, property);
  const { tag } = loc.clip;
  const kind =
    tag !== 'iframe'
      ? tag
      : isCaptionClip(loc.clip)
        ? null
        : isGroupClip(loc.clip)
          ? 'group'
          : 'title';
  if (!kind || !kinds.includes(kind)) {
    throw new CoreValidationError(
      'UNSUPPORTED_MUTATION',
      `"${property}" does not apply to clip "${clipId}"`,
    );
  }
  const attrs: Record<string, string | true> = { ...loc.clip.attrs };
  for (const [key, value] of Object.entries(values)) {
    if (value === null) delete attrs[key];
    else attrs[key] = value;
  }
  loc.track.clips[loc.clipIndex] = updateClipRecord(loc.clip, { attrs });
}

function applySingleCommand(
  tracks: MutableTrack[],
  metadata: ProjectMetadata,
  cmd: EditCommand,
  shotFiles: Record<string, string>,
  affected: Set<string>,
  stage: { width: number; height: number },
  markers: Map<string, TimelineMarker>,
  /** Set for the contents of a group, or in a film with groups: track IDs used elsewhere. */
  takenTrackIds?: ReadonlySet<string>,
  /** The contents of the film's groups. */
  groups: ParsedFilmDocument['groups'] = [],
  propsOf?: PropsOf,
): void {
  if (cmd.kind === 'setMarkers') {
    for (const marker of cmd.markers) markers.set(marker.markerId, marker);
    if (markers.size > MAX_MARKERS) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        `A project can hold at most ${String(MAX_MARKERS)} markers`,
      );
    }
    return;
  }
  if (cmd.kind === 'removeMarker' || cmd.kind === 'removeMarkers') {
    for (const markerId of cmd.kind === 'removeMarker' ? [cmd.markerId] : cmd.markerIds) {
      if (!markers.delete(markerId)) {
        throw new CoreValidationError('UNSUPPORTED_MUTATION', `Unknown marker "${markerId}"`);
      }
    }
    return;
  }
  if (cmd.kind === 'setStage') {
    stage.width = cmd.width;
    stage.height = cmd.height;
    return;
  }
  if (cmd.kind === 'setTrack') {
    const track = tracks.find((t) => t.id === cmd.trackId);
    if (!track) {
      throw new CoreValidationError('UNSUPPORTED_MUTATION', `Unknown track "${cmd.trackId}"`);
    }
    if (cmd.locked !== undefined) track.locked = cmd.locked;
    for (const flag of ['muted', 'hidden'] as const) {
      const value = cmd[flag];
      if (value === true) track.attrs[flag] = true;
      else if (value === false) delete track.attrs[flag];
    }
    return;
  }
  if (cmd.kind === 'addTrack') {
    addTrack(tracks, cmd.trackId, cmd.trackKind, { above: cmd.above });
    return;
  }
  if (cmd.kind === 'removeTrack') {
    const track = requireTrack(tracks, cmd.trackId);
    assertTrackUnlocked(track);
    if (track.clips.length && !isCaptionTrack(track)) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        `Track "${cmd.trackId}" still holds clips`,
      );
    }
    for (const clip of track.clips) {
      if (metadata.locks.some((lock) => lock.clipId === clip.id)) {
        throw new CoreValidationError('LOCKED_PROPERTY', `Caption "${clip.id}" is locked`);
      }
      affected.add(clip.id);
    }
    tracks.splice(tracks.indexOf(track), 1);
    return;
  }
  /** What a clip is called when its picture is as large as the stage, or null. */
  const stagePicture = (clipId: string): 'title' | 'group' | null => {
    const clip = findClipLocation(tracks, clipId)?.clip;
    if (clip?.tag !== 'iframe' || isCaptionClip(clip)) return null;
    return isGroupClip(clip) ? 'group' : 'title';
  };
  if (cmd.kind === 'setFraming') {
    const picture = stagePicture(cmd.clipId);
    if (cmd.framing?.crop && picture) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        `Clip "${cmd.clipId}" is a ${picture}, which has no crop; use setShape to hide part of it`,
      );
    }
    setClipAttrs(tracks, metadata, cmd.clipId, 'setFraming', ['video', 'img', 'title', 'group'], {
      [FRAMING_ATTR]: cmd.framing ? canonicalJson(applyFramingEdit(cmd.framing, null)) : null,
    });
    affected.add(cmd.clipId);
    return;
  }
  if (cmd.kind === 'setKeyframes') {
    const clip = findClipLocation(tracks, cmd.clipId)?.clip;
    const keyframes =
      cmd.fromClipStart && clip ? keyframesFromClipStart(cmd.keyframes, clip) : cmd.keyframes;
    const has = (key: KeyframeProperty) => keyframes.some((item) => item[key] !== undefined);
    if (clip?.tag === 'audio' && KEYFRAME_PROPERTIES.some((key) => key !== 'volume' && has(key))) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        `Clip "${cmd.clipId}" has no picture, so its keyframes can only set the volume`,
      );
    }
    if ((clip?.tag === 'img' || clip?.tag === 'iframe') && has('volume')) {
      throw new CoreValidationError('UNSUPPORTED_MUTATION', `Clip "${cmd.clipId}" has no sound`);
    }
    const kinds = ['video', 'img', 'audio', 'title', 'group'] as const;
    setClipAttrs(tracks, metadata, cmd.clipId, 'setKeyframes', kinds, {
      [KEYFRAMES_ATTR]: keyframes.length ? canonicalJson(keyframes) : null,
    });
    affected.add(cmd.clipId);
    return;
  }
  if (cmd.kind === 'setShape') {
    setClipAttrs(tracks, metadata, cmd.clipId, 'setShape', ['video', 'img', 'title', 'group'], {
      [SHAPE_ATTR]: cmd.shape ? canonicalJson(cmd.shape) : null,
    });
    affected.add(cmd.clipId);
    return;
  }
  if (cmd.kind === 'setMasks') {
    setClipAttrs(tracks, metadata, cmd.clipId, 'setMasks', ['video', 'img'], {
      [MASKS_ATTR]: cmd.masks.length ? canonicalJson(cmd.masks) : null,
    });
    affected.add(cmd.clipId);
    return;
  }
  if (cmd.kind === 'setClipLook') {
    const { opacity: _opacity, ...rest } = cmd.look ?? DEFAULT_LOOK;
    const picture = stagePicture(cmd.clipId);
    if (
      picture &&
      Object.entries(rest).some(([key, value]) => value !== DEFAULT_LOOK[key as keyof ClipLook])
    ) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        `Clip "${cmd.clipId}" is a ${picture}: its look can only change the opacity`,
      );
    }
    setClipAttrs(tracks, metadata, cmd.clipId, 'setClipLook', ['video', 'img', 'title', 'group'], {
      [LOOK_ATTR]: cmd.look ? canonicalJson(cmd.look) : null,
    });
    affected.add(cmd.clipId);
    return;
  }
  if (cmd.kind === 'setClipBlend') {
    setClipAttrs(tracks, metadata, cmd.clipId, 'setClipBlend', ['video', 'img', 'title', 'group'], {
      [BLEND_ATTR]: cmd.blend,
    });
    affected.add(cmd.clipId);
    return;
  }
  if (cmd.kind === 'setClipFades') {
    setClipAttrs(tracks, metadata, cmd.clipId, 'setClipFades', ['video', 'img', 'audio', 'group'], {
      [FADES_ATTR]: cmd.fades ? canonicalJson(cmd.fades) : null,
    });
    affected.add(cmd.clipId);
    return;
  }
  if (cmd.kind === 'setClipAudio') {
    setClipAttrs(tracks, metadata, cmd.clipId, 'setClipAudio', ['video', 'audio'], {
      [VOLUME_ATTR]: cmd.volume === 100 ? null : String(cmd.volume),
      [DUCK_ATTR]: cmd.duckOthers === null ? null : String(cmd.duckOthers),
    });
    affected.add(cmd.clipId);
    return;
  }
  if (cmd.kind === 'setSpeed') {
    const loc = findClipLocation(tracks, cmd.clipId);
    if (!loc) throw new CoreValidationError('MISSING_ASSET', `Unknown clip "${cmd.clipId}"`);
    const { sourceIn, sourceOut } = loc.clip;
    const timebase = metadata.defaultTimebase;
    let timelineDuration: RationalTime | undefined;
    if (cmd.speed !== 1) {
      const exact = speedDuration(sourceIn, sourceOut, cmd.speed, timebase);
      const difference = cmd.duration
        ? Math.abs(rationalTimeToSeconds(cmd.duration) - rationalTimeToSeconds(exact))
        : 0;
      if (difference > (1.01 * timebase.rateDenominator) / timebase.rateNumerator) {
        throw new CoreValidationError(
          'SOURCE_RANGE_OUT_OF_BOUNDS',
          `The duration given for clip "${cmd.clipId}" does not match its speed`,
        );
      }
      timelineDuration = cmd.duration ?? exact;
    }
    setClipAttrs(tracks, metadata, cmd.clipId, 'setSpeed', ['video', 'audio'], {
      [SPEED_ATTR]: cmd.speed === 1 ? null : String(cmd.speed),
    });
    loc.track.clips[loc.clipIndex] = updateClipRecord(loc.track.clips[loc.clipIndex]!, {
      timelineDuration,
    });
    affected.add(cmd.clipId);
    return;
  }
  if (cmd.kind === 'setTransition') {
    const film = {
      ...stage,
      tracks,
      groups,
      timebase: metadata.defaultTimebase,
      markers: [...markers.values()],
    };
    const plan = planTransition(
      { ...transitionFilm(film, metadata, propsOf), takenTrackIds },
      cmd.clipId,
      cmd.transition,
    );
    if (!plan.ok) throw new CoreValidationError('UNSUPPORTED_MUTATION', plan.reason);
    for (const part of plan.commands) {
      applySingleCommand(tracks, metadata, part, shotFiles, affected, stage, markers);
    }
    return;
  }
  if (cmd.kind === 'setLink') {
    for (const clipId of cmd.clipIds) {
      setClipAttrs(tracks, metadata, clipId, 'setLink', ['video', 'img', 'audio'], {
        [LINK_ATTR]: cmd.linkId,
      });
      affected.add(clipId);
    }
    return;
  }
  if (cmd.kind === 'setEmbeddedAudio') {
    setClipAttrs(tracks, metadata, cmd.clipId, 'setEmbeddedAudio', ['video'], {
      [EMBEDDED_AUDIO_ATTR]: cmd.enabled ? null : 'off',
    });
    affected.add(cmd.clipId);
    return;
  }
  if (cmd.kind === 'shiftClips') {
    const wanted = new Set(cmd.clipIds);
    for (const track of tracks) {
      track.clips.forEach((clip, index) => {
        if (!wanted.delete(clip.id)) return;
        assertNotLocked(metadata, track, clip.id, 'move');
        // Captions are timed in whole milliseconds. Rounding the distance, and not the result, lets
        // the opposite shift bring them back exactly.
        const at = isCaptionClip(clip)
          ? createRationalTime(wholeMs(clip.at) + wholeMs(cmd.delta), 1000, 1)
          : addRationalTime(clip.at, cmd.delta);
        if (rationalTimeToSeconds(at) < 0) {
          throw new CoreValidationError(
            'SOURCE_RANGE_OUT_OF_BOUNDS',
            `Clip "${clip.id}" cannot start before the timeline or its group`,
          );
        }
        track.clips[index] = updateClipRecord(clip, { at });
        affected.add(clip.id);
      });
    }
    const [missing] = wanted;
    if (missing !== undefined) {
      throw new CoreValidationError('MISSING_ASSET', `Unknown clip "${missing}"`);
    }
    return;
  }
  if (cmd.kind === 'setCaptionStyle') {
    const track = requireTrack(tracks, cmd.trackId);
    assertTrackUnlocked(track);
    if (!isCaptionTrack(track)) {
      throw new CoreValidationError('UNSUPPORTED_MUTATION', 'Only a caption track has this style');
    }
    const contrast = captionCardContrast(cmd.style);
    if (contrast && contrast.ratio < MIN_CAPTION_CARD_CONTRAST) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        `Caption colour #${contrast.inkRgb} has low contrast (${contrast.ratio.toFixed(1)}:1) on "${cmd.style.preset}"; choose a readable colour such as #${contrast.suggestedInk}`,
      );
    }
    track.attrs[CAPTION_STYLE_ATTR] = canonicalJson(cmd.style);
    return;
  }
  if (cmd.kind === 'setCaptions') {
    let track = tracks.find((t) => t.id === cmd.trackId);
    if (!track) {
      if (inferTrackKind(cmd.trackId) !== 'overlay') {
        throw new CoreValidationError('UNSUPPORTED_MUTATION', 'Caption track ids start with "t"');
      }
      addTrack(tracks, cmd.trackId, 'captions');
      track = requireTrack(tracks, cmd.trackId);
    } else if (!isCaptionTrack(track)) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        `Track "${cmd.trackId}" does not hold captions`,
      );
    }
    assertTrackUnlocked(track);
    const previous = new Map(track.clips.map((clip) => [clip.id, clip]));
    const next = cmd.cues.map(captionCueToClip);
    // Replacing the list must not change, drop or take over a caption someone locked.
    for (const lock of metadata.locks) {
      const before = previous.get(lock.clipId);
      const after = next.find((clip) => clip.id === lock.clipId);
      if (
        (before || after) &&
        (!before || !after || canonicalJson(captionOf(before)) !== canonicalJson(captionOf(after)))
      ) {
        throw new CoreValidationError('LOCKED_PROPERTY', `Caption "${lock.clipId}" is locked`);
      }
    }
    track.clips = [];
    for (const clip of next) {
      if (findClipLocation(tracks, clip.id)) {
        throw new CoreValidationError(
          'UNSUPPORTED_MUTATION',
          `Clip id "${clip.id}" is already used on another track`,
        );
      }
      const before = previous.get(clip.id);
      if (!before || canonicalJson(captionOf(before)) !== canonicalJson(captionOf(clip))) {
        affected.add(clip.id);
      }
      previous.delete(clip.id);
    }
    for (const removed of previous.keys()) affected.add(removed);
    track.clips = next;
    track.attrs[CAPTION_STYLE_ATTR] = canonicalJson(cmd.style);
    return;
  }
  if (cmd.kind === 'setCaption') {
    const track = requireTrack(tracks, cmd.trackId);
    if (!isCaptionTrack(track)) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        `Track "${cmd.trackId}" does not hold captions`,
      );
    }
    assertNotLocked(metadata, track, cmd.cue.clipId, 'setCaption');
    const existing = findClipLocation(tracks, cmd.cue.clipId);
    if (existing && existing.track !== track) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        `Clip id "${cmd.cue.clipId}" is already used on another track`,
      );
    }
    if (!existing && track.clips.length >= MAX_CAPTION_CUES) {
      throw new CoreValidationError('UNSUPPORTED_MUTATION', 'The caption track is full');
    }
    const clip = captionCueToClip(cmd.cue);
    if (existing) track.clips[existing.clipIndex] = clip;
    else track.clips.push(clip);
    affected.add(clip.id);
    return;
  }
  if (cmd.kind === 'removeClip') {
    const loc = findClipLocation(tracks, cmd.clipId);
    if (!loc) throw new CoreValidationError('MISSING_ASSET', `Unknown clip "${cmd.clipId}"`);
    assertNotLocked(metadata, loc.track, cmd.clipId, 'removeClip');
    if (metadata.locks.some((lock) => lock.clipId === cmd.clipId)) {
      throw new CoreValidationError(
        'LOCKED_PROPERTY',
        'A clip with property locks cannot be removed',
      );
    }
    loc.track.clips.splice(loc.clipIndex, 1);
    affected.add(cmd.clipId);
    return;
  }
  if (cmd.kind === 'insertClip') {
    if (findClipLocation(tracks, cmd.clipId))
      throw new CoreValidationError('UNSUPPORTED_MUTATION', 'Insertion clip ID already exists');
    const track = tracks.find((t) => t.id === cmd.trackId);
    if (!track)
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        `Unknown insertion track "${cmd.trackId}"`,
      );
    assertNotLocked(metadata, track, cmd.clipId, 'insertClip');
    // Never resurrect an identity whose locks would be silently reattached.
    if (metadata.locks.some((lock) => lock.clipId === cmd.clipId))
      throw new CoreValidationError('LOCKED_PROPERTY', 'Insertion identity has property locks');
    const asset = metadata.assets.find((a) => a.assetId === cmd.mediaId);
    if (!asset) throw new CoreValidationError('MISSING_ASSET', 'Unknown registered media ID');
    assertClipSourceBounds(cmd.sourceIn, cmd.sourceOut, asset);
    const persistedIn = reconstructRationalSeconds(
      formatMediaFragmentSeconds(cmd.sourceIn, 3),
      metadata.defaultTimebase,
      'insertClip.sourceIn',
    );
    const persistedOut = reconstructRationalSeconds(
      formatMediaFragmentSeconds(cmd.sourceOut, 3),
      metadata.defaultTimebase,
      'insertClip.sourceOut',
    );
    assertClipSourceBounds(persistedIn, persistedOut, asset);
    const kind = inferMediaKind(asset.codec, asset.aliasPath);
    const trackKind = inferTrackKind(track.id, track.clips[0]?.tag);
    // A video on an audio track plays only its sound.
    const soundOnly = kind === 'video' && trackKind === 'audio';
    if (cmd.motion && (kind !== 'video' || trackKind !== 'video')) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        'A motion sequence picture must be a video clip on a video track',
      );
    }
    if (!soundOnly && (kind === 'audio' ? 'audio' : 'video') !== trackKind)
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        'Media is incompatible with the target track',
      );
    const tag = soundOnly ? 'audio' : kind === 'image' ? 'img' : kind;
    if (cmd.embeddedAudio === false && tag !== 'video')
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        'Only a video clip has its own sound to turn off',
      );
    const motion = cmd.motion ? validateClipMotionSequence(cmd.motion) : null;
    if (motion) planMotionSequence(motion.sequence, metadata.defaultTimebase);
    track.clips.push({
      id: cmd.clipId,
      tag,
      sourcePath: asset.aliasPath,
      src: asset.aliasPath,
      sourceIn: cmd.sourceIn,
      sourceOut: cmd.sourceOut,
      at: cmd.at,
      disabled: false,
      attrs: {
        ...(cmd.linkId ? { [LINK_ATTR]: cmd.linkId } : {}),
        ...(cmd.embeddedAudio === false ? { [EMBEDDED_AUDIO_ATTR]: 'off' } : {}),
        ...(motion ? { [MOTION_ATTR]: serializeClipMotionSequence(motion) } : {}),
      },
    });
    affected.add(cmd.clipId);
    return;
  }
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
      assertClipSourceBounds(cmd.sourceIn, cmd.sourceOut, asset);
    } else if (!isCaptionClip(loc.clip) && !isGroupClip(loc.clip)) {
      assertTemplateTrim(loc.clip, cmd.sourceIn, cmd.sourceOut);
    }
    loc.track.clips[loc.clipIndex] = updateClipRecord(loc.clip, {
      sourceIn: cmd.sourceIn,
      sourceOut: cmd.sourceOut,
      ...(loc.clip.timelineDuration
        ? {
            timelineDuration: speedDuration(
              cmd.sourceIn,
              cmd.sourceOut,
              clipSpeed(loc.clip),
              metadata.defaultTimebase,
            ),
          }
        : {}),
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
    if (isGroupClip(loc.clip)) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        `"${cmd.clipId}" is a group, which cannot be cut in two; cut its pieces, or ungroup it first`,
      );
    }

    const offsetIntoClip = subtractRationalTime(cmd.at, loc.clip.at);
    const clipDuration = clipTimelineDuration(loc.clip);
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

    const splitSourceTime = sourceTimeAtOffset(
      loc.clip.sourceIn,
      offsetIntoClip,
      clipSpeed(loc.clip),
      metadata.defaultTimebase,
    );
    if (
      compareRationalTime(splitSourceTime, loc.clip.sourceIn) <= 0 ||
      compareRationalTime(splitSourceTime, loc.clip.sourceOut) >= 0
    ) {
      throw new CoreValidationError(
        'SOURCE_RANGE_OUT_OF_BOUNDS',
        `Split point for clip "${cmd.clipId}" leaves a piece without source`,
      );
    }
    const sped = loc.clip.timelineDuration !== undefined;
    // The cut itself plays straight through: the fades stay at the outer ends.
    const fades = clipFades(loc.clip);
    const firstHalf = updateClipRecord(loc.clip, {
      sourceOut: splitSourceTime,
      attrs: withFades(loc.clip.attrs, fades?.inMs ?? 0, 0),
      ...(sped ? { timelineDuration: offsetIntoClip } : {}),
    });
    // The new piece is linked to nothing until its own partner exists; see `setLink`.
    const { [LINK_ATTR]: _link, ...secondAttrs } = loc.clip.attrs;
    const secondHalf = updateClipRecord(loc.clip, {
      id: cmd.newClipId,
      sourceIn: splitSourceTime,
      at: cmd.at,
      attrs: withFades(secondAttrs, 0, fades?.outMs ?? 0),
      ...(sped ? { timelineDuration: subtractRationalTime(clipDuration, offsetIntoClip) } : {}),
    });
    loc.track.clips.splice(loc.clipIndex, 1, firstHalf, secondHalf);
    affected.add(cmd.clipId);
    affected.add(cmd.newClipId);
    return;
  }

  if (cmd.kind === 'join') {
    const first = findClipLocation(tracks, cmd.clipId);
    const second = findClipLocation(tracks, cmd.nextClipId);
    if (!first) {
      throw new CoreValidationError('MISSING_ASSET', `Unknown clip "${cmd.clipId}"`);
    }
    if (!second) {
      throw new CoreValidationError('MISSING_ASSET', `Unknown clip "${cmd.nextClipId}"`);
    }
    // Joining undoes a split, so a lock against splitting either piece also blocks it.
    assertNotLocked(metadata, first.track, cmd.clipId, 'split');
    assertNotLocked(metadata, second.track, cmd.nextClipId, 'split');
    // The second clip disappears; a lock that names it would silently stop applying.
    if (metadata.locks.some((lock) => lock.clipId === cmd.nextClipId)) {
      throw new CoreValidationError(
        'LOCKED_PROPERTY',
        `Clip "${cmd.nextClipId}" has locks and cannot be joined into "${cmd.clipId}"`,
      );
    }
    const a = first.clip;
    const b = second.clip;
    const firstEnd = addRationalTime(a.at, clipTimelineDuration(a));
    const firstFades = clipFades(a);
    const secondFades = clipFades(b);
    const continuous =
      !firstFades?.outMs &&
      !secondFades?.inMs &&
      first.track.id === second.track.id &&
      a.tag === b.tag &&
      a.sourcePath === b.sourcePath &&
      a.disabled === b.disabled &&
      compareRationalTime(a.sourceOut, b.sourceIn) === 0 &&
      compareRationalTime(firstEnd, b.at) === 0 &&
      canonicalJson(joinComparableAttrs(a)) === canonicalJson(joinComparableAttrs(b));
    if (!continuous) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        `Clips "${cmd.clipId}" and "${cmd.nextClipId}" are not continuous pieces of one clip`,
      );
    }
    first.track.clips[first.clipIndex] = updateClipRecord(a, {
      sourceOut: b.sourceOut,
      attrs: withFades(a.attrs, firstFades?.inMs ?? 0, secondFades?.outMs ?? 0),
      ...(a.timelineDuration
        ? { timelineDuration: addRationalTime(a.timelineDuration, clipTimelineDuration(b)) }
        : {}),
    });
    const removeIndex = first.track.clips.findIndex((c) => c.id === cmd.nextClipId);
    first.track.clips.splice(removeIndex, 1);
    affected.add(cmd.clipId);
    affected.add(cmd.nextClipId);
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
    if (isCaptionClip(loc.clip) !== isCaptionTrack(targetTrack)) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        'Captions stay on the caption track, and only captions can go there',
      );
    }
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
    if (isCaptionTrack(targetTrack)) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        'A caption track holds only captions; add titles to another track',
      );
    }

    const existingLoc = findClipLocation(tracks, cmd.clipId);
    if (existingLoc && isGroupClip(existingLoc.clip)) {
      throw new CoreValidationError('UNSUPPORTED_MUTATION', `Clip "${cmd.clipId}" is a group`);
    }
    if (existingLoc && existingLoc.track.id !== targetTrack.id) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        `Clip id "${cmd.clipId}" already exists on track "${existingLoc.track.id}"`,
      );
    }

    const durSec = rationalTimeToSeconds(cmd.duration);
    if (rationalTimeToSeconds(cmd.at) < 0 || durSec <= 0) {
      throw new CoreValidationError(
        'SOURCE_RANGE_OUT_OF_BOUNDS',
        'Template placement requires non-negative at and positive duration',
      );
    }

    // The layout is checked against the stage this batch leaves in place so far; a later
    // stage change that no longer fits is reported when the template is drawn.
    const props = normalizeTemplateProps(cmd.templateId, cmd.version, cmd.props);
    layoutTemplate(cmd.templateId, props, stage);
    const shotRelPath = `shots/${cmd.clipId}.html`;
    shotFiles[shotRelPath] = renderTemplateShot(cmd.templateId, cmd.version, props);

    const existingIdx = targetTrack.clips.findIndex((c) => c.id === cmd.clipId);
    const clipRecord: ParsedClip = {
      id: cmd.clipId,
      tag: 'iframe',
      src: `${shotRelPath}#t=0,${formatMediaFragmentSeconds(cmd.duration, 3)}`,
      sourcePath: shotRelPath,
      sourceIn: createRationalTime('0', cmd.duration.rateNumerator, cmd.duration.rateDenominator),
      sourceOut: cmd.duration,
      at: cmd.at,
      disabled: false,
      attrs: {
        'data-kator-template': cmd.templateId,
        'data-kator-template-version': String(cmd.version),
        [TEMPLATE_DURATION_ATTR]: formatMediaFragmentSeconds(cmd.duration, 6),
        // New words keep the place, movement and mask the title was given.
        ...Object.fromEntries(
          TITLE_SETTING_ATTRS.flatMap((key) => {
            const value = existingLoc?.clip.attrs[key];
            return value === undefined ? [] : [[key, value]];
          }),
        ),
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

  if (cmd.kind === 'setOverride') {
    const loc = findClipLocation(tracks, cmd.clipId);
    if (!loc) {
      throw new CoreValidationError('MISSING_ASSET', `Unknown clip "${cmd.clipId}"`);
    }
    assertNotLocked(metadata, loc.track, cmd.clipId, cmd.property, cmd.elementId);
    if (!OVERRIDE_PROPERTY_RE.test(cmd.property)) {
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
    return;
  }

  throw new CoreValidationError(
    'UNSUPPORTED_MUTATION',
    `Unsupported EditCommand kind "${String((cmd as { kind?: unknown }).kind)}"`,
  );
}

interface EditState {
  /** The designs of titles and shapes, those this batch made included. */
  readonly propsOf: PropsOf;
  readonly metadata: ProjectMetadata;
  readonly shotFiles: Record<string, string>;
  readonly affected: Set<string>;
  readonly stage: { width: number; height: number };
  readonly markers: Map<string, TimelineMarker>;
  /** For an agent, what the clips linked to the ones it names need too. */
  readonly linked:
    ((tracks: readonly MutableTrack[], cmd: EditCommand) => readonly EditCommand[]) | null;
}

/** Applies a command to the film, or to the groups whose pieces it names. */
function applyCommand(film: MutableFilm, sent: EditCommand, state: EditState): void {
  const { metadata, shotFiles, affected, stage, markers, propsOf } = state;
  const unlocked = (track: MutableTrack, clipId: string, property: string) =>
    assertNotLocked(metadata, track, clipId, property);
  if (sent.kind === 'makeGroup') {
    return makeGroup(film, sent, affected, unlocked, (pictures) =>
      middleOfBoxes(
        pictures.flatMap(
          (clip) =>
            restingBox(clip, stage, resolveAssetForClip(metadata, clip), propsOf(clip)) ?? [],
        ),
        stage,
      ),
    );
  }
  if (sent.kind === 'ungroup') {
    return ungroup(film, sent.groupId, affected, unlocked, (clip, head, tail) => {
      const fades = clipFades(clip);
      const attrs = withFades(
        clip.attrs,
        head ? 0 : (fades?.inMs ?? 0),
        tail ? 0 : (fades?.outMs ?? 0),
      );
      return updateClipRecord(clip, { attrs });
    });
  }
  if (sent.kind === 'nameGroup') {
    const { track, index, clip } = groupPlace(film, sent.groupId);
    unlocked(track, sent.groupId, 'nameGroup');
    track.clips[index] = updateClipRecord(clip, {
      attrs: { ...clip.attrs, [GROUP_NAME_ATTR]: sent.name },
    });
    affected.add(sent.groupId);
    return;
  }

  for (const { scope, cmd } of scopedCommands(film, sent)) {
    const { tracks, groupId } = scope;
    if (groupId !== null) {
      const { track } = groupPlace(film, groupId);
      assertNotLocked(metadata, track, groupId, 'editGroup');
    }
    if (cmd.kind === 'applyTemplate') assertOwnShot(film, cmd.clipId);
    const held = 'clipId' in cmd && groupId === null ? film.groups.get(cmd.clipId) : undefined;
    if (held && cmd.kind === 'trim') {
      const end = rationalTimeToSeconds(contentsEnd(held, film.timebase));
      if (
        rationalTimeToSeconds(cmd.sourceIn) < 0 ||
        rationalTimeToSeconds(cmd.sourceOut) > end + 0.001
      ) {
        throw new CoreValidationError(
          'SOURCE_RANGE_OUT_OF_BOUNDS',
          `Group "${cmd.clipId}" cannot extend past the ${end.toFixed(3)} s its pieces last`,
        );
      }
    }
    const endBefore = groupId === null ? null : contentsEnd(tracks, film.timebase);
    const extras = state.linked?.(tracks, cmd) ?? [];
    const taken = new Set(scopesOf(film).flatMap((item) => item.tracks.map((track) => track.id)));
    // The markers are on the film's timeline, which nothing inside a group moves.
    const own = groupId === null ? markers : new Map<string, TimelineMarker>();
    const groups = [...film.groups].map(([id, contents]) => ({ id, tracks: contents }));
    // The editor sends what the transitions of the clip then need; for an agent it is worked out here.
    const parts =
      state.linked && cmd.kind === 'setClipBlend'
        ? planBlending(
            transitionFilm(
              { ...stage, tracks, groups, timebase: film.timebase },
              metadata,
              propsOf,
            ),
            cmd.clipId,
            cmd.blend,
          )
        : [cmd];
    for (const part of [...parts, ...extras]) {
      applySingleCommand(
        tracks,
        metadata,
        part,
        shotFiles,
        affected,
        stage,
        own,
        taken,
        groups,
        propsOf,
      );
    }
    if (held && cmd.kind === 'removeClip') {
      for (const track of held) {
        for (const clip of track.clips) {
          unlocked(track, clip.id, 'removeClip');
          if (metadata.locks.some((lock) => lock.clipId === clip.id)) {
            throw new CoreValidationError(
              'LOCKED_PROPERTY',
              `Clip "${clip.id}" in the group has property locks, so the group cannot be removed`,
            );
          }
          affected.add(clip.id);
        }
      }
      film.groups.delete(cmd.clipId);
    }
    if (groupId !== null && endBefore && fitGroup(film, groupId, endBefore)) affected.add(groupId);
  }
}

/** Split parts share their template's shot file. Rewriting it would change those parts too. */
function assertOwnShot(film: MutableFilm, clipId: string): void {
  const sharing = scopesOf(film)
    .flatMap((scope) => scope.tracks.flatMap((track) => track.clips))
    .find((clip) => clip.id !== clipId && clip.sourcePath === `shots/${clipId}.html`);
  if (sharing) {
    throw new CoreValidationError(
      'UNSUPPORTED_MUTATION',
      `Clip "${sharing.id}" shares the template of "${clipId}"; join the parts or use a new clip id`,
    );
  }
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
  /** Reads the project's shot files, for edits that depend on what titles and shapes look like. */
  readonly readShot?: ReadShot | undefined;
}): CompiledEditResult {
  const { html, metadata, currentRevision, readShot } = input;
  const request = validateEditRequest(input.request);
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
  const mutable = (tracks: readonly ParsedTrack[]): MutableTrack[] =>
    tracks.map((track) => ({
      id: track.id,
      locked: track.locked,
      attrs: { ...track.attrs },
      clips: [...track.clips],
    }));
  const film: MutableFilm = {
    tracks: mutable(parsed.tracks),
    groups: new Map((parsed.groups ?? []).map(({ id, tracks }) => [id, mutable(tracks)])),
    timebase: parsed.timebase,
    laterTracks: new Set(),
  };

  const shotFiles: Record<string, string> = {};
  const affected = new Set<string>();
  const diagnostics: DiagnosticEntry[] = [];

  if (
    request.actor === 'agent' &&
    request.commands.some((cmd) => cmd.kind === 'setTrack' && cmd.locked !== undefined)
  ) {
    throw new CoreValidationError('LOCKED_PROPERTY', 'Only a person can lock or unlock a track');
  }

  const stage = { width: parsed.width, height: parsed.height };
  const markers = new Map((parsed.markers ?? []).map((marker) => [marker.markerId, marker]));
  // People see and send every clip an edit touches. An agent names one clip, so the clips linked
  // to it follow here; otherwise a trimmed picture would lose its sound.
  const explicit = new Set(
    request.commands.flatMap((cmd) =>
      ('clipIds' in cmd ? cmd.clipIds : 'clipId' in cmd ? [cmd.clipId] : []).map(
        (id) => `${cmd.kind}:${id}`,
      ),
    ),
  );
  const reservedIds = new Set(
    request.commands.flatMap((cmd) =>
      cmd.kind === 'split'
        ? [cmd.newClipId]
        : cmd.kind === 'makeGroup'
          ? [cmd.groupId]
          : 'clipId' in cmd
            ? [cmd.clipId]
            : [],
    ),
  );
  for (const { clip } of clipsOf(film)) reservedIds.add(clip.id);
  const state: EditState = {
    propsOf: propsFrom((sourcePath) => shotFiles[sourcePath] ?? readShot?.(sourcePath)),
    metadata,
    shotFiles,
    affected,
    stage,
    markers,
    linked:
      request.actor === 'agent'
        ? (tracks, cmd) => linkedCommands(tracks, cmd, explicit, reservedIds)
        : null,
  };
  for (const [index, cmd] of request.commands.entries()) {
    if (cmd.kind === 'makeGroup' || cmd.kind === 'ungroup') {
      film.laterTracks = new Set(
        request.commands
          .slice(index + 1)
          .flatMap((later) => ('trackId' in later && later.trackId ? [later.trackId] : [])),
      );
    }
    applyCommand(film, request.actor === 'agent' ? keepFraming(film, cmd) : cmd, state);
  }
  dropEmptyGroups(film, affected);

  const nextDoc: ParsedFilmDocument = {
    width: stage.width,
    height: stage.height,
    timebase: parsed.timebase,
    tracks: film.tracks,
    ...(film.groups.size
      ? { groups: [...film.groups].map(([id, tracks]) => ({ id, tracks })) }
      : {}),
    ...(markers.size ? { markers: sortMarkers([...markers.values()]) } : {}),
  };

  const nextHtml = serializeFilmComposition(nextDoc);
  let document = nextDoc;
  const insertedIds = new Set(
    request.commands.flatMap((cmd) => (cmd.kind === 'insertClip' ? [cmd.clipId] : [])),
  );
  if (insertedIds.size) {
    // Check the exact representation that will be saved. Millisecond rounding can collapse
    // a positive interval or extend a source range past the registered duration.
    document = parseFilmComposition(nextHtml, metadata.defaultTimebase);
    for (const track of [
      ...document.tracks,
      ...(document.groups ?? []).flatMap((group) => group.tracks),
    ]) {
      for (const clip of track.clips) {
        if (!insertedIds.has(clip.id) || clip.tag === 'iframe') continue;
        const asset = resolveAssetForClip(metadata, clip);
        if (!asset)
          throw new CoreValidationError('MISSING_ASSET', 'Insertion media did not round-trip');
        assertClipSourceBounds(clip.sourceIn, clip.sourceOut, asset);
      }
    }
  }
  const afterDuration = computeCompositionDuration(document);

  return {
    nextHtml,
    shotFiles,
    document,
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
