import { BUILTIN_KHMER_VOICE_PRESETS, SOUND_EFFECTS } from '@kator/contracts';
import { describe, expect, it } from 'vitest';
import {
  ASSET_REGISTRY,
  ASSET_REGISTRY_CATEGORIES,
  CAPTION_PRESETS,
  DRAWN_SHAPES,
  TEMPLATE_ANCHORS,
  TITLE_TEMPLATE_IDS,
  TRANSITION_SIDES,
  TRANSITION_TYPES,
  filterAssets,
  isAssetRegistryCategory,
  shapeMotionsFor,
  templateMotionsFor,
  transitionHasSide,
} from './index.js';

describe('ASSET_REGISTRY', () => {
  it('is deeply frozen and covers every existing built-in asset definition exactly once', () => {
    expect(Object.isFrozen(ASSET_REGISTRY)).toBe(true);
    for (const entry of ASSET_REGISTRY) {
      expect(Object.isFrozen(entry)).toBe(true);
      expect(Object.isFrozen(entry.keywords)).toBe(true);
      if (entry.motions) expect(Object.isFrozen(entry.motions)).toBe(true);
      if (entry.anchors) expect(Object.isFrozen(entry.anchors)).toBe(true);
      if (entry.sides) expect(Object.isFrozen(entry.sides)).toBe(true);
    }

    const byCategory = (category: (typeof ASSET_REGISTRY_CATEGORIES)[number]) =>
      ASSET_REGISTRY.filter((entry) => entry.category === category).map((entry) => entry.nativeId);

    expect(byCategory('captions')).toEqual([...CAPTION_PRESETS]);
    expect(byCategory('titles')).toEqual([...TITLE_TEMPLATE_IDS]);
    expect(byCategory('shapes')).toEqual([...DRAWN_SHAPES]);
    expect(byCategory('transitions')).toEqual([...TRANSITION_TYPES]);
    expect(byCategory('sounds')).toEqual(SOUND_EFFECTS.map((sound) => sound.id));
    expect(byCategory('voices')).toEqual(BUILTIN_KHMER_VOICE_PRESETS.map((preset) => preset.id));

    expect(ASSET_REGISTRY).toHaveLength(
      CAPTION_PRESETS.length +
        TITLE_TEMPLATE_IDS.length +
        DRAWN_SHAPES.length +
        TRANSITION_TYPES.length +
        SOUND_EFFECTS.length +
        BUILTIN_KHMER_VOICE_PRESETS.length,
    );
  });

  it('has unique namespaced IDs and unique native IDs within each category', () => {
    const ids = ASSET_REGISTRY.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);

    for (const entry of ASSET_REGISTRY) {
      expect(entry.id).toBe(`${entry.category}:${entry.nativeId}`);
      expect(isAssetRegistryCategory(entry.category)).toBe(true);
    }
    expect(isAssetRegistryCategory('unknown')).toBe(false);

    for (const category of ASSET_REGISTRY_CATEGORIES) {
      const nativeIds = ASSET_REGISTRY.filter((entry) => entry.category === category).map(
        (entry) => entry.nativeId,
      );
      expect(new Set(nativeIds).size).toBe(nativeIds.length);
    }
  });

  it('keeps derived metadata aligned with existing core definitions', () => {
    for (const templateId of TITLE_TEMPLATE_IDS) {
      const entry = ASSET_REGISTRY.find((item) => item.id === `titles:${templateId}`)!;
      expect(entry.motions).toEqual(templateMotionsFor(templateId));
      expect(entry.anchors).toEqual(templateId === 'callout' ? TEMPLATE_ANCHORS : undefined);
      expect(entry.khmerSupport).toBe(templateId === 'free_text');
      expect(entry.renderer).toBe(templateId === 'free_text' ? 'libass' : 'drawtext');
    }

    for (const shape of DRAWN_SHAPES) {
      const entry = ASSET_REGISTRY.find((item) => item.id === `shapes:${shape}`)!;
      expect(entry.templateId).toBe('shape');
      for (const motion of shapeMotionsFor({ shape, outline: 1 })) {
        expect(entry.motions).toContain(motion);
      }
      if (shape === 'rectangle' || shape === 'ellipse') {
        expect(entry.note).toBe('motion "draw" requires outline > 0');
      } else {
        expect(entry.note).toBeUndefined();
      }
    }

    for (const transition of TRANSITION_TYPES) {
      const entry = ASSET_REGISTRY.find((item) => item.id === `transitions:${transition}`)!;
      expect(entry.sides).toEqual(transitionHasSide(transition) ? TRANSITION_SIDES : undefined);
    }

    for (const sound of SOUND_EFFECTS) {
      const entry = ASSET_REGISTRY.find((item) => item.id === `sounds:${sound.id}`)!;
      expect(entry.group).toBe(sound.group);
      expect(entry.durationSeconds).toBe(sound.seconds);
      expect(entry.detailTool).toBe('list_sound_effects');
    }
  });

  it('marks Khmer support accurately across categories', () => {
    const khmerIds = filterAssets({ khmerSupport: true }).map((entry) => entry.id);
    expect(khmerIds).toEqual([
      ...CAPTION_PRESETS.map((id) => `captions:${id}`),
      'titles:free_text',
      ...BUILTIN_KHMER_VOICE_PRESETS.map((preset) => `voices:${preset.id}`),
    ]);

    const nonKhmer = filterAssets({ khmerSupport: false });
    expect(nonKhmer.length).toBe(ASSET_REGISTRY.length - khmerIds.length);
    expect(nonKhmer.some((entry) => entry.id === 'titles:editorial_title')).toBe(true);
    expect(nonKhmer.some((entry) => entry.id === 'titles:free_text')).toBe(false);
  });

  it('filters by category, multi-term keyword query, and khmerSupport together', () => {
    expect(filterAssets()).toHaveLength(ASSET_REGISTRY.length);
    expect(filterAssets({ query: '   ' })).toHaveLength(ASSET_REGISTRY.length);

    expect(filterAssets({ category: 'sounds', query: 'whoosh quick' }).map((e) => e.id)).toEqual([
      'sounds:whoosh-quick',
    ]);
    expect(
      filterAssets({ category: 'titles', query: 'TYPEWRITER', khmerSupport: true }).map(
        (e) => e.id,
      ),
    ).toEqual(['titles:free_text']);
    expect(filterAssets({ category: 'titles', query: 'editorial', khmerSupport: true })).toEqual(
      [],
    );
    expect(filterAssets({ category: 'transitions', query: 'iris' }).map((e) => e.id)).toEqual([
      'transitions:circle',
    ]);
    expect(filterAssets({ category: 'voices', query: 'narrator warm' }).map((e) => e.id)).toEqual([
      'voices:km-narrator-warm',
    ]);
    expect(filterAssets({ query: 'nonexistent-asset-xyz' })).toEqual([]);
  });
});
