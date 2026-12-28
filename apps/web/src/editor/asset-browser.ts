import { type CaptionPreset, type SoundEffectId, type TransitionType } from '@kator/contracts';
import {
  ASSET_REGISTRY_CATEGORIES,
  DEFAULT_CAPTION_STYLE,
  MIN_CAPTION_CARD_CONTRAST,
  captionCardContrast,
  filterAssets,
  type AssetRegistryCategory,
  type AssetRegistryEntry,
  type DrawnShapeKind,
  type TitleTemplateId,
} from '@kator/core';
import { planAddShape } from './drawn-shape-planning.js';
import {
  captionTrackOf,
  planApplyTemplate,
  planCaptionStyle,
  type EditPlan,
} from './edit-planning.js';
import { SOUND_FAVORITES_ID, loadFavoriteMediaIds, saveFavoriteMediaIds } from './asset-library.js';
import { cutTransition, planTransitionType, selectedCut } from './transition-planning.js';
import { BUILTIN_VOICE_LIST, khmerVoiceChoices, type VoiceChoice } from './voice-catalog.js';
import type { WorkspaceProjectView } from './workspace-store.js';

export const ASSET_REGISTRY_FAVORITES_ID = 'library:assets';

export const ASSET_BROWSER_FILTERS = ['all', ...ASSET_REGISTRY_CATEGORIES] as const;
export type AssetBrowserFilter = (typeof ASSET_BROWSER_FILTERS)[number];

export interface AssetBrowserQuery {
  readonly allowedCategories?: readonly AssetRegistryCategory[] | undefined;
  readonly filter?: AssetBrowserFilter | undefined;
  readonly query?: string | undefined;
  readonly khmerOnly?: boolean | undefined;
  readonly favoritesOnly?: boolean | undefined;
  readonly assetFavorites?: ReadonlySet<string> | undefined;
  readonly soundFavorites?: ReadonlySet<string> | undefined;
  readonly textOf?: ((entry: AssetRegistryEntry) => string) | undefined;
  /** The voices on this computer, in place of the built-in ones the registry knows. */
  readonly voices?: readonly VoiceChoice[] | undefined;
}

interface VoiceAssetEntry extends AssetRegistryEntry {
  readonly voice: VoiceChoice;
}

function voiceEntry(voice: VoiceChoice): VoiceAssetEntry {
  const details = [voice.gender, voice.ageGroup, voice.role, voice.style];
  return {
    id: `voices:${voice.id}`,
    nativeId: voice.id,
    category: 'voices',
    label: voice.label,
    renderer: 'tts',
    khmerSupport: voice.language === 'km',
    keywords: [
      ...['voice', 'tts', 'speech', 'narration', voice.language === 'km' ? 'khmer' : 'english'],
      ...details.filter((detail) => detail !== undefined),
    ],
    detailTool: 'list_voices',
    voice,
  };
}

const BUILTIN_VOICES = new Map(
  khmerVoiceChoices(BUILTIN_VOICE_LIST).map((voice) => [voice.id, voice]),
);

export function voiceOfEntry(entry: AssetRegistryEntry): VoiceChoice | undefined {
  if (entry.category !== 'voices') return undefined;
  return 'voice' in entry ? (entry as VoiceAssetEntry).voice : BUILTIN_VOICES.get(entry.nativeId);
}

export function conciseVoiceTag(voice: VoiceChoice): string {
  const first = voice.style.split('/')[0]?.trim();
  return first || voice.role || voice.gender;
}

export function isLanguageAssetCategory(category: AssetRegistryCategory): boolean {
  return category === 'captions' || category === 'titles' || category === 'voices';
}

export function isAssetFavorite(
  entry: AssetRegistryEntry,
  assetFavorites: ReadonlySet<string>,
  soundFavorites: ReadonlySet<string>,
): boolean {
  return entry.category === 'sounds'
    ? soundFavorites.has(entry.nativeId)
    : assetFavorites.has(entry.id);
}

export function loadAssetFavorites() {
  return {
    assets: loadFavoriteMediaIds(ASSET_REGISTRY_FAVORITES_ID),
    sounds: loadFavoriteMediaIds(SOUND_FAVORITES_ID),
  };
}

export function toggleAssetFavorite(
  entry: AssetRegistryEntry,
  current: { readonly assets: ReadonlySet<string>; readonly sounds: ReadonlySet<string> },
): { readonly assets: ReadonlySet<string>; readonly sounds: ReadonlySet<string> } {
  if (entry.category === 'sounds') {
    const sounds = new Set(current.sounds);
    if (!sounds.delete(entry.nativeId)) sounds.add(entry.nativeId);
    saveFavoriteMediaIds(SOUND_FAVORITES_ID, sounds);
    return { assets: current.assets, sounds };
  }
  const assets = new Set(current.assets);
  if (!assets.delete(entry.id)) assets.add(entry.id);
  saveFavoriteMediaIds(ASSET_REGISTRY_FAVORITES_ID, assets);
  return { assets, sounds: current.sounds };
}

