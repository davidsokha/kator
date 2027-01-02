import type { RationalTime, TimelineMarker } from '@kator/contracts';
import { MARKERS_ATTR, parseMarkers, serializeMarkers } from './markers.js';
import { MAX_MOTION_SEQUENCES, MOTION_ATTR, parseClipMotionSequence } from './motion-sequence.js';
import {
  CoreValidationError,
  addRationalTime,
  assertHalfOpenInterval,
  compareRationalTime,
  createRationalTime,
  formatMediaFragmentSeconds,
  rationalTimeToSeconds,
  secondsToRationalTime,
  subtractRationalTime,
} from './timing.js';

export interface TimebaseSpec {
  readonly rateNumerator: number;
  readonly rateDenominator: number;
}

export interface ParsedClip {
  readonly id: string;
  readonly tag: 'video' | 'iframe' | 'img' | 'audio';
  readonly src: string;
  readonly sourcePath: string;
  readonly sourceIn: RationalTime;
  readonly sourceOut: RationalTime;
  readonly at: RationalTime;
  readonly disabled: boolean;
  readonly attrs: Readonly<Record<string, string | true>>;
  /**
   * Length on the timeline of a clip with a changed speed. Absent at normal speed, where it is
   * exactly `sourceOut - sourceIn`. Read it through {@link clipTimelineDuration}.
   */
  readonly timelineDuration?: RationalTime | undefined;
  readonly rawElement?: string;
}

/** Playback speed of a video or audio clip; absent at normal speed. */
export const SPEED_ATTR = 'data-kator-speed';
/** Timeline length in seconds of a clip with a changed speed, so its pieces always meet. */
export const SPEED_DURATION_ATTR = 'data-kator-duration';
export const SPEED_MIN = 0.1;
export const SPEED_MAX = 10;

export function validateSpeed(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < SPEED_MIN ||
    value > SPEED_MAX
  ) {
    throw new CoreValidationError(
      'UNSUPPORTED_MUTATION',
      `speed must be a number from ${String(SPEED_MIN)} to ${String(SPEED_MAX)}`,
    );
  }
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function clipSpeed(clip: Pick<ParsedClip, 'attrs'>): number {
  const raw = clip.attrs[SPEED_ATTR];
  return typeof raw === 'string' ? validateSpeed(Number(raw)) : 1;
}

/** Whole project frames, at least one, that a source range fills at `speed`. */
export function speedDuration(
  sourceIn: RationalTime,
  sourceOut: RationalTime,
  speed: number,
  timebase: TimebaseSpec,
): RationalTime {
  if (speed === 1) return subtractRationalTime(sourceOut, sourceIn);
  const seconds = (rationalTimeToSeconds(sourceOut) - rationalTimeToSeconds(sourceIn)) / speed;
  const frames = Math.round((seconds * timebase.rateNumerator) / timebase.rateDenominator + 1e-6);
  return createRationalTime(Math.max(1, frames), timebase.rateNumerator, timebase.rateDenominator);
}

/** How long a clip lasts on the timeline. */
export function clipTimelineDuration(
  clip: Pick<ParsedClip, 'sourceIn' | 'sourceOut' | 'timelineDuration'>,
): RationalTime {
  return clip.timelineDuration ?? subtractRationalTime(clip.sourceOut, clip.sourceIn);
}

/** The source time a clip shows `offset` into its timeline span, as film.html will save it. */
export function sourceTimeAtOffset(
  sourceIn: RationalTime,
  offset: RationalTime,
  speed: number,
  timebase: TimebaseSpec,
): RationalTime {
  if (speed === 1) return addRationalTime(sourceIn, offset);
  const seconds = rationalTimeToSeconds(sourceIn) + rationalTimeToSeconds(offset) * speed;
  return reconstructRationalSeconds(seconds.toFixed(3), timebase, 'sourceTime');
}

export interface ParsedTrack {
  readonly id: string;
  readonly locked: boolean;
  readonly attrs: Readonly<Record<string, string | true>>;
  readonly clips: readonly ParsedClip[];
}

