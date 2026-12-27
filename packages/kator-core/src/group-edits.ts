import type { EditCommand, RationalTime } from '@kator/contracts';
import { isCaptionClip } from './captions.js';
import {
  GROUP_SOURCE,
  clipTimelineDuration,
  isGroupClip,
  type ParsedClip,
  type TimebaseSpec,
} from './film.js';
import {
  GROUP_MIDDLE_ATTR,
  GROUP_NAME_ATTR,
  contentsEnd,
  cutClip,
  groupOrigin,
  withoutRaw,
  type GroupMiddle,
} from './groups.js';
import { clipLinkId } from './links.js';
import { inferTrackKind } from './media-kind.js';
import {
  CoreValidationError,
  addRationalTime,
  compareRationalTime,
  createRationalTime,
  rationalTimeToSeconds,
  subtractRationalTime,
} from './timing.js';

export interface MutableTrack {
  id: string;
  locked: boolean;
  attrs: Record<string, string | true>;
  clips: ParsedClip[];
}

export interface MutableFilm {
  readonly tracks: MutableTrack[];
  /** What each group holds, by its ID. */
  readonly groups: Map<string, MutableTrack[]>;
  readonly timebase: TimebaseSpec;
  /** Tracks that later commands of the edit name: not taken away when empty, nor used for others. */
  laterTracks: ReadonlySet<string>;
}

/** The tracks an edit works on: the film's own, or those of one group. */
export interface EditScope {
  readonly tracks: MutableTrack[];
  readonly groupId: string | null;
}

/** The most tracks a film, or a group, can hold. */
export const MAX_TRACKS = 24;

type Checked = (track: MutableTrack, clipId: string, property: string) => void;

function reject(message: string): never {
  throw new CoreValidationError('UNSUPPORTED_MUTATION', message);
}

const endOf = (clip: ParsedClip) => addRationalTime(clip.at, clipTimelineDuration(clip));
const isBefore = (a: RationalTime, b: RationalTime) => compareRationalTime(a, b) < 0;
const overlaps = (clip: ParsedClip, from: RationalTime, to: RationalTime) =>
  isBefore(clip.at, to) && isBefore(from, endOf(clip));
const kindOf = (track: MutableTrack) => inferTrackKind(track.id, track.clips[0]?.tag);

export function scopesOf(film: MutableFilm): EditScope[] {
  return [
    { tracks: film.tracks, groupId: null },
    ...[...film.groups].map(([groupId, tracks]) => ({ tracks, groupId })),
  ];
}

const holdsClip = (scope: EditScope, clipId: string) =>
  scope.tracks.some((track) => track.clips.some((clip) => clip.id === clipId));
const holdsTrack = (scope: EditScope, trackId: string) =>
  scope.tracks.some((track) => track.id === trackId);

/** A group's clip and the track it is on. */
export function groupPlace(
  film: MutableFilm,
  groupId: string,
): { readonly track: MutableTrack; readonly index: number; readonly clip: ParsedClip } {
  for (const track of film.tracks) {
    const index = track.clips.findIndex((clip) => clip.id === groupId && isGroupClip(clip));
    if (index >= 0) return { track, index, clip: track.clips[index]! };
  }
  return reject(`Unknown group "${groupId}"`);
}

