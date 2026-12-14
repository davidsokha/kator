import { describe, expect, it } from 'vitest';
import { parseSrt } from './captions.js';
import {
  MAX_TRANSCRIPT_CUES,
  MAX_TRANSCRIPT_CUE_CHARS,
  SubtitleParseError,
  decodeSubtitleBytes,
  parseAssSource,
  parseSrtSource,
  parseSubtitleSource,
  parseVttSource,
  shiftSubtitleCues,
  subtitleFormatForExtension,
} from './subtitle-sources.js';
import { compareRationalTime, createRationalTime } from './timing.js';

const ms = (value: number) => createRationalTime(String(value), 1000, 1);
const cs = (value: number) => createRationalTime(String(value), 100, 1);

function errorCode(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof SubtitleParseError ? error.code : 'OTHER';
  }
  return undefined;
}

describe('decodeSubtitleBytes', () => {
  it('reads UTF-8 with or without a byte-order mark, and UTF-16 with one', () => {
    expect(decodeSubtitleBytes(new TextEncoder().encode('សួស្តី 你好'))).toBe('សួស្តី 你好');
    expect(decodeSubtitleBytes(new Uint8Array([0xef, 0xbb, 0xbf, 0x41]))).toBe('A');
    expect(decodeSubtitleBytes(new Uint8Array([0xff, 0xfe, 0x41, 0x00]))).toBe('A');
    expect(decodeSubtitleBytes(new Uint8Array([0xfe, 0xff, 0x00, 0x41]))).toBe('A');
  });

  it('refuses other encodings instead of guessing', () => {
    expect(decodeSubtitleBytes(new Uint8Array([0x41, 0xe9, 0x20]))).toBeNull();
  });
});

describe('subtitleFormatForExtension', () => {
  it('maps the supported extensions only', () => {
    expect(subtitleFormatForExtension('.SRT')).toBe('srt');
    expect(subtitleFormatForExtension('.vtt')).toBe('vtt');
    expect(subtitleFormatForExtension('.ass')).toBe('ass');
    expect(subtitleFormatForExtension('.ssa')).toBe('ass');
    expect(subtitleFormatForExtension('.sub')).toBeNull();
    expect(subtitleFormatForExtension('.sup')).toBeNull();
    expect(subtitleFormatForExtension('')).toBeNull();
  });
});

