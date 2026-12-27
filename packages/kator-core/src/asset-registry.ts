import {
  BUILTIN_KHMER_VOICE_PRESETS,
  SOUND_EFFECTS,
  type CaptionPreset,
  type SoundEffectGroup,
  type TransitionType,
} from '@kator/contracts';
import { CAPTION_PRESETS } from './captions.js';
import {
  DRAWN_SHAPES,
  isShapeMotion,
  shapeMotionsFor,
  type DrawnShapeKind,
} from './drawn-shape.js';
import {
  TEMPLATE_ANCHORS,
  TITLE_TEMPLATE_IDS,
  templateMotionsFor,
  type TemplateAnchor,
  type TemplateMotion,
  type TitleTemplateId,
} from './templates.js';
import { TRANSITION_SIDES, TRANSITION_TYPES, transitionHasSide } from './transitions.js';

/**
 * Read-only, derived catalog of Kator's built-in creative assets (ADR-AL-01).
 * Every entry is derived from existing authoritative definitions with no duplicated
 * parameter schemas, no separate manifest files, and no changes to film.html.
 */
export const ASSET_REGISTRY_CATEGORIES = [
  'captions',
  'titles',
  'shapes',
  'transitions',
  'sounds',
  'voices',
] as const;

export type AssetRegistryCategory = (typeof ASSET_REGISTRY_CATEGORIES)[number];

export type AssetRendererKind = 'libass' | 'drawtext' | 'composition' | 'audio' | 'tts';

export type AssetEditCommand = 'setCaptionStyle' | 'applyTemplate' | 'setTransition' | 'insertClip';

export type AssetDetailTool = 'list_sound_effects' | 'list_voices';

export interface AssetRegistryEntry {
  /** Namespaced unique ID: `<category>:<nativeId>`. */
  readonly id: string;
  /** Original ID used by commands, film.html, or specialized tools. */
  readonly nativeId: string;
  readonly category: AssetRegistryCategory;
  readonly label: string;
  readonly renderer: AssetRendererKind;
  /** True when the asset supports Khmer script rendering or Khmer speech. */
  readonly khmerSupport: boolean;
  readonly keywords: readonly string[];
  readonly editCommand?: AssetEditCommand;
  readonly templateId?: TitleTemplateId | 'shape';
  readonly detailTool?: AssetDetailTool;
  readonly group?: SoundEffectGroup;
  readonly durationSeconds?: number;
  readonly motions?: readonly TemplateMotion[];
  readonly anchors?: readonly TemplateAnchor[];
  readonly sides?: readonly (typeof TRANSITION_SIDES)[number][];
  /** Short precondition hint for assets with conditional options. */
  readonly note?: string;
}

export interface AssetRegistryQuery {
  readonly category?: AssetRegistryCategory | undefined;
  readonly query?: string | undefined;
  readonly khmerSupport?: boolean | undefined;
}

const CAPTION_META: Readonly<
  Record<CaptionPreset, { label: string; keywords: readonly string[] }>
> = {
  outline: {
    label: 'Outline caption',
    keywords: ['caption', 'subtitle', 'outline', 'stroke', 'khmer'],
  },
  box: { label: 'Boxed caption', keywords: ['caption', 'subtitle', 'box', 'background', 'khmer'] },
  cinema: {
    label: 'Cinema serif caption',
    keywords: ['caption', 'subtitle', 'cinema', 'serif', 'film', 'quiet', 'khmer'],
  },
  cream_pill: {
    label: 'Cream pill caption',
    keywords: ['caption', 'subtitle', 'cream', 'pill', 'card', 'clean', 'reels', 'khmer'],
  },
  amber_pill: {
    label: 'Amber pill caption',
    keywords: ['caption', 'subtitle', 'amber', 'gold', 'pill', 'capsule', 'warm', 'khmer'],
  },
  glow_hook: {
    label: 'Glow hook caption',
    keywords: ['caption', 'subtitle', 'gold', 'hook', 'bold', 'hierarchy', 'reels', 'khmer'],
  },
  noir_strip: {
    label: 'Noir strip caption',
    keywords: ['caption', 'subtitle', 'noir', 'strip', 'dark', 'serif', 'drama', 'khmer'],
  },
  cobalt_pill: {
    label: 'Cobalt pill caption',
    keywords: ['caption', 'subtitle', 'cobalt', 'blue', 'pill', 'capsule', 'khmer'],
  },
};

