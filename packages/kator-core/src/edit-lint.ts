import type { DiagnosticEntry, EditCommand, ProjectMetadata } from '@kator/contracts';
import {
  captionTrackCues,
  captionTrackStyle,
  findCaptionTrack,
  isCaptionTrack,
} from './captions.js';
import {
  clipTimelineDuration,
  type ParsedClip,
  type ParsedFilmDocument,
  type ParsedTrack,
} from './film.js';
import { filmGroups, filmScopes, flattenGroups } from './groups.js';
import { inferTrackKind } from './media-kind.js';
import { clipKeyframes, hasMotion, hasShapeMotion } from './keyframes.js';
import { clipBlend, clipFraming, clipLook, clipVolume, framingRect, turnedSize } from './reel.js';
import { clipShape } from './shape.js';
import {
  addRationalTime,
  compareRationalTime,
  rationalTimeToSeconds,
  subtractRationalTime,
} from './timing.js';
import { titlesOverSubjects, type FootageOf } from './title-over-subject.js';
import { restingBox, type PropsOf } from './title-props.js';

/** Shorter differences between clips are not worth naming. */
const MIN_GAP_SECONDS = 0.05;
/** Saved times are rounded to milliseconds. */
const ROUNDING_SECONDS = 0.002;
/** Gaps up to this many frames are slips of arithmetic, which Kator closes itself. */
const MAX_SLIP_FRAMES = 2;
/** Letters below this, in % of the stage's short side, cannot be read on a phone. */
const MIN_TEXT_SIZE = 3;
/** Headlines are at least this large; labels and chapter names may keep one place. */
const MIN_HEADLINE_SIZE = 9;
/** Headlines this near each other, in % of the stage, are in the same place. */
const SAME_PLACE = 5;
/** Labels are in the corner of a headline up to this far above or below it, in % of the stage. */
const SAME_CORNER = 10;
/** As many shots with their headline in one place look like a template. */
const MAX_IN_ONE_PLACE = 2;
/** Picture sizes are rounded to even pixels. */
const EDGE_TOLERANCE_PIXELS = 2;

interface Shown {
  readonly clip: ParsedClip;
  readonly start: number;
  readonly end: number;
}

interface Gap {
  readonly start: number;
  readonly seconds: number;
  readonly nextClipId: string;
}

/** The pictures of each track that is seen, lowest first. */
function shownTracks(tracks: readonly ParsedTrack[]): Shown[][] {
  return tracks
    .filter(
      (track) =>
        track.attrs['hidden'] !== true && inferTrackKind(track.id, track.clips[0]?.tag) !== 'audio',
    )
    .map((track) =>
      track.clips
        .filter((clip) => clip.tag !== 'audio' && !clip.disabled)
        .map((clip) => {
          const start = rationalTimeToSeconds(clip.at);
          return { clip, start, end: start + rationalTimeToSeconds(clipTimelineDuration(clip)) };
        }),
    );
}

/** Everything that puts a picture on the stage, titles included, in time order. */
function shownClips(document: ParsedFilmDocument): Shown[] {
  return shownTracks(flattenGroups(document).tracks)
    .flat()
    .sort((a, b) => a.start - b.start);
}

/** Stretches before the last picture where nothing is shown, if a frame of the film falls in them. */
function pictureGaps(shown: readonly Shown[], fps: number, from = 0): Gap[] {
  const gaps: Gap[] = [];
  let covered = from;
  for (const { clip, start, end } of shown) {
    const firstFrame = Math.ceil((covered - ROUNDING_SECONDS) * fps) / fps;
    if (firstFrame < start - ROUNDING_SECONDS) {
      gaps.push({ start: covered, seconds: start - covered, nextClipId: clip.id });
    }
    covered = Math.max(covered, end);
  }
  return gaps;
}

const isFootage = ({ clip }: Shown) => clip.tag !== 'iframe';