/** Several pieces that play as one clip; see `groups.ts`. */
export interface ParsedGroup {
  /** The clip that plays them, on one of the film's own tracks. */
  readonly id: string;
  /** Their tracks, bottom first. Times count from the start of the group's contents. */
  readonly tracks: readonly ParsedTrack[];
}

/** What a group's clip names as its source, and the section attributes that hold its contents. */
export const GROUP_SOURCE = 'kator:group';
const GROUP_ATTR = 'data-kator-group';
/** Used in place of `id`, so that a Kator without groups refuses the film and does not misread it. */
const GROUP_TRACK_ATTR = 'data-kator-track';

export interface ParsedFilmDocument {
  readonly width: number;
  readonly height: number;
  readonly timebase: TimebaseSpec;
  /** The film's own tracks. What is inside a group is not among them. */
  readonly tracks: readonly ParsedTrack[];
  /** Absent when there are none. */
  readonly groups?: readonly ParsedGroup[];
  /** Timeline markers in time order. Absent when there are none. */
  readonly markers?: readonly TimelineMarker[];
}

const BODY_OPEN_RE = /<body\b([^>]*)>/i;
const SECTION_OPEN_RE = /<section\b([^>]*)>([\s\S]*?)<\/section>/gi;
const CLIP_ELEMENT_RE = /<(video|iframe|img|audio)\b([^>]*)>(?:<\/\1>)?/gi;
const ATTR_RE = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*"([^"]*)")?/g;
const VIEWPORT_RE = /<meta\b[^>]*name=["']viewport["'][^>]*content=["']([^"']+)["'][^>]*>/i;
const FRAGMENT_RE = /^(.*)#t=([^,#]+),([^,#]+)$/;

function parseAttributes(attrText: string): Record<string, string | true> {
  const attrs: Record<string, string | true> = {};
  ATTR_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ATTR_RE.exec(attrText)) !== null) {
    const key = match[1];
    if (!key) continue;
    attrs[key] = match[2] === undefined ? true : unescapeHtmlAttr(match[2]);
  }
  return attrs;
}

const ATTR_ENTITIES: Readonly<Record<string, string>> = {
  '&quot;': '"',
  '&lt;': '<',
  '&gt;': '>',
  '&#10;': '\n',
  '&amp;': '&',
};

