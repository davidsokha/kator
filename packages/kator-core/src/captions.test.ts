import { describe, expect, it } from 'vitest';
import {
  CAPTION_PRESETS,
  CAPTION_PRESET_SPECS,
  DEFAULT_CAPTION_STYLE,
  TITLE_FONTS,
  filterAssets,
  validateCaptionStyle,
} from './index.js';

describe('CAPTION_PRESETS and CAPTION_PRESET_SPECS', () => {
  it('defines a complete spec backed by pinned bundled fonts for every preset', () => {
    expect(CAPTION_PRESETS).toHaveLength(8);
    expect(new Set(CAPTION_PRESETS).size).toBe(CAPTION_PRESETS.length);
    expect(Object.keys(CAPTION_PRESET_SPECS).sort()).toEqual([...CAPTION_PRESETS].sort());

    for (const preset of CAPTION_PRESETS) {
      const spec = CAPTION_PRESET_SPECS[preset];
      expect(spec.id).toBe(preset);
      expect(TITLE_FONTS[spec.khmerFont]).toBeDefined();
      expect(TITLE_FONTS[spec.latinFont]).toBeDefined();
      expect(spec.khmerFont.startsWith('khmer-')).toBe(true);
      expect(spec.latinFont.startsWith('khmer-')).toBe(false);
      expect(spec.borderStyle === 1 || spec.borderStyle === 4).toBe(true);
      expect(spec.outlineColour).toMatch(/^&H[0-9A-F]{8}$/);
      expect(spec.backColour).toMatch(/^&H[0-9A-F]{8}$/);
    }
  });

  it('preserves outline and box parameters verbatim for backward compatibility', () => {
    expect(CAPTION_PRESET_SPECS.outline).toMatchObject({
      khmerFont: 'khmer-sans-bold',
      latinFont: 'sans-bold',
      borderStyle: 1,
      outlineEm: 0.075,
      shadowEm: 0,
      outlineColour: '&H00000000',
      backColour: '&H40000000',
    });
    expect(CAPTION_PRESET_SPECS.box).toMatchObject({
      khmerFont: 'khmer-sans-bold',
      latinFont: 'sans-bold',
      borderStyle: 4,
      outlineEm: 0.22,
      shadowEm: 0,
      outlineColour: '&HFF000000',
      backColour: '&H40000000',
    });
  });

  it('accepts all 8 presets in validateCaptionStyle and rejects unknown presets', () => {
    for (const preset of CAPTION_PRESETS) {
      expect(validateCaptionStyle({ ...DEFAULT_CAPTION_STYLE, preset })).toEqual({
        ...DEFAULT_CAPTION_STYLE,
        preset,
      });
    }
    expect(() =>
      validateCaptionStyle({ ...DEFAULT_CAPTION_STYLE, preset: 'karaoke_neon' }),
    ).toThrow(/Caption preset must be one of/);
  });

  it('exposes every caption preset as Khmer-supported in the asset registry', () => {
    const captions = filterAssets({ category: 'captions', khmerSupport: true });
    expect(captions.map((entry) => entry.nativeId)).toEqual([...CAPTION_PRESETS]);
    expect(filterAssets({ category: 'captions', query: 'serif' }).map((e) => e.nativeId)).toEqual([
      'editorial_serif',
      'classic_card',
    ]);
  });
});
