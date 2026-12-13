import type { CaptionCue } from '@kator/contracts';
import {
  captionTextProblem,
  isKhmerCodePoint,
  normalizeCaptionText,
  rationalTimeToSeconds,
} from '@kator/core';
import type { WorkspaceProjectView } from './workspace-store.js';

/**
 * Letters a second above which a subtitle is flagged as too fast to read. A working value taken
 * from common subtitling practice for alphabetic scripts; no published Khmer limit was found.
 */
export const MAX_LETTERS_PER_SECOND = 17;

/**
 * Letters as a reader sees them. Khmer vowels and signs sit on a letter, and a consonant after a
 * coeng is drawn under the one before, so none of those count; nor do spaces and joiners.
 */
export function readableLetters(text: string): number {
  return [...text.replace(/\u17d2\p{L}/gu, '').replace(/[\s\p{M}\p{Cf}]/gu, '')].length;
}

/** Reading speed of a line in letters a second. */
export function readingSpeed(cue: Pick<CaptionCue, 'text' | 'startMs' | 'endMs'>): number {
  return (readableLetters(cue.text) * 1000) / Math.max(1, cue.endMs - cue.startMs);
}

export function isTooFast(cue: Pick<CaptionCue, 'text' | 'startMs' | 'endMs'>): boolean {
  return readingSpeed(cue) > MAX_LETTERS_PER_SECOND;
}

function hasKhmer(text: string): boolean {
  return [...text].some((char) => isKhmerCodePoint(char.codePointAt(0)!));
}

export type LineFilter = 'all' | 'fast' | 'untranslated' | 'unvoiced';

/**
 * What still needs work, as sets of line IDs. `untranslated` is only filled while a script mixes
 * Khmer with other lines, and `unvoiced` once there is a voiceover: an audio clip that lowers the
 * other tracks. Otherwise they would flag every line of a script that never needed them.
 */
export function scriptLeftovers(
  project: WorkspaceProjectView,
  cues: readonly CaptionCue[],
): Readonly<Record<Exclude<LineFilter, 'all'>, ReadonlySet<string>>> {
  const ids = (list: readonly CaptionCue[]) => new Set(list.map((cue) => cue.clipId));
  const other = cues.filter((cue) => !hasKhmer(cue.text));
  const audioTracks = new Set(
    project.tracks.filter((track) => track.kind === 'audio').map((track) => track.id),
  );
  const voices = project.clips
    .filter((clip) => audioTracks.has(clip.trackId) && typeof clip.duckOthers === 'number')
    .map((clip) => {
      const startMs = rationalTimeToSeconds(clip.startTime) * 1000;
      return { startMs, endMs: startMs + rationalTimeToSeconds(clip.durationTime) * 1000 };
    });
  const unvoiced = voices.length
    ? cues.filter(
        (cue) => !voices.some((voice) => voice.startMs < cue.endMs && voice.endMs > cue.startMs),
      )
    : [];
  return {
    fast: ids(cues.filter(isTooFast)),
    untranslated: ids(other.length < cues.length ? other : []),
    unvoiced: ids(unvoiced),
  };
}

/**
 * Matches text as typed, ignoring case and the invisible joiners Khmer text may carry between
 * letters. Null when there is nothing to look for.
 */
function findPattern(find: string): RegExp | null {
  const chars = [...find.trim().replace(/[\u200b-\u200d]/g, '')];
  if (!chars.length) return null;
  return new RegExp(
    chars.map((char) => char.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')).join('[\u200b-\u200d]*'),
    'gi',
  );
}

export function countMatches(cue: Pick<CaptionCue, 'text'>, find: string): number {
  const pattern = findPattern(find);
  return pattern ? (cue.text.match(pattern)?.length ?? 0) : 0;
}

/** Every line after the replacement, or why it cannot be done. Nothing is changed in part. */
export function replaceInLines(
  cues: readonly CaptionCue[],
  find: string,
  replacement: string,
):
  | { readonly ok: true; readonly cues: readonly CaptionCue[]; readonly changed: number }
  | { readonly ok: false; readonly reason: string } {
  const pattern = findPattern(find);
  if (!pattern) return { ok: false, reason: 'Write the text to find.' };
  let changed = 0;
  const next: CaptionCue[] = [];
  for (const [index, cue] of cues.entries()) {
    const text = normalizeCaptionText(cue.text.replace(pattern, () => replacement));
    if (text === cue.text) {
      next.push(cue);
      continue;
    }
    const problem = captionTextProblem(text);
    if (problem) return { ok: false, reason: `Line ${String(index + 1)}: ${problem}.` };
    changed += 1;
    next.push({ ...cue, text });
  }
  return changed ? { ok: true, cues: next, changed } : { ok: false, reason: 'No line changes.' };
}

const SPEAKER_COLORS = 6;

/** Speakers in order of appearance, each with a colour number from 1. */
export function speakerColors(
  cues: readonly Pick<CaptionCue, 'speaker' | 'startMs'>[],
): ReadonlyMap<string, number> {
  const colors = new Map<string, number>();
  for (const { speaker } of [...cues].sort((a, b) => a.startMs - b.startMs)) {
    if (speaker && !colors.has(speaker)) colors.set(speaker, (colors.size % SPEAKER_COLORS) + 1);
  }
  return colors;
}
