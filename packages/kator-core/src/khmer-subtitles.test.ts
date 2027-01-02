import { describe, expect, it } from 'vitest';
import {
  captionPieces,
  hasBrokenKhmerGrapheme,
  normalizeKhmerText,
  refineKhmerSubtitleCues,
  segmentKhmerGraphemes,
  wrapKhmerSubtitle,
} from './khmer-subtitles.js';

describe('khmer subtitle refinement', () => {
  it('normalizes Unicode NFC, repairs broken coeng whitespace, and trims punctuation spaces', () => {
    // Space accidentally inserted around coeng (U+17D2) in ខ្ញុំ and before Khmer full stop ។
    expect(normalizeKhmerText('  ខ \u17d2 ញុំ  ទៅ  ផ្ទះ ។  ')).toBe('ខ្ញុំ ទៅ ផ្ទះ។');
    expect(normalizeKhmerText('សួស្តី\u200b\u200b\u200bព្រះនាង')).toBe('សួស្តី\u200bព្រះនាង');
    expect(normalizeKhmerText('ប្រើ\tកម្មវិធី Kator , 2026 !')).toBe('ប្រើ កម្មវិធី Kator, 2026!');
  });

  it('keeps complex Khmer conjuncts intact as single grapheme clusters', () => {
    // ស្រី is one visual grapheme cluster (ស + ្រ + ី)
    expect(segmentKhmerGraphemes('ស្រី')).toEqual(['ស្រី']);
    // ខ្ញុំ is one cluster (ខ + ្ញ + ុ + ំ)
    expect(segmentKhmerGraphemes('ខ្ញុំ')).toEqual(['ខ្ញុំ']);
    expect(hasBrokenKhmerGrapheme('ស្រី ខ្ញុំ ព្រះនាង')).toBe(false);
    expect(hasBrokenKhmerGrapheme('\u17d2ក')).toBe(true);
    expect(hasBrokenKhmerGrapheme('ក\u17d2')).toBe(true);
    expect(hasBrokenKhmerGrapheme('ក\n\u17d2រ')).toBe(true);
    expect(hasBrokenKhmerGrapheme('ក \u17b6')).toBe(true);
  });

  it('wraps long Khmer and mixed Khmer-English lines without breaking graphemes or Latin words', () => {
    const raw = 'ថ្ងៃនេះយើងនឹងមកនិយាយអំពីរបៀបកាត់តវីដេអូដោយប្រើកម្មវិធីថ្មីមួយ KatorEditor';
    const wrapped = wrapKhmerSubtitle(raw, { maxGraphemesPerLine: 24, maxLines: 2 });
    const lines = wrapped.split('\n');
    expect(lines.length).toBeLessThanOrEqual(2);
    expect(hasBrokenKhmerGrapheme(wrapped)).toBe(false);
    expect(wrapped).toContain('KatorEditor');
  });

  it('never breaks a line or cue inside a Khmer word, even in unspaced speech text', () => {
    const text = 'បងប្អូនទាំងអស់គ្នាថ្ងៃនេះគឺមានអាជីវកម្មនៅតំបន់សេដ្ឋកិច្ចមន្ទីរពេទ្យសាលារៀន';
    const words = [...new Intl.Segmenter('km', { granularity: 'word' }).segment(text)];
    const boundaries = new Set(words.map((word) => word.index));
    for (const width of [10, 14, 18, 26]) {
      const { cues } = refineKhmerSubtitleCues([{ startMs: 0, endMs: 9000, text }], {
        maxDurationMs: 3000,
        maxGraphemesPerLine: width,
        maxLines: 2,
      });
      const lines = cues.flatMap((cue) => cue.text.split('\n'));
      expect(lines.length).toBeGreaterThan(2);
      expect(lines.join('')).toBe(text);
      let offset = 0;
      for (const line of lines) {
        expect(boundaries.has(offset)).toBe(true);
        offset += line.length;
      }
    }
  });

  describe('with measured text times', () => {
    const words = ['បងប្អូន', 'ថ្ងៃនេះ', 'គឺ', 'មាន', 'អាជីវកម្ម', 'នៅ', 'សាលារៀន'];
    const text = words.join('');
    /** One mark per word: a word every 500 ms, plus a pause before the word at `pauseAt`. */
    const timed = (pauseAt: number, pauseMs: number) => {
      let offset = 0;
      return words.map((word, i) => {
        const mark = [offset, 200 + i * 500 + (i >= pauseAt ? pauseMs : 0)] as const;
        offset += word.length;
        return mark;
      });
    };
    const options = { maxDurationMs: 4000, maxGraphemesPerLine: 26, maxLines: 2 };

    it('breaks at the pause and times each cue from its own words', () => {
      const { cues } = refineKhmerSubtitleCues(
        [{ startMs: 0, endMs: 5400, text, marks: timed(3, 1500) }],
        options,
      );
      expect(cues.map((cue) => cue.text.replace('\n', ''))).toEqual([
        'បងប្អូនថ្ងៃនេះគឺ',
        'មានអាជីវកម្មនៅសាលារៀន',
      ]);
      // The first line ends after its last word, not at the next line across a long pause.
      expect(cues[0]).toMatchObject({ startMs: 120, endMs: 1650 });
      expect(cues[1]).toMatchObject({ startMs: 3120, endMs: 5400 });
    });

    it('rejoins a word cut between touching regions, but not across a gap', () => {
      const cut = text.indexOf('អាជីវកម្ម') + 'អាជី'.length;
      const marks = timed(words.length, 0);
      const regions = (gap: number) => [
        {
          startMs: 0,
          endMs: 2300,
          text: text.slice(0, cut),
          marks: marks.filter(([offset]) => offset < cut),
        },
        {
          startMs: 2300 + gap,
          endMs: 4000 + gap,
          text: text.slice(cut),
          marks: [
            [0, 2400 + gap] as const,
            ...marks
              .filter(([offset]) => offset >= cut)
              .map(([offset, ms]) => [offset - cut, ms + gap] as const),
          ],
        },
      ];
      const lines = (gap: number) =>
        refineKhmerSubtitleCues(regions(gap), options).cues.flatMap((c) => c.text.split('\n'));
      expect(lines(0).join('')).toBe(text);
      expect(lines(0).some((line) => line.includes('អាជីវកម្ម'))).toBe(true);
      expect(lines(900).some((line) => line.includes('អាជីវកម្ម'))).toBe(false);
      // Regions keep quiet sound up to their neighbour, so they also touch across a pause.
      const [before, after] = regions(900);
      const touching = [
        { ...before!, endMs: 2750 },
        { ...after!, startMs: 2750 },
      ];
      const { cues } = refineKhmerSubtitleCues(touching, options);
      expect(cues.some((cue) => cue.text.includes('អាជីវកម្ម'))).toBe(false);
      expect(cues[0]!.endMs).toBeLessThanOrEqual(cues[1]!.startMs);
    });

    it('stays ordered, keeps the text, and tolerates spaces and one mark for several words', () => {
      const spaced = `  ${words.slice(0, 3).join('  ')} ${words.slice(3).join('')}`;
      const { cues } = refineKhmerSubtitleCues(
        [
          {
            startMs: 1000,
            endMs: 9000,
            text: spaced,
            marks: [
              [2, 1200],
              [20, 6000],
            ],
          },
        ],
        options,
      );
      expect(
        cues
          .map((cue) => cue.text)
          .join('')
          .replace(/\s/g, ''),
      ).toBe(text);
      cues.forEach((cue, i) => {
        expect(cue.endMs - cue.startMs).toBeGreaterThanOrEqual(100);
        expect(cue.startMs).toBeGreaterThanOrEqual(i ? cues[i - 1]!.endMs : 1000);
        expect(cue.endMs).toBeLessThanOrEqual(9000);
      });
    });
  });

  it('keeps misheard stray consonants attached and numbers whole', () => {
    // The dictionary leaves ត and ព as fragments after មាន; none may start a line.
    const lines = wrapKhmerSubtitle('ថ្ងៃនេះគឺមានតពណើឬក៏អាជីវកម្ម', {
      maxGraphemesPerLine: 10,
      maxLines: 2,
    }).split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).not.toMatch(/^[តពណ]/);
    for (const width of [4, 5, 6, 7])
      expect(wrapKhmerSubtitle('តម្លៃ១២៣៤៥៦ដុល្លារ', { maxGraphemesPerLine: width })).toContain(
        '១២៣៤៥៦',
      );
  });

  it('drops hallucinations during silence, suppresses repetition loops, splits long cues, and avoids overlap', () => {
    const result = refineKhmerSubtitleCues(
      [
        {
          startMs: 0,
          endMs: 6500,
          text: 'ថ្ងៃនេះយើងនឹងមកនិយាយអំពីរបៀបកាត់តវីដេអូដោយប្រើកម្មវិធីថ្មីមួយ។',
        },
        {
          startMs: 7500,
          endMs: 9000,
          text: 'សូមអរគុណ',
        },
        { startMs: 10000, endMs: 11000, text: 'សួស្តី' },
        { startMs: 11000, endMs: 12000, text: 'សួស្តី' },
        { startMs: 12000, endMs: 13000, text: 'សួស្តី' },
        { startMs: 12800, endMs: 14500, text: 'ចាប់ផ្តើមមេរៀនថ្មី។' },
      ],
      {
        silenceIntervals: [{ startMs: 7000, endMs: 9500 }],
        maxDurationMs: 3500,
        maxGraphemesPerLine: 24,
        maxLines: 2,
      },
    );

    expect(result.droppedSilence).toBe(1);
    expect(result.droppedRepeats).toBe(1);
    expect(result.splitCount).toBeGreaterThanOrEqual(1);
    expect(result.brokenGraphemeCount).toBe(0);

    for (let i = 0; i < result.cues.length; i += 1) {
      const cue = result.cues[i]!;
      expect(cue.endMs - cue.startMs).toBeGreaterThanOrEqual(100);
      expect(hasBrokenKhmerGrapheme(cue.text)).toBe(false);
      if (i > 0) {
        expect(cue.startMs).toBeGreaterThanOrEqual(result.cues[i - 1]!.endMs);
      }
    }
  });

  it('keeps a consonant the dictionary leaves alone with its word when a line is broken', () => {
    const line = 'ខាងក្រៅកោរពគោលដៅ';
    const pieces = captionPieces(line);
    expect(pieces.join('')).toBe(line);
    expect(pieces.some((piece) => piece.includes('កោរព'))).toBe(true);
    expect(captionPieces('ខ្ញុំស្រឡាញ់ Kator ណាស់')).toEqual(['ខ្ញុំ', 'ស្រឡាញ់ ', 'Kator ', 'ណាស់']);
  });
});
