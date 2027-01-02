import { MAX_CAPTION_CHARS, MAX_CAPTION_LINES, MIN_CAPTION_MS } from './captions.js';
import { breakPieces, isKhmerCodePoint } from './text-runs.js';

export interface RawSubtitleCue {
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
}

/** A cue whose recognizer also reported when each piece of its text is spoken. */
export interface TimedSubtitleCue extends RawSubtitleCue {
  /** Ascending [UTF-16 offset into `text`, start in milliseconds] pairs. */
  readonly marks?: readonly (readonly [offset: number, startMs: number])[] | undefined;
}

export interface SilenceSpan {
  readonly startMs: number;
  readonly endMs: number;
}

export interface KhmerWrapOptions {
  readonly maxGraphemesPerLine?: number | undefined;
  readonly maxLines?: number | undefined;
}

export interface RefineKhmerOptions {
  readonly silenceIntervals?: readonly SilenceSpan[] | undefined;
  readonly maxGraphemesPerLine?: number | undefined;
  readonly maxLines?: number | undefined;
  readonly maxDurationMs?: number | undefined;
  readonly maxCharsPerCue?: number | undefined;
  readonly repeatDropThreshold?: number | undefined;
}

export interface RefineKhmerResult {
  readonly cues: readonly RawSubtitleCue[];
  readonly droppedSilence: number;
  readonly droppedRepeats: number;
  readonly splitCount: number;
  readonly brokenGraphemeCount: number;
}

const DEFAULT_MAX_GRAPHEMES_PER_LINE = 28;
const DEFAULT_MAX_LINES = 2;
const DEFAULT_MAX_DURATION_MS = 4500;
const DEFAULT_REPEAT_DROP_THRESHOLD = 3;

const KHMER_COENG = 0x17d2;
const KHMER_BREAK_PUNCT = new Set(['។', '៕', '៖', '?', '!', ',', '.', ';', ':']);

function isKhmerConsonant(cp: number): boolean {
  return cp >= 0x1780 && cp <= 0x17a2;
}

function isKhmerDependentMark(cp: number): boolean {
  return (cp >= 0x17b6 && cp <= 0x17d1) || cp === 0x17d3 || cp === 0x17dd || cp === KHMER_COENG;
}

function isLatinOrDigit(cp: number): boolean {
  // Khmer digits too, so a number is never divided.
  if (cp >= 0x17e0 && cp <= 0x17e9) return true;
  return (cp >= 0x30 && cp <= 0x39) || (cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a);
}

function cpOf(ch: string): number {
  return ch.codePointAt(0) ?? 0;
}

/**
 * Normalizes raw Khmer ASR output for subtitle display:
 * - Applies Unicode NFC normalization.
 * - Strips stray control characters while keeping newlines and ZWSP/ZWNJ/ZWJ.
 * - Repairs spaces accidentally inserted around Khmer coeng (U+17D2) subscripts.
 * - Collapses repeated horizontal spaces/ZWSPs and trims space before punctuation.
 */
export function normalizeKhmerText(raw: string): string {
  const nfc = raw.normalize('NFC').replace(/\r\n?/g, '\n');
  // Strip C0/C1 controls except newline (0x0A) and tab (0x09 -> space).
  const stripped = nfc
    .replace(/\t/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\uFEFF]/g, '');

  const lines = stripped.split('\n').map((line) => {
    let out = line
      // Collapse repeated zero-width spaces.
      .replace(/\u200B{2,}/g, '\u200B')
      // Repair whitespace inserted immediately before/after coeng (breaks subscript shaping).
      .replace(/[ \u200B-\u200D]+\u17D2/g, '\u17D2')
      .replace(/\u17D2[ \u200B-\u200D]+(?=[\u1780-\u17A2])/g, '\u17D2')
      // Repair whitespace before dependent Khmer vowels/signs.
      .replace(/[ \u200B-\u200D]+([\u17B6-\u17D1\u17D3\u17DD])/g, '$1')
      // Collapse runs of horizontal spaces.
      .replace(/[^\S\n]+/g, ' ')
      // Remove spaces immediately before Khmer or Latin sentence punctuation.
      .replace(/ ([។៕៖ៗ,.;:!?])/g, '$1')
      // Drop leading/trailing ZWSP and regular spaces on each line.
      .replace(/^[ \u200B]+|[ \u200B]+$/g, '');
    return out;
  });

  return lines.filter(Boolean).join('\n');
}