/** Footage, photos and shapes as large as the stage: what text can lie on. */
function backgrounds(
  document: ParsedFilmDocument,
  shown: readonly Shown[],
  propsOf: PropsOf | undefined,
): Shown[] {
  return shown.filter((item) => {
    if (isFootage(item)) return true;
    if (item.clip.attrs['data-kator-template'] !== 'shape') return false;
    const props = propsOf?.(item.clip);
    if (!props) return true;
    const box = restingBox(item.clip, document, undefined, props);
    return (
      box !== null &&
      box.x <= EDGE_TOLERANCE_PIXELS &&
      box.y <= EDGE_TOLERANCE_PIXELS &&
      box.x + box.width >= document.width - EDGE_TOLERANCE_PIXELS &&
      box.y + box.height >= document.height - EDGE_TOLERANCE_PIXELS
    );
  });
}

/**
 * Stretches between two pieces of footage that have nothing but text on black. Titles before the
 * first footage and after the last are a choice, and so is a film without any.
 */
function gapsBehindText(
  document: ParsedFilmDocument,
  shown: readonly Shown[],
  fps: number,
  propsOf: PropsOf | undefined,
): Gap[] {
  const footage = shown.filter(isFootage);
  const [first] = footage;
  const last = footage.at(-1);
  if (!first || !last) return [];
  const empty = pictureGaps(shown, fps);
  return pictureGaps(
    backgrounds(document, shown, propsOf).filter(({ start }) => start <= last.start),
    fps,
    first.start,
  ).filter(
    (gap) =>
      !empty.some(
        (other) => other.start < gap.start + gap.seconds && other.start + other.seconds > gap.start,
      ),
  );
}

/** The gaps an edit made or changed. */
function newGaps(before: readonly Gap[], after: readonly Gap[]): Gap[] {
  // A gap keeps its length when it only moved, because something before it got shorter. Pair it
  // with the one before the same clip first, so that of two alike the new one is named.
  const known = [...before];
  const isNew =
    (sameClip: boolean) =>
    (gap: Gap): boolean => {
      const match = known.findIndex(
        (old) =>
          Math.abs(old.seconds - gap.seconds) <= MIN_GAP_SECONDS &&
          (!sameClip || old.nextClipId === gap.nextClipId),
      );
      if (match >= 0) known.splice(match, 1);
      return match < 0;
    };
  return after.filter(isNew(true)).filter(isNew(false));
}

const frameRate = ({ defaultTimebase: { rateNumerator, rateDenominator } }: ProjectMetadata) =>
  rateNumerator / rateDenominator;

/**
 * Trims that close the gaps of a frame or two an edit left in the picture, by showing the clip
 * before each a little longer. Only where its source has that much more.
 */
export function closeSlips(
  before: ParsedFilmDocument,
  after: ParsedFilmDocument,
  metadata: ProjectMetadata,
): EditCommand[] {
  const fps = frameRate(metadata);
  const footage = (document: ParsedFilmDocument) => shownClips(document).filter(isFootage);
  const shown = footage(after);
  const own = new Set(after.tracks.flatMap((track) => track.clips));
  return newGaps(pictureGaps(footage(before), fps), pictureGaps(shown, fps)).flatMap((gap) => {
    if (gap.seconds > MAX_SLIP_FRAMES / fps + ROUNDING_SECONDS) return [];
    const last = shown.find(({ clip, end }) => end === gap.start && own.has(clip));
    const next = shown.find(({ clip }) => clip.id === gap.nextClipId);
    if (!last || !next || last.clip.timelineDuration) return [];
    const { clip } = last;
    const end = addRationalTime(clip.at, clipTimelineDuration(clip));
    const sourceOut = addRationalTime(clip.sourceOut, subtractRationalTime(next.clip.at, end));
    const asset = metadata.assets.find(({ aliasPath }) => aliasPath === clip.sourcePath);
    if (clip.tag === 'video' && (!asset || compareRationalTime(sourceOut, asset.duration) > 0)) {
      return [];
    }
    return [{ kind: 'trim', clipId: clip.id, sourceIn: clip.sourceIn, sourceOut }];
  });
}

/**
 * Clips meant to fill the stage that leave part of it empty. A small picture off the centre, a
 * cropped or turned one, and one over or under another picture are all left alone: those are
 * layouts, not mistakes.
 */
