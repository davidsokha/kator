import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import type { CaptionPreset, SoundEffectId, TransitionType } from '@kator/contracts';
import type {
  AssetRegistryCategory,
  AssetRegistryEntry,
  DrawnShapeKind,
  TitleTemplateId,
} from '@kator/core';
import { useI18n, type MessageKey } from '../i18n/index.js';
import {
  AlertTriangleIcon,
  CheckIcon,
  CloseIcon,
  PlayIcon,
  PlusIcon,
  StarFilledIcon,
  StarIcon,
  StopIcon,
  TrashIcon,
} from '../ui/icons.js';
import {
  Button,
  Chip,
  ChipButton,
  EmptyState,
  IconButton,
  InlineError,
  Modal,
  Notice,
  Section,
  Select,
} from '../ui/primitives.js';
import {
  describeAssetApply,
  filterOptionsForCategories,
  isAssetFavorite,
  isLanguageAssetCategory,
  isSoundEffectEntry,
  loadAssetFavorites,
  queryAssetBrowser,
  toggleAssetFavorite,
  voiceOfEntry,
  type AssetApplyState,
  type AssetBrowserFilter,
} from './asset-browser.js';
import type { LocalAiApi } from './local-models-store.js';
import { InspectorSection } from './InspectorSection.js';
import { MissingModel } from './MissingModel.js';
import { AssetThumbnail } from './AssetThumbnail.js';
import type { PlannedEdit } from './edit-planning.js';
import type { SoundLibraryApi } from './SoundLibrary.js';
import { planTransitionType, selectedCut } from './transition-planning.js';
import {
  ENGLISH_VOICE_MISSING,
  englishVoiceModels,
  VOICE_ENGINE_MISSING,
  voiceChoices,
  type SpeechLanguage,
  type VoiceChoice,
  type VoiceListState,
} from './voice-catalog.js';
import type { MediaViewMode, WorkspaceProjectView } from './workspace-store.js';

export interface AssetBrowserProps {
  readonly project: WorkspaceProjectView | null;
  readonly allowedCategories?: readonly AssetRegistryCategory[] | undefined;
  readonly query: string;
  readonly viewMode: MediaViewMode;
  readonly favoritesOnly: boolean;
  readonly timelineSelection: readonly string[];
  readonly playheadFrame: number;
  readonly canEdit: boolean;
  readonly soundLibrary?: SoundLibraryApi | undefined;
  readonly onApplyCaptionPreset?: ((preset: CaptionPreset) => Promise<void> | void) | undefined;
  readonly onAddTitle?: ((templateId: TitleTemplateId) => void) | undefined;
  readonly onAddShape?: ((kind: DrawnShapeKind) => void) | undefined;
  readonly onAddSound?: ((soundId: SoundEffectId) => Promise<void>) | undefined;
  readonly onSubmitEdit?: ((plan: PlannedEdit) => Promise<unknown>) | undefined;
  /** The voices on this computer; the built-in ones are shown without it. */
  readonly voiceList?: VoiceListState | undefined;
  /** Shows only the voices the user saved. */
  readonly ownVoicesOnly?: boolean | undefined;
  readonly onAddVoice?: (() => void) | undefined;
  readonly onLoadVoice?: ((voiceId: string, signal: AbortSignal) => Promise<Blob>) | undefined;
  readonly onDeleteVoice?: ((voiceId: string) => Promise<unknown>) | undefined;
  readonly onOpenVoice?: ((voiceId: string) => void) | undefined;
  /** Downloads a missing voice model. */
  readonly localAiApi?: LocalAiApi | undefined;
  /** Where a missing voice model is installed. */
  readonly onOpenModels?: (() => void) | undefined;
  readonly onOpenUpdates?: (() => void) | undefined;
  readonly onOpenSubtitles?: (() => void) | undefined;
  readonly onClearSearch?: (() => void) | undefined;
}

const FILTER_LABEL_KEYS = {
  all: 'assetBrowser.filter.all',
  captions: 'assetBrowser.filter.captions',
  titles: 'assetBrowser.filter.titles',
  shapes: 'assetBrowser.filter.shapes',
  transitions: 'assetBrowser.filter.transitions',
  sounds: 'assetBrowser.filter.sounds',
  voices: 'assetBrowser.filter.voices',
} as const satisfies Record<AssetBrowserFilter, string>;

type TranslateFn = ReturnType<typeof useI18n>['t'];