/** Reverses `escapeHtmlAttr` in one pass, so `&amp;lt;` reads back as `&lt;` and not `<`. */
function unescapeHtmlAttr(value: string): string {
  return value.replace(/&(?:quot|lt|gt|amp|#10);/g, (entity) => ATTR_ENTITIES[entity] ?? entity);
}

function escapeHtmlAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('\n', '&#10;');
}

/** Reconstructs exact rational time from persisted 1 ms film.html decimal seconds when within 0.501 ms. */
export function reconstructRationalSeconds(
  rawSeconds: string,
  timebase: TimebaseSpec,
  label: string,
): RationalTime {
  const trimmed = rawSeconds.trim();
  const numeric = trimmed ? Number(trimmed) : Number.NaN;
  if (!Number.isFinite(numeric) || numeric < 0) {
    throw new CoreValidationError(
      'SOURCE_RANGE_OUT_OF_BOUNDS',
      `Invalid non-negative timestamp for ${label}: "${rawSeconds}"`,
    );
  }

  const candidate = secondsToRationalTime(
    numeric,
    timebase.rateNumerator,
    timebase.rateDenominator,
    'round',
  );
  const candidateSec = rationalTimeToSeconds(candidate);
  const quantizationDelta = Math.abs(candidateSec - numeric);

  // If numeric snaps cleanly within the 1 ms OpenFilm serialization window (<= 0.501 ms),
  // restore the authoritative project timebase ticks; otherwise retain exact millisecond rational.
  if (quantizationDelta <= 0.000501) {
    return candidate;
  }
  return createRationalTime(Math.round(numeric * 1000), 1000, 1);
}

function parseViewport(html: string): { width: number; height: number } {
  const match = VIEWPORT_RE.exec(html);
  if (!match?.[1]) {
    return { width: 1920, height: 1080 };
  }
  const widthMatch = /\bwidth\s*=\s*(\d+)/i.exec(match[1]);
  const heightMatch = /\bheight\s*=\s*(\d+)/i.exec(match[1]);
  return {
    width: widthMatch?.[1] ? Number(widthMatch[1]) : 1920,
    height: heightMatch?.[1] ? Number(heightMatch[1]) : 1080,
  };
}

/** Parses canonical film.html into rational clips and tracks while enforcing structural uniqueness. */
export function parseFilmComposition(
  html: string,
  timebase: TimebaseSpec = { rateNumerator: 30000, rateDenominator: 1001 },
): ParsedFilmDocument {
  if (typeof html !== 'string' || !html.includes('<body')) {
    throw new CoreValidationError('UNSUPPORTED_MUTATION', 'Invalid canonical film.html document');
  }

  const { width, height } = parseViewport(html);
  const tracks: ParsedTrack[] = [];
  const seenTrackIds = new Set<string>();
  const seenClipIds = new Set<string>();
  const seenMotionIds = new Set<string>();
  const groups = new Map<string, ParsedTrack[]>();

  SECTION_OPEN_RE.lastIndex = 0;
  let secMatch: RegExpExecArray | null;
  while ((secMatch = SECTION_OPEN_RE.exec(html)) !== null) {
    const rawSecAttrs = secMatch[1] ?? '';
    const secBody = secMatch[2] ?? '';
    const secAttrs = parseAttributes(rawSecAttrs);
    const { [GROUP_ATTR]: groupId, [GROUP_TRACK_ATTR]: innerId, ...ownAttrs } = secAttrs;
    const grouped = typeof groupId === 'string';
    const named = grouped ? innerId : secAttrs['id'];
    const trackId = typeof named === 'string' ? named : '';
    if (!trackId) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        'Every <section> track in film.html must have a stable id attribute',
      );
    }
    if (seenTrackIds.has(trackId)) {
      throw new CoreValidationError(
        'UNSUPPORTED_MUTATION',
        `Duplicate track id "${trackId}" in film.html`,
      );
    }
    seenTrackIds.add(trackId);

    const clips: ParsedClip[] = [];
    CLIP_ELEMENT_RE.lastIndex = 0;
    let clipMatch: RegExpExecArray | null;
    while ((clipMatch = CLIP_ELEMENT_RE.exec(secBody)) !== null) {
      const tag = (clipMatch[1] ?? '').toLowerCase() as ParsedClip['tag'];
      const rawClipAttrs = clipMatch[2] ?? '';
      const rawElement = clipMatch[0];
      const clipAttrs = parseAttributes(rawClipAttrs);
      const clipId = typeof clipAttrs['id'] === 'string' ? clipAttrs['id'] : '';
      const src = typeof clipAttrs['src'] === 'string' ? clipAttrs['src'] : '';
      if (!clipId || !src) {
        throw new CoreValidationError(
          'UNSUPPORTED_MUTATION',
          `Clip in track "${trackId}" is missing required id or src attribute`,
        );
      }
      if (seenClipIds.has(clipId)) {
        throw new CoreValidationError(
          'UNSUPPORTED_MUTATION',
          `Duplicate clip id "${clipId}" in film.html`,
        );
      }
      seenClipIds.add(clipId);

      const frag = FRAGMENT_RE.exec(src);
      if (!frag?.[1] || !frag[2] || !frag[3]) {
        throw new CoreValidationError(
          'SOURCE_RANGE_OUT_OF_BOUNDS',
          `Clip "${clipId}" must declare #t=start,end media fragment bounds`,
        );
      }
      const sourcePath = frag[1];
      const sourceIn = reconstructRationalSeconds(frag[2], timebase, `${clipId}.sourceIn`);
      const sourceOut = reconstructRationalSeconds(frag[3], timebase, `${clipId}.sourceOut`);
      assertHalfOpenInterval(sourceIn, sourceOut);

      const atRaw = typeof clipAttrs['at'] === 'string' ? clipAttrs['at'] : '0';
      const at = reconstructRationalSeconds(atRaw, timebase, `${clipId}.at`);
      const motionRaw = clipAttrs[MOTION_ATTR];
      if (motionRaw !== undefined) {
        const motion = parseClipMotionSequence(motionRaw);
        if (seenMotionIds.has(motion.sequenceId)) {
          throw new CoreValidationError(
            'UNSUPPORTED_MUTATION',
            `Duplicate motion sequence id "${motion.sequenceId}" in film.html`,
          );
        }
        seenMotionIds.add(motion.sequenceId);
        if (seenMotionIds.size > MAX_MOTION_SEQUENCES) {
          throw new CoreValidationError(
            'UNSUPPORTED_MUTATION',
            `film.html holds more than ${String(MAX_MOTION_SEQUENCES)} motion sequences`,
          );
        }
      }
      const speed = clipSpeed({ attrs: clipAttrs });
      const savedDuration = clipAttrs[SPEED_DURATION_ATTR];
      let timelineDuration: RationalTime | undefined;
      if (speed !== 1) {
        timelineDuration =
          typeof savedDuration === 'string'
            ? reconstructRationalSeconds(savedDuration, timebase, `${clipId}.duration`)
            : speedDuration(sourceIn, sourceOut, speed, timebase);
        if (rationalTimeToSeconds(timelineDuration) <= 0) {
          throw new CoreValidationError(
            'SOURCE_RANGE_OUT_OF_BOUNDS',
            `Clip "${clipId}" has no length on the timeline`,
          );
        }
      }

      clips.push({
        id: clipId,
        tag,
        src,
        sourcePath,
        sourceIn,
        sourceOut,
        at,
        disabled: clipAttrs['disabled'] === true,
        attrs: clipAttrs,
        ...(timelineDuration ? { timelineDuration } : {}),
        rawElement,
      });
    }

    const track: ParsedTrack = {
      id: trackId,
      locked: secAttrs['locked'] === true,
      attrs: grouped ? { ...ownAttrs, id: trackId } : secAttrs,
      clips,
    };
    if (!grouped) tracks.push(track);
    else if (groups.has(groupId)) groups.get(groupId)!.push(track);
    else groups.set(groupId, [track]);
  }

  const groupClips = new Set(
    tracks.flatMap((track) => track.clips.flatMap((c) => (isGroupClip(c) ? [c.id] : []))),
  );
  const nested = [...groups.values()].flat().some((track) => track.clips.some(isGroupClip));
  if (
    nested ||
    groupClips.size !== groups.size ||
    [...groups.keys()].some((id) => !groupClips.has(id))
  ) {
    throw new CoreValidationError(
      'UNSUPPORTED_MUTATION',
      nested
        ? 'A group in film.html cannot hold another group'
        : 'Every group in film.html must have its clip and its contents',
    );
  }

  const bodyAttrs = parseAttributes(BODY_OPEN_RE.exec(html)?.[1] ?? '');
  const markers = parseMarkers(bodyAttrs[MARKERS_ATTR], timebase);
  return {
    width,
    height,
    timebase,
    tracks,
    ...(groups.size
      ? { groups: [...groups].map(([id, contents]) => ({ id, tracks: contents })) }
      : {}),
    ...(markers.length ? { markers } : {}),
  };
}

