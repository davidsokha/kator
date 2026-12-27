import type {
  CaptionCue,
  ClipBlend,
  ClipFades,
  ClipFraming,
  ClipKeyframe,
  ClipShape,
  ClipTransition,
  EditCommand,
  ProjectMetadata,
  RationalTime,
  TimelineMarker,
  TransitionSide,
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
import { groupFills } from './group-fill.js';
import { contentsEnd, filmGroups, groupMiddle } from './groups.js';
import { clipLinkId, clipPlaysEmbeddedAudio } from './links.js';
import { clipKeyframes } from './keyframes.js';
import { inferTrackKind } from './media-kind.js';
import {
  FADE_MAX_MS,
  clipBlend,
  clipFades,
  clipFraming,
  clipLook,
  clipVolume,
  turnedSize,
} from './reel.js';
import { clipShape } from './shape.js';
import { CoreValidationError, createRationalTime, rationalTimeToSeconds } from './timing.js';
import type { PropsOf } from './title-props.js';
import {
  applyEffect,
  lowerFade,
  readEffect,
  withoutEffect,
  type EffectResult,
  type GroupPicture,
  type PictureEdge,
  type PictureSettings,
} from './transition-effects.js';

/**
 * Transitions between two pictures, which are videos, photos or groups. A film holds no transition
 * as an object: one is a pair of fades, or an overlap of the two clips on two tracks with fades,
 * movement or a mask, so everything it is made of can be edited like any other clip. It is planned
 * here once, for the editor and for agents, and recognised again by what it is made of.
 */
export const TRANSITION_TYPES = [
  'dissolve',
  'fade_black',
  'slide',
  'push',
  'wipe',
  'circle',
  'zoom',
] as const satisfies TransitionType[];
export const TRANSITION_SIDES = [
  'right',
  'left',
  'bottom',
  'top',
] as const satisfies TransitionSide[];
/** Whether the second picture comes from a side that can be chosen. */
export const transitionHasSide = (type: TransitionType): boolean =>
  type === 'slide' || type === 'push' || type === 'wipe';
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
  const extra = Object.keys(value).find(
    (key) => key !== 'type' && key !== 'durationMs' && key !== 'from',
  );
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
  if (!transitionHasSide(type)) {
    if (value['from'] !== undefined) reject(`A ${type} transition has no "from"`);
    return { type, durationMs: Math.round(durationMs) };
  }
  const from = TRANSITION_SIDES.find((item) => item === (value['from'] ?? 'right'));
  if (!from) return reject(`transition.from must be one of ${TRANSITION_SIDES.join(', ')}`);
  return { type, durationMs: Math.round(durationMs), from };
}

export interface TransitionTrack {
  readonly id: string;
  readonly kind: 'video' | 'overlay' | 'audio' | 'captions';
  readonly locked: boolean;
  readonly hidden: boolean;
  readonly muted: boolean;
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
  /** Names the file it plays, to find the sound that belongs to a picture. */
  readonly source: string;
  /** The level of a video's own sound, 0-200; null when it plays none. */
  readonly volume: number | null;
  readonly lockedProperties: readonly string[];
  readonly caption?: CaptionCue | undefined;
  readonly framing: ClipFraming | null;
  readonly shape: ClipShape | null;
  readonly keyframes: readonly ClipKeyframe[];
  /** Of the picture as it is shown, once turned; null when it is not known. */
  readonly size: { readonly width: number; readonly height: number } | null;
  readonly blend?: ClipBlend | null | undefined;
  /** Set for a group. */
  readonly group?: GroupPicture | undefined;
}