describe('SRT source', () => {
  it('reads cues with exact millisecond times', () => {
    const parsed = parseSrtSource(
      '1\n00:00:01,500 --> 00:00:03,000\nHello\n\n2\n01:02:03,004 --> 01:02:04,050\nសួស្តី\nពិភពលោក\n',
    );
    expect(parsed.format).toBe('srt');
    expect(parsed.precision).toEqual({ rateNumerator: 1000, rateDenominator: 1 });
    expect(parsed.cues).toEqual([
      { start: ms(1500), end: ms(3000), text: 'Hello', speaker: null },
      { start: ms(3_723_004), end: ms(3_724_050), text: 'សួស្តី\nពិភពលោក', speaker: null },
    ]);
    expect(parsed.report).toMatchObject({ dropped: 0, truncated: false, warnings: [] });
  });

  it('keeps overlapping, repeated and out-of-order cues exactly as they are', () => {
    const source = [
      '1\n00:00:05,000 --> 00:00:09,000\nlate and long',
      '2\n00:00:01,000 --> 00:00:06,000\nearly, overlaps the first',
      '3\n00:00:01,000 --> 00:00:06,000\nearly, overlaps the first',
    ].join('\n\n');
    const parsed = parseSrtSource(source);
    expect(parsed.cues.map((cue) => [cue.start, cue.end, cue.text])).toEqual([
      [ms(5000), ms(9000), 'late and long'],
      [ms(1000), ms(6000), 'early, overlaps the first'],
      [ms(1000), ms(6000), 'early, overlaps the first'],
    ]);
    // The caption parser would have shortened these; the transcript parser must not.
    expect(parseSrt(source).cues.some((cue) => cue.endMs !== 6000 && cue.startMs === 1000)).toBe(
      true,
    );
  });

  it('removes markup syntax but not words, and counts what it removed', () => {
    const parsed = parseSrtSource(
      '1\n00:00:00,000 --> 00:00:02,000\n<i>Hello</i> {\\an8}there\\Nfriend\n',
    );
    expect(parsed.cues[0]!.text).toBe('Hello there\nfriend');
    expect(parsed.report.ignoredConstructs).toEqual({ inlineTags: 3 });
  });

  it('does not normalize or re-spell Khmer or Chinese text', () => {
    const khmer = 'ក្រុង​ភ្នំពេញ'; // contains a zero-width space on purpose
    const parsed = parseSrtSource(
      `1\n00:00:00,000 --> 00:00:02,000\n${khmer}\n别以为我什么都不知道\n`,
    );
    expect(parsed.cues[0]!.text).toBe(`${khmer}\n别以为我什么都不知道`);
  });

  it('drops unusable cues with counts, not silently', () => {
    const parsed = parseSrtSource(
      [
        '1\n00:00:02,000 --> 00:00:01,000\nbackwards',
        '2\n00:00:03,000 --> 00:00:03,000\nzero length',
        '3\n00:00:04,000 --> 00:00:05,000\n<i></i>',
        '4\n00:00:06,000 --> 00:00:07,000\nkept',
        '5\n00:00:08 --> 00:00:09\nbroken times',
      ].join('\n\n'),
    );
    expect(parsed.cues.map((cue) => cue.text)).toEqual(['kept']);
    expect(parsed.report.dropped).toBe(4);
    expect(parsed.report.warnings).toEqual(
      expect.arrayContaining([
        '3 cues were left out: unusable times',
        '1 cue was left out: no text',
      ]),
    );
  });

  it('removes control characters and counts them', () => {
    const parsed = parseSrtSource('1\n00:00:00,000 --> 00:00:01,000\nhi\u0000\u0007 there\n');
    expect(parsed.cues[0]!.text).toBe('hi there');
    expect(parsed.report.ignoredConstructs['controlChars']).toBe(2);
  });

  it('handles a byte-order mark, CRLF and a missing final newline', () => {
    const parsed = parseSrtSource(
      '﻿1\r\n00:00:00,000 --> 00:00:01,000\r\nA\r\n\r\n2\r\n00:00:02,000 --> 00:00:03,000\r\nB',
    );
    expect(parsed.cues.map((cue) => cue.text)).toEqual(['A', 'B']);
  });

  it('refuses a file with no cues', () => {
    expect(errorCode(() => parseSrtSource('just some text\n'))).toBe('SUBTITLE_NO_CUES');
    expect(errorCode(() => parseSrtSource(''))).toBe('SUBTITLE_NO_CUES');
  });

  it('stops at the cue limit and says so', () => {
    const body = Array.from(
      { length: MAX_TRANSCRIPT_CUES + 5 },
      (_, i) => `${String(i + 1)}\n00:00:00,000 --> 00:00:01,000\nline ${String(i)}`,
    ).join('\n\n');
    const parsed = parseSrtSource(body);
    expect(parsed.cues).toHaveLength(MAX_TRANSCRIPT_CUES);
    expect(parsed.report.truncated).toBe(true);
    expect(parsed.report.warnings.at(-1)).toContain(String(MAX_TRANSCRIPT_CUES));
  });

  it('drops a cue over the length limit instead of cutting it', () => {
    const long = 'x'.repeat(MAX_TRANSCRIPT_CUE_CHARS + 1);
    const parsed = parseSrtSource(
      `1\n00:00:00,000 --> 00:00:01,000\n${long}\n\n2\n00:00:02,000 --> 00:00:03,000\nok\n`,
    );
    expect(parsed.cues.map((cue) => cue.text)).toEqual(['ok']);
    expect(parsed.report.dropped).toBe(1);
  });
});