/**
 * Splits text into Khmer-safe extended grapheme clusters so coeng subscripts,
 * dependent vowels, and signs are never separated from their base consonant.
 */
export function segmentKhmerGraphemes(text: string): string[] {
  const raw: string[] = [];
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    const seg = new Intl.Segmenter('km', { granularity: 'grapheme' });
    for (const part of seg.segment(text)) raw.push(part.segment);
  } else {
    for (const ch of text) raw.push(ch);
  }

  // Merge pass guarantees coeng + subscript consonant + trailing dependent marks stay bound
  // across environments with older ICU/CLDR versions.
  const merged: string[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const current = raw[i]!;
    const firstCp = cpOf(current);
    if (merged.length > 0 && current !== '\n') {
      const prev = merged[merged.length - 1]!;
      const prevChars = [...prev];
      const lastPrevCp = cpOf(prevChars[prevChars.length - 1] ?? '');
      if (lastPrevCp === KHMER_COENG && isKhmerConsonant(firstCp)) {
        merged[merged.length - 1] = prev + current;
        continue;
      }
      if (isKhmerDependentMark(firstCp) && prev !== '\n' && prev.trim() !== '') {
        merged[merged.length - 1] = prev + current;
        continue;
      }
    }
    merged.push(current);
  }
  return merged;
}

/**
 * Returns true if the text contains a broken Khmer grapheme cluster:
 * - A dangling coeng (U+17D2) not followed by a Khmer consonant.
 * - A leading coeng or dependent vowel/sign at the start of text or immediately after a newline/space.
 * - A newline or whitespace splitting a coeng sequence.
 */
export function hasBrokenKhmerGrapheme(text: string): boolean {
  const lines = text.split('\n');
  for (const line of lines) {
    const chars = [...line];
    for (let i = 0; i < chars.length; i += 1) {
      const cp = cpOf(chars[i]!);
      if (cp === KHMER_COENG) {
        if (i === 0) return true;
        const next = chars[i + 1];
        if (!next || !isKhmerConsonant(cpOf(next))) return true;
        const prev = chars[i - 1];
        if (!prev || prev === ' ' || prev === '\u200B') return true;
      } else if (isKhmerDependentMark(cp)) {
        if (i === 0) return true;
        const prev = chars[i - 1];
        if (!prev || prev === ' ' || prev === '\u200B') return true;
      }
    }
  }
  return false;
}

interface WrapToken {
  readonly text: string;
  readonly graphemes: number;
  /** A space, zero-width space or punctuation mark: the best places to break. */
  readonly pause: boolean;
  /** False when this token continues a word, so no line or cue may start with it. */
  readonly startsWord: boolean;
}

/** A consonant cluster with no vowel, such as ត or ត្រ, or one closing a syllable, such as ក់. */
const BARE_CLUSTER = /^[\u1780-\u17A2](?:\u17D2[\u1780-\u17A2])*\u17CB?$/;

/**
 * Splits a run of Khmer into words with the runtime's Khmer dictionary. ASR text has no spaces and
 * misspells words, which the dictionary leaves as stray consonants; those stay attached to both
 * neighbours, because a missed break reads better than one inside a word. Without a dictionary the
 * whole run is one word.
 */
function khmerWords(run: string): string[] {
  if (typeof Intl === 'undefined' || typeof Intl.Segmenter !== 'function') return [run];
  const parts = [...new Intl.Segmenter('km', { granularity: 'word' }).segment(run)].map(
    (part) => part.segment,
  );
  const words: string[] = [];
  let previousBare = false;
  for (const part of parts) {
    const bare = BARE_CLUSTER.test(part);
    const first = cpOf(part);
    const continues =
      bare ||
      previousBare ||
      isKhmerDependentMark(first) ||
      first === 0x17d7 || // The repetition mark belongs to the word before it.
      cpOf([...(words[words.length - 1] ?? '')].pop() ?? '') === KHMER_COENG;
    if (words.length > 0 && continues) words[words.length - 1] += part;
    else words.push(part);
    previousBare = bare;
  }
  return words;
}

/**
 * Pieces a drawn caption line may break between: `breakPieces`, except that a Khmer consonant the
 * dictionary left on its own (កោរព is read as កោរ and ព) stays with both neighbours, so that a word
 * is never divided over two lines.
 */