/** Splits a command into parts for the film and for the groups whose pieces it names. */
export function scopedCommands(
  film: MutableFilm,
  cmd: EditCommand,
): { readonly scope: EditScope; readonly cmd: EditCommand }[] {
  const scopes = scopesOf(film);
  const top = scopes[0]!;
  if (scopes.length === 1 && !(cmd.kind === 'addTrack' && cmd.groupId))
    return [{ scope: top, cmd }];
  if (cmd.kind === 'shiftClips' || cmd.kind === 'setLink') {
    const parts = scopes.flatMap((scope) => {
      const clipIds = cmd.clipIds.filter((id) =>
        scope === top
          ? !scopes.some((other) => other !== top && holdsClip(other, id))
          : holdsClip(scope, id),
      );
      return clipIds.length ? [{ scope, cmd: { ...cmd, clipIds } }] : [];
    });
    if (cmd.kind === 'setLink' && parts.length > 1) {
      reject('Clips can only be linked when they are in the same group');
    }
    return parts;
  }

  const onlyHere = (scope: EditScope, what: string, has: (other: EditScope) => boolean) => {
    if (scopes.some((other) => other !== scope && has(other))) reject(`${what} is already used`);
  };
  let scope = top;
  if (cmd.kind === 'addTrack') {
    if (cmd.groupId) {
      const { groupId } = cmd;
      scope =
        scopes.find((item) => item.groupId === groupId) ?? reject(`Unknown group "${groupId}"`);
    }
    onlyHere(scope, `Track id "${cmd.trackId}"`, (other) => holdsTrack(other, cmd.trackId));
  } else if (cmd.kind === 'setCaptions') {
    const taken = cmd.cues.find(({ clipId }) =>
      scopes.some((other) => other !== top && holdsClip(other, clipId)),
    );
    if (taken) reject(`Clip id "${taken.clipId}" is already used in a group`);
  } else if (cmd.kind === 'setCaption') {
    onlyHere(top, `Clip id "${cmd.cue.clipId}"`, (other) => holdsClip(other, cmd.cue.clipId));
  } else if (cmd.kind === 'insertClip' || cmd.kind === 'applyTemplate' || cmd.kind === 'move') {
    scope = scopes.find((item) => holdsTrack(item, cmd.trackId)) ?? top;
    if (cmd.kind === 'move') {
      if (scopes.some((other) => other !== scope && holdsClip(other, cmd.clipId))) {
        reject(`Clip "${cmd.clipId}" and track "${cmd.trackId}" are not in the same group`);
      }
    } else {
      onlyHere(scope, `Clip id "${cmd.clipId}"`, (other) => holdsClip(other, cmd.clipId));
    }
  } else if ('clipId' in cmd) {
    scope = scopes.find((item) => holdsClip(item, cmd.clipId)) ?? top;
    if (cmd.kind === 'split') {
      onlyHere(scope, `Clip id "${cmd.newClipId}"`, (other) => holdsClip(other, cmd.newClipId));
    }
  } else if ('trackId' in cmd && cmd.kind !== 'makeGroup') {
    scope = scopes.find((item) => holdsTrack(item, cmd.trackId)) ?? top;
  }
  if (scope.groupId === null || !('at' in cmd)) return [{ scope, cmd }];
  const at = subtractRationalTime(cmd.at, groupOrigin(groupPlace(film, scope.groupId).clip));
  if (rationalTimeToSeconds(at) < 0) {
    throw new CoreValidationError(
      'SOURCE_RANGE_OUT_OF_BOUNDS',
      `Clip "${cmd.clipId}" cannot be before the start of its group "${scope.groupId}"`,
    );
  }
  return [{ scope, cmd: { ...cmd, at } }];
}

/** A group that showed all of its contents shows all of them again, up to the next clip. */
export function fitGroup(film: MutableFilm, groupId: string, endBefore: RationalTime): boolean {
  const { track, index, clip } = groupPlace(film, groupId);
  const contents = film.groups.get(groupId)!;
  // Emptied in the middle of a batch; what is still empty after it is taken away.
  if (!contents.some((item) => item.clips.length)) return false;
  let end = contentsEnd(contents, film.timebase);
  const wasWhole = rationalTimeToSeconds(clip.sourceOut) > rationalTimeToSeconds(endBefore) - 0.001;
  if (!wasWhole && compareRationalTime(clip.sourceOut, end) <= 0) return false;
  if (compareRationalTime(end, clip.sourceOut) > 0) {
    const origin = groupOrigin(clip);
    for (const next of track.clips) {
      const room = subtractRationalTime(next.at, origin);
      if (next !== clip && !isBefore(next.at, endOf(clip)) && isBefore(room, end)) end = room;
    }
  }
  if (compareRationalTime(end, clip.sourceOut) === 0) return false;
  track.clips[index] = { ...withoutRaw(clip), sourceOut: end };
  return true;
}

/** Takes away groups nothing is left in, and refuses one of which nothing would be seen. */
export function dropEmptyGroups(film: MutableFilm, affected: Set<string>): void {
  for (const [groupId, contents] of [...film.groups]) {
    const { track, index, clip } = groupPlace(film, groupId);
    if (!contents.some((item) => item.clips.length)) {
      track.clips.splice(index, 1);
      film.groups.delete(groupId);
      affected.add(groupId);
    } else if (compareRationalTime(clip.sourceIn, clip.sourceOut) >= 0) {
      throw new CoreValidationError(
        'SOURCE_RANGE_OUT_OF_BOUNDS',
        `Everything left in group "${groupId}" is before the part of it that is shown`,
      );
    }
  }
}

/** A track ID of this kind that nothing in the film uses. */
function freeTrackId(film: MutableFilm, kind: 'video' | 'audio' | 'overlay'): string {
  const taken = new Set([
    ...film.laterTracks,
    ...scopesOf(film).flatMap((scope) => scope.tracks.map((track) => track.id)),
  ]);
  const letter = { video: 'v', audio: 'a', overlay: 't' }[kind];
  for (let n = 1; ; n += 1) if (!taken.has(letter + String(n))) return letter + String(n);
}

