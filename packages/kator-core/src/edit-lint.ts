import type { DiagnosticEntry, ProjectMetadata } from '@kator/contracts';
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
import { rationalTimeToSeconds } from './timing.js';
import type { PropsOf } from './title-props.js';

/** Shorter gaps come from rounding to milliseconds, and the rough-cut lint ignores them too. */
const MIN_GAP_SECONDS = 0.05;
/** Letters below this, in % of the stage's short side, cannot be read on a phone. */
const MIN_TEXT_SIZE = 3;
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

/** Stretches before the last picture where nothing is shown. */
function pictureGaps(shown: readonly Shown[]): Gap[] {
  const gaps: Gap[] = [];
  let covered = 0;
  for (const { clip, start, end } of shown) {
    if (start - covered > MIN_GAP_SECONDS) {
      gaps.push({ start: covered, seconds: start - covered, nextClipId: clip.id });
    }
    covered = Math.max(covered, end);
  }
  return gaps;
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

/** Speech that is cut, or heard at the same time as other speech: an agent may not hear it. */
function speechProblems(document: ParsedFilmDocument, metadata: ProjectMetadata) {
  const speech = flattenGroups(document)
    .tracks.filter((track) => track.id !== DUB_TRACK && track.attrs['muted'] !== true)
    .flatMap((track) => track.clips)
    .filter((clip) => SPEECH_SOURCE.test(clip.sourcePath) && !clip.disabled && clipVolume(clip) > 0)
    .map((clip) => {
      const start = rationalTimeToSeconds(clip.at);
      return { clip, start, end: start + rationalTimeToSeconds(clipTimelineDuration(clip)) };
    })
    .sort((a, b) => a.start - b.start);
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
  const fonts = new Set<string>();
  let secondClipId: string | null = null;
  for (const { clip } of shown) {
    if (clip.attrs['data-kator-template'] !== 'free_text') continue;
    const font =
      typeof propsOf(clip)?.['font'] === 'string' ? (propsOf(clip)!['font'] as string) : 'sans';
    if (fonts.size > 0 && !fonts.has(font) && secondClipId === null) {
      secondClipId = clip.id;
    }
    fonts.add(font);
  }
  return fonts.size > 1 ? secondClipId : null;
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
): DiagnosticEntry[] {
  const shownBefore = shownClips(before);
  const shownAfter = shownClips(after);
  const warnings: DiagnosticEntry[] = [];

  // A gap keeps its length when it only moved, because something before it got shorter. Pair it
  // with the one before the same clip first, so that of two alike the new one is named.
  const known = pictureGaps(shownBefore);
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
  for (const gap of pictureGaps(shownAfter).filter(isNew(true)).filter(isNew(false))) {
    warnings.push({
      code: 'TIMELINE_GAP',
      clipId: gap.nextClipId,
      message: `Nothing is shown for ${gap.seconds.toFixed(2)}s from ${gap.start.toFixed(2)}s`,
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
            'Titles mix sans and serif fonts in the same video; keep one font family unless the user asked for both',
          severity: 'warning',
        });
      }
    }
  }
  return warnings;
}