function unfilledClips(
  document: ParsedFilmDocument,
  metadata: ProjectMetadata,
  shown: readonly Shown[],
): { readonly clipId: string; readonly start: number; readonly key: string }[] {
  return shown.flatMap(({ clip, start, end }) => {
    if (clip.tag === 'iframe') return [];
    // A picture that moves can leave the edges on purpose.
    if (hasMotion(clipKeyframes(clip))) return [];
    // So does one that is only seen inside a shape.
    if (clipShape(clip)) return [];
    const framing = clipFraming(clip);
    if (framing?.mode !== 'fill' || framing.crop || framing.angle) return [];
    if (framing.zoom < 1 && (framing.x !== 0 || framing.y !== 0)) return [];
    const asset = metadata.assets.find(
      (a) => a.aliasPath === clip.sourcePath || a.locator === clip.sourcePath,
    );
    if (!asset || asset.width <= 0 || asset.height <= 0) return [];
    if (
      shown.some(
        (other) =>
          other.clip !== clip &&
          other.clip.tag !== 'iframe' &&
          other.start < end - MIN_GAP_SECONDS &&
          other.end > start + MIN_GAP_SECONDS,
      )
    ) {
      return [];
    }
    const rect = framingRect(framing, turnedSize(asset, clipLook(clip)), document);
    const fills =
      rect.x <= EDGE_TOLERANCE_PIXELS &&
      rect.y <= EDGE_TOLERANCE_PIXELS &&
      rect.x + rect.width >= document.width - EDGE_TOLERANCE_PIXELS &&
      rect.y + rect.height >= document.height - EDGE_TOLERANCE_PIXELS;
    if (fills) return [];
    // Not the clip id: cutting such a clip in two does not make a new mistake.
    return [{ clipId: clip.id, start, key: `${clip.sourcePath}|${JSON.stringify(rect)}` }];
  });
}

/** With nothing below them, these turn the picture black. The others leave it as it is. */
const BLACK_ALONE = new Set(['multiply', 'overlay', 'darken']);

/**
 * Blended clips that lie on nothing: at all, or for a part of their time in which they turn black.
 * In a group, a piece with nothing below it keeps its colours.
 */
function blendsWithNothing(
  document: ParsedFilmDocument,
): { readonly clipId: string; readonly key: string; readonly message: string }[] {
  return filmScopes(document).flatMap(({ groupId, tracks }) => {
    const levels = shownTracks(tracks.filter((track) => !isCaptionTrack(track)));
    return levels.flatMap((level, index) =>
      level.flatMap(({ clip, start, end }) => {
        const blend = clipBlend(clip);
        if (!blend) return [];
        const below = levels
          .slice(0, index)
          .flat()
          .filter((item) => item.end > start && item.start < end)
          .sort((a, b) => a.start - b.start);
        const turnsBlack = groupId === null && BLACK_ALONE.has(blend);
        const name = `The clip at ${start.toFixed(2)}s`;
        const found = (what: string, message: string) => [
          // Not the clip id: cutting such a clip in two does not make a new mistake.
          { clipId: clip.id, key: `${clip.sourcePath}|${blend}|${what}`, message },
        ];
        if (!below.length) {
          return found(
            'always',
            `${name} blends (${blend}) with what lies below it, but nothing does${groupId === null ? '' : ' in its group'}, so ${turnsBlack ? 'it is black' : 'it looks as if it did not blend'}`,
          );
        }
        if (!turnsBlack) return [];
        let covered = start;
        for (const item of [...below, { start: end, end }]) {
          if (item.start - covered > MIN_GAP_SECONDS) {
            return found(
              'partly',
              `${name} blends (${blend}) with what lies below it and is black for ${(item.start - covered).toFixed(2)}s from ${covered.toFixed(2)}s, where nothing does`,
            );
          }
          covered = Math.max(covered, item.end);
        }
        return [];
      }),
    );
  });
}

/** Speech Kator made. The dub of a whole clip is one recording with pauses, and is not judged. */
const SPEECH_SOURCE = /(?:^|\/)generated-[a-f0-9]{64}\.wav$/;
const DUB_TRACK = 'audio-dub-km';
/** Recordings end with a short silence. */
const MAX_SPEECH_CUT_SECONDS = 0.15;
const MAX_SPEECH_OVERLAP_SECONDS = 0.1;

