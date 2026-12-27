import type { RationalTime } from '@kator/contracts';
import {
  clipSpeed,
  clipTimelineDuration,
  isGroupClip,
  sourceTimeAtOffset,
  type ParsedClip,
  type ParsedFilmDocument,
  type ParsedTrack,
  type TimebaseSpec,
} from './film.js';
import type { PixelRect } from './reel.js';
import {
  CoreValidationError,
  addRationalTime,
  compareRationalTime,
  createRationalTime,
  rationalTimeToSeconds,
  subtractRationalTime,
} from './timing.js';

/**
 * Groups: several pieces that play as one clip. In `film.html` the group is an ordinary clip, and
 * its contents are sections that name it. Inside, times count from the start of the contents;
 * everywhere else, a piece is named by its own ID and by its time on the film's timeline. The
 * contents are drawn on a clear picture as large as the stage, and the group's settings apply to
 * that picture, as they do to a title. Without settings the pieces are drawn as if ungrouped.
 */
export const GROUP_MIDDLE_ATTR = 'data-kator-middle';
export const GROUP_NAME_ATTR = 'data-label';
export const GROUP_NAME_MAX = 80;

/** What a group grows and turns around, as fractions of the stage. */
export interface GroupMiddle {
  readonly x: number;
  readonly y: number;
}

function reject(message: string): never {
  throw new CoreValidationError('UNSUPPORTED_MUTATION', message);
}

export function validateGroupName(value: unknown): string {
  // eslint-disable-next-line no-control-regex
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f]/.test(value) || !value.trim()) {
    reject('A group name must be one line of text');
  }
  const name = value.trim();
  if ([...name].length > GROUP_NAME_MAX) {
    reject(`A group name can hold ${String(GROUP_NAME_MAX)} characters`);
  }
  return name;
}

export function validateGroupMiddle(value: unknown): GroupMiddle {
  const { x, y, ...rest } = (value && typeof value === 'object' ? value : {}) as Partial<
    Record<string, unknown>
  >;
  const fits = (part: unknown): part is number =>
    typeof part === 'number' && Number.isFinite(part) && part >= 0 && part <= 1;
  if (!fits(x) || !fits(y) || Object.keys(rest).length) {
    reject('A group’s middle must be { x, y }, each from 0 to 1');
  }
  const round = (part: number) => Math.round(part * 10_000) / 10_000;
  return { x: round(x), y: round(y) };
}

export function groupMiddle(clip: Pick<ParsedClip, 'attrs'>): GroupMiddle {
  const raw = clip.attrs[GROUP_MIDDLE_ATTR];
  if (typeof raw !== 'string') return { x: 0.5, y: 0.5 };
  const [x, y, ...rest] = raw.split(',').map(Number);
  return validateGroupMiddle({ x, y, ...rest });
}

/** The middle of what the given boxes cover of the stage, as fractions of it. */
export function middleOfBoxes(
  boxes: readonly PixelRect[],
  stage: { readonly width: number; readonly height: number },
): GroupMiddle {
  const along = (
    from: (box: PixelRect) => number,
    size: (box: PixelRect) => number,
    whole: number,
  ) => {
    const inside = (value: number) => Math.min(whole, Math.max(0, value));
    const low = Math.min(...boxes.map((box) => inside(from(box))));
    const high = Math.max(...boxes.map((box) => inside(from(box) + size(box))));
    return boxes.length ? (low + high) / 2 / whole : 0.5;
  };
  return validateGroupMiddle({
    x: along(
      ({ x }) => x,
      ({ width }) => width,
      stage.width,
    ),
    y: along(
      ({ y }) => y,
      ({ height }) => height,
      stage.height,
    ),
  });
}

const MAX_GROUP_SCALE = 4;
const MAX_GROUP_PIXELS = 17_000_000;

/** How many times larger to draw a group that grows to `zoom`; see `titleDrawScale`. */
export function groupDrawScale(
  stage: { readonly width: number; readonly height: number },
  zoom: number,
): number {
  const room = Math.sqrt(MAX_GROUP_PIXELS / (stage.width * stage.height));
  return Math.max(1, Math.floor(Math.min(MAX_GROUP_SCALE, Math.ceil(zoom - 0.1), room)));
}

/** The film time at which the contents of a group begin, before what a trim hides. */
export function groupOrigin(clip: Pick<ParsedClip, 'at' | 'sourceIn'>): RationalTime {
  return subtractRationalTime(clip.at, clip.sourceIn);
}

/** Where the last piece ends, in the group's own time. */
export function contentsEnd(
  tracks: readonly Pick<ParsedTrack, 'clips'>[],
  timebase: TimebaseSpec,
): RationalTime {
  return tracks
    .flatMap((track) => track.clips)
    .map((clip) => addRationalTime(clip.at, clipTimelineDuration(clip)))
    .reduce(
      (last, end) => (compareRationalTime(end, last) > 0 ? end : last),
      createRationalTime(0, timebase.rateNumerator, timebase.rateDenominator),
    );
}

