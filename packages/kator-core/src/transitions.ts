import type {
  CaptionCue,
  ClipFades,
  ClipTransition,
  EditCommand,
  ProjectMetadata,
  RationalTime,
  TimelineMarker,
  TransitionType,
} from '@kator/contracts';
import { MIN_CAPTION_MS, clipToCaptionCue, isCaptionClip, isCaptionTrack } from './captions.js';
import {
  clipSpeed,
  clipTimelineDuration,
  sourceTimeAtOffset,
  speedDuration,
  type ParsedFilmDocument,
  type TimebaseSpec,
} from './film.js';
import { clipLinkId } from './links.js';
import { inferTrackKind } from './media-kind.js';
import { FADE_MAX_MS, clipFades } from './reel.js';
import { CoreValidationError, createRationalTime, rationalTimeToSeconds } from './timing.js';

/**
 * Transitions between two pictures. A film holds no transition as an object: one is a pair of
 * fades, and for a dissolve an overlap of the two clips on two tracks, so everything it is made of
 * can be edited like any other clip. It is planned here once, for the editor and for agents, and
 * recognised again by what it is made of.
 */
export const TRANSITION_TYPES = ['dissolve', 'fade_black'] as const satisfies TransitionType[];
export const TRANSITION_MIN_MS = 100;
export const TRANSITION_MAX_MS = FADE_MAX_MS;
export const DEFAULT_TRANSITION_MS = 500;
const MIN_FRAMES = 2;
const MAX_TRACKS = 24;

export function validateTransition(raw: unknown): ClipTransition | null {
  const reject = (message: string): never => {
    throw new CoreValidationError('UNSUPPORTED_MUTATION', message);
  };
  if (raw === null) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return reject('transition must be an object or null');
  }
  const value = raw as Readonly<Record<string, unknown>>;
  const extra = Object.keys(value).find((key) => key !== 'type' && key !== 'durationMs');
  if (extra) reject(`Unexpected property "${extra}" in transition`);
  const type = TRANSITION_TYPES.find((item) => item === value['type']);
  if (!type) return reject(`transition.type must be one of ${TRANSITION_TYPES.join(', ')}`);
  const { durationMs } = value;
  if (
    typeof durationMs !== 'number' ||
    !(durationMs >= TRANSITION_MIN_MS && durationMs <= TRANSITION_MAX_MS)
  ) {
    return reject(
      `transition.durationMs must be from ${String(TRANSITION_MIN_MS)} to ${String(TRANSITION_MAX_MS)}`,
    );
  }
  return { type, durationMs: Math.round(durationMs) };
}

export interface TransitionTrack {
  readonly id: string;
  readonly kind: 'video' | 'overlay' | 'audio' | 'captions';
  readonly locked: boolean;
  readonly hidden: boolean;
}

/** What planning needs to know of a clip; the editor and Core each have their own record of it. */
export interface TransitionClip {
  readonly id: string;
  readonly trackId: string;
  readonly name: string;
  readonly kind: 'picture' | 'sound' | 'title' | 'caption';
  readonly at: RationalTime;
  readonly duration: RationalTime;
  readonly sourceIn: RationalTime;
  readonly sourceOut: RationalTime;
  /** Null when the source has no end, as for a photo. */
  readonly sourceDuration: RationalTime | null;
  readonly speed: number;
  readonly fades: ClipFades | null;
  readonly linkId: string | null;
  readonly lockedProperties: readonly string[];
  readonly caption?: CaptionCue | undefined;
}

export interface TransitionFilm {
  readonly timebase: TimebaseSpec;
  /** In drawing order, lowest first. */
  readonly tracks: readonly TransitionTrack[];
  readonly clips: readonly TransitionClip[];
  readonly markers: readonly TimelineMarker[];
}

export interface CutTransition {
  /** The clip the transition comes from. */
  readonly beforeId: string;
  /** What is there now; null for a plain cut. */
  readonly transition: ClipTransition | null;
  /** The longest a transition can be here: half of the shorter clip. */
  readonly maxMs: number;
}

export type TransitionPlan =
  | {
      readonly ok: true;
      readonly commands: readonly EditCommand[];
      /** By how much everything after the cut comes earlier; 0 when there was spare footage. */
      readonly shorterMs: number;
    }
  | { readonly ok: false; readonly reason: string };