export interface TransitionFilm {
  readonly stage: { readonly width: number; readonly height: number };
  readonly timebase: TimebaseSpec;
  /** In drawing order, lowest first. */
  readonly tracks: readonly TransitionTrack[];
  readonly clips: readonly TransitionClip[];
  readonly markers: readonly TimelineMarker[];
  /** Track IDs used elsewhere, inside or outside a group, which a new track cannot have. */
  readonly takenTrackIds?: ReadonlySet<string> | undefined;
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
  document: Pick<
    ParsedFilmDocument,
    'tracks' | 'groups' | 'timebase' | 'markers' | 'width' | 'height'
  >,
  metadata: Pick<ProjectMetadata, 'assets' | 'locks'>,
  /** Without it, a group filled by a drawn box is not known to be full. */
  propsOf?: PropsOf,
): TransitionFilm {
  const stage = { width: document.width, height: document.height };
  const groups = filmGroups(document);
  const assetOf = (sourcePath: string) =>
    metadata.assets.find((asset) => asset.aliasPath === sourcePath || asset.locator === sourcePath);
  return {
    stage,
    timebase: document.timebase,
    markers: document.markers ?? [],
    tracks: document.tracks.map((track) => ({
      id: track.id,
      kind: isCaptionTrack(track) ? 'captions' : inferTrackKind(track.id, track.clips[0]?.tag),
      locked: track.locked,
      hidden: track.attrs['hidden'] !== undefined,
      muted: track.attrs['muted'] !== undefined,
    })),
    clips: document.tracks.flatMap((track) =>
      track.clips
        .filter((clip) => !clip.disabled)
        .map((clip): TransitionClip => {
          const caption = isCaptionClip(clip) ? clipToCaptionCue(clip) : undefined;
          const asset = assetOf(clip.sourcePath);
          const group = groups.get(clip.id);
          const picture = clip.tag === 'video' || clip.tag === 'img' || group !== undefined;
          return {
            id: clip.id,
            trackId: track.id,
            name: caption?.text ?? clip.id,
            kind: caption
              ? 'caption'
              : clip.tag === 'iframe' && !group
                ? 'title'
                : clip.tag === 'audio'
                  ? 'sound'
                  : 'picture',
            at: clip.at,
            duration: clipTimelineDuration(clip),
            sourceIn: clip.sourceIn,
            sourceOut: clip.sourceOut,
            sourceDuration: group
              ? contentsEnd(group.tracks, document.timebase)
              : clip.tag === 'img'
                ? null
                : (asset?.duration ?? clip.sourceOut),
            speed: clip.tag === 'video' || clip.tag === 'audio' ? clipSpeed(clip) : 1,
            fades: clip.tag === 'iframe' && !group ? null : clipFades(clip),
            linkId: clipLinkId(clip),
            source: clip.sourcePath,
            volume:
              clip.tag === 'video' && clipPlaysEmbeddedAudio(clip) && asset?.hasAudio !== false
                ? clipVolume(clip)
                : null,
            lockedProperties: metadata.locks
              .filter((lock) => lock.clipId === clip.id)
              .map((lock) => lock.property),
            framing: picture ? clipFraming(clip) : null,
            shape: picture ? clipShape(clip) : null,
            keyframes: picture ? clipKeyframes(clip) : [],
            blend: picture ? clipBlend(clip) : null,
            size: group
              ? stage
              : picture && asset?.width && asset.height
                ? turnedSize({ width: asset.width, height: asset.height }, clipLook(clip))
                : null,
            ...(group
              ? {
                  group: {
                    middle: groupMiddle(clip),
                    full: groupFills(group, stage, (piece) => assetOf(piece.sourcePath), propsOf),
                  },
                }
              : {}),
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
  readonly from?: TransitionSide | undefined;
  /** Frames both pictures are on screen for. */
  readonly overlap: number;
  /** Frames the transition takes. */
  readonly length: number;
}

const levelsOf = (film: TransitionFilm) => {
  const picture = film.tracks.filter(({ kind }) => kind !== 'audio' && kind !== 'captions');
  return new Map(picture.map((track, index) => [track.id, index]));
};

/** One end of a clip, from and to frames counted from the clip's start. */
function edgeOf(
  frames: Frames,
  clip: TransitionClip,
  edge: 'start' | 'end',
  from: number,
  to: number,
): PictureEdge {
  const frameMs = (1000 / frames.perSecond) * clip.speed;
  const startMs = seconds(clip.sourceIn) * 1000;
  return {
    ...{ name: clip.name, edge, frameMs, framing: clip.framing, size: clip.size },
    ...{ shape: clip.shape, keyframes: clip.keyframes, volume: clip.volume },
    blend: clip.blend,
    ...(clip.group ? { group: clip.group } : {}),
    startMs: startMs + from * frameMs,
    endMs: startMs + to * frameMs,
  };
}

/** The two ends that meet at a cut whose pictures overlap by some frames. */
function edgesOf(
  frames: Frames,
  clip: TransitionClip,
  before: TransitionClip,
  overlap: number,
): readonly [PictureEdge, PictureEdge] {
  const length = frames.of(before.duration);
  return [
    edgeOf(frames, clip, 'start', 0, overlap),
    edgeOf(frames, before, 'end', length - overlap, length),
  ];
}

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
    const onTop = level(clip) > level(item);
    const fade = onTop ? clip.fades?.inMs : item.fades?.outMs;
    const overlap = to - start;
    // Trimmed since by a frame, it is still the same transition.
    const faded = Boolean(fade) && Math.abs(frames.fromMs(fade!) - overlap) <= 1;
    const effect = readEffect(...edgesOf(frames, clip, item, overlap), onTop, faded, film.stage);
    if (effect) return { before: item, ...effect, overlap, length: overlap };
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
    transition: cut.type
      ? {
          type: cut.type,
          durationMs: frames.ms(cut.length),
          ...(cut.from ? { from: cut.from } : {}),
        }
      : null,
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

/** Where in its source a clip is, some timeline frames after its start. */
const sourceAt = (frames: Frames, clip: TransitionClip, by: number): RationalTime =>
  by
    ? sourceTimeAtOffset(clip.sourceIn, frames.time(by), clip.speed, frames.timebase)
    : clip.sourceIn;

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

/** Replaces the mask and keyframes of a clip where a transition changed them. */
function settingsCommands(clip: TransitionClip, next: PictureSettings): EditCommand[] {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const { id: clipId } = clip;
  return [
    ...(same(next.shape, clip.shape)
      ? []
      : [{ kind: 'setShape' as const, clipId, shape: next.shape }]),
    ...(same(next.keyframes, clip.keyframes)
      ? []
      : [{ kind: 'setKeyframes' as const, clipId, keyframes: next.keyframes }]),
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

/** Whether a video plays below two groups while one follows the other, as under cards or labels. */
function isOverFootage(film: TransitionFilm, clip: TransitionClip, before: TransitionClip) {
  const levels = levelsOf(film);
  const level = (item: TransitionClip) => levels.get(item.trackId) ?? Infinity;
  const cut = seconds(clip.at);
  return film.clips.some(
    (item) =>
      item.kind === 'picture' &&
      !item.group &&
      item.sourceDuration !== null &&
      level(item) < Math.min(level(clip), level(before)) &&
      seconds(item.at) < cut - 1e-6 &&
      seconds(item.at) + seconds(item.duration) > cut + 1e-6,
  );
}

/** A group with the titles and groups that follow it without a gap, each on or right after another. */
function titlesFrom(film: TransitionFilm, clip: TransitionClip): ReadonlySet<string> {
  const frames = new Frames(film.timebase);
  const locked = new Set(film.tracks.filter((track) => track.locked).map(({ id }) => id));
  const found = new Set([clip.id]);
  const start = frames.of(clip.at);
  let end = start + frames.of(clip.duration);
  const later = film.clips
    .filter(
      (item) =>
        (item.kind === 'title' || item.group) &&
        frames.of(item.at) >= start &&
        !locked.has(item.trackId) &&
        !item.lockedProperties.length,
    )
    .sort((a, b) => frames.of(a.at) - frames.of(b.at));
  for (const item of later) {
    if (frames.of(item.at) > end) break;
    found.add(item.id);
    end = Math.max(end, frames.of(item.at) + frames.of(item.duration));
  }
  return found;
}

const isLocked = (clip: TransitionClip, property: string) =>
  clip.lockedProperties.some((item) => item === '*' || item === property);

/**
 * The linked sound that begins, or ends, with a picture and plays the same footage there. Sound
 * that was cut at another place on purpose, or is locked, is not touched by a transition.
 */
function soundOf(
  film: TransitionFilm,
  clip: TransitionClip,
  edge: 'start' | 'end',
): TransitionClip | null {
  const frames = new Frames(film.timebase);
  const locked = new Set(film.tracks.filter((track) => track.locked).map(({ id }) => id));
  const near = (a: RationalTime, b: RationalTime) =>
    Math.abs(seconds(a) - seconds(b)) * frames.perSecond < 0.5 * clip.speed;
  const end = (item: TransitionClip) => frames.of(item.at) + frames.of(item.duration);
  return (
    film.clips.find(
      (item) =>
        item.kind === 'sound' &&
        item.linkId !== null &&
        item.linkId === clip.linkId &&
        item.source === clip.source &&
        item.speed === clip.speed &&
        !item.lockedProperties.length &&
        !locked.has(item.trackId) &&
        (edge === 'start'
          ? frames.of(item.at) === frames.of(clip.at) && near(item.sourceIn, clip.sourceIn)
          : end(item) === end(clip) && near(item.sourceOut, clip.sourceOut)),
    ) ?? null
  );
}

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
      if (
        (clip.kind === 'picture' && !clip.group) ||
        late.start <= early.start ||
        isLocked(clip, 'trim')
      ) {
        return inTheWay;
      }
      commands.push(...retrim(frames, clip, 0, late.start - early.end));
    }
  }
  return commands;
}

/**
 * The commands that put a transition between a picture and the one before it, change the one that
 * is there, or with null take it away. All but a fade through black need both pictures at once: it uses footage
 * that was trimmed off at the cut, and where there is not enough, the clips are moved over each
 * other and everything after the cut comes earlier with them.
 */
export function planTransition(
  film: TransitionFilm,
  clipId: string,
  transition: ClipTransition | null,
): TransitionPlan {
  const clip = film.clips.find((item) => item.id === clipId);
  const before = clip?.group && cutBefore(film, clip)?.before;
  if (!before || !before.group) return planWith(film, clipId, transition, clipsAfter);
  // Footage below two groups goes on, with its sound and subtitles; only the groups move.
  if (isOverFootage(film, clip, before)) return planWith(film, clipId, transition, titlesFrom);
  const plan = planWith(film, clipId, transition, clipsAfter);
  if (plan.ok) return plan;
  const alone = planWith(film, clipId, transition, titlesFrom);
  return alone.ok ? alone : plan;
}

function planWith(
  film: TransitionFilm,
  clipId: string,
  transition: ClipTransition | null,
  /** The clips that come earlier when there is not enough footage at the cut, or why not. */
  follow: typeof clipsAfter,
): TransitionPlan {
  const frames = new Frames(film.timebase);
  const clip = film.clips.find((item) => item.id === clipId);
  if (clip?.kind !== 'picture') {
    return refuse('A transition goes between two videos, photos or groups. Name the second one.');
  }
  const cut = cutBefore(film, clip);
  if (!cut) return refuse('No video, photo or group ends right where this one starts.');
  const { before } = cut;
  const trackOf = new Map(film.tracks.map((track) => [track.id, track]));
  const isTaken = (id: string) => trackOf.has(id) || Boolean(film.takenTrackIds?.has(id));
  for (const item of [clip, before]) {
    if (trackOf.get(item.trackId)?.locked || item.lockedProperties.length) {
      return refuse('One of the two clips is locked. Unlock it first.');
    }
  }
  // Every plan starts from a plain cut where the second clip begins.
  const [clipEdge, beforeEdge] = edgesOf(frames, clip, before, cut.overlap);
  const [plainClip, plainBefore] =
    cut.overlap && cut.type
      ? [withoutEffect(clipEdge), withoutEffect(beforeEdge)]
      : [clipEdge, beforeEdge];
  const outSound = soundOf(film, before, 'end');
  const inSound = soundOf(film, clip, 'start');
  const plainCut = [
    ...retrim(frames, before, 0, -cut.overlap),
    ...(outSound ? retrim(frames, outSound, 0, -cut.overlap) : []),
    ...settingsCommands(before, plainBefore),
    ...settingsCommands(clip, plainClip),
  ];
  const soundFades = (outMs: number, inMs: number): EditCommand[] => [
    ...(outSound ? fadeCommand(outSound, { outMs }) : []),
    ...(inSound ? fadeCommand(inSound, { inMs }) : []),
  ];
  const done = (commands: readonly EditCommand[], shorter = 0): TransitionPlan =>
    commands.length ? { ok: true, commands, shorterMs: frames.ms(shorter) } : refuse('No change.');
  if (!transition) {
    if (!cut.type) return refuse('There is no transition between these clips.');
    // Only the fades that make the transition go; others were set by hand.
    const upperIsClip = levelsOf(film).get(clip.trackId)! > levelsOf(film).get(before.trackId)!;
    const faded = cut.type === 'dissolve' || cut.type === 'zoom';
    const through = cut.type === 'fade_black';
    const upper = upperIsClip ? clip : before;
    // The lower one fades along where the upper one is see-through.
    const along = (item: TransitionClip, ms: number | undefined) =>
      faded &&
      Boolean(upper.blend ?? clip.group ?? before.group) &&
      Math.abs(frames.fromMs(ms ?? 0) - cut.overlap * lowerFade(upper)) <= 1 &&
      item !== upper;
    return done([
      ...plainCut,
      ...(through || (faded && !upperIsClip) || along(before, before.fades?.outMs)
        ? fadeCommand(before, { outMs: 0 })
        : []),
      ...(through || (faded && upperIsClip) || along(clip, clip.fades?.inMs)
        ? fadeCommand(clip, { inMs: 0 })
        : []),
      ...soundFades(0, 0),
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
      if (item === clip || item === before || track.hidden) return false;
      if (item.kind !== 'picture' && item.kind !== 'title') return false;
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
      ...soundFades(frames.ms(half), frames.ms(length - half)),
    ]);
  }

  const tail = Math.min(length, cut.overlap + spareFrames(frames, before, 'end'));
  const head = Math.min(length - tail, spareFrames(frames, clip, 'start'));
  const missing = length - tail - head;
  const moving = missing ? follow(film, clip, before) : new Set<string>();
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

  /**
   * Where the linked sounds go so that they overlap like their pictures. One that has no room
   * stays as it is, with its own cut.
   */
  const placeSounds = (): {
    readonly out: TransitionClip | null;
    readonly in: TransitionClip | null;
    /** The track the second sound goes to; undefined for a new one. */
    readonly trackId?: string | undefined;
  } => {
    const others = placed.filter(({ clip: item }) => item !== outSound && item !== inSound);
    const spot = (item: TransitionClip) => placed.find((one) => one.clip === item)!;
    const clear = (list: readonly Placed[], id: string, from: number, to: number) =>
      !list.some((item) => item.trackId === id && item.start < to && item.end > from);
    const longerOut = outSound && {
      ...spot(outSound),
      end: spot(outSound).end + tail - cut.overlap,
    };
    const outFits =
      longerOut !== null &&
      !longerOut.moved &&
      clear(others, longerOut.trackId, longerOut.start, longerOut.end);
    if (inSound) {
      const { end } = spot(inSound);
      const own = trackOf.get(inSound.trackId)!;
      const around = outSound ? [...others, outFits ? longerOut : spot(outSound)] : others;
      const fits = (id: string) => clear(around, id, newStart, end);
      if (fits(own.id)) return { out: outFits ? outSound : null, in: inSound, trackId: own.id };
      // Another track only to let the two sounds overlap, and never one that is heard differently.
      if (outFits) {
        const other = film.tracks.find(
          (track) =>
            track.kind === 'audio' && !track.locked && track.muted === own.muted && fits(track.id),
        );
        if (other) return { out: outSound, in: inSound, trackId: other.id };
        // Room for a new one, and for one that the picture may need.
        if (!own.muted && film.tracks.length + 2 <= MAX_TRACKS)
          return { out: outSound, in: inSound };
      }
      const alone =
        outFits &&
        clear([...others, spot(inSound)], longerOut.trackId, longerOut.start, longerOut.end);
      return { out: alone ? outSound : null, in: null };
    }
    return { out: outFits ? outSound : null, in: null };
  };
  const blend = placeSounds();
  const commands: EditCommand[] = [];
  if (missing) {
    const delta = frames.time(-missing);
    commands.push({ kind: 'shiftClips', clipIds: [...moving], delta });
    const markers = (follow === clipsAfter ? film.markers : [])
      .filter((marker) => frames.of(marker.at) >= start)
      .map((marker) => ({ ...marker, at: frames.time(frames.of(marker.at) - missing) }));
    if (markers.length) commands.push({ kind: 'setMarkers', markers });
    const cleared = clearTracks(
      frames,
      placed.filter(({ clip: item }) => item !== blend.out && item !== blend.in),
    );
    if ('reason' in cleared) return refuse(cleared.reason);
    commands.push(...cleared);
  }

  // As the clips are once they overlap, where movement and masks are timed.
  const nextClip = { ...clip, ...plainClip, sourceIn: sourceAt(frames, clip, -head) };
  const nextBefore = {
    ...before,
    ...plainBefore,
    duration: frames.time(frames.of(before.duration) + tail - cut.overlap),
  };
  const effectWith = (onTop: boolean): EffectResult =>
    applyEffect(
      { type: transition.type as Exclude<TransitionType, 'fade_black'>, from: transition.from },
      ...edgesOf(frames, nextClip, nextBefore, length),
      onTop,
      film.stage,
    );
  let { trackId } = clip;
  const sameTrack = before.trackId === clip.trackId;
  if (!sameTrack && !isFree(trackId, newStart, newEnd)) {
    return refuse(`Another clip on track "${trackId}" is in the way.`);
  }
  let clipOnTop = sameTrack || levels.get(trackId)! > levels.get(before.trackId)!;
  let effect = effectWith(clipOnTop);
  // Where the first clip cannot be changed for it, the second one can come in above it, unless
  // that is among the titles, where a video cannot go.
  const { kind: layer } = trackOf.get(before.trackId)!;
  const canRaise = layer === 'video' || (layer === 'overlay' && clip.group !== undefined);
  const raised = sameTrack || (!effect.ok && !clipOnTop && canRaise);
  if (raised) {
    clipOnTop = true;
    effect = effectWith(true);
  }
  if (!effect.ok) return refuse(effect.reason);
  if (raised) {
    const trackKind = layer === 'overlay' ? 'overlay' : 'video';
    const own = film.tracks.findIndex((track) => track.id === before.trackId);
    let above: TransitionTrack | undefined;
    /** Whether something on a higher track would be covered. */
    let covers = false;
    for (const track of film.tracks.slice(own + 1)) {
      if (track.kind === 'audio' || track.kind === 'captions') continue;
      const free = isFree(track.id, newStart, newEnd);
      if (free && track.kind === trackKind && !track.locked && !track.hidden) {
        above = track;
        break;
      }
      if (!free && !track.hidden) {
        covers = true;
        break;
      }
    }
    if (above) trackId = above.id;
    else {
      if (film.tracks.length >= MAX_TRACKS) return refuse('The project has no room for a track.');
      const letter = trackKind === 'overlay' ? 't' : 'v';
      let n = 1;
      while (isTaken(`${letter}${String(n)}`)) n += 1;
      trackId = `${letter}${String(n)}`;
      commands.push({
        ...{ kind: 'addTrack', trackId, trackKind },
        ...(covers ? { above: before.trackId } : {}),
      });
    }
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
    ...settingsCommands(before, effect.before),
    ...settingsCommands(clip, effect.clip),
  );
  commands.push(
    ...fadeCommand(before, { outMs: frames.ms(Math.round(length * effect.fadeOut)) }),
    ...fadeCommand(clip, { inMs: frames.ms(Math.round(length * effect.fadeIn)) }),
  );
  if (blend.out) {
    commands.push(
      ...retrim(frames, blend.out, 0, tail - cut.overlap),
      ...fadeCommand(blend.out, { outMs: frames.ms(length) }),
    );
  }
  if (blend.in) {
    let soundTrack = blend.trackId;
    if (!soundTrack) {
      let n = 1;
      while (isTaken(`a${String(n)}`)) n += 1;
      soundTrack = `a${String(n)}`;
      commands.push({ kind: 'addTrack', trackId: soundTrack, trackKind: 'audio' });
    }
    const { id: soundId, trackId: from } = blend.in;
    commands.push(
      ...retrim(frames, blend.in, -head, 0),
      ...(soundTrack !== from || head
        ? [
            {
              kind: 'move' as const,
              clipId: soundId,
              trackId: soundTrack,
              at: frames.time(newStart),
            },
          ]
        : []),
      ...fadeCommand(blend.in, { inMs: frames.ms(length) }),
    );
  }
  if (follow === clipsAfter) return done(commands, missing);
  const lastEnd = (list: readonly { readonly end: number }[]) =>
    Math.max(...list.map(({ end }) => end));
  const now = film.clips.map((item) => ({ end: frames.of(item.at) + frames.of(item.duration) }));
  return done(commands, Math.max(0, lastEnd(now) - lastEnd([...placed, { end: newEnd }])));
}

/**
 * The commands that change how a picture blends. Where it lies above the other picture of a
 * transition, that is put there anew when the picture begins or stops to blend: below a blended one
 * the other has to leave as well, or it would vanish at the end.
 */
export function planBlending(
  film: TransitionFilm,
  clipId: string,
  blend: ClipBlend | null,
): readonly EditCommand[] {
  const commands: EditCommand[] = [{ kind: 'setClipBlend', clipId, blend }];
  const target = film.clips.find((clip) => clip.id === clipId);
  if (target?.kind !== 'picture' || Boolean(target.blend) === Boolean(blend)) return commands;
  const levels = levelsOf(film);
  const level = (id: string) => {
    const clip = film.clips.find((item) => item.id === id);
    return (clip && levels.get(clip.trackId)) ?? -1;
  };
  const [from, to] = [seconds(target.at), seconds(target.at) + seconds(target.duration)];
  let next: TransitionFilm = {
    ...film,
    clips: film.clips.map((clip) => (clip === target ? { ...clip, blend } : clip)),
  };
  // The transition into it, and those into what begins before it ends.
  const following = film.clips.filter(
    (clip) =>
      clip.kind === 'picture' &&
      (clip === target || (seconds(clip.at) > from && seconds(clip.at) < to)),
  );
  for (const { id } of following) {
    const cut = transitionAt(next, id);
    if (!cut?.transition || (id !== clipId && cut.beforeId !== clipId)) continue;
    if (level(clipId) < level(id === clipId ? cut.beforeId : id)) continue;
    const plan = planTransition(next, id, cut.transition);
    // Already right, or it cannot be made with this picture: then it stays as it is.
    if (!plan.ok) continue;
    const changes = new Map<string, Partial<TransitionClip>>();
    const change = (target: string, values: Partial<TransitionClip>) =>
      changes.set(target, { ...changes.get(target), ...values });
    let inPlace = true;
    for (const command of plan.commands) {
      if (command.kind === 'setClipFades') change(command.clipId, { fades: command.fades });
      else if (command.kind === 'setShape') change(command.clipId, { shape: command.shape });
      else if (command.kind === 'setKeyframes') {
        change(command.clipId, { keyframes: command.keyframes });
      } else inPlace = false;
    }
    if (!inPlace) continue;
    commands.push(...plan.commands);
    next = {
      ...next,
      clips: next.clips.map((clip) => ({ ...clip, ...changes.get(clip.id) })),
    };
  }
  return commands;
}
