import { describe, expect, it } from 'vitest';
import {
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
});