export function transitionFilm(
  document: Pick<ParsedFilmDocument, 'tracks' | 'timebase' | 'markers'>,
  metadata: Pick<ProjectMetadata, 'assets' | 'locks'>,
): TransitionFilm {
  return {
    timebase: document.timebase,
    markers: document.markers ?? [],
    tracks: document.tracks.map((track) => ({
      id: track.id,
      kind: isCaptionTrack(track) ? 'captions' : inferTrackKind(track.id, track.clips[0]?.tag),
      locked: track.locked,
      hidden: track.attrs['hidden'] !== undefined,
    })),
    clips: document.tracks.flatMap((track) =>
      track.clips
        .filter((clip) => !clip.disabled)
        .map((clip): TransitionClip => {
          const caption = isCaptionClip(clip) ? clipToCaptionCue(clip) : undefined;
          return {
            id: clip.id,
            trackId: track.id,
            name: caption?.text ?? clip.id,
            kind: caption
              ? 'caption'
              : clip.tag === 'iframe'
                ? 'title'
                : clip.tag === 'audio'
                  ? 'sound'
                  : 'picture',
            at: clip.at,
            duration: clipTimelineDuration(clip),
            sourceIn: clip.sourceIn,
            sourceOut: clip.sourceOut,
            sourceDuration:
              clip.tag === 'img'
                ? null
                : (metadata.assets.find(
                    (asset) =>
                      asset.aliasPath === clip.sourcePath || asset.locator === clip.sourcePath,
                  )?.duration ?? clip.sourceOut),
            speed: clip.tag === 'video' || clip.tag === 'audio' ? clipSpeed(clip) : 1,
            fades: clip.tag === 'iframe' ? null : clipFades(clip),
            linkId: clipLinkId(clip),
            lockedProperties: metadata.locks
              .filter((lock) => lock.clipId === clip.id)
              .map((lock) => lock.property),
            ...(caption ? { caption } : {}),
          };
        }),
    ),
  };
}

const seconds = rationalTimeToSeconds;
const refuse = (reason: string): TransitionPlan => ({ ok: false, reason });

/** Whole project frames, which pictures begin and end on. */
class Frames {
  readonly perSecond: number;
  constructor(readonly timebase: TimebaseSpec) {
    this.perSecond = timebase.rateNumerator / timebase.rateDenominator;
  }
  of(time: RationalTime): number {
    return Math.round(seconds(time) * this.perSecond);
  }
  time(frames: number): RationalTime {
    return createRationalTime(frames, this.timebase.rateNumerator, this.timebase.rateDenominator);
  }
  ms(frames: number): number {
    return Math.round((frames * 1000) / this.perSecond);
  }
  fromMs(ms: number): number {
    return Math.round((ms * this.perSecond) / 1000);
  }
}

interface Cut {
  readonly before: TransitionClip;
  readonly type: TransitionType | null;
  /** Frames both pictures are on screen for. */
  readonly overlap: number;
  /** Frames the transition takes. */
  readonly length: number;
}

const levelsOf = (film: TransitionFilm) => {
  const picture = film.tracks.filter(({ kind }) => kind !== 'audio' && kind !== 'captions');
  return new Map(picture.map((track, index) => [track.id, index]));
};

/** The clip a picture follows, and the transition between them. */
function cutBefore(film: TransitionFilm, clip: TransitionClip): Cut | null {
  const frames = new Frames(film.timebase);
  const levels = levelsOf(film);
  const level = (item: TransitionClip) => levels.get(item.trackId) ?? -1;
  const start = frames.of(clip.at);
  const end = start + frames.of(clip.duration);
  const hidden = new Set(film.tracks.filter((track) => track.hidden).map(({ id }) => id));
  const near = film.clips
    .filter((item) => item.id !== clip.id && item.kind === 'picture' && !hidden.has(item.trackId))
    .map((item) => {
      const from = frames.of(item.at);
      return { item, from, to: from + frames.of(item.duration) };
    })
    .sort((a, b) => Math.abs(level(a.item) - level(clip)) - Math.abs(level(b.item) - level(clip)));
  for (const { item, from, to } of near) {
    if (from >= start || to <= start || to >= end || item.trackId === clip.trackId) continue;
    const faded = level(clip) > level(item) ? clip.fades?.inMs : item.fades?.outMs;
    // Trimmed since by a frame, it is still the same transition.
    if (faded && Math.abs(frames.fromMs(faded) - (to - start)) <= 1) {
      return { before: item, type: 'dissolve', overlap: to - start, length: to - start };
    }
  }
  const touching = near.find(({ to }) => to === start)?.item;
  if (!touching) return null;
  const [out, into] = [touching.fades?.outMs ?? 0, clip.fades?.inMs ?? 0];
  return out && into
    ? { before: touching, type: 'fade_black', overlap: 0, length: frames.fromMs(out + into) }
    : { before: touching, type: null, overlap: 0, length: 0 };
}

