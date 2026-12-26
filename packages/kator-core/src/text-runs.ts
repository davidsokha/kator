/** Text handling shared by subtitles and free-text titles, which mix Khmer and Latin fonts. */

export function isKhmerCodePoint(codePoint: number): boolean {
  return (
    (codePoint >= 0x1780 && codePoint <= 0x17dd) ||
    (codePoint >= 0x17e0 && codePoint <= 0x17e9) ||
    (codePoint >= 0x17f0 && codePoint <= 0x17f9) ||
    (codePoint >= 0x19e0 && codePoint <= 0x19ff)
  );
}

/** Zero-width space and joiners: drawn as nothing, but they mark where Khmer may break. */
export function isCaptionJoiner(codePoint: number): boolean {
  return codePoint >= 0x200b && codePoint <= 0x200d;
}

export interface TextRun {
  readonly khmer: boolean;
  readonly text: string;
}

/** Splits text into stretches drawn with one font. Spaces and joiners stay with their stretch. */
export function fontRuns(text: string): TextRun[] {
  const runs: { khmer: boolean; text: string }[] = [];
  for (const char of text) {
    const code = char.codePointAt(0)!;
    const last = runs.at(-1);
    const neutral = char === ' ' || isCaptionJoiner(code);
    const khmer = neutral ? (last?.khmer ?? false) : isKhmerCodePoint(code);
    if (last && last.khmer === khmer) last.text += char;
    else runs.push({ khmer, text: char });
  }
  return runs;
}

const COENG = 0x17d2;

/**
 * Width of text in ems, from each character's advance width. Khmer subscripts (a coeng sign and
 * the consonant after it) sit below the base letter, so they add no width, except subscript ro,
 * which stands in front.
 */
export function measureText(
  text: string,
  advance: (codePoint: number, khmer: boolean) => number,
): number {
  let width = 0;
  let afterCoeng = false;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (isCaptionJoiner(code)) continue;
    if (code === COENG) {
      afterCoeng = true;
      continue;
    }
    if (afterCoeng) width += code === 0x179a ? 0.3 : 0;
    else width += advance(code, isKhmerCodePoint(code));
    afterCoeng = false;
  }
  return width;
}

const khmerWords = new Intl.Segmenter('km', { granularity: 'word' });
const letters = new Intl.Segmenter('km', { granularity: 'grapheme' });

/** Pieces a line may break between: Khmer words (it is written without spaces) and spaces. */
export function breakPieces(line: string): string[] {
  const pieces: string[] = [];
  for (const { segment } of khmerWords.segment(line)) {
    const first = segment.codePointAt(0)!;
    // Closing punctuation never starts a line.
    if (pieces.length && /^[\p{Pe}\p{Pf}\p{Po}]/u.test(segment) && !/["'“‘]/.test(segment[0]!)) {
      pieces[pieces.length - 1] += segment;
    } else if (pieces.length && (segment === ' ' || isCaptionJoiner(first))) {
      pieces[pieces.length - 1] += segment;
    } else {
      pieces.push(segment);
    }
  }
  return pieces;
}

/** Whole words, each with the space after it. Khmer words are found without spaces. */
export function splitWords(line: string): string[] {
  return (line.match(/\S+\s*/g) ?? []).flatMap((word) =>
    [...word].some((char) => isKhmerCodePoint(char.codePointAt(0)!)) ? breakPieces(word) : [word],
  );
}

/** Letters as they are read: marks and Khmer subscripts stay with the letter they belong to. */
export function splitLetters(text: string): string[] {
  const out: string[] = [];
  for (const { segment } of letters.segment(text)) {
    const last = out.at(-1);
    if (last !== undefined && (segment === ' ' || last.codePointAt(last.length - 1) === COENG)) {
      out[out.length - 1] = last + segment;
    } else {
      out.push(segment);
    }
  }
  return out;
}