/** Speech that is heard, in time order. */
function spokenClips(document: ParsedFilmDocument): Shown[] {
  return flattenGroups(document)
    .tracks.filter((track) => track.id !== DUB_TRACK && track.attrs['muted'] !== true)
    .flatMap((track) => track.clips)
    .filter((clip) => SPEECH_SOURCE.test(clip.sourcePath) && !clip.disabled && clipVolume(clip) > 0)
    .map((clip) => {
      const start = rationalTimeToSeconds(clip.at);
      return { clip, start, end: start + rationalTimeToSeconds(clipTimelineDuration(clip)) };
    })
    .sort((a, b) => a.start - b.start);
}

/** As many different spoken lines are a narration, not a remark. */
const MIN_NARRATION_LINES = 3;

/** The first line of a narration in a film that shows no captions at all. */
function narrationWithoutCaptions(document: ParsedFilmDocument): Shown | null {
  const speech = spokenClips(document);
  if (new Set(speech.map(({ clip }) => clip.sourcePath)).size < MIN_NARRATION_LINES) return null;
  const captions = findCaptionTrack(document);
  const captioned =
    captions && captions.attrs['hidden'] !== true && captionTrackCues(captions).length > 0;
  return captioned ? null : speech[0]!;
}

/** Speech that is cut, or heard at the same time as other speech: an agent may not hear it. */
function speechProblems(document: ParsedFilmDocument, metadata: ProjectMetadata) {
  const speech = spokenClips(document);
  const problems: {
    readonly code: 'SPEECH_CUT_OFF' | 'SPEECH_OVERLAPS';
    readonly clipId: string;
    readonly key: string;
    readonly message: string;
  }[] = [];
  for (const source of new Set(speech.map(({ clip }) => clip.sourcePath))) {
    const asset = metadata.assets.find(({ aliasPath }) => aliasPath === source);
    if (!asset) continue;
    // Pieces of a cut recording play all of it together.
    const pieces = speech.filter(({ clip }) => clip.sourcePath === source);
    const from = Math.min(...pieces.map(({ clip }) => rationalTimeToSeconds(clip.sourceIn)));
    const to = Math.max(...pieces.map(({ clip }) => rationalTimeToSeconds(clip.sourceOut)));
    const missing = Math.max(from, rationalTimeToSeconds(asset.duration) - to);
    if (missing <= MAX_SPEECH_CUT_SECONDS) continue;
    const { clip, start } = pieces[0]!;
    problems.push({
      code: 'SPEECH_CUT_OFF',
      clipId: clip.id,
      key: source,
      message: `The speech at ${start.toFixed(2)}s does not play whole: ${missing.toFixed(2)}s of it is cut off`,
    });
  }
  let earlier = speech[0];
  for (const next of speech.slice(1)) {
    if (earlier && earlier.end - next.start > MAX_SPEECH_OVERLAP_SECONDS) {
      problems.push({
        code: 'SPEECH_OVERLAPS',
        clipId: next.clip.id,
        key: `${earlier.clip.sourcePath}|${next.clip.sourcePath}`,
        message: `The speech at ${next.start.toFixed(2)}s starts ${(earlier.end - next.start).toFixed(2)}s before the speech before it ends`,
      });
    }
    if (!earlier || next.end > earlier.end) earlier = next;
  }
  return problems;
}

/** How large a clip gets by its own zoom, or by the keyframes that take its place. */
function largestZoom(clip: ParsedClip): number {
  const zooms = clipKeyframes(clip).flatMap(({ zoom }) => (zoom === undefined ? [] : [zoom]));
  return zooms.length ? Math.max(...zooms) : (clipFraming(clip)?.zoom ?? 1);
}