/** Half of the shorter clip, so that a clip has room for a transition at each end. */
function longest(frames: Frames, clip: TransitionClip, cut: Cut): number {
  const lengths = [frames.of(clip.duration), frames.of(cut.before.duration) - cut.overlap];
  return Math.min(frames.fromMs(TRANSITION_MAX_MS), Math.floor(Math.min(...lengths) / 2));
}

/** What is between a picture and the one before it, or null when none ends where it begins. */
export function transitionAt(film: TransitionFilm, clipId: string): CutTransition | null {
  const clip = film.clips.find((item) => item.id === clipId);
  if (clip?.kind !== 'picture') return null;
  const cut = cutBefore(film, clip);
  if (!cut) return null;
  const frames = new Frames(film.timebase);
  return {
    beforeId: cut.before.id,
    transition: cut.type ? { type: cut.type, durationMs: frames.ms(cut.length) } : null,
    maxMs: frames.ms(longest(frames, clip, cut)),
  };
}

/** Frames of unused source after the end of a clip, or before its start. */
function spareFrames(frames: Frames, clip: TransitionClip, edge: 'start' | 'end'): number {
  if (edge === 'end' && !clip.sourceDuration) return Number.POSITIVE_INFINITY;
  const unused =
    edge === 'start'
      ? seconds(clip.sourceIn)
      : seconds(clip.sourceDuration!) - seconds(clip.sourceOut);
  return Math.max(0, Math.floor((unused / clip.speed) * frames.perSecond + 1e-6));
}

/** Moves the ends of a clip by whole timeline frames; positive is later. */
function retrim(frames: Frames, clip: TransitionClip, first: number, last: number): EditCommand[] {
  if (!first && !last) return [];
  const { timebase } = frames;
  const moved = (time: RationalTime, by: number) =>
    by ? sourceTimeAtOffset(time, frames.time(by), clip.speed, timebase) : time;
  const [sourceIn, sourceOut] = [moved(clip.sourceIn, first), moved(clip.sourceOut, last)];
  const wanted = frames.of(clip.duration) - first + last;
  const got = frames.of(speedDuration(sourceIn, sourceOut, clip.speed, timebase));
  return [
    { kind: 'trim', clipId: clip.id, sourceIn, sourceOut },
    // At another speed the length is rounded, and the other end must stay where it is.
    ...(got === wanted
      ? []
      : [
          {
            kind: 'setSpeed' as const,
            clipId: clip.id,
            speed: clip.speed,
            duration: frames.time(wanted),
          },
        ]),
  ];
}

function fadeCommand(clip: TransitionClip, change: Partial<ClipFades>): EditCommand[] {
  const now = { inMs: clip.fades?.inMs ?? 0, outMs: clip.fades?.outMs ?? 0 };
  const next = { ...now, ...change };
  if (next.inMs === now.inMs && next.outMs === now.outMs) return [];
  return [
    {
      kind: 'setClipFades',
      clipId: clip.id,
      fades: next.inMs || next.outMs ? next : null,
    },
  ];
}