describe('WebVTT source', () => {
  const VTT = [
    'WEBVTT - a title line',
    'Kind: captions',
    '',
    'STYLE',
    '::cue { color: red }',
    '',
    'REGION',
    'id:one',
    '',
    'NOTE this is a comment',
    'across two lines',
    '',
    'intro',
    '00:01.500 --> 00:03.000 align:start position:10%',
    '<v Alice>Hello <c.yellow>there</c> &amp; <00:02.000>friend',
    '',
    '01:02:03.004 --> 01:02:04.050',
    'សួស្តី',
    '',
  ].join('\n');

  it('reads cue text and timing, with and without hours', () => {
    const parsed = parseVttSource(VTT);
    expect(parsed.cues).toEqual([
      { start: ms(1500), end: ms(3000), text: 'Hello there & friend', speaker: null },
      { start: ms(3_723_004), end: ms(3_724_050), text: 'សួស្តី', speaker: null },
    ]);
    expect(parsed.precision).toEqual({ rateNumerator: 1000, rateDenominator: 1 });
  });

  it('skips and counts settings, notes, styles, regions and inline tags', () => {
    expect(parseVttSource(VTT).report.ignoredConstructs).toEqual({
      cueSettings: 1,
      inlineTags: 4,
      noteBlocks: 1,
      regionBlocks: 1,
      styleBlocks: 1,
    });
  });

  it('requires the WEBVTT header', () => {
    expect(errorCode(() => parseVttSource('00:00.000 --> 00:01.000\nhi\n'))).toBe(
      'SUBTITLE_FORMAT_INVALID',
    );
    expect(errorCode(() => parseVttSource('WEBVTTX\n\n00:00.000 --> 00:01.000\nhi\n'))).toBe(
      'SUBTITLE_FORMAT_INVALID',
    );
  });

  it('drops cues with impossible or unreadable times and keeps overlaps', () => {
    const parsed = parseVttSource(
      [
        'WEBVTT',
        '',
        '00:61.000 --> 00:62.000',
        'minute out of range',
        '',
        '00:02.000 --> 00:01.000',
        'backwards',
        '',
        '00:00.000 --> 00:05.000',
        'first',
        '',
        '00:01.000 --> 00:02.000',
        'inside the first',
        '',
      ].join('\n'),
    );
    expect(parsed.cues.map((cue) => cue.text)).toEqual(['first', 'inside the first']);
    expect(parsed.report.dropped).toBe(2);
  });

  it('refuses a file with a header but no cues', () => {
    expect(errorCode(() => parseVttSource('WEBVTT\n\nNOTE only a note\n'))).toBe(
      'SUBTITLE_NO_CUES',
    );
  });
});