export function captionPieces(line: string): string[] {
  const pieces: string[] = [];
  let previousBare = false;
  for (const piece of breakPieces(line)) {
    const word = piece.replace(/[\s\u200B-\u200D]+$/, '');
    const previous = pieces[pieces.length - 1];
    const joined =
      previous !== undefined &&
      !/[\s\u200B-\u200D]$/.test(previous) &&
      isKhmerCodePoint(cpOf(piece)) &&
      (previousBare || BARE_CLUSTER.test(word) || cpOf(piece) === 0x17d7);
    if (joined) pieces[pieces.length - 1] = previous + piece;
    else pieces.push(piece);
    previousBare = BARE_CLUSTER.test(piece);
  }
  return pieces;
}

function tokenizeForWrap(text: string): WrapToken[] {
  const tokens: WrapToken[] = [];
  const push = (value: string, graphemes: number, pause: boolean, startsWord: boolean) =>
    tokens.push({ text: value, graphemes, pause, startsWord });
  // Khmer words, Latin/digit words, and everything else one grapheme at a time.
  for (const run of text
    .replace(/\n/g, ' ')
    .match(/[\u1780-\u17D3\u17D7\u17DD]+|[^\u1780-\u17D3\u17D7\u17DD]+/g) ?? []) {
    if (/^[\u1780-\u17D3\u17D7\u17DD]/.test(run)) {
      for (const piece of run.match(/[។៕៖]+|[^។៕៖]+/g) ?? []) {
        if (KHMER_BREAK_PUNCT.has(piece[0]!)) push(piece, piece.length, true, false);
        else
          for (const word of khmerWords(piece))
            push(word, segmentKhmerGraphemes(word).length, false, true);
      }
      continue;
    }
    const graphemes = segmentKhmerGraphemes(run);
    for (let i = 0; i < graphemes.length; i += 1) {
      const g = graphemes[i]!;
      if (g === ' ' || g === '\u200B') push(g, g === ' ' ? 1 : 0, true, false);
      else if (isLatinOrDigit(cpOf(g))) {
        // Keep Latin and digit words together so mixed Khmer-English never splits mid-word.
        let word = g;
        while (i + 1 < graphemes.length && isLatinOrDigit(cpOf(graphemes[i + 1]!)))
          word += graphemes[(i += 1)]!;
        push(word, word.length, false, true);
      } else push(g, 1, KHMER_BREAK_PUNCT.has(g), !KHMER_BREAK_PUNCT.has(g));
    }
  }
  return tokens;
}

function joinTokens(tokens: readonly WrapToken[]): string {
  return normalizeKhmerText(tokens.map((t) => t.text).join(''));
}

/**
 * Divides tokens into at most `parts` runs of similar length, breaking only between words. Each
 * break is the one nearest its even share, and a pause wins over a slightly closer word boundary.
 */
function divideTokens(tokens: readonly WrapToken[], parts: number): WrapToken[][] {
  const out: WrapToken[][] = [];
  let start = 0;
  for (let left = parts; left > 1 && start < tokens.length; left -= 1) {
    const total = tokens.slice(start).reduce((sum, token) => sum + token.graphemes, 0);
    const target = total / left;
    let best = -1;
    let bestScore = Number.POSITIVE_INFINITY;
    let count = 0;
    for (let i = start; i < tokens.length - 1; i += 1) {
      count += tokens[i]!.graphemes;
      if (!tokens[i + 1]!.startsWord || count === 0) continue;
      const score = Math.abs(count - target) - (tokens[i]!.pause ? target * 0.35 : 0);
      if (score < bestScore) {
        best = i + 1;
        bestScore = score;
      }
    }
    if (best < 0) break;
    out.push(tokens.slice(start, best));
    start = best;
  }
  if (start < tokens.length) out.push(tokens.slice(start));
  return out;
}

/**
 * Wraps Khmer or mixed Khmer-English subtitle text onto at most `maxLines` lines
 * without splitting Khmer or Latin words. Lines are balanced rather than filled in turn.
 */
export function wrapKhmerSubtitle(text: string, options: KhmerWrapOptions = {}): string {
  const maxGraphemes = Math.max(4, options.maxGraphemesPerLine ?? DEFAULT_MAX_GRAPHEMES_PER_LINE);
  const maxLines = Math.min(MAX_CAPTION_LINES, Math.max(1, options.maxLines ?? DEFAULT_MAX_LINES));
  const clean = normalizeKhmerText(text);
  if (!clean) return '';

  const tokens = tokenizeForWrap(clean);
  const total = tokens.reduce((sum, token) => sum + token.graphemes, 0);
  const lines = divideTokens(tokens, Math.min(maxLines, Math.ceil(total / maxGraphemes)))
    .map(joinTokens)
    .filter(Boolean);
  return lines.join('\n');
}