/** Words of the user's own design that are too small to read, also at their largest. */
function smallWords(
  document: ParsedFilmDocument,
  shown: readonly Shown[],
  propsOf: PropsOf,
): { readonly clipId: string; readonly start: number; readonly size: number }[] {
  const groupOf = new Map(
    [...filmGroups(document).values()].flatMap((group) =>
      group.tracks.flatMap((track) => track.clips.map((clip) => [clip.id, group.clip] as const)),
    ),
  );
  return shown.flatMap(({ clip, start }) => {
    if (clip.attrs['data-kator-template'] !== 'free_text') return [];
    const size = propsOf(clip)?.['size'];
    if (typeof size !== 'number') return [];
    const group = groupOf.get(clip.id);
    const seen = size * largestZoom(clip) * (group ? largestZoom(group) : 1);
    return seen < MIN_TEXT_SIZE - 0.01 ? [{ clipId: clip.id, start, size: seen }] : [];
  });
}

/** Minimum on-screen time (seconds) for a multi-word title to be readable. */
const MIN_TITLE_READ_SECONDS = 0.8;

function titleCaptionOverlaps(
  document: ParsedFilmDocument,
  shown: readonly Shown[],
  propsOf: PropsOf,
): { readonly clipId: string; readonly start: number; readonly key: string }[] {
  const captionTrack = findCaptionTrack(document);
  if (!captionTrack || captionTrack.attrs['hidden'] === true) return [];
  const cues = captionTrackCues(captionTrack);
  if (cues.length === 0) return [];
  const style = captionTrackStyle(captionTrack);
  // Caption sits `style.bottom`% above the bottom edge (so y ≈ 100 - style.bottom).
  const captionCenterY = 100 - style.bottom;
  const bandHalf = Math.max(8, style.size * 1.6);
  const hits: { readonly clipId: string; readonly start: number; readonly key: string }[] = [];
  for (const { clip, start, end } of shown) {
    if (clip.attrs['data-kator-template'] !== 'free_text') continue;
    const props = propsOf(clip);
    const y = typeof props?.['y'] === 'number' ? props['y'] : 50;
    if (Math.abs(y - captionCenterY) > bandHalf) continue;
    const collides = cues.some(
      (cue) =>
        cue.startMs / 1000 < end - MIN_GAP_SECONDS && cue.endMs / 1000 > start + MIN_GAP_SECONDS,
    );
    if (collides) {
      hits.push({ clipId: clip.id, start, key: `${clip.id}|${String(y)}|${String(style.bottom)}` });
    }
  }
  return hits;
}

function unsafeTextPositions(
  document: ParsedFilmDocument,
  shown: readonly Shown[],
  propsOf: PropsOf,
): {
  readonly clipId: string;
  readonly start: number;
  readonly key: string;
  readonly edge: string;
}[] {
  const portrait = document.height > document.width;
  const minY = portrait ? 8 : 5;
  const maxY = portrait ? 88 : 93;
  const minX = portrait ? 6 : 5;
  const maxX = portrait ? 88 : 95;
  const hits: {
    readonly clipId: string;
    readonly start: number;
    readonly key: string;
    readonly edge: string;
  }[] = [];
  for (const { clip, start } of shown) {
    if (clip.attrs['data-kator-template'] !== 'free_text') continue;
    const props = propsOf(clip);
    const x = typeof props?.['x'] === 'number' ? props['x'] : 50;
    const y = typeof props?.['y'] === 'number' ? props['y'] : 50;
    const edge =
      y < minY ? 'top' : y > maxY ? 'bottom' : x < minX ? 'left' : x > maxX ? 'right' : null;
    if (edge) {
      hits.push({ clipId: clip.id, start, key: `${clip.id}|${edge}`, edge });
    }
  }
  return hits;
}

function briefTitles(
  shown: readonly Shown[],
  propsOf: PropsOf,
): {
  readonly clipId: string;
  readonly start: number;
  readonly duration: number;
  readonly key: string;
}[] {
  const hits: {
    readonly clipId: string;
    readonly start: number;
    readonly duration: number;
    readonly key: string;
  }[] = [];
  for (const { clip, start, end } of shown) {
    if (clip.attrs['data-kator-template'] !== 'free_text') continue;
    const duration = end - start;
    if (duration >= MIN_TITLE_READ_SECONDS - 0.01) continue;
    const text =
      typeof propsOf(clip)?.['text'] === 'string' ? (propsOf(clip)!['text'] as string).trim() : '';
    const words = text.split(/\s+/).filter(Boolean).length;
    if (words < 2 && text.length < 10) continue;
    hits.push({ clipId: clip.id, start, duration, key: `${clip.id}|${duration.toFixed(2)}` });
  }
  return hits;
}