describe('ASS source', () => {
  const ASS = [
    '[Script Info]',
    'ScriptType: v4.00+',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour',
    'Style: Default,Arial,20,&H00FFFFFF',
    '',
    '[Fonts]',
    'fontname: evil.ttf',
    'AAAA====',
    '',
    '[Graphics]',
    'filename: logo.png',
    'BBBB====',
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    'Dialogue: 0,0:00:01.50,0:00:03.00,Default,Alice,0,0,0,,{\\i1}Hello{\\i0}, world\\Nsecond\\hline',
    'Comment: 0,0:00:04.00,0:00:05.00,Default,,0,0,0,,not dialogue',
    'Dialogue: 0,0:00:06.00,0:00:08.00,Default,,0,0,0,Banner;1,{\\p1}m 0 0 l 100 0 100 100{\\p0}Real text',
    'Dialogue: 1,1:02:03.04,1:02:04.05,Default,,0,0,0,,សួស្តី',
    '',
  ].join('\n');

  it('reads dialogue text, centisecond times and the speaker name', () => {
    const parsed = parseAssSource(ASS);
    expect(parsed.format).toBe('ass');
    expect(parsed.precision).toEqual({ rateNumerator: 100, rateDenominator: 1 });
    expect(parsed.cues).toEqual([
      { start: cs(150), end: cs(300), text: 'Hello, world\nsecond line', speaker: 'Alice' },
      { start: cs(600), end: cs(800), text: 'Real text', speaker: null },
      { start: cs(372_304), end: cs(372_405), text: 'សួស្តី', speaker: null },
    ]);
  });

  it('never emits drawing commands, styles, fonts or graphics, and reports them', () => {
    const parsed = parseAssSource(ASS);
    const everything = JSON.stringify(parsed);
    for (const hidden of [
      'm 0 0 l',
      'Arial',
      'evil.ttf',
      'AAAA',
      'logo.png',
      'BBBB',
      'not dialogue',
    ]) {
      expect(everything).not.toContain(hidden);
    }
    expect(parsed.report.ignoredConstructs).toMatchObject({
      commentLines: 1,
      drawingText: expect.any(Number),
      fontLines: 2,
      graphicLines: 2,
      overrideBlocks: expect.any(Number),
      styleLines: 2,
    });
    expect(parsed.report.ignoredConstructs['drawingText']).toBeGreaterThan(0);
  });

  it('does not treat a Format line in another section as the events format', () => {
    const source = ASS.replace('Format: Layer, Start,', 'Format: Layer, Start,');
    expect(parseAssSource(source).cues).toHaveLength(3);
  });

  it('treats an unclosed brace as plain text', () => {
    const parsed = parseAssSource(
      ['[Events]', 'Format: Start, End, Text', 'Dialogue: 0:00:00.00,0:00:01.00,a { b', ''].join(
        '\n',
      ),
    );
    expect(parsed.cues[0]!.text).toBe('a { b');
  });

  it('refuses a file without usable events or whose text column is not last', () => {
    expect(errorCode(() => parseAssSource('[Script Info]\nTitle: x\n'))).toBe(
      'SUBTITLE_FORMAT_INVALID',
    );
    expect(errorCode(() => parseAssSource('[Events]\nDialogue: 0:00:00.00,0:00:01.00,hi\n'))).toBe(
      'SUBTITLE_FORMAT_INVALID',
    );
    expect(
      errorCode(() =>
        parseAssSource('[Events]\nFormat: Text, Start, End\nDialogue: hi,0:00:00.00,0:00:01.00\n'),
      ),
    ).toBe('SUBTITLE_FORMAT_INVALID');
  });

  it('drops non-centisecond and impossible times with a count', () => {
    const parsed = parseAssSource(
      [
        '[Events]',
        'Format: Start, End, Text',
        'Dialogue: 0:00:00.000,0:00:01.00,three digits',
        'Dialogue: 0:60:00.00,0:61:00.00,bad minute',
        'Dialogue: 0:00:02.00,0:00:01.00,backwards',
        'Dialogue: 0:00:03.00,0:00:04.00,fine',
        '',
      ].join('\n'),
    );
    expect(parsed.cues.map((cue) => cue.text)).toEqual(['fine']);
    expect(parsed.report.dropped).toBe(3);
  });

  it('keeps an over-long speaker name out rather than cutting it', () => {
    const parsed = parseAssSource(
      [
        '[Events]',
        'Format: Start, End, Name, Text',
        `Dialogue: 0:00:00.00,0:00:01.00,${'n'.repeat(200)},hello`,
        '',
      ].join('\n'),
    );
    expect(parsed.cues[0]!.speaker).toBeNull();
  });
});

describe('parseSubtitleSource and shiftSubtitleCues', () => {
  it('dispatches by format', () => {
    expect(parseSubtitleSource('srt', '1\n00:00:00,000 --> 00:00:01,000\nA\n').format).toBe('srt');
    expect(parseSubtitleSource('vtt', 'WEBVTT\n\n00:00.000 --> 00:01.000\nA\n').format).toBe('vtt');
  });

  it('shifts every cue exactly, including by a frame-based offset', () => {
    const parsed = parseSrtSource('1\n00:00:10,000 --> 00:00:12,000\nA\n');
    const frames = createRationalTime('2', 30000, 1001); // two 29.97 fps frames
    const shifted = shiftSubtitleCues(parsed, frames);
    // 10 s + 2002/30000 s, exactly.
    expect(
      compareRationalTime(shifted.cues[0]!.start, createRationalTime('302002', 30000, 1)),
    ).toBe(0);
    expect(shifted.precision).toEqual(parsed.precision);
    const back = shiftSubtitleCues(shifted, createRationalTime('-2', 30000, 1001));
    expect(compareRationalTime(back.cues[0]!.start, ms(10_000))).toBe(0);
  });

  it('leaves out a cue that would start before zero and says so', () => {
    const parsed = parseSrtSource(
      '1\n00:00:01,000 --> 00:00:02,000\nearly\n\n2\n00:00:09,000 --> 00:00:10,000\nlater\n',
    );
    const shifted = shiftSubtitleCues(parsed, ms(-5000));
    expect(shifted.cues.map((cue) => cue.text)).toEqual(['later']);
    expect(shifted.cues[0]!.start).toEqual(ms(4000));
    expect(shifted.report.dropped).toBe(1);
    expect(shifted.report.warnings.at(-1)).toContain('before the start of the media');
    expect(errorCode(() => shiftSubtitleCues(parsed, ms(-60_000)))).toBe('SUBTITLE_NO_CUES');
  });
});