export function filterOptionsForCategories(
  allowedCategories?: readonly AssetRegistryCategory[],
): readonly AssetBrowserFilter[] {
  if (!allowedCategories) return ASSET_BROWSER_FILTERS;
  if (allowedCategories.length <= 1) return allowedCategories;
  return ['all', ...allowedCategories];
}

export function queryAssetBrowser({
  allowedCategories,
  filter = 'all',
  query = '',
  khmerOnly = false,
  favoritesOnly = false,
  assetFavorites = new Set<string>(),
  soundFavorites = new Set<string>(),
  textOf,
  voices,
}: AssetBrowserQuery): readonly AssetRegistryEntry[] {
  const allowed = allowedCategories ? new Set(allowedCategories) : null;
  const activeCategory = filter !== 'all' && (!allowed || allowed.has(filter)) ? filter : undefined;
  const known = filterAssets({
    category: activeCategory,
    khmerSupport: khmerOnly ? true : undefined,
  });
  const installed =
    voices && (!activeCategory || activeCategory === 'voices')
      ? voices.map(voiceEntry).filter((entry) => !khmerOnly || entry.khmerSupport)
      : [];
  const base = (
    voices ? [...known.filter((entry) => entry.category !== 'voices'), ...installed] : known
  ).filter((entry) => !allowed || allowed.has(entry.category));

  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return base.filter((entry) => {
    if (favoritesOnly && !isAssetFavorite(entry, assetFavorites, soundFavorites)) return false;
    if (terms.length === 0) return true;
    const voice = voiceOfEntry(entry);
    const haystack = [
      entry.id,
      entry.nativeId,
      entry.category,
      entry.label,
      entry.group ?? '',
      ...entry.keywords,
      ...(entry.motions ?? []),
      ...(entry.sides ?? []),
      voice?.referenceText ?? '',
      textOf?.(entry) ?? '',
    ]
      .join(' ')
      .toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

export type TitleInsertDefaults = {
  readonly text: string;
  readonly subtitle?: string;
  readonly durationSeconds: number;
};

export function defaultTitleInput(
  templateId: TitleTemplateId,
  locale: 'en' | 'km',
): TitleInsertDefaults {
  switch (templateId) {
    case 'editorial_title':
      return { text: 'Title', subtitle: 'Subtitle', durationSeconds: 3 };
    case 'lower_third':
      return { text: 'Name', subtitle: 'Role', durationSeconds: 3 };
    case 'callout':
      return { text: 'Note', durationSeconds: 3 };
    case 'free_text':
      return { text: locale === 'km' ? 'ចំណងជើង' : 'Title', durationSeconds: 3 };
  }
}

export type AssetApplyState =
  | {
      readonly kind: 'caption';
      readonly ready: boolean;
      readonly active: boolean;
      readonly contrastRatio?: number | undefined;
      readonly reason?: string | undefined;
      readonly reasonKey?:
        | 'assetBrowser.reason.noSubtitles'
        | 'assetBrowser.reason.trackLocked'
        | 'assetBrowser.reason.lowContrast'
        | 'assetBrowser.reason.readOnly'
        | undefined;
    }
  | {
      readonly kind: 'title';
      readonly ready: boolean;
      readonly reason?: string | undefined;
      readonly reasonKey?: 'assetBrowser.reason.readOnly' | undefined;
    }
  | {
      readonly kind: 'shape';
      readonly ready: boolean;
      readonly reason?: string | undefined;
      readonly reasonKey?: 'assetBrowser.reason.readOnly' | undefined;
    }
  | {
      readonly kind: 'transition';
      readonly ready: boolean;
      readonly active: boolean;
      readonly clipId: string | null;
      readonly shorterSeconds?: string | undefined;
      readonly reason?: string | undefined;
      readonly reasonKey?:
        'assetBrowser.reason.selectCut' | 'assetBrowser.reason.readOnly' | undefined;
    }
  | {
      readonly kind: 'sound';
      readonly ready: boolean;
      readonly reasonKey?:
        'assetBrowser.reason.readOnly' | 'assetBrowser.reason.soundUnavailable' | undefined;
    }
  | {
      readonly kind: 'voice';
      readonly ready: boolean;
      readonly reasonKey?: 'assetBrowser.reason.voiceViaPanel' | undefined;
    };

export interface AssetApplyContext {
  readonly project: WorkspaceProjectView | null;
  readonly timelineSelection: readonly string[];
  readonly playheadFrame: number;
  readonly locale: 'en' | 'km';
  readonly canEdit: boolean;
  readonly hasSoundLibrary: boolean;
  readonly hasOpenVoice: boolean;
}

export function describeAssetApply(
  entry: AssetRegistryEntry,
  ctx: AssetApplyContext,
): AssetApplyState {
  if (entry.category === 'voices') {
    return {
      kind: 'voice',
      ready: ctx.hasOpenVoice,
      reasonKey: 'assetBrowser.reason.voiceViaPanel',
    };
  }
  if (entry.category === 'sounds') {
    if (!ctx.hasSoundLibrary) {
      return { kind: 'sound', ready: false, reasonKey: 'assetBrowser.reason.soundUnavailable' };
    }
    return {
      kind: 'sound',
      ready: ctx.canEdit && Boolean(ctx.project),
      reasonKey: !ctx.canEdit ? 'assetBrowser.reason.readOnly' : undefined,
    };
  }
  if (!ctx.project) {
    return entry.category === 'captions'
      ? { kind: 'caption', ready: false, active: false, reasonKey: 'assetBrowser.reason.readOnly' }
      : entry.category === 'transitions'
        ? {
            kind: 'transition',
            ready: false,
            active: false,
            clipId: null,
            reasonKey: 'assetBrowser.reason.readOnly',
          }
        : {
            kind: entry.category === 'titles' ? 'title' : 'shape',
            ready: false,
            reasonKey: 'assetBrowser.reason.readOnly',
          };
  }

  if (entry.category === 'captions') {
    const preset = entry.nativeId as CaptionPreset;
    const track = captionTrackOf(ctx.project);
    if (!track) {
      return {
        kind: 'caption',
        ready: false,
        active: false,
        reasonKey: 'assetBrowser.reason.noSubtitles',
      };
    }
    const style = track.captionStyle ?? DEFAULT_CAPTION_STYLE;
    const active = style.preset === preset;
    if (track.locked) {
      return {
        kind: 'caption',
        ready: false,
        active,
        reasonKey: 'assetBrowser.reason.trackLocked',
      };
    }
    if (!ctx.canEdit) {
      return {
        kind: 'caption',
        ready: false,
        active,
        reasonKey: 'assetBrowser.reason.readOnly',
      };
    }
    const check = captionCardContrast({ ...style, preset });
    if (check && check.ratio < MIN_CAPTION_CARD_CONTRAST) {
      return {
        kind: 'caption',
        ready: false,
        active,
        contrastRatio: check.ratio,
        reasonKey: 'assetBrowser.reason.lowContrast',
      };
    }
    return { kind: 'caption', ready: !active, active };
  }

  if (entry.category === 'titles') {
    if (!ctx.canEdit) {
      return { kind: 'title', ready: false, reasonKey: 'assetBrowser.reason.readOnly' };
    }
    const templateId = entry.nativeId as TitleTemplateId;
    const defaults = defaultTitleInput(templateId, ctx.locale);
    const plan = planApplyTemplate(ctx.project, {
      templateId,
      frame: ctx.playheadFrame,
      ...defaults,
    });
    return plan.ok
      ? { kind: 'title', ready: true }
      : { kind: 'title', ready: false, reason: plan.reason };
  }

  if (entry.category === 'shapes') {
    if (!ctx.canEdit) {
      return { kind: 'shape', ready: false, reasonKey: 'assetBrowser.reason.readOnly' };
    }
    const plan = planAddShape(ctx.project, entry.nativeId as DrawnShapeKind, ctx.playheadFrame);
    return plan.ok
      ? { kind: 'shape', ready: true }
      : { kind: 'shape', ready: false, reason: plan.reason };
  }

  const transitionType = entry.nativeId as TransitionType;
  const clipId = selectedCut(ctx.project, ctx.timelineSelection);
  if (!clipId) {
    return {
      kind: 'transition',
      ready: false,
      active: false,
      clipId: null,
      reasonKey: 'assetBrowser.reason.selectCut',
    };
  }
  const active = cutTransition(ctx.project, clipId)?.transition?.type === transitionType;
  if (!ctx.canEdit) {
    return {
      kind: 'transition',
      ready: false,
      active,
      clipId,
      reasonKey: 'assetBrowser.reason.readOnly',
    };
  }
  const plan = planTransitionType(ctx.project, clipId, transitionType);
  if (!plan.ok) {
    return { kind: 'transition', ready: false, active, clipId, reason: plan.reason };
  }
  return {
    kind: 'transition',
    ready: !active,
    active,
    clipId,
    shorterSeconds: plan.shorterMs > 0 ? (plan.shorterMs / 1000).toFixed(2) : undefined,
  };
}

export function planCaptionPresetApply(
  project: WorkspaceProjectView,
  preset: CaptionPreset,
): EditPlan {
  const track = captionTrackOf(project);
  if (!track) return { ok: false, reason: 'Add a subtitle first.' };
  const style = track.captionStyle ?? DEFAULT_CAPTION_STYLE;
  const check = captionCardContrast({ ...style, preset });
  if (check && check.ratio < MIN_CAPTION_CARD_CONTRAST) {
    return {
      ok: false,
      reason: `Current subtitle color has low contrast (${String(check.ratio)}:1) on this preset. Adjust it in Subtitles.`,
    };
  }
  return planCaptionStyle(project, { ...style, preset });
}

export function isSoundEffectEntry(
  entry: AssetRegistryEntry,
): entry is AssetRegistryEntry & { readonly nativeId: SoundEffectId } {
  return entry.category === 'sounds';
}
