import { describe, expect, it } from 'vitest';
import {
  mockKhmerTranslationProvider,
  reconcileAsrAndOcrCues,
  translateDubbingCues,
} from './dubbing-translation.js';

describe('dubbing-translation', () => {
  it('filters hallucinated dialogue during drama silence (75-115s) and preserves silence', () => {
    const res = reconcileAsrAndOcrCues({
      asrCues: [
        { startMs: 71800, endMs: 74600, text: 'I will change the groom right now!' },
        // Hallucinated lines inside 75-115s silence window
        { startMs: 80000, endMs: 83000, text: 'Thank you for watching' },
        { startMs: 86000, endMs: 89000, text: 'Thank you for watching' },
        { startMs: 92000, endMs: 95000, text: 'Thank you for watching' },
        { startMs: 116200, endMs: 118450, text: 'Wanqing, what do we do?' },
      ],
      ocrCues: [],
      silenceIntervals: [{ startMs: 75000, endMs: 115000 }],
    });
    expect(res.hallucinatedSilenceFiltered).toBe(3);
    expect(res.cues).toHaveLength(2);
    expect(res.cues[0]!.startMs).toBe(71800);
    expect(res.cues[1]!.startMs).toBe(116200);
  });

  it('corrects wrong ASR names using burned-in Chinese OCR captions', () => {
    const res = reconcileAsrAndOcrCues({
      asrCues: [
        { startMs: 24650, endMs: 26200, text: '江书白！', speakerId: 'f' },
      ],
      ocrCues: [
        { startMs: 24650, endMs: 26200, text: '江舒白！' },
      ],
    });
    expect(res.detectedLanguage).toBe('zh');
    expect(res.cues).toHaveLength(1);
    expect(res.cues[0]!.sourceOrigin).toBe('reconciled');
    expect(res.cues[0]!.sourceText).toBe('江舒白！');
  });

  it('enforces explicit external text consent and applies glossary with mock provider', async () => {
    const reconciled = reconcileAsrAndOcrCues({
      asrCues: [{ startMs: 0, endMs: 2000, text: '江舒白', speakerId: 'f' }],
      ocrCues: [],
    });

    await expect(
      translateDubbingCues({
        cues: reconciled.cues,
        sourceLanguage: 'zh',
        targetLanguage: 'km',
        context: { glossary: [{ source: '江舒白', target: 'ជាំង ស៊ូប៉ៃ' }] },
        externalTextConsent: false,
        provider: mockKhmerTranslationProvider,
      }),
    ).rejects.toThrow('PROVIDER_CONSENT_REQUIRED');

    const translated = await translateDubbingCues({
      cues: reconciled.cues,
      sourceLanguage: 'zh',
      targetLanguage: 'km',
      context: { glossary: [{ source: '江舒白', target: 'ជាំង ស៊ូប៉ៃ' }] },
      externalTextConsent: true,
      provider: mockKhmerTranslationProvider,
    });
    expect(translated[0]!.captionText).toBe('[KM] ជាំង ស៊ូប៉ៃ');
    expect(translated[0]!.spokenText).toBe('ជាំង ស៊ូប៉ៃ');
  });
});