function mixedFonts(shown: readonly Shown[], propsOf: PropsOf): string | null {
  // A headline font goes with one text font, so the two kinds are counted apart.
  const kinds = { headline: new Set<string>(), text: new Set<string>() };
  let secondClipId: string | null = null;
  for (const { clip } of shown) {
    if (clip.attrs['data-kator-template'] !== 'free_text') continue;
    const font =
      typeof propsOf(clip)?.['font'] === 'string' ? (propsOf(clip)!['font'] as string) : 'sans';
    const fonts = kinds[font === 'display' || font === 'editorial' ? 'headline' : 'text'];
    if (fonts.size > 0 && !fonts.has(font) && secondClipId === null) {
      secondClipId = clip.id;
    }
    fonts.add(font);
  }
  return secondClipId;
}

/**
 * Titles over different shots that all but always sit in one place: three headlines or more, or two
 * and every label of the film. Words that follow each other over one shot belong together, and
 * labels alone may keep their place.
 */
function headlinesInOnePlace(
  document: ParsedFilmDocument,
  shown: readonly Shown[],
  propsOf: PropsOf,
): readonly Shown[] {
  const grouped = new Set(
    [...filmGroups(document).values()].flatMap((group) =>
      group.tracks.flatMap((track) => track.clips.map((clip) => clip.id)),
    ),
  );
  interface Placed {
    readonly title: Shown;
    readonly x: number;
    readonly y: number;
  }
  const shots = new Map<string, Placed>();
  const labelled = new Map<string, Placed>();
  for (const title of shown) {
    const { clip, start, end } = title;
    if (clip.attrs['data-kator-template'] !== 'free_text') continue;
    if (grouped.has(clip.id) || hasMotion(clipKeyframes(clip))) continue;
    const { size, x, y } = propsOf(clip) ?? {};
    if (typeof size !== 'number') continue;
    const found = size < MIN_HEADLINE_SIZE ? labelled : shots;
    const middle = (start + end) / 2;
    const shot = shown.findLast(
      (item) => isFootage(item) && item.start <= middle && item.end > middle,
    );
    if (!shot || found.has(shot.clip.id)) continue;
    found.set(shot.clip.id, {
      title,
      x: typeof x === 'number' ? x : 50,
      y: typeof y === 'number' ? y : 50,
    });
  }
  const headlines = [...shots.values()];
  const together = headlines
    .map((a) =>
      headlines.filter(
        (b) => Math.abs(a.x - b.x) <= SAME_PLACE && Math.abs(a.y - b.y) <= SAME_PLACE,
      ),
    )
    .reduce<typeof headlines>((most, some) => (some.length > most.length ? some : most), []);
  const labels = [...labelled].flatMap(([shot, label]) => (shots.has(shot) ? [] : [label]));
  const [first] = together;
  const sharesCorner =
    together.length === MAX_IN_ONE_PLACE &&
    headlines.length === together.length &&
    labels.length > 0 &&
    labels.every(
      ({ x, y }) => Math.abs(x - first!.x) <= SAME_PLACE && Math.abs(y - first!.y) <= SAME_CORNER,
    );
  if (sharesCorner) {
    return [...together, ...labels].map(({ title }) => title).sort((a, b) => a.start - b.start);
  }
  return together.length > MAX_IN_ONE_PLACE && together.length >= headlines.length * 0.75
    ? together.map(({ title }) => title)
    : [];
}

/**
 * What an edit made worse in a way its author may not have meant. Never blocks the edit: the agent
 * is told, and Auto edit leaves it for the user. What was already so before the edit is not named.
 */