function splitLongCue(
  cue: RawSubtitleCue,
  maxDurationMs: number,
  maxGraphemesPerCue: number,
  maxCharsPerCue: number,
): RawSubtitleCue[] {
  const clean = normalizeKhmerText(cue.text);
  if (!clean) return [];
  const durationMs = cue.endMs - cue.startMs;
  const tokens = tokenizeForWrap(clean);
  const totalGraphemes = tokens.reduce((sum, t) => sum + t.graphemes, 0);
  const needsSplit =
    (durationMs > maxDurationMs ||
      totalGraphemes > maxGraphemesPerCue ||
      [...clean].length > maxCharsPerCue) &&
    tokens.length >= 2 &&
    durationMs >= MIN_CAPTION_MS * 2;
  if (!needsSplit) return [{ startMs: cue.startMs, endMs: cue.endMs, text: clean }];

  const parts = Math.max(
    2,
    Math.ceil(durationMs / maxDurationMs),
    Math.ceil(totalGraphemes / maxGraphemesPerCue),
    Math.ceil([...clean].length / maxCharsPerCue),
  );
  const maxParts = Math.floor(durationMs / MIN_CAPTION_MS);
  const targetParts = Math.min(parts, maxParts);
  if (targetParts < 2) return [{ startMs: cue.startMs, endMs: cue.endMs, text: clean }];

  const chunks = divideTokens(tokens, targetParts).map(joinTokens).filter(Boolean);
  if (chunks.length < 2) return [{ startMs: cue.startMs, endMs: cue.endMs, text: clean }];

  const weights = chunks.map((chunk) => Math.max(1, segmentKhmerGraphemes(chunk).length));
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  const out: RawSubtitleCue[] = [];
  let currentMs = cue.startMs;
  for (let i = 0; i < chunks.length; i += 1) {
    const remainingChunks = chunks.length - i - 1;
    const maxEnd = cue.endMs - remainingChunks * MIN_CAPTION_MS;
    const rawEnd =
      i === chunks.length - 1
        ? cue.endMs
        : Math.round(currentMs + (durationMs * weights[i]!) / totalWeight);
    const endMs = Math.max(currentMs + MIN_CAPTION_MS, Math.min(maxEnd, rawEnd));
    out.push({ startMs: currentMs, endMs, text: chunks[i]! });
    currentMs = endMs;
  }
  return out;
}

/** Time one spoken cluster usually takes; longer gaps between clusters count as pauses. */
const USUAL_CLUSTER_MS = 250;
/** A line appears slightly before its first sound and stays briefly after its last one. */
const CUE_LEAD_MS = 80;
const CUE_TAIL_MS = 450;
/** Shorter gaps between lines are closed, so subtitles do not flicker. */
const CUE_BRIDGE_MS = 500;
/** Below this a cue is hard to read. */
const SHORT_CUE_MS = 1200;

/** Regions that touch with a longer silence between their sounds were divided at a pause. */
const PAUSE_BETWEEN_REGIONS_MS = 600;

/** Joins speech regions that were cut without a pause, so a cut inside a word is undone. */
function joinContinuousSpeech(cues: readonly TimedSubtitleCue[]): TimedSubtitleCue[] {
  const out: TimedSubtitleCue[] = [];
  for (const cue of cues) {
    const previous = out[out.length - 1];
    if (
      previous?.marks?.length &&
      cue.marks?.length &&
      cue.startMs === previous.endMs &&
      cue.marks[0]![1] - previous.marks[previous.marks.length - 1]![1] < PAUSE_BETWEEN_REGIONS_MS
    ) {
      const shift = previous.text.length;
      out[out.length - 1] = {
        startMs: previous.startMs,
        endMs: cue.endMs,
        text: previous.text + cue.text,
        marks: [
          ...previous.marks,
          ...cue.marks.map(([offset, ms]) => [offset + shift, ms] as const),
        ],
      };
    } else out.push(cue);
  }
  return out;
}

/**
 * Splits a cue using the measured time of its text. Every break is between words; the cheapest set
 * of breaks wins, where pauses are cheap and very short, very long or over-full cues are costly.
 */