function assertTrackRoom(tracks: readonly MutableTrack[]): void {
  if (tracks.length >= MAX_TRACKS) {
    reject(`A project can hold at most ${String(MAX_TRACKS)} tracks`);
  }
}

export function makeGroup(
  film: MutableFilm,
  cmd: Extract<EditCommand, { kind: 'makeGroup' }>,
  affected: Set<string>,
  assertNotLocked: Checked,
  middleOf: (pictures: readonly ParsedClip[]) => GroupMiddle,
): void {
  const { tracks, timebase } = film;
  const { groupId } = cmd;
  if (scopesOf(film).some((scope) => holdsClip(scope, groupId))) {
    reject(`Clip id "${groupId}" is already used`);
  }
  const chosen = new Set(cmd.clipIds);
  const all = tracks.flatMap((track) => track.clips);
  for (const id of cmd.clipIds) {
    const clip = all.find((item) => item.id === id);
    if (!clip) {
      if (scopesOf(film).some((scope) => holdsClip(scope, id))) {
        reject(`Clip "${id}" is already in a group; a group cannot hold another`);
      }
      throw new CoreValidationError('MISSING_ASSET', `Unknown clip "${id}"`);
    }
    if (isGroupClip(clip)) reject(`"${id}" is a group; a group cannot hold another`);
    if (isCaptionClip(clip)) reject(`"${id}" is a subtitle, which cannot be in a group`);
    const link = clipLinkId(clip);
    if (link) for (const other of all) if (clipLinkId(other) === link) chosen.add(other.id);
  }

  // Bottom first, each with the pieces that leave it.
  const sources = tracks.flatMap((track, index) => {
    const clips = track.clips.filter((clip) => chosen.has(clip.id));
    for (const clip of clips) assertNotLocked(track, clip.id, 'move');
    return clips.length ? [{ track, index, clips, kind: kindOf(track) }] : [];
  });
  const pictures = sources.filter(({ kind }) => kind !== 'audio');
  const top = pictures.at(-1);
  if (!top) reject('A group needs at least one clip that can be seen');
  const pieces = sources.flatMap((source) => source.clips);
  const from = pieces.map((clip) => clip.at).reduce((a, b) => (isBefore(b, a) ? b : a));
  const to = pieces.map(endOf).reduce((a, b) => (isBefore(a, b) ? b : a));

  // Every piece ends up where the topmost is, so nothing may lie between two of them.
  tracks.forEach((track, index) => {
    if (index > top.index || kindOf(track) === 'audio' || track.attrs['hidden'] !== undefined)
      return;
    for (const clip of track.clips) {
      if (chosen.has(clip.id) || clip.disabled) continue;
      const covers = pictures.some(
        (source) =>
          source.index < index &&
          source.clips.some((piece) => overlaps(clip, piece.at, endOf(piece))),
      );
      if (covers) {
        reject(
          `Clip "${clip.id}" lies between the clips to group and covers one of them; group it too, or move it first`,
        );
      }
    }
  });

  const contents: MutableTrack[] = [];
  film.groups.set(groupId, contents);
  for (const { track, clips, kind } of sources) {
    const id = freeTrackId(film, kind);
    contents.push({
      id,
      locked: false,
      attrs: { ...track.attrs, id },
      clips: clips.map((clip) => ({
        ...withoutRaw(clip),
        at: subtractRationalTime(clip.at, from),
      })),
    });
    track.clips = track.clips.filter((clip) => !chosen.has(clip.id));
  }

  const wanted = cmd.trackId === undefined ? null : tracks.find(({ id }) => id === cmd.trackId);
  if (wanted === undefined || (wanted && kindOf(wanted) !== 'overlay')) {
    reject(`Track "${String(cmd.trackId)}" is not a title track, which a group needs`);
  }
  if (wanted) assertNotLocked(wanted, groupId, 'move');
  let home = wanted ?? top.track;
  const isFree = !home.clips.some((clip) => overlaps(clip, from, to));
  // A hidden or silent track says so about its own pieces, not about the whole group.
  const plain = home.attrs['hidden'] === undefined && home.attrs['muted'] === undefined;
  if (wanted) {
    if (!isFree) reject(`Track "${wanted.id}" is not free where the group would be`);
  } else if (top.kind !== 'overlay' || !isFree || !plain) {
    const id = freeTrackId(film, 'overlay');
    home = { id, locked: false, attrs: { id }, clips: [] };
    tracks.splice(tracks.indexOf(top.track) + 1, 0, home);
  }
  const middle = cmd.middle ?? middleOf(pictures.flatMap((source) => source.clips));
  home.clips.push({
    id: groupId,
    tag: 'iframe',
    src: GROUP_SOURCE,
    sourcePath: GROUP_SOURCE,
    sourceIn: createRationalTime(0, timebase.rateNumerator, timebase.rateDenominator),
    sourceOut: subtractRationalTime(to, from),
    at: from,
    disabled: false,
    attrs: {
      ...(cmd.name ? { [GROUP_NAME_ATTR]: cmd.name } : {}),
      ...(middle.x === 0.5 && middle.y === 0.5 && !cmd.middle
        ? {}
        : { [GROUP_MIDDLE_ATTR]: `${String(middle.x)},${String(middle.y)}` }),
    },
  });

  // Tracks this emptied go away, but not the last one for pictures or for sound.
  for (const { track, kind } of sources) {
    if (film.laterTracks.has(track.id)) continue;
    const rest = tracks.filter((item) => kindOf(item) === kind);
    if (!track.clips.length && (kind === 'overlay' || rest.length > 1)) {
      tracks.splice(tracks.indexOf(track), 1);
    }
  }
  if (tracks.length > MAX_TRACKS) assertTrackRoom(tracks);
  for (const clip of pieces) affected.add(clip.id);
  affected.add(groupId);
}