/** Clips that start at the cut or after it, with everything linked to a picture that does. */
function clipsAfter(
  film: TransitionFilm,
  clip: TransitionClip,
  before: TransitionClip,
): ReadonlySet<string> | string {
  const cut = seconds(clip.at) - 1e-6;
  const locked = new Set(film.tracks.filter((track) => track.locked).map(({ id }) => id));
  const later = (item: TransitionClip) => seconds(item.at) >= cut;
  const levels = levelsOf(film);
  const groups = new Map<string, TransitionClip[]>();
  for (const item of film.clips) {
    const key = item.linkId ? `link:${item.linkId}` : `clip:${item.id}`;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  const moving = new Set<string>();
  for (const group of groups.values()) {
    // The picture decides, so that sound that starts a little early stays with it.
    const lead = [...group].sort(
      (a, b) =>
        Number(a.kind !== 'picture') - Number(b.kind !== 'picture') ||
        (levels.get(a.trackId) ?? 0) - (levels.get(b.trackId) ?? 0),
    )[0]!;
    // A clip linked to itself, such as two pieces of one, goes piece by piece.
    const together = !group.includes(before) || !group.includes(clip);
    const members = together ? (later(lead) ? group : []) : group.filter(later);
    if (members.includes(lead) && locked.has(lead.trackId)) continue;
    for (const item of members) {
      if (locked.has(item.trackId)) {
        return `Track "${item.trackId}" is locked, and "${item.name}" on it would lose sync. Unlock the track or unlink the clip.`;
      }
      if (isLocked(item, 'move')) return `"${item.name}" is locked against moving.`;
      moving.add(item.id);
    }
  }
  return moving;
}

const isLocked = (clip: TransitionClip, property: string) =>
  clip.lockedProperties.some((item) => item === '*' || item === property);

interface Placed {
  readonly clip: TransitionClip;
  readonly trackId: string;
  readonly start: number;
  readonly end: number;
  readonly moved: boolean;
}

/**
 * Makes room where clips now come before others on their track have ended. Sound, titles and
 * subtitles end a little earlier for it; pictures would lose more than their end, so it is refused.
 */
function clearTracks(
  frames: Frames,
  placed: readonly Placed[],
): readonly EditCommand[] | { readonly reason: string } {
  const commands: EditCommand[] = [];
  for (const early of placed) {
    const { clip } = early;
    if (early.moved) continue;
    const late = placed
      .filter(
        (item) =>
          item.moved &&
          item.trackId === early.trackId &&
          item.start < early.end &&
          item.end > early.start &&
          // Those that already overlapped are left as someone made them.
          seconds(item.clip.at) >= seconds(clip.at) + seconds(clip.duration) - 1e-6,
      )
      .sort((a, b) => a.start - b.start)[0];
    if (!late) continue;
    const inTheWay = {
      reason: `"${clip.name}" on track "${clip.trackId}" is in the way: the clips after the cut would cover it.`,
    };
    if (clip.caption) {
      const shift = frames.ms(frames.of(late.clip.at) - late.start);
      const endMs = Math.round(seconds(late.clip.at) * 1000) - shift;
      if (endMs - clip.caption.startMs < MIN_CAPTION_MS || isLocked(clip, 'setCaption')) {
        return inTheWay;
      }
      commands.push({ kind: 'setCaption', trackId: clip.trackId, cue: { ...clip.caption, endMs } });
    } else {
      if (clip.kind === 'picture' || late.start <= early.start || isLocked(clip, 'trim')) {
        return inTheWay;
      }
      commands.push(...retrim(frames, clip, 0, late.start - early.end));
    }
  }
  return commands;
}

/**
 * The commands that put a transition between a picture and the one before it, change the one that
 * is there, or with null take it away. A dissolve needs both pictures at once: it uses footage
 * that was trimmed off at the cut, and where there is not enough, the clips are moved over each
 * other and everything after the cut comes earlier with them.
 */
export function planTransition(
  film: TransitionFilm,
  clipId: string,
  transition: ClipTransition | null,
): TransitionPlan {
  const frames = new Frames(film.timebase);
  const clip = film.clips.find((item) => item.id === clipId);
  if (clip?.kind !== 'picture') {
    return refuse('A transition goes between two videos or photos. Name the second of them.');
  }
  const cut = cutBefore(film, clip);
  if (!cut) return refuse('No video or photo ends right where this one starts.');
  const { before } = cut;
  const trackOf = new Map(film.tracks.map((track) => [track.id, track]));
  for (const item of [clip, before]) {
    if (trackOf.get(item.trackId)?.locked || item.lockedProperties.length) {
      return refuse('One of the two clips is locked. Unlock it first.');
    }
  }
  // Every plan starts from a plain cut where the second clip begins.
  const plainCut = retrim(frames, before, 0, -cut.overlap);
  const done = (commands: readonly EditCommand[], shorter = 0): TransitionPlan =>
    commands.length ? { ok: true, commands, shorterMs: frames.ms(shorter) } : refuse('No change.');
  if (!transition) {
    if (!cut.type) return refuse('There is no transition between these clips.');
    const levels = levelsOf(film);
    const upperIsClip = levels.get(clip.trackId)! > levels.get(before.trackId)!;
    return done([
      ...plainCut,
      ...(cut.type === 'fade_black' || !upperIsClip ? fadeCommand(before, { outMs: 0 }) : []),
      ...(cut.type === 'fade_black' || upperIsClip ? fadeCommand(clip, { inMs: 0 }) : []),
    ]);
  }

  const length = frames.fromMs(transition.durationMs);
  const max = longest(frames, clip, cut);
  if (max < MIN_FRAMES) return refuse('One of the two clips is too short for a transition.');
  if (length > max) {
    return refuse(
      `A transition here can take at most ${(frames.ms(max) / 1000).toFixed(2)} s, half of the shorter clip.`,
    );
  }
  if (length < MIN_FRAMES) return refuse('A transition needs at least two frames.');
  const start = frames.of(clip.at);
  const levels = levelsOf(film);

  if (transition.type === 'fade_black') {
    const half = Math.floor(length / 2);
    const [from, to] = [start - half, start + (length - half)];
    const lowest = Math.min(levels.get(clip.trackId)!, levels.get(before.trackId)!);
    const under = film.clips.find((item) => {
      const track = trackOf.get(item.trackId)!;
      if (item === clip || item === before || item.kind !== 'picture' || track.hidden) return false;
      const at = frames.of(item.at);
      return levels.get(item.trackId)! < lowest && at < to && at + frames.of(item.duration) > from;
    });
    if (under) {
      return refuse(`"${under.name}" lies under this cut and would show instead of black.`);
    }
    return done([
      ...plainCut,
      ...fadeCommand(before, { outMs: frames.ms(half) }),
      ...fadeCommand(clip, { inMs: frames.ms(length - half) }),
    ]);
  }

  const tail = Math.min(length, cut.overlap + spareFrames(frames, before, 'end'));
  const head = Math.min(length - tail, spareFrames(frames, clip, 'start'));
  const missing = length - tail - head;
  const moving = missing ? clipsAfter(film, clip, before) : new Set<string>();
  if (typeof moving === 'string') return refuse(moving);

  const newStart = start - missing - head;
  const newEnd = start - missing + frames.of(clip.duration);
  const placed = film.clips
    .filter((item) => item !== clip)
    .map((item): Placed => {
      const moved = moving.has(item.id);
      const at = frames.of(item.at) - (moved ? missing : 0);
      const extra = item === before ? tail - cut.overlap : 0;
      const end = at + frames.of(item.duration) + extra;
      return { clip: item, trackId: item.trackId, start: at, end, moved };
    });
  const isFree = (trackId: string, from: number, to: number, except?: TransitionClip) =>
    !placed.some(
      (item) =>
        item.trackId === trackId && item.clip !== except && item.start < to && item.end > from,
    );

  const commands: EditCommand[] = [];
  if (missing) {
    const delta = frames.time(-missing);
    commands.push({ kind: 'shiftClips', clipIds: [...moving], delta });
    const markers = film.markers
      .filter((marker) => frames.of(marker.at) >= start)
      .map((marker) => ({ ...marker, at: frames.time(frames.of(marker.at) - missing) }));
    if (markers.length) commands.push({ kind: 'setMarkers', markers });
    const cleared = clearTracks(frames, placed);
    if ('reason' in cleared) return refuse(cleared.reason);
    commands.push(...cleared);
  }

  let { trackId } = clip;
  if (before.trackId === clip.trackId) {
    const own = film.tracks.findIndex((track) => track.id === clip.trackId);
    const above = film.tracks
      .slice(own + 1)
      .find(
        (track) =>
          track.kind === 'video' &&
          !track.locked &&
          !track.hidden &&
          isFree(track.id, newStart, newEnd),
      );
    if (above) trackId = above.id;
    else {
      if (film.tracks.length >= MAX_TRACKS) return refuse('The project has no room for a track.');
      let n = 1;
      while (trackOf.has(`v${String(n)}`)) n += 1;
      trackId = `v${String(n)}`;
      commands.push({ kind: 'addTrack', trackId, trackKind: 'video' });
    }
  } else if (!isFree(trackId, newStart, newEnd)) {
    return refuse(`Another clip on track "${trackId}" is in the way.`);
  }
  if (!isFree(before.trackId, frames.of(before.at), start + tail, before)) {
    return refuse(`Another clip on track "${before.trackId}" is in the way.`);
  }
  commands.push(
    ...retrim(frames, before, 0, tail - cut.overlap),
    ...retrim(frames, clip, -head, 0),
    ...(trackId !== clip.trackId || head
      ? [{ kind: 'move' as const, clipId, trackId, at: frames.time(newStart) }]
      : []),
  );
  const clipOnTop = trackId !== clip.trackId || levels.get(trackId)! > levels.get(before.trackId)!;
  const durationMs = frames.ms(length);
  commands.push(
    ...fadeCommand(before, { outMs: clipOnTop ? 0 : durationMs }),
    ...fadeCommand(clip, { inMs: clipOnTop ? durationMs : 0 }),
  );
  return done(commands, missing);
}