/** Whether a clip plays a group of pieces. */
export function isGroupClip(clip: Pick<ParsedClip, 'sourcePath'>): boolean {
  return clip.sourcePath === GROUP_SOURCE;
}

function serializeAttributes(attrs: Readonly<Record<string, string | true>>): string {
  const parts: string[] = [];
  for (const [key, val] of Object.entries(attrs)) {
    if (val === true) {
      parts.push(key);
    } else {
      parts.push(`${key}="${escapeHtmlAttr(val)}"`);
    }
  }
  return parts.join(' ');
}

function serializeClip(clip: ParsedClip): string {
  if (clip.rawElement !== undefined) {
    return clip.rawElement;
  }
  const inStr = formatMediaFragmentSeconds(clip.sourceIn, 3);
  const outStr = formatMediaFragmentSeconds(clip.sourceOut, 3);
  const atStr = formatMediaFragmentSeconds(clip.at, 3);

  const attrs: Record<string, string | true> = { ...clip.attrs };
  if (clip.timelineDuration) {
    attrs[SPEED_DURATION_ATTR] = formatMediaFragmentSeconds(clip.timelineDuration, 3);
  } else {
    delete attrs[SPEED_DURATION_ATTR];
  }
  attrs['id'] = clip.id;
  attrs['src'] = `${clip.sourcePath}#t=${inStr},${outStr}`;
  attrs['at'] = atStr;
  if (clip.disabled) {
    attrs['disabled'] = true;
  } else {
    delete attrs['disabled'];
  }

  const ordered: Record<string, string | true> = {};
  for (const priorityKey of ['id', 'src', 'at', 'disabled']) {
    if (priorityKey in attrs && attrs[priorityKey] !== undefined) {
      ordered[priorityKey] = attrs[priorityKey];
    }
  }
  for (const [k, v] of Object.entries(attrs)) {
    if (!(k in ordered)) {
      ordered[k] = v;
    }
  }
  return `<${clip.tag} ${serializeAttributes(ordered)}></${clip.tag}>`;
}