const TITLE_META: Readonly<
  Record<
    TitleTemplateId,
    {
      label: string;
      khmerSupport: boolean;
      renderer: 'libass' | 'drawtext';
      keywords: readonly string[];
    }
  >
> = {
  editorial_title: {
    label: 'Editorial title',
    khmerSupport: false,
    renderer: 'drawtext',
    keywords: ['title', 'heading', 'opening', 'full-screen', 'latin'],
  },
  lower_third: {
    label: 'Lower third',
    khmerSupport: false,
    renderer: 'drawtext',
    keywords: ['lower third', 'name', 'role', 'plate', 'latin'],
  },
  callout: {
    label: 'Callout',
    khmerSupport: false,
    renderer: 'drawtext',
    keywords: ['callout', 'badge', 'annotation', 'anchor', 'latin'],
  },
  free_text: {
    label: 'Free text',
    khmerSupport: true,
    renderer: 'libass',
    keywords: ['title', 'text', 'khmer', 'custom', 'font', 'kinetic'],
  },
};

const SHAPE_META: Readonly<Record<DrawnShapeKind, { label: string; keywords: readonly string[] }>> =
  {
    rectangle: { label: 'Rectangle', keywords: ['shape', 'box', 'card', 'frame', 'rounded'] },
    ellipse: { label: 'Ellipse', keywords: ['shape', 'circle', 'oval', 'ring'] },
    line: { label: 'Line', keywords: ['shape', 'line', 'divider', 'underline'] },
    arrow: { label: 'Arrow', keywords: ['shape', 'arrow', 'pointer', 'callout'] },
  };

const TRANSITION_META: Readonly<
  Record<TransitionType, { label: string; keywords: readonly string[] }>
> = {
  dissolve: { label: 'Dissolve', keywords: ['transition', 'crossfade', 'fade', 'blend'] },
  fade_black: { label: 'Fade through black', keywords: ['transition', 'fade', 'black', 'dip'] },
  slide: { label: 'Slide', keywords: ['transition', 'slide', 'motion', 'directional'] },
  push: { label: 'Push', keywords: ['transition', 'push', 'motion', 'directional'] },
  wipe: { label: 'Wipe', keywords: ['transition', 'wipe', 'mask', 'directional'] },
  circle: { label: 'Circle iris', keywords: ['transition', 'circle', 'iris', 'mask'] },
  zoom: { label: 'Zoom dissolve', keywords: ['transition', 'zoom', 'scale', 'dissolve'] },
};

const SHAPE_SLIDE_MOTIONS = templateMotionsFor('shape').filter((motion) => !isShapeMotion(motion));

