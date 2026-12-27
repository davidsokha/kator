import { describe, expect, it } from 'vitest';
import type { ProjectMetadata } from '@kator/contracts';
import {
  CAPTION_PRESETS,
  CAPTION_PRESET_SPECS,
  DEFAULT_CAPTION_STYLE,
  MIN_CAPTION_CARD_CONTRAST,
  TITLE_FONTS,
  captionCardContrast,
  filterAssets,
  validateAndCompileEditBatch,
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
      'cinema',
      'noir_strip',
    ]);
  });

  it('rejects low-contrast dark ink on noir_strip and cobalt_pill without overriding color or locks', () => {
    const noirLow = captionCardContrast({
      ...DEFAULT_CAPTION_STYLE,
      preset: 'noir_strip',
      color: '171916',
    });
    const cobaltLow = captionCardContrast({
      ...DEFAULT_CAPTION_STYLE,
      preset: 'cobalt_pill',
      color: '171916',
    });
    expect(noirLow?.ratio).toBeLessThan(MIN_CAPTION_CARD_CONTRAST);
    expect(noirLow?.suggestedInk).toBe('FBF3E4');
    expect(cobaltLow?.ratio).toBeLessThan(MIN_CAPTION_CARD_CONTRAST);
    expect(cobaltLow?.suggestedInk).toBe('FFFFFF');

    // Standard light swatches stay legible on all card presets.
    for (const preset of ['cream_pill', 'amber_pill', 'noir_strip', 'cobalt_pill'] as const) {
      for (const color of ['FFFFFF', 'FFE14D', '7FE3FF', '9CF28A']) {
        expect(
          captionCardContrast({ ...DEFAULT_CAPTION_STYLE, preset, color })?.ratio,
        ).toBeGreaterThanOrEqual(MIN_CAPTION_CARD_CONTRAST);
      }
    }

    const emptyHtml =
      '<!doctype html><html><head><meta name="viewport" content="width=1080, height=1920"></head><body><section id="v1"></section><section id="a1"></section></body></html>';
    const meta: ProjectMetadata = {
      schemaVersion: 1,
      projectId: 'p',
      name: 'P',
      defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
      activeRevision: 'rev-0001',
      locks: [],
      assets: [],
    };
    const withCaptions = validateAndCompileEditBatch({
      html: emptyHtml,
      metadata: meta,
      currentRevision: 'rev-0001',
      request: {
        projectId: 'p',
        requestId: 'req-add',
        baseRevision: 'rev-0001',
        actor: 'human',
        commands: [{ kind: 'addTrack', trackId: 't-captions', trackKind: 'captions' }],
      },
    }).nextHtml;
    const runStyle = (html: string, preset: 'noir_strip' | 'cobalt_pill', color: string) =>
      validateAndCompileEditBatch({
        html,
        metadata: meta,
        currentRevision: 'rev-0001',
        request: {
          projectId: 'p',
          requestId: 'req-1',
          baseRevision: 'rev-0001',
          actor: 'human',
          commands: [
            {
              kind: 'setCaptionStyle',
              trackId: 't-captions',
              style: { preset, size: 6.5, bottom: 24, color },
            },
          ],
        },
      });
    expect(() => runStyle(withCaptions, 'noir_strip', '171916')).toThrow(/low contrast.*#FBF3E4/i);
    expect(() => runStyle(withCaptions, 'cobalt_pill', '171916')).toThrow(/low contrast.*#FFFFFF/i);

    const lockedHtml = validateAndCompileEditBatch({
      html: withCaptions,
      metadata: meta,
      currentRevision: 'rev-0001',
      request: {
        projectId: 'p',
        requestId: 'req-lock',
        baseRevision: 'rev-0001',
        actor: 'human',
        commands: [{ kind: 'setTrack', trackId: 't-captions', locked: true }],
      },
    }).nextHtml;
    expect(() => runStyle(lockedHtml, 'noir_strip', '171916')).toThrow(/locked/i);
  });
});