export function lintEdit(
  before: ParsedFilmDocument,
  after: ParsedFilmDocument,
  metadata: ProjectMetadata,
  /** The designs of titles before and after the edit. Without them their size is not judged. */
  propsOf?: { readonly before: PropsOf; readonly after: PropsOf },
  /** What the footage looks like. Without it titles are not compared with the subjects. */
  footageOf?: FootageOf,
): DiagnosticEntry[] {
  const shownBefore = shownClips(before);
  const shownAfter = shownClips(after);
  const warnings: DiagnosticEntry[] = [];

  const fps = frameRate(metadata);
  for (const gap of newGaps(pictureGaps(shownBefore, fps), pictureGaps(shownAfter, fps))) {
    warnings.push({
      code: 'TIMELINE_GAP',
      clipId: gap.nextClipId,
      message: `Nothing is shown for ${gap.seconds.toFixed(2)}s from ${gap.start.toFixed(2)}s`,
      severity: 'warning',
    });
  }
  for (const gap of newGaps(
    gapsBehindText(before, shownBefore, fps, propsOf?.before),
    gapsBehindText(after, shownAfter, fps, propsOf?.after),
  )) {
    warnings.push({
      code: 'TIMELINE_GAP',
      clipId: gap.nextClipId,
      message: `Only text on black is shown for ${gap.seconds.toFixed(2)}s from ${gap.start.toFixed(2)}s; put footage or a full-frame shape behind it`,
      severity: 'warning',
    });
  }

  const shapeless = (shown: readonly Shown[]) =>
    new Map(
      shown
        .filter(({ clip }) => hasShapeMotion(clipKeyframes(clip)) && !clipShape(clip))
        .map(({ clip, start }) => [clip.id, start]),
    );
  const shapelessBefore = shapeless(shownBefore);
  for (const [clipId, start] of shapeless(shownAfter)) {
    if (shapelessBefore.has(clipId)) continue;
    warnings.push({
      code: 'SHAPE_MISSING',
      clipId,
      message: `Keyframes of the clip at ${start.toFixed(2)}s move a shape it does not have; add one with setShape`,
      severity: 'warning',
    });
  }

  const unfilledBefore = new Set(unfilledClips(before, metadata, shownBefore).map((c) => c.key));
  for (const { clipId, start, key } of unfilledClips(after, metadata, shownAfter)) {
    if (unfilledBefore.has(key)) continue;
    warnings.push({
      code: 'FRAME_NOT_FILLED',
      clipId,
      message: `The clip at ${start.toFixed(2)}s is set to fill the frame but leaves part of it empty`,
      severity: 'warning',
    });
  }

  const aloneBefore = new Set(blendsWithNothing(before).map(({ key }) => key));
  for (const { clipId, key, message } of blendsWithNothing(after)) {
    if (aloneBefore.has(key)) continue;
    warnings.push({ code: 'BLENDS_WITH_NOTHING', clipId, message, severity: 'warning' });
  }

  const spokenBefore = new Set(
    speechProblems(before, metadata).map(({ code, key }) => `${code}|${key}`),
  );
  for (const { code, clipId, key, message } of speechProblems(after, metadata)) {
    if (spokenBefore.has(`${code}|${key}`)) continue;
    warnings.push({ code, clipId, message, severity: 'warning' });
  }

  const uncaptioned = narrationWithoutCaptions(after);
  if (uncaptioned && !narrationWithoutCaptions(before)) {
    warnings.push({
      code: 'NARRATION_WITHOUT_CAPTIONS',
      clipId: uncaptioned.clip.id,
      message:
        'The film has narration but no captions, so nobody can follow it without sound; add them with setCaptions, unless the user or the chosen style wants none',
      severity: 'warning',
    });
  }

  if (propsOf) {
    const known = new Map(
      smallWords(before, shownBefore, propsOf.before).map(({ clipId, size }) => [clipId, size]),
    );
    const small = smallWords(after, shownAfter, propsOf.after).filter(
      ({ clipId, size }) => size < (known.get(clipId) ?? Infinity) - 0.01,
    );
    // One warning for all of them: a card can hold many small labels.
    const [first] = small;
    if (first) {
      const rest = small.length - 1;
      warnings.push({
        code: 'TEXT_TOO_SMALL',
        clipId: first.clipId,
        message: `The text at ${first.start.toFixed(2)}s${rest ? ` and ${String(rest)} more` : ''} is too small to read on a phone: ${String(Number(first.size.toFixed(1)))}% of the short side, where ${String(MIN_TEXT_SIZE)}% is the least`,
        severity: 'warning',
      });
    }

    const overlapsBefore = new Set(
      titleCaptionOverlaps(before, shownBefore, propsOf.before).map(({ key }) => key),
    );
    const overlapsAfter = titleCaptionOverlaps(after, shownAfter, propsOf.after).filter(
      ({ key }) => !overlapsBefore.has(key),
    );
    if (overlapsAfter[0]) {
      const rest = overlapsAfter.length - 1;
      warnings.push({
        code: 'TITLE_CAPTION_OVERLAP',
        clipId: overlapsAfter[0].clipId,
        message: `The title at ${overlapsAfter[0].start.toFixed(2)}s${rest ? ` and ${String(rest)} more` : ''} sits in the same vertical band as active captions; move the title higher or adjust caption bottom`,
        severity: 'warning',
      });
    }

    if (footageOf) {
      const metBefore = new Set(
        titlesOverSubjects(before, metadata, propsOf.before, footageOf).map(({ key }) => key),
      );
      const met = titlesOverSubjects(after, metadata, propsOf.after, footageOf).filter(
        ({ key }) => !metBefore.has(key),
      );
      for (const { clipId, start, at, clearY } of met) {
        const advice =
          clearY === undefined
            ? 'no height is free all the time, so show it once the subject has passed, make it smaller or redraw the shot with room for it'
            : `y ${String(clearY)} is free all the time`;
        warnings.push({
          code: 'TITLE_OVER_SUBJECT',
          clipId,
          message: `The edge of the subject runs through the title at ${start.toFixed(2)}s (see ${at.toFixed(2)}s); ${advice}`,
          severity: 'warning',
        });
      }
    }

    const alike = headlinesInOnePlace(after, shownAfter, propsOf.after);
    if (
      alike[0] &&
      alike.length > headlinesInOnePlace(before, shownBefore, propsOf.before).length
    ) {
      warnings.push({
        code: 'TITLES_IN_ONE_PLACE',
        clipId: alike[0].clip.id,
        message: `The titles of ${String(alike.length)} shots, at ${alike.map(({ start }) => `${start.toFixed(2)}s`).join(', ')}, sit in the same place; move some to where their own shot leaves room, unless the user asked for one place`,
        severity: 'warning',
      });
    }

    const unsafeBefore = new Set(
      unsafeTextPositions(before, shownBefore, propsOf.before).map(({ key }) => key),
    );
    const unsafeAfter = unsafeTextPositions(after, shownAfter, propsOf.after).filter(
      ({ key }) => !unsafeBefore.has(key),
    );
    if (unsafeAfter[0]) {
      const rest = unsafeAfter.length - 1;
      warnings.push({
        code: 'TEXT_OUTSIDE_SAFE_ZONE',
        clipId: unsafeAfter[0].clipId,
        message: `The title at ${unsafeAfter[0].start.toFixed(2)}s${rest ? ` and ${String(rest)} more` : ''} is too close to the ${unsafeAfter[0].edge} edge safe zone`,
        severity: 'warning',
      });
    }

    const briefBefore = new Set(briefTitles(shownBefore, propsOf.before).map(({ key }) => key));
    const briefAfter = briefTitles(shownAfter, propsOf.after).filter(
      ({ key }) => !briefBefore.has(key),
    );
    if (briefAfter[0]) {
      const rest = briefAfter.length - 1;
      warnings.push({
        code: 'TITLE_TOO_BRIEF',
        clipId: briefAfter[0].clipId,
        message: `The title at ${briefAfter[0].start.toFixed(2)}s${rest ? ` and ${String(rest)} more` : ''} stays on screen for only ${briefAfter[0].duration.toFixed(2)}s, too brief to read`,
        severity: 'warning',
      });
    }

    if (!mixedFonts(shownBefore, propsOf.before)) {
      const mixedClipId = mixedFonts(shownAfter, propsOf.after);
      if (mixedClipId) {
        warnings.push({
          code: 'MIXED_FONT_FAMILIES',
          clipId: mixedClipId,
          message:
            'Titles mix several text or headline fonts in the same video; keep one text font (sans or serif) and at most one headline font (display or editorial) unless the user asked for more',
          severity: 'warning',
        });
      }
    }
  }
  return warnings;
}