function splitTimedCue(
  cue: TimedSubtitleCue,
  maxDurationMs: number,
  maxGraphemesPerCue: number,
  maxCharsPerCue: number,
): RawSubtitleCue[] | null {
  const marks = cue.marks ?? [];
  const clean = normalizeKhmerText(cue.text);
  if (!clean || marks.length === 0) return null;

  // Normalizing changes only spacing and order, so visible characters keep their count and rank.
  const isSpace = (ch: string) => /[\s\u200B-\u200D]/.test(ch);
  const rankTimes: { rank: number; ms: number }[] = [];
  let rank = 0;
  let next = 0;
  for (let i = 0; i < cue.text.length; i += 1) {
    while (next < marks.length && marks[next]![0] <= i) {
      rankTimes.push({ rank, ms: marks[next]![1] });
      next += 1;
    }
    if (!isSpace(cue.text[i]!)) rank += 1;
  }

  // Words with the time of their first and last cluster.
  interface Word {
    readonly tokens: WrapToken[];
    graphemes: number;
    chars: number;
    readonly startMs: number;
    lastMs: number;
  }
  const words: Word[] = [];
  let seen = 0;
  let mark = 0;
  for (const token of tokenizeForWrap(clean)) {
    const visible = [...token.text].filter((ch) => !isSpace(ch)).join('').length;
    const first = rankTimes[Math.min(mark, rankTimes.length - 1)]!.ms;
    let last: number | null = null;
    while (mark < rankTimes.length && rankTimes[mark]!.rank < seen + visible) {
      last = rankTimes[mark]!.ms;
      mark += 1;
    }
    seen += visible;
    const current = words[words.length - 1];
    if (!current || token.startsWord) {
      words.push({
        tokens: [token],
        graphemes: token.graphemes,
        chars: token.text.length,
        // A word with no mark of its own shares the piece that contains it.
        startMs: last === null && current ? current.lastMs : first,
        lastMs: last ?? current?.lastMs ?? first,
      });
    } else {
      current.tokens.push(token);
      current.graphemes += token.graphemes;
      current.chars += token.text.length;
      current.lastMs = last ?? current.lastMs;
    }
  }

  const count = words.length;
  const cost = new Array<number>(count + 1).fill(Number.POSITIVE_INFINITY);
  const from = new Array<number>(count + 1).fill(0);
  cost[0] = 0;
  for (let end = 1; end <= count; end += 1) {
    let graphemes = 0;
    let chars = 0;
    for (let start = end - 1; start >= 0; start -= 1) {
      const first = words[start]!;
      const last = words[end - 1]!;
      graphemes += first.graphemes;
      chars += first.chars;
      const durationMs = last.lastMs - first.startMs + USUAL_CLUSTER_MS;
      const fits =
        durationMs <= maxDurationMs && graphemes <= maxGraphemesPerCue && chars <= maxCharsPerCue;
      // A single word is always allowed, however long.
      if (!fits && start < end - 1) break;
      let price = 1 + (durationMs / maxDurationMs) ** 2 * 0.5;
      if (durationMs < SHORT_CUE_MS) price += 2 * (1 - durationMs / SHORT_CUE_MS);
      if (end < count) {
        const pauseMs = words[end]!.startMs - last.lastMs - USUAL_CLUSTER_MS;
        const punctuated = last.tokens[last.tokens.length - 1]!.pause;
        price += 1 - Math.min(1, Math.max(0, pauseMs) / 400);
        if (punctuated) price -= 0.75;
      }
      if (cost[start]! + price < cost[end]!) {
        cost[end] = cost[start]! + price;
        from[end] = start;
      }
    }
  }

  const ranges: [number, number][] = [];
  for (let end = count; end > 0; end = from[end]!) ranges.unshift([from[end]!, end]);
  const out: RawSubtitleCue[] = [];
  for (const [index, [start, end]] of ranges.entries()) {
    const text = joinTokens(words.slice(start, end).flatMap((word) => word.tokens));
    if (!text) continue;
    const startMs = Math.max(cue.startMs, words[start]!.startMs - CUE_LEAD_MS);
    const following = ranges[index + 1];
    const limit = following
      ? Math.max(cue.startMs, words[following[0]]!.startMs - CUE_LEAD_MS)
      : cue.endMs;
    const spokenEnd = words[end - 1]!.lastMs + CUE_TAIL_MS;
    const endMs = limit - spokenEnd <= CUE_BRIDGE_MS ? limit : spokenEnd;
    out.push({ startMs, endMs: Math.max(startMs + MIN_CAPTION_MS, endMs), text });
  }
  return out;
}