function localizedAssetLabel(entry: AssetRegistryEntry, t: TranslateFn): string {
  switch (entry.category) {
    case 'captions':
      return t(`captions.preset.${entry.nativeId}` as MessageKey);
    case 'titles':
      if (entry.nativeId === 'editorial_title') return t('template.editorialTitle');
      if (entry.nativeId === 'lower_third') return t('template.lowerThird');
      if (entry.nativeId === 'free_text') return t('template.freeText');
      return t('template.callout');
    case 'shapes':
      return t(`shape.${entry.nativeId}` as MessageKey);
    case 'transitions':
      return t(`transition.${entry.nativeId}` as MessageKey);
    case 'sounds':
      return t(`sounds.item.${entry.nativeId}` as MessageKey);
    case 'voices':
      return entry.label;
  }
}

function cardAssetLabel(entry: AssetRegistryEntry, t: TranslateFn): string {
  return voiceOfEntry(entry)?.name ?? localizedAssetLabel(entry, t);
}

function voiceSummary(entry: AssetRegistryEntry, t: TranslateFn): string | null {
  const voice = voiceOfEntry(entry);
  if (!voice) return null;
  if (voice.own) return t('assetBrowser.voice.own');
  return [voice.role, voice.ageGroup].filter(Boolean).join(' · ');
}

function localizedAssetSubtitle(entry: AssetRegistryEntry, t: TranslateFn): string {
  switch (entry.category) {
    case 'captions':
      return t('assetBrowser.filter.captions');
    case 'titles':
      return t('assetBrowser.filter.titles');
    case 'shapes':
      return t(`shape.about.${entry.nativeId}` as MessageKey);
    case 'transitions':
      return t(`transition.about.${entry.nativeId}` as MessageKey);
    case 'sounds':
      return entry.durationSeconds !== undefined
        ? t('sounds.seconds', { count: entry.durationSeconds.toFixed(1) })
        : t('assetBrowser.filter.sounds');
    case 'voices':
      return voiceSummary(entry, t) ?? t('assetBrowser.filter.voices');
  }
}

function cardMetaText(
  entry: AssetRegistryEntry,
  isMixedView: boolean,
  t: TranslateFn,
): string | null {
  if (isMixedView) return t(FILTER_LABEL_KEYS[entry.category]);
  switch (entry.category) {
    case 'captions':
      return null;
    case 'titles':
      return entry.khmerSupport ? t('assetBrowser.badge.khmerShort') : null;
    case 'shapes':
      return t(`shape.about.${entry.nativeId}` as MessageKey);
    case 'transitions':
      return t(`transition.about.${entry.nativeId}` as MessageKey);
    case 'sounds':
      return entry.durationSeconds !== undefined
        ? t('sounds.seconds', { count: entry.durationSeconds.toFixed(1) })
        : null;
    case 'voices':
      return voiceSummary(entry, t);
  }
}

