import type { RationalTime, SubtitleFileFormat, TranscriptReport } from '@kator/contracts';
import { SRT_TIME_RE, srtMs } from './captions.js';
import { addRationalTime, compareRationalTime, createRationalTime } from './timing.js';

/**
 * Subtitle sources as source transcripts (ADR-M1-01, M1-C): SRT, WebVTT and ASS/SSA text parsed
 * into cues with exact rational times. Unlike `parseSrt`, which prepares cues for the caption
 * track, nothing here shortens, merges or reorders cues: overlaps, repeats and out-of-order cues
 * are kept as they are. Text is data. Markup syntax is removed and never interpreted; ASS styles,
 * drawings, fonts and graphics are skipped and counted, never decoded, evaluated or fetched.
 */

export const SUBTITLE_PARSER_VERSION = 'kator-subtitle-parser-v1';
export const MAX_SUBTITLE_BYTES = 8 * 1024 * 1024;
export const MAX_TRANSCRIPT_CUES = 20_000;
export const MAX_TRANSCRIPT_CUE_CHARS = 2000;
export const MAX_TRANSCRIPT_SPEAKER_CHARS = 80;

export type SubtitleParseErrorCode = 'SUBTITLE_FORMAT_INVALID' | 'SUBTITLE_NO_CUES';

export class SubtitleParseError extends Error {
  readonly code: SubtitleParseErrorCode;

  constructor(code: SubtitleParseErrorCode) {
    super(code);
    this.name = 'SubtitleParseError';
    this.code = code;
  }
}

export interface ParsedSubtitleCue {
  readonly start: RationalTime;
  readonly end: RationalTime;
  readonly text: string;
  readonly speaker: string | null;
}

export interface ParsedSubtitles {
  readonly format: SubtitleFileFormat;
  /** Resolution of the source's own timestamps. */
  readonly precision: { readonly rateNumerator: number; readonly rateDenominator: number };
  readonly cues: readonly ParsedSubtitleCue[];
  readonly report: TranscriptReport;
}

/**
 * Decodes a subtitle file: UTF-8 (a byte-order mark is dropped), or UTF-16 when a byte-order mark
 * says so. Returns null for anything else; no other encoding is guessed.
 */