export function withoutRaw(clip: ParsedClip): ParsedClip {
  const { rawElement: _raw, ...rest } = clip;
  return rest;
}

/**
 * The part of a clip that lies in [from, to), or null when none of it does. Times are those of the
 * clip's own timeline.
 */
export function cutClip(
  clip: ParsedClip,
  from: RationalTime,
  to: RationalTime,
  timebase: TimebaseSpec,
): ParsedClip | null {
  const end = addRationalTime(clip.at, clipTimelineDuration(clip));
  const headCut = compareRationalTime(clip.at, from) < 0;
  const tailCut = compareRationalTime(end, to) > 0;
  if (!headCut && !tailCut) return clip;
  const at = headCut ? from : clip.at;
  const last = tailCut ? to : end;
  if (rationalTimeToSeconds(last) - rationalTimeToSeconds(at) < 0.001) return null;
  const speed = clipSpeed(clip);
  const sourceAt = (time: RationalTime) =>
    sourceTimeAtOffset(clip.sourceIn, subtractRationalTime(time, clip.at), speed, timebase);
  const sourceIn = headCut ? sourceAt(at) : clip.sourceIn;
  const sourceOut = tailCut ? sourceAt(last) : clip.sourceOut;
  if (compareRationalTime(sourceIn, sourceOut) >= 0) return null;
  return {
    ...withoutRaw(clip),
    at,
    sourceIn,
    sourceOut,
    ...(clip.timelineDuration ? { timelineDuration: subtractRationalTime(last, at) } : {}),
  };
}

export interface FilmGroup {
  readonly clip: ParsedClip;
  /** The track the group's clip is on. */
  readonly track: ParsedTrack;
  /** Its contents, in their own time. */
  readonly tracks: readonly ParsedTrack[];
}

/** Every group of a film, by its ID. */
export function filmGroups(
  doc: Pick<ParsedFilmDocument, 'tracks' | 'groups'>,
): ReadonlyMap<string, FilmGroup> {
  const contents = new Map((doc.groups ?? []).map((group) => [group.id, group.tracks]));
  const groups = new Map<string, FilmGroup>();
  if (!contents.size) return groups;
  for (const track of doc.tracks) {
    for (const clip of track.clips) {
      const tracks = isGroupClip(clip) ? contents.get(clip.id) : undefined;
      if (tracks) groups.set(clip.id, { clip, track, tracks });
    }
  }
  return groups;
}

const FLAGS = ['muted', 'hidden'] as const;

/** A group's tracks with their pieces at film times, as muted, hidden and locked as the group is. */
export function placedContents(
  { clip: group, track: outer, tracks }: FilmGroup,
  /** Set to leave out what a trim of the group hides. */
  trimmed?: TimebaseSpec,
): ParsedTrack[] {
  const origin = groupOrigin(group);
  return tracks.map((track) => ({
    id: track.id,
    locked: track.locked || outer.locked,
    attrs: {
      ...track.attrs,
      ...Object.fromEntries(
        FLAGS.flatMap((flag) => (outer.attrs[flag] === undefined ? [] : [[flag, true]])),
      ),
    },
    clips: track.clips.flatMap((clip) => {
      const shown = trimmed ? cutClip(clip, group.sourceIn, group.sourceOut, trimmed) : clip;
      if (!shown) return [];
      return [
        {
          ...withoutRaw(shown),
          at: addRationalTime(shown.at, origin),
          disabled: shown.disabled || group.disabled,
        },
      ];
    }),
  }));
}

/** The tracks a list of clips is on: the film's own, then those of each group, all at film times. */
export function filmScopes(
  doc: ParsedFilmDocument,
): readonly { readonly groupId: string | null; readonly tracks: readonly ParsedTrack[] }[] {
  return [
    { groupId: null, tracks: doc.tracks },
    ...[...filmGroups(doc)].map(([groupId, group]) => ({
      groupId,
      tracks: placedContents(group),
    })),
  ];
}

/** Every clip of a film at its film time, with the groups and all of their pieces. */
export function everyClip(doc: ParsedFilmDocument): ParsedClip[] {
  return filmScopes(doc).flatMap(({ tracks }) => tracks.flatMap((track) => track.clips));
}

/**
 * The film with every piece on tracks of the film. The contents of a group follow the track its
 * clip is on, which is where they are drawn. The groups' own clips stay in their places.
 */
export function flattenGroups(doc: ParsedFilmDocument): ParsedFilmDocument {
  const groups = [...filmGroups(doc).values()];
  if (!groups.length) return doc;
  const { groups: _groups, ...rest } = doc;
  return {
    ...rest,
    tracks: doc.tracks.flatMap((track) => [
      track,
      ...groups
        .filter((group) => group.track === track)
        .flatMap((group) => placedContents(group, doc.timebase)),
    ]),
  };
}