function insideSilence(cue: RawSubtitleCue, silences: readonly SilenceSpan[]): boolean {
  const mid = (cue.startMs + cue.endMs) / 2;
  return silences.some((s) => mid >= s.startMs && mid <= s.endMs);
}

function repeatKey(text: string): string {
  return normalizeKhmerText(text)
    .replace(/[\s\u200B-\u200D។៕៖,.;:!?]+/g, '')
    .toLowerCase();
}

/**
 * Deterministic post-processor turning raw Khmer ASR cues into readable, non-overlapping,
 * grapheme-safe subtitle cues suitable for Kator's caption track and SRT export.
 */
export function refineKhmerSubtitleCues(
  rawCues: readonly TimedSubtitleCue[],
  options: RefineKhmerOptions = {},
): RefineKhmerResult {
  const silences = options.silenceIntervals ?? [];
  const maxGraphemesPerLine = options.maxGraphemesPerLine ?? DEFAULT_MAX_GRAPHEMES_PER_LINE;
  const maxLines = Math.min(MAX_CAPTION_LINES, Math.max(1, options.maxLines ?? DEFAULT_MAX_LINES));
  const maxDurationMs = options.maxDurationMs ?? DEFAULT_MAX_DURATION_MS;
  const maxCharsPerCue = Math.min(MAX_CAPTION_CHARS, options.maxCharsPerCue ?? MAX_CAPTION_CHARS);
  const repeatThreshold = Math.max(2, options.repeatDropThreshold ?? DEFAULT_REPEAT_DROP_THRESHOLD);
  const maxGraphemesPerCue = maxGraphemesPerLine * maxLines;

  let droppedSilence = 0;
  let droppedRepeats = 0;
  let splitCount = 0;

  const sorted = [...rawCues]
    .filter((c) => Number.isFinite(c.startMs) && Number.isFinite(c.endMs) && c.endMs > c.startMs)
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);

  const filtered: RawSubtitleCue[] = [];
  const joined = joinContinuousSpeech(sorted);
  let lastKey = '';
  let repeatRun = 0;

  for (const raw of joined) {
    const text = normalizeKhmerText(raw.text);
    if (!text) continue;
    const startMs = Math.max(0, Math.round(raw.startMs));
    const endMs = Math.round(raw.endMs);
    if (endMs - startMs < MIN_CAPTION_MS) continue;
    if (insideSilence({ startMs, endMs, text }, silences)) {
      droppedSilence += 1;
      continue;
    }
    const key = repeatKey(text);
    if (key && key === lastKey) {
      repeatRun += 1;
      if (repeatRun >= repeatThreshold) {
        droppedRepeats += 1;
        continue;
      }
    } else {
      lastKey = key;
      repeatRun = 1;
    }
    const pieces =
      splitTimedCue(
        { startMs, endMs, text: raw.text, marks: raw.marks },
        maxDurationMs,
        maxGraphemesPerCue,
        maxCharsPerCue,
      ) ??
      splitLongCue({ startMs, endMs, text }, maxDurationMs, maxGraphemesPerCue, maxCharsPerCue);
    if (pieces.length > 1) splitCount += pieces.length - 1;
    filtered.push(...pieces);
  }

  // Enforce non-overlapping half-open intervals and wrap each cue safely.
  const cues: RawSubtitleCue[] = [];
  let brokenGraphemeCount = 0;
  for (let i = 0; i < filtered.length; i += 1) {
    const cur = filtered[i]!;
    const next = filtered[i + 1];
    const endMs = next
      ? Math.min(cur.endMs, Math.max(cur.startMs + MIN_CAPTION_MS, next.startMs))
      : cur.endMs;
    const startMs =
      cues.length > 0 ? Math.max(cur.startMs, cues[cues.length - 1]!.endMs) : cur.startMs;
    if (endMs - startMs < MIN_CAPTION_MS) continue;
    const wrapped = wrapKhmerSubtitle(cur.text, { maxGraphemesPerLine, maxLines });
    if (!wrapped) continue;
    if (hasBrokenKhmerGrapheme(wrapped)) brokenGraphemeCount += 1;
    cues.push({ startMs, endMs, text: wrapped });
  }

  return {
    cues,
    droppedSilence,
    droppedRepeats,
    splitCount,
    brokenGraphemeCount,
  };
}