export function decodeSubtitleBytes(bytes: Uint8Array): string | null {
  const utf16 =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? 'utf-16be'
        : null;
  try {
    return new TextDecoder(utf16 ?? 'utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Shared bookkeeping

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

class Tally {
  dropped = 0;
  truncated = false;
  readonly ignored = new Map<string, number>();
  readonly #reasons = new Map<string, number>();

  ignore(construct: string, count = 1): void {
    if (count > 0) this.ignored.set(construct, (this.ignored.get(construct) ?? 0) + count);
  }

  drop(reason: string): void {
    this.dropped += 1;
    this.#reasons.set(reason, (this.#reasons.get(reason) ?? 0) + 1);
  }

  /** Newlines normalized, control characters removed and counted. Nothing else is changed. */
  clean(raw: string): string {
    const text = raw.replace(/\r\n?/g, '\n');
    const stripped = text.replace(CONTROL_CHARS, '');
    this.ignore('controlChars', text.length - stripped.length);
    return stripped;
  }

  report(): TranscriptReport {
    const warnings: string[] = [];
    const plural = (n: number) => (n === 1 ? 'cue was' : 'cues were');
    const reasons: Record<string, string> = {
      badTimes: 'unusable times',
      empty: 'no text',
      overlong: 'text over the length limit',
      beforeZero: 'before the start of the media',
    };
    for (const [reason, count] of this.#reasons) {
      warnings.push(`${String(count)} ${plural(count)} left out: ${reasons[reason] ?? reason}`);
    }
    if (this.truncated) {
      warnings.push(`Reading stopped at ${String(MAX_TRANSCRIPT_CUES)} cues`);
    }
    return {
      dropped: this.dropped,
      ignoredConstructs: Object.fromEntries(
        [...this.ignored].sort(([a], [b]) => a.localeCompare(b)),
      ),
      warnings,
      truncated: this.truncated,
    };
  }
}

/** Trims line ends and drops empty lines, so block structure does not leak into the text. */
function tidyLines(text: string): string {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');
}

function msTime(ms: number): RationalTime {
  return createRationalTime(String(ms), 1000, 1);
}

interface Collector {
  readonly cues: ParsedSubtitleCue[];
  add(entry: {
    start: RationalTime;
    end: RationalTime;
    text: string;
    speaker?: string | null;
  }): void;
}

function collector(tally: Tally): Collector {
  const cues: ParsedSubtitleCue[] = [];
  return {
    cues,
    add({ start, end, text, speaker }) {
      if (cues.length >= MAX_TRANSCRIPT_CUES) {
        tally.truncated = true;
        return;
      }
      if (compareRationalTime(end, start) <= 0) {
        tally.drop('badTimes');
      } else if (!text) {
        tally.drop('empty');
      } else if ([...text].length > MAX_TRANSCRIPT_CUE_CHARS) {
        tally.drop('overlong');
      } else {
        cues.push({ start, end, text, speaker: speaker ?? null });
      }
    },
  };
}

function finish(
  format: SubtitleFileFormat,
  precision: ParsedSubtitles['precision'],
  cues: readonly ParsedSubtitleCue[],
  tally: Tally,
): ParsedSubtitles {
  if (cues.length === 0) throw new SubtitleParseError('SUBTITLE_NO_CUES');
  return { format, precision, cues, report: tally.report() };
}

function lines(source: string, tally: Tally): string[] {
  return tally.clean(source.replace(/^﻿/, '')).split('\n');
}

// ---------------------------------------------------------------------------------------------
// SubRip

/** Removes `<...>` and `{...}` markup, and turns a literal `\N` into a line break. */
function stripSrtMarkup(raw: string, tally: Tally): string {
  let tags = 0;
  const text = raw
    .replace(/<\/?[a-zA-Z][^>\n]*>/g, () => {
      tags += 1;
      return '';
    })
    .replace(/\{[^}\n]*\}/g, () => {
      tags += 1;
      return '';
    })
    .replace(/\\[Nn]/g, '\n');
  tally.ignore('inlineTags', tags);
  return tidyLines(text);
}

export function parseSrtSource(source: string): ParsedSubtitles {
  const tally = new Tally();
  const out = collector(tally);
  const all = lines(source, tally);
  for (let i = 0; i < all.length; i += 1) {
    const line = all[i]!;
    const match = SRT_TIME_RE.exec(line);
    if (!match) {
      if (line.includes('-->')) tally.drop('badTimes');
      continue;
    }
    const body: string[] = [];
    // A cue ends where the next time line begins, even a malformed one, so a bad cue's text is
    // never absorbed into the cue before it.
    const startsCue = (at: number) => (all[at] ?? '').includes('-->');
    while (i + 1 < all.length && !startsCue(i + 1)) {
      // A cue number directly above the next time line belongs to the next cue.
      if (/^\s*\d+\s*$/.test(all[i + 1]!) && startsCue(i + 2)) break;
      i += 1;
      body.push(all[i]!);
    }
    out.add({
      start: msTime(srtMs(match[1], match[2]!, match[3]!, match[4]!)),
      end: msTime(srtMs(match[5], match[6]!, match[7]!, match[8]!)),
      text: stripSrtMarkup(body.join('\n'), tally),
    });
  }
  return finish('srt', { rateNumerator: 1000, rateDenominator: 1 }, out.cues, tally);
}

// ---------------------------------------------------------------------------------------------
// WebVTT

const VTT_TIMING =
  /^(?:(\d{2,}):)?(\d{2}):(\d{2})\.(\d{3})[ \t]+-->[ \t]+(?:(\d{2,}):)?(\d{2}):(\d{2})\.(\d{3})(?:[ \t]+(.*))?$/;

function vttMs(h: string | undefined, m: string, s: string, ms: string): number | null {
  if (Number(m) > 59 || Number(s) > 59) return null;
  return Number(h ?? 0) * 3_600_000 + Number(m) * 60_000 + Number(s) * 1000 + Number(ms);
}

function decodeVttEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&lrm;|&rlm;/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

export function parseVttSource(source: string): ParsedSubtitles {
  const tally = new Tally();
  const out = collector(tally);
  const all = lines(source, tally);
  if (!/^WEBVTT(?:[ \t].*)?$/.test(all[0] ?? ''))
    throw new SubtitleParseError('SUBTITLE_FORMAT_INVALID');

  // Blocks are separated by blank lines; the first block is the header.
  const blocks: string[][] = [];
  let current: string[] = [];
  for (const line of all) {
    if (line.trim() === '') {
      if (current.length) blocks.push(current);
      current = [];
    } else {
      current.push(line);
    }
  }
  if (current.length) blocks.push(current);

  for (const block of blocks.slice(1)) {
    const kind = /^(NOTE|STYLE|REGION)(?:[ \t]|$)/.exec(block[0]!)?.[1];
    if (kind) {
      tally.ignore(`${kind.toLowerCase()}Blocks`);
      continue;
    }
    const timingAt = block[0]!.includes('-->') ? 0 : block[1]?.includes('-->') ? 1 : -1;
    if (timingAt < 0) {
      tally.ignore('unrecognizedBlocks');
      continue;
    }
    const match = VTT_TIMING.exec(block[timingAt]!);
    const start = match && vttMs(match[1], match[2]!, match[3]!, match[4]!);
    const end = match && vttMs(match[5], match[6]!, match[7]!, match[8]!);
    if (!match || start === null || end === null) {
      tally.drop('badTimes');
      continue;
    }
    if (match[9]) tally.ignore('cueSettings');
    let tags = 0;
    const raw = block
      .slice(timingAt + 1)
      .join('\n')
      .replace(/<[^>\n]*>/g, () => {
        tags += 1;
        return '';
      });
    tally.ignore('inlineTags', tags);
    out.add({ start: msTime(start), end: msTime(end), text: tidyLines(decodeVttEntities(raw)) });
  }
  return finish('vtt', { rateNumerator: 1000, rateDenominator: 1 }, out.cues, tally);
}

// ---------------------------------------------------------------------------------------------
// ASS / SSA

const ASS_TIME = /^(\d{1,3}):(\d{2}):(\d{2})\.(\d{2})$/;

function assCentiseconds(value: string): RationalTime | null {
  const match = ASS_TIME.exec(value.trim());
  if (!match || Number(match[2]) > 59 || Number(match[3]) > 59) return null;
  const cs =
    Number(match[1]) * 360_000 +
    Number(match[2]) * 6000 +
    Number(match[3]) * 100 +
    Number(match[4]);
  return createRationalTime(String(cs), 100, 1);
}

/**
 * Plain dialogue from ASS text. Override blocks `{...}` are removed; text drawn in drawing mode
 * (`\p1`..`\p0`) is vector data and is dropped. `\N` is a line break; `\n` and `\h` are spaces.
 */
function assDialogueText(raw: string, tally: Tally): string {
  let out = '';
  let drawing = false;
  let i = 0;
  while (i < raw.length) {
    if (raw[i] === '{') {
      const close = raw.indexOf('}', i + 1);
      if (close >= 0) {
        tally.ignore('overrideBlocks');
        const modes = [...raw.slice(i + 1, close).matchAll(/\\p(\d+)/g)];
        const last = modes[modes.length - 1];
        if (last) drawing = Number(last[1]) > 0;
        i = close + 1;
        continue;
      }
    }
    if (drawing) {
      tally.ignore('drawingText');
      i += 1;
      continue;
    }
    if (raw[i] === '\\' && /[Nnh]/.test(raw[i + 1] ?? '')) {
      out += raw[i + 1] === 'N' ? '\n' : ' ';
      i += 2;
      continue;
    }
    out += raw[i];
    i += 1;
  }
  return tidyLines(out);
}

const ASS_IGNORED_SECTIONS: Readonly<Record<string, string>> = {
  'v4+ styles': 'styleLines',
  'v4 styles': 'styleLines',
  styles: 'styleLines',
  fonts: 'fontLines',
  graphics: 'graphicLines',
};

export function parseAssSource(source: string): ParsedSubtitles {
  const tally = new Tally();
  const out = collector(tally);
  let section = '';
  let sawEvents = false;
  let columns: string[] | null = null;
  for (const line of lines(source, tally)) {
    const header = /^\s*\[([^\]]{1,64})\]\s*$/.exec(line);
    if (header) {
      section = header[1]!.trim().toLowerCase();
      if (section === 'events') sawEvents = true;
      continue;
    }
    if (section !== 'events') {
      const category = ASS_IGNORED_SECTIONS[section];
      if (category && line.trim() !== '') tally.ignore(category);
      continue;
    }
    const entry = /^\s*(Format|Dialogue|Comment)\s*:\s?(.*)$/i.exec(line);
    if (!entry) continue;
    const kind = entry[1]!.toLowerCase();
    const value = entry[2]!;
    if (kind === 'format') {
      columns = value.split(',').map((name) => name.trim().toLowerCase());
      continue;
    }
    if (kind === 'comment') {
      tally.ignore('commentLines');
      continue;
    }
    if (!columns) throw new SubtitleParseError('SUBTITLE_FORMAT_INVALID');
    const startAt = columns.indexOf('start');
    const endAt = columns.indexOf('end');
    // The text is the last column and may itself contain commas.
    if (startAt < 0 || endAt < 0 || columns[columns.length - 1] !== 'text') {
      throw new SubtitleParseError('SUBTITLE_FORMAT_INVALID');
    }
    const fields: string[] = [];
    let rest = value;
    for (let k = 0; k < columns.length - 1; k += 1) {
      const comma = rest.indexOf(',');
      if (comma < 0) break;
      fields.push(rest.slice(0, comma));
      rest = rest.slice(comma + 1);
    }
    if (fields.length !== columns.length - 1) {
      tally.drop('badTimes');
      continue;
    }
    const start = assCentiseconds(fields[startAt]!);
    const end = assCentiseconds(fields[endAt]!);
    if (!start || !end) {
      tally.drop('badTimes');
      continue;
    }
    const nameAt = Math.max(columns.indexOf('name'), columns.indexOf('actor'));
    const name = nameAt >= 0 ? (fields[nameAt] ?? '').trim() : '';
    out.add({
      start,
      end,
      text: assDialogueText(rest, tally),
      speaker: name && [...name].length <= MAX_TRANSCRIPT_SPEAKER_CHARS ? name : null,
    });
  }
  if (!sawEvents || !columns) throw new SubtitleParseError('SUBTITLE_FORMAT_INVALID');
  return finish('ass', { rateNumerator: 100, rateDenominator: 1 }, out.cues, tally);
}

export function parseSubtitleSource(format: SubtitleFileFormat, source: string): ParsedSubtitles {
  switch (format) {
    case 'srt':
      return parseSrtSource(source);
    case 'vtt':
      return parseVttSource(source);
    case 'ass':
      return parseAssSource(source);
  }
}

/** Maps a file extension to a supported format, or null. */
export function subtitleFormatForExtension(extension: string): SubtitleFileFormat | null {
  switch (extension.toLowerCase()) {
    case '.srt':
      return 'srt';
    case '.vtt':
      return 'vtt';
    case '.ass':
    case '.ssa':
      return 'ass';
    default:
      return null;
  }
}

/**
 * Applies the person's alignment offset to every cue, exactly. A cue that would start before
 * zero is left out and counted; nothing is clamped.
 */
export function shiftSubtitleCues(parsed: ParsedSubtitles, offset: RationalTime): ParsedSubtitles {
  const cues: ParsedSubtitleCue[] = [];
  let beforeZero = 0;
  for (const cue of parsed.cues) {
    const start = addRationalTime(cue.start, offset);
    if (compareRationalTime(start, createRationalTime(0, 1, 1)) < 0) {
      beforeZero += 1;
      continue;
    }
    cues.push({ ...cue, start, end: addRationalTime(cue.end, offset) });
  }
  if (cues.length === 0) throw new SubtitleParseError('SUBTITLE_NO_CUES');
  if (beforeZero === 0) return { ...parsed, cues };
  return {
    ...parsed,
    cues,
    report: {
      ...parsed.report,
      dropped: parsed.report.dropped + beforeZero,
      warnings: [
        ...parsed.report.warnings,
        `${String(beforeZero)} ${beforeZero === 1 ? 'cue was' : 'cues were'} left out: before the start of the media`,
      ],
    },
  };
}
