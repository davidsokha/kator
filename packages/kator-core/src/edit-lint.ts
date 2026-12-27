import type { DiagnosticEntry, ProjectMetadata } from '@kator/contracts';
import { clipTimelineDuration, type ParsedClip, type ParsedFilmDocument } from './film.js';
import { filmGroups, flattenGroups } from './groups.js';
import { inferTrackKind } from './media-kind.js';
import { clipKeyframes, hasMotion, hasShapeMotion } from './keyframes.js';
import { clipFraming, clipLook, framingRect, turnedSize } from './reel.js';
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

/** Everything that puts a picture on the stage, titles included, in time order. */
function shownClips(document: ParsedFilmDocument): Shown[] {
  return flattenGroups(document)
    .tracks.filter(
      (track) =>
        track.attrs['hidden'] !== true && inferTrackKind(track.id, track.clips[0]?.tag) !== 'audio',
    )
    .flatMap((track) => track.clips)
    .filter((clip) => clip.tag !== 'audio' && !clip.disabled)
    .map((clip) => {
      const start = rationalTimeToSeconds(clip.at);
      return { clip, start, end: start + rationalTimeToSeconds(clipTimelineDuration(clip)) };
    })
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
  }
  return warnings;
}