function assetMetaLine(entry: AssetRegistryEntry, t: TranslateFn): string | null {
  const parts: string[] = [];
  const voice = voiceOfEntry(entry);
  if (voice) {
    if (voice.own) {
      parts.push(t('assetBrowser.voice.own'));
      if (voice.durationSeconds !== undefined) {
        parts.push(t('sounds.seconds', { count: voice.durationSeconds.toFixed(1) }));
      }
      return [...parts, voice.assessment ?? voice.style].filter(Boolean).join(' · ');
    }
    parts.push(voice.gender);
    if (voice.ageGroup) parts.push(voice.ageGroup);
    if (voice.pitchRatio !== undefined) parts.push(`${voice.pitchRatio.toFixed(2)}×`);
  }
  if (entry.durationSeconds !== undefined) {
    parts.push(t('sounds.seconds', { count: entry.durationSeconds.toFixed(1) }));
  }
  if (entry.motions && entry.motions.length > 0) {
    parts.push(t('assetBrowser.meta.motions', { count: entry.motions.length }));
  }
  if (entry.sides && entry.sides.length > 0) {
    parts.push(t('assetBrowser.meta.sides', { count: entry.sides.length }));
  }
  if (entry.anchors && entry.anchors.length > 0) {
    parts.push(t('assetBrowser.meta.anchors', { count: entry.anchors.length }));
  }
  if (entry.note) {
    parts.push(entry.note);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

export function AssetBrowser({
  project,
  allowedCategories,
  query,
  viewMode,
  favoritesOnly,
  timelineSelection,
  playheadFrame,
  canEdit,
  soundLibrary,
  onApplyCaptionPreset,
  onAddTitle,
  onAddShape,
  onAddSound,
  onSubmitEdit,
  voiceList,
  ownVoicesOnly = false,
  onAddVoice,
  onLoadVoice,
  onDeleteVoice,
  onOpenVoice,
  localAiApi,
  onOpenModels,
  onOpenUpdates,
  onOpenSubtitles,
  onClearSearch,
}: AssetBrowserProps) {
  const { t, locale } = useI18n();
  const filterOptions = useMemo(
    () => filterOptionsForCategories(allowedCategories),
    [allowedCategories],
  );
  const [activeFilter, setActiveFilter] = useState<AssetBrowserFilter>('all');
  const [khmerOnly, setKhmerOnly] = useState(false);
  const [favorites, setFavorites] = useState(() => loadAssetFavorites());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<VoiceChoice | null>(null);
  const [soundFailed, setSoundFailed] = useState<{
    readonly id: string;
    readonly code: string;
  } | null>(null);
  const clearSoundFailed = useCallback(() => setSoundFailed(null), []);
  /** The sound asked for is not here yet. */
  const [preparing, setPreparing] = useState(false);
  const loadRef = useRef<AbortController | null>(null);
  const playerRef = useRef<{ readonly audio: HTMLAudioElement; readonly url: string } | null>(null);
  const turnRef = useRef(0);
  const cardRefs = useRef(new Map<string, HTMLButtonElement>());

  const stopSound = () => {
    turnRef.current += 1;
    loadRef.current?.abort();
    const player = playerRef.current;
    playerRef.current = null;
    if (!player) return;
    player.audio.onended = null;
    player.audio.pause();
    URL.revokeObjectURL(player.url);
  };
  useEffect(() => stopSound, []);

  // Reset sub-filter if allowed categories change (e.g., switching from Built-in to Text).
  const allowedKey = allowedCategories?.join(',') ?? '*';
  useEffect(() => {
    setActiveFilter(allowedCategories?.length === 1 ? allowedCategories[0]! : 'all');
    setError(null);
  }, [allowedKey, allowedCategories]);

  const effectiveFilter = filterOptions.includes(activeFilter) ? activeFilter : filterOptions[0]!;
  const isMixedView = filterOptions.length > 1 && effectiveFilter === 'all';

  // While the voices are still being read there are none to show, not some that may be wrong.
  const voicesLoading = voiceList?.status === 'loading';
  const voices = useMemo(() => {
    if (!voiceList) return undefined;
    if (voicesLoading) return [];
    const all = voiceChoices(voiceList);
    return ownVoicesOnly ? all.filter((voice) => voice.own) : all;
  }, [voiceList, voicesLoading, ownVoicesOnly]);
  const showsVoices =
    effectiveFilter === 'voices' || (isMixedView && filterOptions.includes('voices'));

  const categoryCounts = useMemo(() => {
    const counts = new Map<AssetBrowserFilter, number>();
    const allInScope = queryAssetBrowser({
      allowedCategories,
      filter: 'all',
      khmerOnly,
      favoritesOnly,
      assetFavorites: favorites.assets,
      soundFavorites: favorites.sounds,
      voices,
    });
    counts.set('all', allInScope.length);
    for (const entry of allInScope) {
      counts.set(entry.category, (counts.get(entry.category) ?? 0) + 1);
    }
    return counts;
  }, [allowedCategories, khmerOnly, favoritesOnly, favorites, voices]);

  const filterSelectOptions = useMemo(
    () =>
      filterOptions.map((id) => ({
        value: id,
        label: `${t(FILTER_LABEL_KEYS[id])} (${String(categoryCounts.get(id) ?? 0)})`,
      })),
    [filterOptions, categoryCounts, t],
  );

  const items = useMemo(
    () =>
      queryAssetBrowser({
        allowedCategories,
        filter: effectiveFilter,
        query,
        khmerOnly,
        favoritesOnly,
        assetFavorites: favorites.assets,
        soundFavorites: favorites.sounds,
        textOf: (entry) => `${localizedAssetLabel(entry, t)} ${localizedAssetSubtitle(entry, t)}`,
        voices,
      }),
    [allowedCategories, effectiveFilter, query, khmerOnly, favoritesOnly, favorites, voices, t],
  );

  /** Voices are read by language; every other list is one group without a title. */
  const groups = useMemo((): readonly {
    readonly language: SpeechLanguage | null;
    readonly entries: readonly AssetRegistryEntry[];
  }[] => {
    if (effectiveFilter !== 'voices') return [{ language: null, entries: items }];
    return (['km', 'en'] as const)
      .map((language) => ({
        language,
        entries: items.filter((entry) => voiceOfEntry(entry)?.language === language),
      }))
      .filter(({ entries }) => entries.length > 0);
  }, [effectiveFilter, items]);

  const duplicateLabels = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of items) {
      const label = localizedAssetLabel(entry, t);
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    return new Set([...counts.entries()].filter(([, count]) => count > 1).map(([label]) => label));
  }, [items, t]);

  const selectedEntry = useMemo(
    () => (selectedId ? (items.find((entry) => entry.id === selectedId) ?? null) : null),
    [items, selectedId],
  );

  // Clear stale selection if filters hide the selected item.
  useEffect(() => {
    if (selectedId && !items.some((entry) => entry.id === selectedId)) {
      setSelectedId(null);
    }
  }, [items, selectedId]);

  // Keep the selected card scrolled into view after the preview dock resizes the list.
  useEffect(() => {
    if (!selectedId) return;
    const node = cardRefs.current.get(selectedId);
    if (!node) return;
    const raf = requestAnimationFrame(() => {
      node.scrollIntoView?.({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(raf);
  }, [selectedId]);

  const applyContext = useMemo(
    () => ({
      project,
      timelineSelection,
      playheadFrame,
      locale,
      canEdit,
      hasSoundLibrary: Boolean(soundLibrary && onAddSound),
      hasOpenVoice: Boolean(onOpenVoice),
    }),
    [
      project,
      timelineSelection,
      playheadFrame,
      locale,
      canEdit,
      soundLibrary,
      onAddSound,
      onOpenVoice,
    ],
  );

  const selectedApply = selectedEntry ? describeAssetApply(selectedEntry, applyContext) : null;

  async function togglePlay(id: string, load: (signal: AbortSignal) => Promise<Blob>) {
    if (playingId === id) {
      stopSound();
      setPlayingId(null);
      return;
    }
    stopSound();
    const turn = turnRef.current;
    const controller = new AbortController();
    loadRef.current = controller;
    setSoundFailed(null);
    setPreparing(true);
    setPlayingId(id);
    try {
      const blob = await load(controller.signal);
      if (turn !== turnRef.current) return;
      setPreparing(false);
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      playerRef.current = { audio, url };
      audio.onended = () => {
        stopSound();
        setPlayingId(null);
      };
      await audio.play();
    } catch (err) {
      if (turn !== turnRef.current) return;
      stopSound();
      setPlayingId(null);
      setSoundFailed({
        id,
        code: err instanceof Error ? err.message : '',
      });
    }
  }

  async function deleteVoice(voice: VoiceChoice) {
    if (!onDeleteVoice) return;
    setDeleting(null);
    setError(null);
    if (playingId === voice.id) {
      stopSound();
      setPlayingId(null);
    }
    try {
      await onDeleteVoice(voice.id);
    } catch {
      setError(t('voices.delete.failed'));
    }
  }

  function handleToggleFavorite(entry: AssetRegistryEntry) {
    setFavorites((current) => toggleAssetFavorite(entry, current));
  }

  async function handleApply(entry: AssetRegistryEntry) {
    setError(null);
    if (entry.category === 'voices') {
      onOpenVoice?.(entry.nativeId);
      return;
    }
    if (isSoundEffectEntry(entry)) {
      if (!onAddSound) return;
      setBusyId(entry.id);
      try {
        await onAddSound(entry.nativeId);
      } catch (err) {
        setError(err instanceof Error ? err.message : t('assetBrowser.applyFailed'));
      } finally {
        setBusyId(null);
      }
      return;
    }
    if (!project || !canEdit) return;
    if (entry.category === 'captions') {
      if (!onApplyCaptionPreset) return;
      setBusyId(entry.id);
      try {
        await onApplyCaptionPreset(entry.nativeId as CaptionPreset);
      } catch (err) {
        setError(err instanceof Error ? err.message : t('assetBrowser.applyFailed'));
      } finally {
        setBusyId(null);
      }
      return;
    }
    if (entry.category === 'titles') {
      onAddTitle?.(entry.nativeId as TitleTemplateId);
      return;
    }
    if (entry.category === 'shapes') {
      onAddShape?.(entry.nativeId as DrawnShapeKind);
      return;
    }
    const clipId = selectedCut(project, timelineSelection);
    if (!clipId || !onSubmitEdit) return;
    const plan = planTransitionType(project, clipId, entry.nativeId as TransitionType);
    if (!plan.ok) {
      setError(plan.reason);
      return;
    }
    setBusyId(entry.id);
    try {
      await onSubmitEdit(plan);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('assetBrowser.applyFailed'));
    } finally {
      setBusyId(null);
    }
  }

  async function handleClearTransition() {
    if (!project || !onSubmitEdit) return;
    const clipId = selectedCut(project, timelineSelection);
    if (!clipId) return;
    const plan = planTransitionType(project, clipId, null);
    if (!plan.ok) {
      setError(plan.reason);
      return;
    }
    setError(null);
    setBusyId('transition:none');
    try {
      await onSubmitEdit(plan);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('assetBrowser.applyFailed'));
    } finally {
      setBusyId(null);
    }
  }

  function handleListKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' && selectedId) {
      event.preventDefault();
      event.stopPropagation();
      const target = cardRefs.current.get(selectedId);
      setSelectedId(null);
      target?.focus();
      return;
    }
    const target = event.target;
    if (!(target instanceof HTMLElement) || target.getAttribute('role') !== 'option') return;
    const options = [
      ...event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="option"]'),
    ].filter((option) => !option.closest('[hidden]'));
    const index = options.indexOf(target as HTMLButtonElement);
    if (index < 0) return;

    let nextIndex: number | null = null;
    if (event.key === 'ArrowDown' || (viewMode === 'grid' && event.key === 'ArrowRight')) {
      nextIndex = Math.min(options.length - 1, index + 1);
    } else if (event.key === 'ArrowUp' || (viewMode === 'grid' && event.key === 'ArrowLeft')) {
      nextIndex = Math.max(0, index - 1);
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = options.length - 1;
    }
    if (nextIndex !== null) {
      event.preventDefault();
      options[nextIndex]?.focus();
    }
  }

  function applyReasonText(state: AssetApplyState): string | null {
    if (state.kind === 'caption') {
      if (state.reasonKey === 'assetBrowser.reason.lowContrast') {
        return t('assetBrowser.reason.lowContrast', {
          ratio: state.contrastRatio !== undefined ? String(state.contrastRatio) : '4.5',
        });
      }
      return state.reason ?? (state.reasonKey ? t(state.reasonKey) : null);
    }
    if ('reason' in state && state.reason) return state.reason;
    if (state.reasonKey) return t(state.reasonKey);
    return null;
  }

  function renderApplyAction(entry: AssetRegistryEntry, state: AssetApplyState): ReactNode {
    const name = localizedAssetLabel(entry, t);
    const busy = busyId === entry.id;
    const isPlaying = playingId === entry.nativeId;

    if (entry.category === 'voices') {
      const voice = voiceOfEntry(entry);
      return (
        <div className="kator-asset-preview__actions">
          {voice && onLoadVoice ? (
            <Button
              size="sm"
              variant="secondary"
              aria-label={t(isPlaying ? 'sounds.stop' : 'sounds.play', { name })}
              onClick={() => void togglePlay(voice.id, (signal) => onLoadVoice(voice.id, signal))}
            >
              {isPlaying ? <StopIcon size={16} /> : <PlayIcon size={16} />}
              <span>
                {t(
                  !isPlaying
                    ? 'assetBrowser.action.listen'
                    : preparing
                      ? 'voices.preparing'
                      : 'assetBrowser.action.stop',
                )}
              </span>
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="secondary"
            disabled={!onOpenVoice}
            onClick={() => void handleApply(entry)}
          >
            {t('assetBrowser.action.openVoice')}
          </Button>
          {voice?.own && onDeleteVoice ? (
            <IconButton
              size="sm"
              variant="ghost"
              aria-label={t('voices.delete.aria', { name: voice.name })}
              title={t('voices.delete.action')}
              onClick={() => setDeleting(voice)}
            >
              <TrashIcon size={16} />
            </IconButton>
          ) : null}
        </div>
      );
    }

    if (isSoundEffectEntry(entry)) {
      return (
        <div className="kator-asset-preview__actions">
          {soundLibrary ? (
            <Button
              size="sm"
              variant="secondary"
              aria-label={t(isPlaying ? 'sounds.stop' : 'sounds.play', { name })}
              onClick={() =>
                void togglePlay(entry.nativeId, () => soundLibrary.load(entry.nativeId))
              }
            >
              {isPlaying ? <StopIcon size={16} /> : <PlayIcon size={16} />}
              <span>
                {t(isPlaying ? 'assetBrowser.action.stop' : 'assetBrowser.action.listen')}
              </span>
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="primary"
            disabled={!state.ready || busy}
            data-agent-confirm={`Adds ${name} to the timeline at the playhead`}
            onClick={() => void handleApply(entry)}
          >
            <PlusIcon size={16} />
            <span>{t('assetBrowser.action.addAtPlayhead')}</span>
          </Button>
        </div>
      );
    }

    if (entry.category === 'captions' && state.kind === 'caption') {
      return (
        <div className="kator-asset-preview__actions">
          <Button
            size="sm"
            variant="primary"
            disabled={!state.ready || busy || !onApplyCaptionPreset}
            data-agent-confirm={`Applies caption preset ${name} to the subtitle track`}
            onClick={() => void handleApply(entry)}
          >
            {state.active ? <CheckIcon size={16} /> : null}
            <span>
              {state.active
                ? t('assetBrowser.action.applied')
                : t('assetBrowser.action.applyStyle')}
            </span>
          </Button>
          {state.reasonKey === 'assetBrowser.reason.lowContrast' && onOpenSubtitles ? (
            <Button size="sm" variant="ghost" onClick={onOpenSubtitles}>
              {t('assetBrowser.action.openSubtitles')}
            </Button>
          ) : null}
        </div>
      );
    }

    if (entry.category === 'transitions' && state.kind === 'transition') {
      return (
        <div className="kator-asset-preview__actions">
          <Button
            size="sm"
            variant="primary"
            disabled={!state.ready || busy || !onSubmitEdit}
            data-agent-confirm={`Changes the transition at the selected cut to ${name}`}
            onClick={() => void handleApply(entry)}
          >
            {state.active ? <CheckIcon size={16} /> : null}
            <span>
              {state.active
                ? t('assetBrowser.action.applied')
                : t('assetBrowser.action.applyTransition')}
            </span>
          </Button>
          {state.active && state.clipId && canEdit && onSubmitEdit ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={busyId === 'transition:none'}
              data-agent-confirm="Removes the transition at the selected cut"
              onClick={() => void handleClearTransition()}
            >
              {t('assetBrowser.action.removeTransition')}
            </Button>
          ) : null}
        </div>
      );
    }

    return (
      <Button
        size="sm"
        variant="primary"
        disabled={!state.ready || busy}
        data-agent-confirm={`Adds ${name} to the timeline at the playhead`}
        onClick={() => void handleApply(entry)}
      >
        <PlusIcon size={16} />
        <span>
          {entry.category === 'titles'
            ? t('assetBrowser.action.addTitle')
            : t('assetBrowser.action.addShape')}
        </span>
      </Button>
    );
  }

  const showKhmerToggle = useMemo(() => {
    if (filterOptions.length > 1) return true;
    return filterOptions[0] === 'titles';
  }, [filterOptions]);

  const showControlsRow = filterOptions.length > 1 || showKhmerToggle;

  return (
    <div
      className="kator-asset-browser"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && selectedId) {
          event.preventDefault();
          event.stopPropagation();
          const target = cardRefs.current.get(selectedId);
          setSelectedId(null);
          target?.focus();
        }
      }}
    >
      {showControlsRow ? (
        <div className="kator-asset-browser__controls">
          {filterOptions.length > 1 ? (
            <Select<AssetBrowserFilter>
              className="kator-asset-browser__select"
              size="sm"
              ariaLabel={t('assetBrowser.filtersAria')}
              value={effectiveFilter}
              options={filterSelectOptions}
              onChange={(next) => {
                setActiveFilter(next);
                setError(null);
              }}
            />
          ) : (
            <span className="kator-num kator-asset-browser__count">
              {t(items.length === 1 ? 'assetBrowser.countOne' : 'assetBrowser.countMany', {
                count: items.length,
              })}
            </span>
          )}
          {showKhmerToggle ? (
            <ChipButton
              tone="soft"
              pressed={khmerOnly}
              className="kator-asset-browser__filter"
              onPressedChange={setKhmerOnly}
            >
              {t('assetBrowser.filter.khmer')}
            </ChipButton>
          ) : null}
        </div>
      ) : (
        <div className="kator-asset-browser__summary">
          <span className="kator-num kator-asset-browser__count">
            {t(items.length === 1 ? 'assetBrowser.countOne' : 'assetBrowser.countMany', {
              count: items.length,
            })}
          </span>
        </div>
      )}

      {filterOptions.length > 1 && query.trim() ? (
        <div className="kator-asset-browser__summary">
          <span className="kator-num kator-asset-browser__count">
            {t(items.length === 1 ? 'assetBrowser.countOne' : 'assetBrowser.countMany', {
              count: items.length,
            })}
          </span>
        </div>
      ) : null}

      <div className="kator-asset-browser__scroll">
        {showsVoices && voiceList?.status === 'failed' ? (
          <InlineError>{t('assetBrowser.voice.loadFailed')}</InlineError>
        ) : null}

        {showsVoices && voiceList?.unreadable ? (
          <p className="kator-inspector-hint" role="status">
            {t('assetBrowser.voice.unreadable')}
          </p>
        ) : null}

        {items.length === 0 && voicesLoading && showsVoices ? (
          <p className="kator-inspector-hint" role="status">
            {t('assetBrowser.voice.loading')}
          </p>
        ) : ownVoicesOnly && voices?.length === 0 ? (
          <EmptyState
            title={t('voices.emptyTitle')}
            description={t('voices.emptyDesc')}
            action={
              onAddVoice ? (
                <Button size="sm" variant="primary" onClick={onAddVoice}>
                  <PlusIcon size={16} />
                  <span>{t('voices.add.title')}</span>
                </Button>
              ) : undefined
            }
          />
        ) : items.length === 0 ? (
          <EmptyState
            title={
              favoritesOnly && !query.trim() && !khmerOnly
                ? t('assetBrowser.emptyFavoritesTitle')
                : t('assetBrowser.emptyMatchesTitle')
            }
            description={
              favoritesOnly && !query.trim() && !khmerOnly
                ? t('assetBrowser.emptyFavoritesDesc')
                : query.trim()
                  ? effectiveFilter !== 'all'
                    ? t('assetBrowser.emptyCategoryQueryDesc', {
                        category: t(FILTER_LABEL_KEYS[effectiveFilter]).toLowerCase(),
                        query,
                      })
                    : t('assetBrowser.emptyQueryDesc', { query })
                  : khmerOnly
                    ? t('assetBrowser.emptyKhmerDesc')
                    : t('assetBrowser.emptyFilterDesc')
            }
            action={
              (query.trim() && onClearSearch) || effectiveFilter !== 'all' || khmerOnly ? (
                <div className="kator-asset-empty-actions">
                  {query.trim() && onClearSearch ? (
                    <Button size="sm" variant="secondary" onClick={onClearSearch}>
                      {t('assetBrowser.action.clearSearch')}
                    </Button>
                  ) : null}
                  {effectiveFilter !== 'all' || khmerOnly ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        if (filterOptions.includes('all')) setActiveFilter('all');
                        setKhmerOnly(false);
                        setError(null);
                      }}
                    >
                      {t('assetBrowser.action.searchAll')}
                    </Button>
                  ) : null}
                </div>
              ) : undefined
            }
          />
        ) : (
          // The arrow keys go on from one group's list to the next.
          <div className="kator-asset-browser__groups" onKeyDown={handleListKeyDown}>
            {groups.map(({ language, entries }) => {
              const cards = entries.map((entry) => {
                const name = localizedAssetLabel(entry, t);
                const displayName = cardAssetLabel(entry, t);
                const uniqueName = duplicateLabels.has(name)
                  ? `${name} (${t(FILTER_LABEL_KEYS[entry.category])})`
                  : name;
                const ariaLabel =
                  isLanguageAssetCategory(entry.category) && entry.khmerSupport
                    ? `${uniqueName}, ${t('assetBrowser.badge.khmer')}`
                    : uniqueName;
                const metaText = cardMetaText(entry, isMixedView, t);
                const selected = selectedId === entry.id;
                const favorite = isAssetFavorite(entry, favorites.assets, favorites.sounds);
                return (
                  <div
                    key={entry.id}
                    className="kator-asset-card-wrap"
                    data-asset-id={entry.id}
                    data-category={entry.category}
                    data-selected={selected ? 'true' : undefined}
                  >
                    <button
                      ref={(node) => {
                        if (node) cardRefs.current.set(entry.id, node);
                        else cardRefs.current.delete(entry.id);
                      }}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      aria-label={ariaLabel}
                      className="kator-asset-card"
                      title={name}
                      onClick={() => {
                        setSelectedId((prev) => (prev === entry.id ? null : entry.id));
                        setError(null);
                      }}
                    >
                      <AssetThumbnail entry={entry} variant="card" />
                      <div className="kator-asset-card__info">
                        <span className="kator-asset-card__name">{displayName}</span>
                        {metaText ? (
                          <span className="kator-asset-card__sub">{metaText}</span>
                        ) : null}
                      </div>
                    </button>
                    <div className="kator-asset-card__actions">
                      <IconButton
                        size="sm"
                        variant="ghost"
                        className="kator-asset-card__favorite"
                        aria-pressed={favorite}
                        aria-label={t(favorite ? 'assets.favorite.remove' : 'assets.favorite.add', {
                          name: uniqueName,
                        })}
                        title={t(
                          favorite ? 'assets.favorite.removeTitle' : 'assets.favorite.addTitle',
                        )}
                        onClick={() => handleToggleFavorite(entry)}
                      >
                        {favorite ? <StarFilledIcon size={12} /> : <StarIcon size={12} />}
                      </IconButton>
                    </div>
                  </div>
                );
              });
              const label = language
                ? t(`voices.language.${language}`)
                : t('assetBrowser.listAria');
              const list = (
                <div
                  key="list"
                  className={`kator-asset-browser__items kator-asset-browser__items--${viewMode}`}
                  role="listbox"
                  aria-label={label}
                >
                  {cards}
                </div>
              );
              if (!language) return list;
              // A search opens every group, so a match is never folded away unseen.
              return query.trim() ? (
                <Section key={`${language}-search`} title={label}>
                  {list}
                </Section>
              ) : (
                <InspectorSection
                  key={language}
                  title={label}
                  storageKey={`assets.voices.${language}`}
                >
                  {list}
                </InspectorSection>
              );
            })}
          </div>
        )}
      </div>

      {selectedEntry && selectedApply ? (
        <section
          className="kator-asset-preview"
          aria-label={t('assetBrowser.previewAria', {
            name: localizedAssetLabel(selectedEntry, t),
          })}
        >
          <div className="kator-asset-preview__body">
            <div className="kator-asset-preview__head">
              <div className="kator-asset-preview__titles">
                <span className="kator-asset-preview__name">
                  {cardAssetLabel(selectedEntry, t)}
                </span>
                <div className="kator-asset-preview__chips">
                  <Chip variant="subtle" tone="soft">
                    {t(FILTER_LABEL_KEYS[selectedEntry.category])}
                  </Chip>
                  {isLanguageAssetCategory(selectedEntry.category) ? (
                    <Chip variant="subtle" tone={selectedEntry.khmerSupport ? 'success' : 'gray'}>
                      {selectedEntry.khmerSupport
                        ? t('assetBrowser.badge.khmer')
                        : t('assetBrowser.badge.latin')}
                    </Chip>
                  ) : null}
                </div>
              </div>
              <IconButton
                size="sm"
                variant="ghost"
                aria-label={t('assetBrowser.closePreview')}
                title={t('assetBrowser.closePreview')}
                onClick={() => {
                  const target = cardRefs.current.get(selectedEntry.id);
                  setSelectedId(null);
                  target?.focus();
                }}
              >
                <CloseIcon size={16} />
              </IconButton>
            </div>

            <AssetThumbnail entry={selectedEntry} variant="preview" />

            {(() => {
              const meta = assetMetaLine(selectedEntry, t);
              const sample = voiceOfEntry(selectedEntry)?.referenceText;
              return (
                <>
                  {meta ? <p className="kator-asset-preview__meta">{meta}</p> : null}
                  {sample ? (
                    <p
                      className="kator-asset-preview__sample"
                      lang={selectedEntry.khmerSupport ? 'km' : 'en'}
                    >
                      {sample}
                    </p>
                  ) : null}
                </>
              );
            })()}

            {selectedApply.kind === 'transition' && selectedApply.shorterSeconds ? (
              <Notice tone="warning">
                {t('assetBrowser.transitionShortens', { seconds: selectedApply.shorterSeconds })}
              </Notice>
            ) : null}

            {(() => {
              // An error by the buttons needs the room more than this hint.
              const failed = error !== null || soundFailed?.id === selectedEntry.nativeId;
              const reason = failed ? null : applyReasonText(selectedApply);
              return reason ? (
                <p className="kator-asset-preview__reason">
                  {selectedApply.kind === 'caption' &&
                  selectedApply.reasonKey === 'assetBrowser.reason.lowContrast' ? (
                    <AlertTriangleIcon size={12} />
                  ) : null}
                  <span>{reason}</span>
                </p>
              ) : null;
            })()}
          </div>

          <div className="kator-asset-preview__footer">
            {soundFailed?.id !== selectedEntry.nativeId ? null : soundFailed.code ===
              ENGLISH_VOICE_MISSING ? (
              <MissingModel
                api={localAiApi}
                ids={englishVoiceModels(selectedEntry.nativeId)}
                message={t('voices.englishMissing')}
                onOpenModels={onOpenModels}
                onInstalled={clearSoundFailed}
              />
            ) : (
              <>
                <InlineError>
                  {t(
                    soundFailed.code === VOICE_ENGINE_MISSING
                      ? 'voices.engineMissing'
                      : 'sounds.playFailed',
                  )}
                </InlineError>
                {soundFailed.code === VOICE_ENGINE_MISSING && onOpenUpdates ? (
                  <Button size="sm" onClick={onOpenUpdates}>
                    {t('voices.openUpdates')}
                  </Button>
                ) : null}
              </>
            )}
            {error ? <InlineError>{error}</InlineError> : null}
            {renderApplyAction(selectedEntry, selectedApply)}
          </div>
        </section>
      ) : null}

      {deleting ? (
        <Modal
          open
          size="sm"
          title={t('voices.delete.title')}
          description={deleting.name}
          onClose={() => setDeleting(null)}
          footer={
            <>
              <Button onClick={() => setDeleting(null)}>{t('common.cancel')}</Button>
              <Button
                variant="danger"
                data-agent-confirm="Deletes this saved voice and its recording from this computer"
                onClick={() => void deleteVoice(deleting)}
              >
                {t('voices.delete.action')}
              </Button>
            </>
          }
        >
          <p>{t('voices.delete.hint')}</p>
        </Modal>
      ) : null}
    </div>
  );
}