export function ungroup(
  film: MutableFilm,
  groupId: string,
  affected: Set<string>,
  assertNotLocked: Checked,
  withoutFades: (clip: ParsedClip, head: boolean, tail: boolean) => ParsedClip,
): void {
  const { tracks, timebase } = film;
  const { track: home, index, clip: group } = groupPlace(film, groupId);
  assertNotLocked(home, groupId, 'ungroup');
  const contents = film.groups.get(groupId)!;
  const origin = groupOrigin(group);
  home.clips.splice(index, 1);
  film.groups.delete(groupId);

  const pieces = contents.map((track) => ({
    ...track,
    clips: track.clips.flatMap((clip) => {
      const shown = cutClip(clip, group.sourceIn, group.sourceOut, timebase);
      affected.add(clip.id);
      if (!shown) return [];
      const head = compareRationalTime(shown.at, clip.at) !== 0;
      const tail = compareRationalTime(endOf(shown), endOf(clip)) !== 0;
      const kept = head || tail ? withoutFades(shown, head, tail) : shown;
      return [{ ...withoutRaw(kept), at: addRationalTime(shown.at, origin) }];
    }),
  }));

  const isFree = (track: MutableTrack, clips: readonly ParsedClip[]) =>
    clips.every((clip) => !track.clips.some((other) => overlaps(other, clip.at, endOf(clip))));
  const isPlain = (track: MutableTrack) =>
    !track.locked && track.attrs['hidden'] === undefined && track.attrs['muted'] === undefined;
  const used = new Set<MutableTrack>();
  const join = (target: MutableTrack, inner: MutableTrack) => {
    target.clips.push(...inner.clips);
    used.add(target);
  };

  // From the top down, so that each lands on or below the place of the one before it.
  let cursor = tracks.indexOf(home);
  for (const inner of pieces.filter((track) => kindOf(track) !== 'audio').reverse()) {
    if (!inner.clips.length) continue;
    const kind = kindOf(inner);
    let target: MutableTrack | null = null;
    for (let i = cursor; i >= 0 && isPlain(inner); i -= 1) {
      const track = tracks[i]!;
      if (kindOf(track) === 'audio') continue;
      if (!isFree(track, inner.clips)) break;
      if (kindOf(track) !== kind || !isPlain(track) || used.has(track)) continue;
      target = track;
      cursor = i;
      break;
    }
    if (target) {
      join(target, inner);
      cursor -= 1;
      continue;
    }
    assertTrackRoom(tracks);
    tracks.splice(cursor + 1, 0, inner);
    used.add(inner);
  }
  for (const inner of pieces.filter((track) => kindOf(track) === 'audio')) {
    if (!inner.clips.length) continue;
    const target = tracks.find(
      (track) =>
        kindOf(track) === 'audio' &&
        isPlain(track) &&
        isPlain(inner) &&
        !used.has(track) &&
        isFree(track, inner.clips),
    );
    if (target) join(target, inner);
    else {
      assertTrackRoom(tracks);
      const last = tracks.findLastIndex((track) => kindOf(track) === 'audio');
      tracks.splice(last >= 0 ? last + 1 : tracks.length, 0, inner);
      used.add(inner);
    }
  }
  if (!home.clips.length && kindOf(home) === 'overlay' && !film.laterTracks.has(home.id)) {
    tracks.splice(tracks.indexOf(home), 1);
  }
  affected.add(groupId);
}