/** Serializes canonical film.html, preserving raw spans for untouched clips. */
export function serializeFilmComposition(doc: ParsedFilmDocument): string {
  const serializeTrack = (track: ParsedTrack, groupId?: string) => {
    const name: Record<string, string> =
      groupId === undefined
        ? { id: track.id }
        : { [GROUP_ATTR]: groupId, [GROUP_TRACK_ATTR]: track.id };
    const attrs: Record<string, string | true> = { ...track.attrs, ...name };
    if (groupId !== undefined) delete attrs['id'];
    if (track.locked) {
      attrs['locked'] = true;
    } else {
      delete attrs['locked'];
    }
    const ordered: Record<string, string | true> = { ...name };
    if (track.locked) ordered['locked'] = true;
    for (const [k, v] of Object.entries(attrs)) {
      if (!(k in ordered)) ordered[k] = v;
    }
    const inner = track.clips.map((c) => `  ${serializeClip(c)}`).join('\n');
    return `<section ${serializeAttributes(ordered)}>\n${inner ? `${inner}\n` : ''}</section>`;
  };
  const sections = [
    ...doc.tracks.map((track) => serializeTrack(track)),
    ...(doc.groups ?? []).flatMap(({ id, tracks }) =>
      tracks.map((track) => serializeTrack(track, id)),
    ),
  ];

  const body = doc.markers?.length
    ? `<body ${serializeAttributes({ [MARKERS_ATTR]: serializeMarkers(doc.markers) })}>`
    : '<body>';
  return `<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=${String(doc.width)}, height=${String(doc.height)}">\n</head>\n${body}\n${sections.join('\n')}\n</body>\n</html>\n`;
}

/** Computes exact rational timeline duration across all enabled clips. */
export function computeCompositionDuration(doc: ParsedFilmDocument): RationalTime {
  let maxEnd = createRationalTime('0', doc.timebase.rateNumerator, doc.timebase.rateDenominator);
  for (const track of doc.tracks) {
    for (const clip of track.clips) {
      if (clip.disabled) continue;
      const clipEnd = addRationalTime(clip.at, clipTimelineDuration(clip));
      if (compareRationalTime(clipEnd, maxEnd) > 0) {
        maxEnd = clipEnd;
      }
    }
  }
  return maxEnd;
}