function titleCase(value: string): string {
  return value
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function buildCaptionEntries(): AssetRegistryEntry[] {
  return CAPTION_PRESETS.map((preset) => {
    const meta = CAPTION_META[preset];
    return {
      id: `captions:${preset}`,
      nativeId: preset,
      category: 'captions',
      label: meta.label,
      renderer: 'libass',
      khmerSupport: true,
      keywords: meta.keywords,
      editCommand: 'setCaptionStyle',
    };
  });
}

function buildTitleEntries(): AssetRegistryEntry[] {
  return TITLE_TEMPLATE_IDS.map((templateId) => {
    const meta = TITLE_META[templateId];
    return {
      id: `titles:${templateId}`,
      nativeId: templateId,
      category: 'titles',
      label: meta.label,
      renderer: meta.renderer,
      khmerSupport: meta.khmerSupport,
      keywords: meta.keywords,
      editCommand: 'applyTemplate',
      templateId,
      motions: templateMotionsFor(templateId),
      ...(templateId === 'callout' ? { anchors: TEMPLATE_ANCHORS } : {}),
    };
  });
}

function buildShapeEntries(): AssetRegistryEntry[] {
  return DRAWN_SHAPES.map((kind) => {
    const meta = SHAPE_META[kind];
    const needsOutlineForDraw = kind === 'rectangle' || kind === 'ellipse';
    return {
      id: `shapes:${kind}`,
      nativeId: kind,
      category: 'shapes',
      label: meta.label,
      renderer: 'libass',
      khmerSupport: false,
      keywords: meta.keywords,
      editCommand: 'applyTemplate',
      templateId: 'shape',
      motions: [...SHAPE_SLIDE_MOTIONS, ...shapeMotionsFor({ shape: kind, outline: 1 })],
      ...(needsOutlineForDraw ? { note: 'motion "draw" requires outline > 0' } : {}),
    };
  });
}

function buildTransitionEntries(): AssetRegistryEntry[] {
  return TRANSITION_TYPES.map((type) => {
    const meta = TRANSITION_META[type];
    return {
      id: `transitions:${type}`,
      nativeId: type,
      category: 'transitions',
      label: meta.label,
      renderer: 'composition',
      khmerSupport: false,
      keywords: meta.keywords,
      editCommand: 'setTransition',
      ...(transitionHasSide(type) ? { sides: TRANSITION_SIDES } : {}),
    };
  });
}

function buildSoundEntries(): AssetRegistryEntry[] {
  return SOUND_EFFECTS.map((sound) => ({
    id: `sounds:${sound.id}`,
    nativeId: sound.id,
    category: 'sounds',
    label: titleCase(sound.id),
    renderer: 'audio',
    khmerSupport: false,
    keywords: ['sound', 'sfx', 'audio', sound.group, ...sound.id.split('-')],
    editCommand: 'insertClip',
    detailTool: 'list_sound_effects',
    group: sound.group,
    durationSeconds: sound.seconds,
  }));
}

function buildVoiceEntries(): AssetRegistryEntry[] {
  return BUILTIN_KHMER_VOICE_PRESETS.map((preset) => ({
    id: `voices:${preset.id}`,
    nativeId: preset.id,
    category: 'voices',
    label: preset.label,
    renderer: 'tts',
    khmerSupport: true,
    keywords: [
      'voice',
      'tts',
      'speech',
      'narration',
      'khmer',
      preset.gender,
      preset.ageGroup,
      preset.role,
      ...preset.style
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(Boolean),
    ],
    detailTool: 'list_voices',
  }));
}

function freezeEntry(entry: AssetRegistryEntry): AssetRegistryEntry {
  return Object.freeze({
    ...entry,
    keywords: Object.freeze([...entry.keywords]),
    ...(entry.motions ? { motions: Object.freeze([...entry.motions]) } : {}),
    ...(entry.anchors ? { anchors: Object.freeze([...entry.anchors]) } : {}),
    ...(entry.sides ? { sides: Object.freeze([...entry.sides]) } : {}),
  });
}

export const ASSET_REGISTRY: readonly AssetRegistryEntry[] = Object.freeze(
  [
    ...buildCaptionEntries(),
    ...buildTitleEntries(),
    ...buildShapeEntries(),
    ...buildTransitionEntries(),
    ...buildSoundEntries(),
    ...buildVoiceEntries(),
  ].map(freezeEntry),
);

export function isAssetRegistryCategory(value: unknown): value is AssetRegistryCategory {
  return (ASSET_REGISTRY_CATEGORIES as readonly unknown[]).includes(value);
}

function entrySearchText(entry: AssetRegistryEntry): string {
  return [
    entry.id,
    entry.nativeId,
    entry.category,
    entry.label,
    entry.group ?? '',
    ...entry.keywords,
    ...(entry.motions ?? []),
    ...(entry.sides ?? []),
  ]
    .join(' ')
    .toLowerCase();
}

/**
 * Filter Kator's read-only asset registry by category, whitespace-separated keywords
 * (all terms must match), and Khmer support.
 */
export function filterAssets(query: AssetRegistryQuery = {}): readonly AssetRegistryEntry[] {
  const terms = (query.query ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  return ASSET_REGISTRY.filter((entry) => {
    if (query.category !== undefined && entry.category !== query.category) return false;
    if (query.khmerSupport !== undefined && entry.khmerSupport !== query.khmerSupport) return false;
    if (terms.length === 0) return true;
    const haystack = entrySearchText(entry);
    return terms.every((term) => haystack.includes(term));
  });
}
