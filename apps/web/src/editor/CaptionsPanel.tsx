import {
  memo,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from 'react';
import type { CaptionCue, CaptionStyle } from '@kator/contracts';
import {
  CAPTION_PRESETS,
  DEFAULT_CAPTION_STYLE,
  MAX_SPEAKER_CHARS,
  MIN_CAPTION_CARD_CONTRAST,
  MIN_CAPTION_MS,
  captionCardContrast,
  captionTextProblem,
  decodeSubtitleBytes,
  formatSrt,
  normalizeCaptionText,
  normalizeSpeaker,
  parseSrt,
  type SrtParseResult,
} from '@kator/core';
import { useI18n } from '../i18n/index.js';
import {
  AlertTriangleIcon,
  DownloadIcon,
  FolderOpenIcon,
  LockIcon,
  PlayIcon,
  PlusIcon,
  SearchIcon,
  SlidersIcon,
  StopIcon,
  TranslateIcon,
  TrashIcon,
} from '../ui/icons.js';
import {
  Button,
  EmptyState,
  IconButton,
  InlineError,
  Input,
  Notice,
  RangeField,
  Segmented,
  ToggleButton,
} from '../ui/primitives.js';
import type { WorkspaceDraft } from './clip-draft.js';
import { ColorSwatches } from './ColorSwatches.js';
import { formatClock, parseClock } from './clock.js';
import {
  captionCuesOf,
  captionTrackOf,
  planCaptionStyle,
  planReplaceCaptionCues,
  planReplaceCaptions,
  planReplaceText,
  planSetCaption,
  type CaptionText,
  type EditPlan,
  type PlannedEdit,
} from './edit-planning.js';
import {
  MAX_LETTERS_PER_SECOND,
  countMatches,
  isTooFast,
  readingSpeed,
  scriptLeftovers,
  speakerColors,
  type LineFilter,
} from './script-lines.js';
import type { SubmitEditOptions } from './optimistic-edit.js';
import type { WorkspaceProjectView } from './workspace-store.js';

const NEW_CAPTION_MS = 2000;
/**
 * Rows are grouped so a long script skips layout and paint for offscreen groups: a resize or
 * playhead move then lays out only the few groups intersecting the panel viewport.
 */
const CUE_CHUNK_SIZE = 4;
/**
 * Where a new subtitle goes: from the playhead, or from the end of the one already there, up to
 * the next one. Null when there is no room.
 */
export function newCaptionSpan(
  cues: readonly CaptionText[],
  playheadMs: number,
): { readonly startMs: number; readonly endMs: number } | null {
  let startMs = Math.max(0, Math.floor(playheadMs));
  for (const cue of cues) {
    if (cue.startMs <= startMs && cue.endMs > startMs) startMs = cue.endMs;
  }
  const next = cues.find((cue) => cue.startMs >= startMs);
  const endMs = Math.min(startMs + NEW_CAPTION_MS, next?.startMs ?? Number.POSITIVE_INFINITY);
  return endMs - startMs >= MIN_CAPTION_MS ? { startMs, endMs } : null;
}

/** Decodes a subtitle file: UTF-8, or UTF-16 when it says so. Null when it is neither. */
export function decodeSubtitleFile(bytes: Uint8Array): string | null {
  return decodeSubtitleBytes(bytes);
}

type CueDraftField = 'text' | 'speaker' | 'startMs' | 'endMs';
interface SavedFieldDraft<T> {
  readonly value: string;
  readonly base: T;
}
interface SavedCueDraft {
  text?: SavedFieldDraft<string>;
  speaker?: SavedFieldDraft<string>;
  startMs?: SavedFieldDraft<number>;
  endMs?: SavedFieldDraft<number>;
  error?: string | null;
}
type CueDraftStore = RefObject<Map<string, SavedCueDraft>>;

function writeFieldDraft<T>(
  store: CueDraftStore,
  clipId: string,
  field: CueDraftField,
  entry: SavedFieldDraft<T> | undefined,
) {
  const existing = store.current.get(clipId);
  if (entry === undefined) {
    if (!existing) return;
    delete existing[field];
    if (
      !existing.text &&
      !existing.speaker &&
      !existing.startMs &&
      !existing.endMs &&
      !existing.error
    ) {
      store.current.delete(clipId);
    }
    return;
  }
  const next: SavedCueDraft = existing ?? {};
  (next as Record<CueDraftField, SavedFieldDraft<T> | undefined>)[field] = entry;
  store.current.set(clipId, next);
}

function writeRowError(store: CueDraftStore, clipId: string, error: string | null) {
  const existing = store.current.get(clipId);
  if (error === null) {
    if (!existing) return;
    delete existing.error;
    if (!existing.text && !existing.speaker && !existing.startMs && !existing.endMs) {
      store.current.delete(clipId);
    }
    return;
  }
  const next: SavedCueDraft = existing ?? {};
  next.error = error;
  store.current.set(clipId, next);
}

function isCueTextConflicted(store: CueDraftStore, cue: CaptionCue): boolean {
  const saved = store.current.get(cue.clipId)?.text;
  return saved !== undefined && !Object.is(saved.base, cue.text);
}

interface CueRowProps {
  readonly cue: CaptionCue;
  readonly index: number;
  readonly current: boolean;
  readonly selected: boolean;
  readonly overlaps: boolean;
  readonly playing: boolean;
  readonly disabled: boolean;
  /** True when this caption itself is locked while the track is unlocked. */
  readonly rowLocked: boolean;
  /** Speaker's colour number, when the line has one. */
  readonly color: number | undefined;
  readonly speakersId: string;
  readonly draftStore: CueDraftStore;
  readonly onDraftConflictChange: () => void;
  readonly onSelect: (cue: CaptionCue) => void;
  readonly onPlay: (cue: CaptionCue) => void;
  /** Returns why the change was refused, or null. */
  readonly onChange: (cue: CaptionCue) => string | null;
  readonly onRemove: (clipId: string) => void;
}

/** Moves to the same field one line down; leaving a field saves it. */
function focusNextLine(input: HTMLElement, field: 'speaker' | 'text') {
  const next = input
    .closest('li')
    ?.nextElementSibling?.querySelector<HTMLElement>(`[data-field="${field}"]`);
  if (next) next.focus();
  else input.blur();
}

const formatIdentity = (value: string) => value;
const formatCueClock = (ms: number) => formatClock(ms / 1000, 2);

/** Keeps a dirty input draft intact across external refreshes and filter remounts, and flags stale commits. */
function useCueFieldDraft<T>(
  draftStore: CueDraftStore,
  clipId: string,
  field: CueDraftField,
  serverValue: T,
  format: (value: T) => string,
  matchesServer: (draft: string, value: T) => boolean,
  onConflictChange?: () => void,
) {
  const shown = format(serverValue);
  const saved = draftStore.current.get(clipId)?.[field] as SavedFieldDraft<T> | undefined;
  const [value, setValue] = useState(() => saved?.value ?? shown);
  // Tracks the server value a dirty draft started from; null when clean so external updates sync normally.
  const baseRef = useRef<T | null>(saved ? saved.base : null);
  useEffect(() => {
    if (baseRef.current === null) setValue(shown);
  }, [shown, serverValue]);

  const syncConflict = (wasConflicted: boolean) => {
    const nowConflicted = baseRef.current !== null && !Object.is(baseRef.current, serverValue);
    if (wasConflicted !== nowConflicted) onConflictChange?.();
  };

  return {
    value,
    shown,
    isConflicted: () => baseRef.current !== null && !Object.is(baseRef.current, serverValue),
    change: (next: string): boolean => {
      const wasConflicted = baseRef.current !== null && !Object.is(baseRef.current, serverValue);
      if (matchesServer(next, serverValue)) {
        baseRef.current = null;
        writeFieldDraft(draftStore, clipId, field, undefined);
        setValue(next);
        syncConflict(wasConflicted);
        return true;
      }
      if (baseRef.current === null) baseRef.current = serverValue;
      writeFieldDraft(draftStore, clipId, field, { value: next, base: baseRef.current });
      setValue(next);
      syncConflict(wasConflicted);
      return false;
    },
    reset: () => {
      const wasConflicted = baseRef.current !== null && !Object.is(baseRef.current, serverValue);
      const wasDirty = baseRef.current !== null;
      baseRef.current = null;
      writeFieldDraft(draftStore, clipId, field, undefined);
      setValue(shown);
      syncConflict(wasConflicted);
      return wasDirty;
    },
    settle: (next: string) => {
      const wasConflicted = baseRef.current !== null && !Object.is(baseRef.current, serverValue);
      baseRef.current = null;
      writeFieldDraft(draftStore, clipId, field, undefined);
      setValue(next);
      syncConflict(wasConflicted);
    },
    clearBase: () => {
      const wasConflicted = baseRef.current !== null && !Object.is(baseRef.current, serverValue);
      baseRef.current = null;
      writeFieldDraft(draftStore, clipId, field, undefined);
      syncConflict(wasConflicted);
    },
  };
}

const CueRow = memo(function CueRow({
  cue,
  index,
  current,
  selected,
  overlaps,
  playing,
  disabled,
  rowLocked,
  color,
  speakersId,
  draftStore,
  onDraftConflictChange,
  onSelect,
  onPlay,
  onChange,
  onRemove,
}: CueRowProps) {
  const { t } = useI18n();
  const [error, setErrorState] = useState<string | null>(
    () => draftStore.current.get(cue.clipId)?.error ?? null,
  );
  const setError = (next: string | null) => {
    writeRowError(draftStore, cue.clipId, next);
    setErrorState(next);
  };
  const textDraft = useCueFieldDraft(
    draftStore,
    cue.clipId,
    'text',
    cue.text,
    formatIdentity,
    (next, currentText) => normalizeCaptionText(next) === currentText,
    onDraftConflictChange,
  );
  const speakerDraft = useCueFieldDraft(
    draftStore,
    cue.clipId,
    'speaker',
    cue.speaker ?? '',
    formatIdentity,
    (next, currentSpeaker) => (normalizeSpeaker(next) ?? '') === currentSpeaker,
  );
  const startDraft = useCueFieldDraft(
    draftStore,
    cue.clipId,
    'startMs',
    cue.startMs,
    formatCueClock,
    (next, currentMs) => next === formatCueClock(currentMs),
  );
  const endDraft = useCueFieldDraft(
    draftStore,
    cue.clipId,
    'endMs',
    cue.endMs,
    formatCueClock,
    (next, currentMs) => next === formatCueClock(currentMs),
  );
  const timeDrafts = { startMs: startDraft, endMs: endDraft };
  const rowRef = useRef<HTMLLIElement | null>(null);
  useEffect(() => {
    if (selected) rowRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [selected]);

  const commitText = () => {
    if (disabled) return;
    if (normalizeCaptionText(textDraft.value) === cue.text) {
      if (textDraft.reset()) setError(null);
      return;
    }
    if (textDraft.isConflicted()) {
      setError(t('captions.cue.changedExternally'));
      return;
    }
    const problem = onChange({ ...cue, text: textDraft.value });
    setError(problem);
    if (!problem) textDraft.clearBase();
  };
  const commitTime = (edge: 'startMs' | 'endMs') => {
    if (disabled) return;
    const field = timeDrafts[edge];
    if (field.value === field.shown) {
      if (field.reset()) setError(null);
      return;
    }
    if (field.isConflicted()) {
      setError(t('captions.cue.changedExternally'));
      return;
    }
    const seconds = parseClock(field.value);
    if (seconds === null) {
      setError(t('captions.cue.badTime'));
      field.reset();
      return;
    }
    const ms = Math.round(seconds * 1000);
    if (ms === cue[edge]) {
      if (field.reset()) setError(null);
      return;
    }
    const problem = onChange({ ...cue, [edge]: ms });
    setError(problem);
    if (problem) field.reset();
    else field.settle(formatCueClock(ms));
  };
  const commitSpeaker = () => {
    if (disabled) return;
    const speaker = normalizeSpeaker(speakerDraft.value);
    if (speaker === cue.speaker) {
      if (speakerDraft.reset()) setError(null);
      return;
    }
    if (speakerDraft.isConflicted()) {
      setError(t('captions.cue.changedExternally'));
      return;
    }
    const problem = onChange({ ...cue, speaker });
    setError(problem);
    if (!problem) speakerDraft.clearBase();
  };

  const subtitleIndex = String(index + 1);
  // Follows the text while it is written, before it is saved.
  const draft = { ...cue, text: textDraft.value };
  const fast = isTooFast(draft);
  const speed = Math.round(readingSpeed(draft));
  return (
    <li
      ref={rowRef}
      className="kator-cue"
      data-current={current ? 'true' : undefined}
      data-selected={selected ? 'true' : undefined}
      data-locked={rowLocked ? 'true' : undefined}
      onFocus={() => {
        if (!selected) onSelect(cue);
      }}
    >
      <button
        type="button"
        className="kator-cue__number kator-num"
        aria-label={t('captions.goToSubtitle', { index: subtitleIndex })}
        title={t('captions.goToTitle')}
        onClick={() => onSelect(cue)}
      >
        {index + 1}
      </button>
      <IconButton
        className="kator-cue__play"
        aria-label={
          playing
            ? t('captions.cue.stopAria', { index: subtitleIndex })
            : t('captions.cue.playAria', { index: subtitleIndex })
        }
        title={playing ? t('captions.stopTitle') : t('captions.playLineTitle')}
        onClick={() => onPlay(cue)}
      >
        {playing ? <StopIcon size={12} /> : <PlayIcon size={12} />}
      </IconButton>
      {(['startMs', 'endMs'] as const).map((edge) => {
        const field = timeDrafts[edge];
        return (
          <input
            key={edge}
            className={`kator-cue__time kator-cue__time--${edge === 'startMs' ? 'start' : 'end'} kator-num`}
            aria-label={t(edge === 'startMs' ? 'captions.cue.startAria' : 'captions.cue.endAria', {
              index: subtitleIndex,
            })}
            value={field.value}
            disabled={disabled}
            onChange={(event) => {
              if (field.change(event.target.value)) setError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                if (field.isConflicted()) {
                  event.preventDefault();
                  setError(t('captions.cue.changedExternally'));
                } else {
                  event.currentTarget.blur();
                }
              } else if (event.key === 'Escape') {
                event.stopPropagation();
                field.reset();
                setError(null);
              }
            }}
            onBlur={() => commitTime(edge)}
          />
        );
      })}
      <span
        className="kator-cue__speaker"
        style={
          color
            ? ({ '--kator-cue-speaker': `var(--kator-speaker-${String(color)})` } as CSSProperties)
            : undefined
        }
        title={cue.speaker}
      >
        <span className="kator-cue__dot" data-set={color ? 'true' : undefined} aria-hidden="true" />
        <input
          data-field="speaker"
          aria-label={t('captions.cue.speakerAria', { index: subtitleIndex })}
          placeholder={t('captions.cue.speakerPlaceholder')}
          list={speakersId}
          maxLength={MAX_SPEAKER_CHARS}
          value={speakerDraft.value}
          disabled={disabled}
          onChange={(event) => {
            if (speakerDraft.change(event.target.value)) setError(null);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              if (speakerDraft.isConflicted()) {
                event.preventDefault();
                setError(t('captions.cue.changedExternally'));
              } else {
                focusNextLine(event.currentTarget, 'speaker');
              }
            } else if (event.key === 'Escape') {
              event.stopPropagation();
              speakerDraft.reset();
              setError(null);
            }
          }}
          onBlur={commitSpeaker}
        />
      </span>
      <textarea
        className="kator-cue__text"
        data-field="text"
        aria-label={t('captions.cue.textAria', { index: subtitleIndex })}
        rows={Math.min(4, Math.max(1, textDraft.value.split('\n').length))}
        value={textDraft.value}
        disabled={disabled}
        onChange={(event) => {
          if (textDraft.change(event.target.value)) setError(null);
        }}
        onBlur={commitText}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            const problem = captionTextProblem(textDraft.value);
            if (textDraft.isConflicted()) {
              setError(t('captions.cue.changedExternally'));
            } else if (problem) {
              setError(problem);
            } else {
              focusNextLine(event.currentTarget, 'text');
            }
          } else if (event.key === 'Escape') {
            event.stopPropagation();
            textDraft.reset();
            setError(null);
          }
        }}
      />
      <span
        className="kator-cue__speed kator-num"
        data-fast={fast ? 'true' : undefined}
        title={
          rowLocked
            ? t('captions.cue.lockedTitle')
            : fast
              ? t('captions.cue.tooFastTitle', { speed, max: MAX_LETTERS_PER_SECOND })
              : t('captions.cue.speedTitle', { speed })
        }
      >
        {rowLocked ? (
          <>
            <LockIcon size={12} aria-hidden="true" />
            <span className="kator-sr-only">{t('captions.cue.lockedSr')}</span>
          </>
        ) : null}
        {fast ? <AlertTriangleIcon size={12} /> : null}
        {speed}/s
        {fast ? <span className="kator-sr-only">{t('captions.cue.tooFastSr')}</span> : null}
      </span>
      <IconButton
        className="kator-cue__delete"
        aria-label={t('captions.cue.deleteAria', { index: subtitleIndex })}
        title={rowLocked ? t('captions.cue.lockedTitle') : t('captions.cue.deleteTitle')}
        disabled={disabled}
        onClick={() => {
          if (!disabled) onRemove(cue.clipId);
        }}
      >
        <TrashIcon size={16} />
      </IconButton>
      {error ? (
        <InlineError className="kator-cue__note">{error}</InlineError>
      ) : overlaps ? (
        <Notice className="kator-cue__note" tone="warning">
          {t('captions.cue.overlapNotice')}
        </Notice>
      ) : null}
    </li>
  );
});

/** A subtitle being written. It outlives the panel, so switching tabs does not lose the text. */
export interface NewLineDraft {
  readonly projectId: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
}

export type TranslateCaptionsFn = (
  input: {
    readonly targetLanguage: 'km' | 'en';
    readonly cues: readonly {
      readonly id: string;
      readonly startMs: number;
      readonly endMs: number;
      readonly text: string;
    }[];
  },
  signal?: AbortSignal,
) => Promise<{
  readonly targetLanguage: 'km' | 'en';
  readonly model: string;
  readonly cues: readonly { readonly id: string; readonly text: string }[];
}>;

function defaultTranslateTarget(cues: readonly CaptionCue[]): 'km' | 'en' {
  let khmer = 0;
  let latin = 0;
  for (const cue of cues) {
    for (const ch of cue.text) {
      const cp = ch.codePointAt(0)!;
      if (cp >= 0x1780 && cp <= 0x17ff) khmer += 1;
      else if ((cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a)) latin += 1;
    }
  }
  const total = khmer + latin;
  return total > 0 && khmer / total >= 0.25 ? 'en' : 'km';
}

export interface CaptionsPanelProps {
  readonly project: WorkspaceProjectView;
  readonly playheadSeconds: number;
  /** End of the last video or sound clip. */
  readonly mediaEndSeconds: number;
  readonly selectedClipIds: readonly string[];
  readonly disabled: boolean;
  readonly onSeekSeconds: (seconds: number) => void;
  readonly onSelectClip: (clipId: string) => void;
  readonly onPlayLine: (cue: CaptionCue) => void;
  /** The line being played on its own, if any. */
  readonly playingClipId?: string | undefined;
  /** Shown as a wide table rather than a side list. */
  readonly table?: boolean | undefined;
  readonly newLineRef?: RefObject<NewLineDraft | null> | undefined;
  readonly onDraft: (draft: WorkspaceDraft | null) => void;
  readonly onSubmitEdit: (plan: PlannedEdit, options?: SubmitEditOptions) => Promise<unknown>;
  readonly onTranslate?: TranslateCaptionsFn | undefined;
  readonly translationModelLabel?: string | undefined;
}

/** Subtitles as a list to write, time, style, import and save. */
export function CaptionsPanel({
  project,
  playheadSeconds,
  mediaEndSeconds,
  selectedClipIds,
  disabled,
  onSeekSeconds,
  onSelectClip,
  onPlayLine,
  playingClipId,
  table = false,
  newLineRef,
  onDraft,
  onSubmitEdit,
  onTranslate,
  translationModelLabel,
}: CaptionsPanelProps) {
  const { t, tPlural } = useI18n();
  const cues = useMemo(() => captionCuesOf(project), [project]);
  const track = captionTrackOf(project);
  const style = track?.captionStyle ?? DEFAULT_CAPTION_STYLE;
  const [styleOpen, setStyleOpen] = useState(!table);
  useEffect(() => {
    setStyleOpen(!table);
  }, [table]);
  const locked = disabled || Boolean(track?.locked);
  const lockedCueIds = useMemo(
    () =>
      new Set(project.clips.filter((clip) => clip.caption && clip.locked).map((clip) => clip.id)),
    [project.clips],
  );
  const hasLockedCues = !track?.locked && cues.some((cue) => lockedCueIds.has(cue.clipId));
  const [adding, setAdding] = useState<NewLineDraft | null>(() =>
    newLineRef?.current?.projectId === project.projectId ? newLineRef.current : null,
  );
  useEffect(() => {
    if (newLineRef) newLineRef.current = adding;
  }, [adding, newLineRef]);
  const [filter, setFilter] = useState<LineFilter>('all');
  const [find, setFind] = useState<string | null>(null);
  const [replacement, setReplacement] = useState('');
  const speakersId = useId();
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeTone, setNoticeTone] = useState<'warning' | 'info'>('warning');
  const [translatingRequest, setTranslatingRequest] = useState<{
    readonly count: number;
    readonly language: string;
    readonly model: string;
  } | null>(null);
  const translating = translatingRequest !== null;
  const translateAbortRef = useRef<AbortController | null>(null);
  useEffect(() => () => translateAbortRef.current?.abort(), []);
  const [replaced, setReplaced] = useState<string | null>(null);
  const [incoming, setIncoming] = useState<{ name: string; parsed: SrtParseResult } | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const playheadMs = playheadSeconds * 1000;

  const send = (plan: EditPlan): string | null => {
    if (!plan.ok) return plan.reason === 'No change.' ? null : plan.reason;
    void onSubmitEdit(plan);
    return null;
  };

  // Stable handlers, so moving the playhead does not redraw every row.
  const latest = useRef({ project, send, onSeekSeconds, onSelectClip, onPlayLine });
  latest.current = { project, send, onSeekSeconds, onSelectClip, onPlayLine };
  const [handlers] = useState(() => ({
    select: (cue: CaptionCue) => {
      latest.current.onSelectClip(cue.clipId);
      latest.current.onSeekSeconds(cue.startMs / 1000);
    },
    play: (cue: CaptionCue) => latest.current.onPlayLine(cue),
    change: (cue: CaptionCue) => latest.current.send(planSetCaption(latest.current.project, cue)),
    remove: (clipId: string) => {
      const current = latest.current.project;
      const target = current.clips.find((clip) => clip.id === clipId);
      if (disabled || target?.locked || captionTrackOf(current)?.locked) return;
      latest.current.send({
        ok: true,
        commands: [{ kind: 'removeClip', clipId }],
        preview: { start: 0, length: 0 },
        summary: 'Delete subtitle',
      });
    },
  }));

  const selectedLines = cues.filter((c) => selectedClipIds.includes(c.clipId));
  const [scope, setScope] = useState<'all' | 'selected'>('selected');
  const scopedLines = scope === 'selected' && selectedLines.length ? selectedLines : cues;
  const unlockedScoped = scopedLines.filter((c) => !lockedCueIds.has(c.clipId));
  const missing = unlockedScoped.filter((c) => !c.originalText && !c.translatedText);
  const lines = missing.length ? missing : unlockedScoped.filter((c) => c.translatedText);
  const hasTranslated = cues.some((c) => c.originalText);
  const hasOriginal = cues.some((c) => c.translatedText);
  const version = hasTranslated && hasOriginal ? null : hasTranslated ? 'translated' : 'original';
  const originalVersionBlockedByLock =
    locked || cues.some((c) => c.originalText && lockedCueIds.has(c.clipId));
  const translatedVersionBlockedByLock =
    locked || cues.some((c) => c.translatedText && lockedCueIds.has(c.clipId));
  const rowDraftsRef = useRef<Map<string, SavedCueDraft>>(new Map());
  const [, setDraftVersion] = useState(0);
  const bumpDraftVersion = useMemo(() => () => setDraftVersion((v) => v + 1), []);
  useEffect(() => {
    rowDraftsRef.current.clear();
    setDraftVersion((v) => v + 1);
  }, [project.projectId]);
  useEffect(() => {
    const liveIds = new Set(cues.map((c) => c.clipId));
    let removed = false;
    for (const id of rowDraftsRef.current.keys()) {
      if (!liveIds.has(id)) {
        rowDraftsRef.current.delete(id);
        removed = true;
      }
    }
    if (removed) setDraftVersion((v) => v + 1);
  }, [cues]);
  const originalVersionBlockedByConflict = cues.some(
    (c) => c.originalText && c.originalText !== c.text && isCueTextConflicted(rowDraftsRef, c),
  );
  const translatedVersionBlockedByConflict = cues.some(
    (c) => c.translatedText && c.translatedText !== c.text && isCueTextConflicted(rowDraftsRef, c),
  );
  const originalVersionBlocked = originalVersionBlockedByLock || originalVersionBlockedByConflict;
  const translatedVersionBlocked =
    translatedVersionBlockedByLock || translatedVersionBlockedByConflict;
  function switchVersion(next: 'original' | 'translated') {
    if (locked || next === version || translating || translation) return;
    if (next === 'original' ? originalVersionBlockedByLock : translatedVersionBlockedByLock) {
      setNoticeTone('warning');
      setNotice(
        t(
          next === 'original'
            ? 'captions.versionLockedOriginal'
            : 'captions.versionLockedTranslated',
        ),
      );
      return;
    }
    if (
      next === 'original'
        ? cues.some(
            (c) =>
              c.originalText && c.originalText !== c.text && isCueTextConflicted(rowDraftsRef, c),
          )
        : cues.some(
            (c) =>
              c.translatedText &&
              c.translatedText !== c.text &&
              isCueTextConflicted(rowDraftsRef, c),
          )
    ) {
      setNoticeTone('warning');
      setNotice(
        t(
          next === 'original'
            ? 'captions.versionConflictedOriginal'
            : 'captions.versionConflictedTranslated',
        ),
      );
      return;
    }
    const updated = cues.map((c) => {
      if (next === 'original' && c.originalText) {
        const { originalText, ...rest } = c;
        return { ...rest, text: originalText, translatedText: c.text };
      }
      if (next === 'translated' && c.translatedText) {
        const { translatedText, ...rest } = c;
        return { ...rest, text: translatedText, originalText: c.text };
      }
      return c;
    });
    const problem = send(
      planReplaceCaptionCues(
        project,
        updated,
        next === 'original' ? 'Show original subtitles' : 'Show translated subtitles',
      ),
    );
    setNoticeTone('warning');
    setNotice(problem);
  }
  const targetLang = defaultTranslateTarget(lines);
  const [translation, setTranslation] = useState<{
    revision: string;
    projectId: string;
    language: string;
    model: string;
    byId: Map<string, string>;
  } | null>(null);
  const applyTokenRef = useRef<object | null>(null);
  const [applyingTranslation, setApplyingTranslation] = useState(false);
  useEffect(
    () => () => {
      applyTokenRef.current = null;
    },
    [],
  );
  useEffect(() => {
    translateAbortRef.current?.abort();
    translateAbortRef.current = null;
    applyTokenRef.current = null;
    setTranslatingRequest(null);
    setApplyingTranslation(false);
    setTranslation(null);
  }, [project.projectId]);
  const stale =
    translation &&
    (translation.revision !== project.revision || translation.projectId !== project.projectId);
  const lockedInPreview = Boolean(
    translation &&
    project.clips.some((clip) => clip.caption && clip.locked && translation.byId.has(clip.id)),
  );
  const conflictedInPreview = Boolean(
    translation &&
    cues.some((c) => translation.byId.has(c.clipId) && isCueTextConflicted(rowDraftsRef, c)),
  );
  async function applyTranslation() {
    if (!translation || stale || locked || lockedInPreview || applyTokenRef.current !== null) {
      return;
    }
    const current = translation;
    if (cues.some((c) => current.byId.has(c.clipId) && isCueTextConflicted(rowDraftsRef, c))) {
      setNoticeTone('warning');
      setNotice(t('captions.staleTranslationConflicted'));
      return;
    }
    let appliedCount = 0;
    const next = cues.map((c) => {
      if (lockedCueIds.has(c.clipId)) return c;
      const text = current.byId.get(c.clipId);
      if (!text) return c;
      appliedCount += 1;
      return {
        clipId: c.clipId,
        startMs: c.startMs,
        endMs: c.endMs,
        ...(c.speaker ? { speaker: c.speaker } : {}),
        originalText: c.text,
        text,
      };
    });
    if (appliedCount === 0) {
      setNoticeTone('warning');
      setNotice(t('captions.staleTranslation'));
      return;
    }
    const plan = planReplaceCaptionCues(
      project,
      next,
      'Translate subtitles to ' + current.language,
    );
    if (!plan.ok) {
      setNoticeTone('warning');
      setNotice(plan.reason === 'No change.' ? null : plan.reason);
      return;
    }
    const op = {};
    applyTokenRef.current = op;
    setApplyingTranslation(true);
    setNotice(null);
    try {
      await onSubmitEdit(plan, { waitForCommit: true });
      if (applyTokenRef.current !== op) return;
      setNoticeTone('info');
      setNotice(
        t('captions.translatedDone', {
          count: appliedCount,
          language: current.language,
          model: current.model,
        }),
      );
      setTranslation(null);
    } catch (err) {
      if (applyTokenRef.current !== op) return;
      setNoticeTone('warning');
      setNotice(err instanceof Error ? err.message.replace(/^[A-Z_]+:\s*/, '') : String(err));
    } finally {
      if (applyTokenRef.current === op) {
        applyTokenRef.current = null;
        setApplyingTranslation(false);
      }
    }
  }
  const targetLangName = t(targetLang === 'km' ? 'captions.language.km' : 'captions.language.en');

  async function translateAll() {
    if (!onTranslate || cues.length === 0 || translating) return;
    const requestLines = lines;
    const requestRevision = project.revision;
    const requestProjectId = project.projectId;
    const requestLanguage = targetLangName;
    const requestModel = translationModelLabel || 'AI';
    const controller = new AbortController();
    translateAbortRef.current = controller;
    setNotice(null);
    setTranslatingRequest({
      count: requestLines.length,
      language: requestLanguage,
      model: requestModel,
    });
    try {
      const result = await onTranslate(
        {
          targetLanguage: targetLang,
          cues: requestLines.map((cue) => ({
            id: cue.clipId,
            startMs: cue.startMs,
            endMs: cue.endMs,
            text: cue.text,
          })),
        },
        controller.signal,
      );
      if (controller.signal.aborted || translateAbortRef.current !== controller) return;
      const byId = new Map(result.cues.map((item) => [item.id, item.text]));
      if (
        byId.size !== requestLines.length ||
        result.cues.length !== requestLines.length ||
        requestLines.some((c) => !byId.get(c.clipId)?.trim())
      )
        throw new Error(t('captions.incompleteTranslation'));
      setTranslation({
        revision: requestRevision,
        projectId: requestProjectId,
        language: requestLanguage,
        model: result.model || requestModel,
        byId,
      });
    } catch (err) {
      if (controller.signal.aborted || translateAbortRef.current !== controller) return;
      setNoticeTone('warning');
      setNotice(
        t('captions.translateFailed', {
          reason: err instanceof Error ? err.message : 'Unknown error',
        }),
      );
    } finally {
      if (translateAbortRef.current === controller) {
        translateAbortRef.current = null;
        setTranslatingRequest(null);
      }
    }
  }

  function startAdding() {
    setNoticeTone('warning');
    setNotice(null);
    const span = newCaptionSpan(cues, playheadMs);
    if (!span) {
      setNotice(t('captions.noRoom'));
      return;
    }
    setAdding({ ...span, projectId: project.projectId, text: '' });
  }

  function saveNew() {
    if (!adding) return;
    if (!normalizeCaptionText(adding.text)) {
      setAdding(null);
      return;
    }
    const problem = send(planSetCaption(project, adding));
    setNotice(problem);
    if (!problem) setAdding(null);
  }

  async function readFile(file: File) {
    setNotice(null);
    if (file.size > 5 * 1024 * 1024) {
      setNotice(t('captions.fileTooLarge'));
      return;
    }
    const text = decodeSubtitleFile(new Uint8Array(await file.arrayBuffer()));
    if (text === null) {
      setNotice(t('captions.fileNotUtf8'));
      return;
    }
    const parsed = parseSrt(text);
    if (parsed.cues.length === 0) {
      setNotice(t('captions.noCuesFound'));
      return;
    }
    if (cues.length > 0) {
      setIncoming({ name: file.name, parsed });
      return;
    }
    replaceWith(parsed);
  }

  function replaceWith(parsed: SrtParseResult) {
    const problem = send(planReplaceCaptions(project, parsed.cues));
    setIncoming(null);
    setNotice(problem ?? (parsed.warnings.length ? parsed.warnings.join(' ') : null));
  }

  function saveSrt() {
    const url = URL.createObjectURL(
      new Blob([formatSrt(cues)], { type: 'application/x-subrip;charset=utf-8' }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = `${project.projectName.replace(/[\\/:*?"<>|]/g, '-')}.srt`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  const commitStyle = (next: CaptionStyle) => {
    setNotice(send(planCaptionStyle(project, next)));
    onDraft(null);
  };
  const draftStyle = (next: CaptionStyle) => onDraft({ kind: 'captionStyle', style: next });
  const colors = useMemo(() => speakerColors(cues), [cues]);
  const leftovers = useMemo(() => scriptLeftovers(project, cues), [project, cues]);
  const filters: readonly { readonly id: LineFilter; readonly label: string }[] = [
    { id: 'all', label: tPlural('captions.filterAll', cues.length) },
    { id: 'fast', label: t('captions.filterFast', { count: leftovers.fast.size }) },
    {
      id: 'untranslated',
      label: t('captions.filterUntranslated', { count: leftovers.untranslated.size }),
    },
    { id: 'unvoiced', label: t('captions.filterUnvoiced', { count: leftovers.unvoiced.size }) },
  ];
  // Once the last flagged line is fixed, the whole script comes back.
  const activeFilter = filter !== 'all' && leftovers[filter].size > 0 ? filter : 'all';
  const matches = find?.trim() ? cues.reduce((sum, cue) => sum + countMatches(cue, find), 0) : 0;
  const replaceBlockedByLock = Boolean(
    find?.trim() && cues.some((cue) => lockedCueIds.has(cue.clipId) && countMatches(cue, find) > 0),
  );
  const replaceBlockedByConflict = Boolean(
    find?.trim() &&
    cues.some((cue) => isCueTextConflicted(rowDraftsRef, cue) && countMatches(cue, find) > 0),
  );
  const shown = cues
    .map((cue, index) => ({ cue, index }))
    .filter(
      ({ cue }) =>
        (activeFilter === 'all' || leftovers[activeFilter].has(cue.clipId)) &&
        (!find?.trim() || countMatches(cue, find) > 0),
    );
  const closeFind = () => {
    setFind(null);
    setReplacement('');
  };
  const late = cues.filter((cue) => cue.startMs / 1000 >= mediaEndSeconds).length;
  const addingProblem = adding?.text.trim() ? captionTextProblem(adding.text) : null;
  const [contrastPreset, setContrastPreset] = useState<CaptionStyle['preset'] | null>(null);
  const currentContrast = captionCardContrast(style);
  const pendingCandidate =
    contrastPreset && contrastPreset !== style.preset
      ? {
          preset: contrastPreset,
          contrast: captionCardContrast({ ...style, preset: contrastPreset }),
        }
      : null;
  const contrastWarning =
    pendingCandidate?.contrast && pendingCandidate.contrast.ratio < MIN_CAPTION_CARD_CONTRAST
      ? {
          preset: pendingCandidate.preset,
          inkRgb: pendingCandidate.contrast.inkRgb,
          suggestedInk: pendingCandidate.contrast.suggestedInk,
          ratio: pendingCandidate.contrast.ratio.toFixed(1),
        }
      : currentContrast && currentContrast.ratio < MIN_CAPTION_CARD_CONTRAST
        ? {
            preset: style.preset,
            inkRgb: currentContrast.inkRgb,
            suggestedInk: currentContrast.suggestedInk,
            ratio: currentContrast.ratio.toFixed(1),
          }
        : null;

  return (
    <div className="kator-captions" data-table={table ? 'true' : undefined}>
      <div className="kator-captions__bar">
        <Button size="sm" variant="primary" disabled={locked} onClick={startAdding}>
          <PlusIcon size={16} />
          <span>{t('captions.addAtPlayhead')}</span>
        </Button>
        {cues.length > 0 ? (
          <div className="kator-script-bar" role="group" aria-label={t('captions.showLinesAria')}>
            {filters
              .filter(({ id }) => id === 'all' || leftovers[id].size > 0)
              .map(({ id, label }) => (
                <ToggleButton
                  key={id}
                  variant="ghost"
                  pressed={activeFilter === id}
                  onPressedChange={() => setFilter(id)}
                >
                  <span>{label}</span>
                </ToggleButton>
              ))}
          </div>
        ) : null}
        <span className="kator-modal__spacer" />
        <div className="kator-captions__bar-actions">
          {cues.length > 0 ? (
            <>
              {onTranslate && lines.length > 0 ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={locked || translating || !!translation}
                  data-agent-confirm="Send subtitle text to the chosen provider for translation review"
                  title={
                    translationModelLabel
                      ? t('captions.translateTitle', { model: translationModelLabel })
                      : t('captions.translateUnavailableTitle')
                  }
                  onClick={() => void translateAll()}
                >
                  <TranslateIcon size={16} />
                  <span>
                    {t(
                      targetLang === 'km'
                        ? 'captions.translateToKhmer'
                        : 'captions.translateToEnglish',
                    )}
                  </span>
                </Button>
              ) : null}
              <ToggleButton
                variant="ghost"
                pressed={styleOpen}
                aria-expanded={styleOpen}
                aria-label={t('captions.style')}
                title={t('captions.style')}
                onPressedChange={setStyleOpen}
              >
                <SlidersIcon size={16} />
                <span>{t('captions.style')}</span>
              </ToggleButton>
              <ToggleButton
                variant="ghost"
                pressed={find !== null}
                aria-label={t('captions.findReplace')}
                title={t('captions.findReplace')}
                onPressedChange={(open) => {
                  setReplaced(null);
                  if (open) setFind('');
                  else closeFind();
                }}
              >
                <SearchIcon size={16} />
              </ToggleButton>
            </>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            disabled={locked || (cues.length > 0 && hasLockedCues)}
            title={
              hasLockedCues && !locked ? t('captions.replaceLocked') : t('captions.importSrtTitle')
            }
            onClick={() => fileRef.current?.click()}
          >
            <FolderOpenIcon size={16} />
            <span>{t('captions.importBtn')}</span>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={cues.length === 0}
            title={t('captions.exportSrtTitle')}
            onClick={saveSrt}
          >
            <DownloadIcon size={16} />
            <span>{t('captions.saveBtn')}</span>
          </Button>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept=".srt,application/x-subrip,text/plain"
          hidden
          aria-label={t('captions.subtitleFileAria')}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void readFile(file);
          }}
        />
      </div>

      {incoming ? (
        <div
          className="kator-captions__confirm"
          role="alertdialog"
          aria-label={t('captions.replaceDialogAria')}
        >
          <p>
            {tPlural('captions.replacePrompt', cues.length, {
              current: cues.length,
              incoming: incoming.parsed.cues.length,
              name: incoming.name,
            })}
          </p>
          <div className="kator-row">
            <Button size="sm" variant="primary" onClick={() => replaceWith(incoming.parsed)}>
              {t('captions.replaceBtn')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setIncoming(null)}>
              {t('captions.keepMineBtn')}
            </Button>
          </div>
        </div>
      ) : null}
      {(hasOriginal || hasTranslated) && (
        <div data-agent-confirm="Change the subtitle version in the project">
          <Segmented<'original' | 'translated'>
            ariaLabel={t('captions.version')}
            value={version}
            options={[
              {
                value: 'original',
                label: t('captions.original'),
                disabled: originalVersionBlocked,
                ...(originalVersionBlockedByLock && !locked
                  ? { title: t('captions.versionLockedOriginal') }
                  : originalVersionBlockedByConflict && !locked
                    ? { title: t('captions.versionConflictedOriginal') }
                    : {}),
              },
              {
                value: 'translated',
                label: t('captions.translated'),
                disabled: translatedVersionBlocked,
                ...(translatedVersionBlockedByLock && !locked
                  ? { title: t('captions.versionLockedTranslated') }
                  : translatedVersionBlockedByConflict && !locked
                    ? { title: t('captions.versionConflictedTranslated') }
                    : {}),
              },
            ]}
            disabled={locked || translating || !!translation}
            onChange={switchVersion}
          />
        </div>
      )}
      {onTranslate && lines.length > 0 && !translating && !translation && (
        <div className="kator-row">
          {selectedLines.length > 0 && selectedLines.length < cues.length && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setScope(scope === 'all' ? 'selected' : 'all')}
            >
              {t(scope === 'all' ? 'captions.useSelection' : 'captions.useAll')}
            </Button>
          )}
          <span className="kator-muted">
            {t('captions.sendScope', { count: lines.length, model: translationModelLabel || 'AI' })}
          </span>
        </div>
      )}
      {translation && (
        <div className="kator-captions__confirm">
          {stale ? (
            <Notice tone="warning">{t('captions.staleTranslation')}</Notice>
          ) : lockedInPreview ? (
            <Notice tone="warning">{t('captions.staleTranslationLocked')}</Notice>
          ) : conflictedInPreview ? (
            <Notice tone="warning">{t('captions.staleTranslationConflicted')}</Notice>
          ) : (
            <div className="kator-translation-review">
              {cues
                .filter((c) => translation.byId.has(c.clipId))
                .map((c) => (
                  <div key={c.clipId}>
                    <span className="kator-muted">{c.text}</span>
                    <div>{translation.byId.get(c.clipId)}</div>
                  </div>
                ))}
            </div>
          )}
          <div className="kator-row">
            <Button
              size="sm"
              variant="primary"
              disabled={
                locked || !!stale || lockedInPreview || conflictedInPreview || applyingTranslation
              }
              data-agent-confirm="Apply reviewed translations to subtitles"
              onClick={() => void applyTranslation()}
            >
              {t('captions.applyTranslation')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={applyingTranslation}
              onClick={() => setTranslation(null)}
            >
              {t('captions.keepMineBtn')}
            </Button>
          </div>
        </div>
      )}
      {translatingRequest ? (
        <Notice tone="info">
          <span>
            {t('captions.translating', {
              count: translatingRequest.count,
              language: translatingRequest.language,
              model: translatingRequest.model,
            })}
          </span>{' '}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              translateAbortRef.current?.abort();
              translateAbortRef.current = null;
              setTranslatingRequest(null);
            }}
          >
            {t('captions.translatingCancel')}
          </Button>
        </Notice>
      ) : null}
      {notice ? <Notice tone={noticeTone}>{notice}</Notice> : null}
      {late > 0 && mediaEndSeconds > 0 ? (
        <Notice tone="warning">{tPlural('captions.lateWarning', late)}</Notice>
      ) : null}

      {adding ? (
        <div className="kator-cue kator-cue--new">
          <div className="kator-cue__head kator-num kator-muted">
            {formatClock(adding.startMs / 1000, 2)} – {formatClock(adding.endMs / 1000, 2)}
          </div>
          <textarea
            className="kator-cue__text"
            aria-label={t('captions.newTextAria')}
            placeholder={t('captions.newPlaceholder')}
            autoFocus
            rows={2}
            value={adding.text}
            onChange={(event) => setAdding({ ...adding, text: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                saveNew();
              } else if (event.key === 'Escape') {
                event.stopPropagation();
                setAdding(null);
              }
            }}
          />
          {addingProblem ? <InlineError>{addingProblem}</InlineError> : null}
          <div className="kator-row">
            <Button
              size="sm"
              variant="primary"
              disabled={!adding.text.trim() || addingProblem !== null}
              onClick={saveNew}
            >
              {t('captions.addSubtitleBtn')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setAdding(null)}>
              {t('captions.cancelBtn')}
            </Button>
          </div>
        </div>
      ) : null}

      {cues.length === 0 && !adding ? (
        <EmptyState title={t('captions.emptyTitle')} description={t('captions.emptyFullDesc')} />
      ) : null}

      {cues.length > 0 ? (
        <>
          {find !== null ? (
            <form
              className="kator-script-find"
              role="search"
              aria-label={t('captions.findReplace')}
              onSubmit={(event) => {
                event.preventDefault();
                if (replaceBlockedByLock) return;
                if (
                  find?.trim() &&
                  cues.some(
                    (cue) => isCueTextConflicted(rowDraftsRef, cue) && countMatches(cue, find) > 0,
                  )
                ) {
                  setNoticeTone('warning');
                  setNotice(t('captions.replaceConflictedMatches'));
                  return;
                }
                const problem = send(planReplaceText(project, find, replacement));
                setNoticeTone('warning');
                setNotice(problem);
                if (problem) return;
                setReplaced(tPlural('captions.replaced', matches));
                closeFind();
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Escape') return;
                event.stopPropagation();
                closeFind();
              }}
            >
              <Input
                size="sm"
                ariaLabel={t('captions.findLabel')}
                placeholder={t('captions.findLabel')}
                autoFocus
                value={find}
                onValueChange={setFind}
              />
              <Input
                size="sm"
                ariaLabel={t('captions.replaceWithLabel')}
                placeholder={t('captions.replaceWithLabel')}
                value={replacement}
                disabled={locked}
                onValueChange={setReplacement}
              />
              <Button
                size="sm"
                type="submit"
                disabled={
                  locked || matches === 0 || replaceBlockedByLock || replaceBlockedByConflict
                }
                title={
                  replaceBlockedByLock && !locked
                    ? t('captions.replaceLockedMatches')
                    : replaceBlockedByConflict && !locked
                      ? t('captions.replaceConflictedMatches')
                      : undefined
                }
              >
                {t('captions.replaceMatchesBtn', { count: matches })}
              </Button>
            </form>
          ) : null}
          {find !== null && replaceBlockedByLock && !locked ? (
            <p className="kator-inspector-hint" role="status">
              {t('captions.replaceLockedMatches')}
            </p>
          ) : find !== null && replaceBlockedByConflict && !locked ? (
            <p className="kator-inspector-hint" role="status">
              {t('captions.replaceConflictedMatches')}
            </p>
          ) : null}
          {replaced ? (
            <p className="kator-inspector-hint" role="status">
              {replaced}
            </p>
          ) : null}
          {styleOpen ? (
            <div className="kator-captions__style" role="region" aria-label={t('captions.style')}>
              <div
                className="kator-captions__presets"
                role="group"
                aria-label={t('captions.bgAria')}
              >
                {CAPTION_PRESETS.map((preset) => (
                  <ToggleButton
                    key={preset}
                    variant="ghost"
                    className="kator-captions__preset-btn"
                    pressed={style.preset === preset}
                    disabled={locked}
                    onPressedChange={() => {
                      if (style.preset === preset) return;
                      const check = captionCardContrast({ ...style, preset });
                      if (check && check.ratio < MIN_CAPTION_CARD_CONTRAST) {
                        setContrastPreset(preset);
                        return;
                      }
                      setContrastPreset(null);
                      commitStyle({ ...style, preset });
                    }}
                  >
                    <span
                      className="kator-captions__preset-chip"
                      data-preset={preset}
                      aria-hidden="true"
                    >
                      កA
                    </span>
                    <span>{t(`captions.preset.${preset}`)}</span>
                  </ToggleButton>
                ))}
              </div>
              <RangeField
                label={t('captions.size')}
                value={style.size}
                min={3}
                max={12}
                step={0.5}
                unit="%"
                disabled={locked}
                onChange={(size) => draftStyle({ ...style, size })}
                onCommit={(size) => commitStyle({ ...style, size })}
              />
              <RangeField
                label={t('captions.height')}
                value={style.bottom}
                min={2}
                max={90}
                step={1}
                unit="%"
                disabled={locked}
                onChange={(bottom) => draftStyle({ ...style, bottom })}
                onCommit={(bottom) => commitStyle({ ...style, bottom })}
              />
              <ColorSwatches
                label={t('captions.colorLabel')}
                ariaLabel={t('captions.colorAria')}
                value={style.color}
                disabled={locked}
                onChange={(color) => {
                  setContrastPreset(null);
                  commitStyle({ ...style, color });
                }}
              />
              {contrastWarning ? (
                <Notice tone="warning">
                  <span>
                    {t('captions.lowContrastWarning', {
                      color: `#${contrastWarning.inkRgb}`,
                      preset: t(`captions.preset.${contrastWarning.preset}`),
                      ratio: contrastWarning.ratio,
                    })}
                  </span>{' '}
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={locked}
                    onClick={() => {
                      setContrastPreset(null);
                      commitStyle({
                        ...style,
                        preset: contrastWarning.preset,
                        color: contrastWarning.suggestedInk,
                      });
                    }}
                  >
                    {t('captions.useReadableColor', { color: `#${contrastWarning.suggestedInk}` })}
                  </Button>
                </Notice>
              ) : null}
            </div>
          ) : null}
          {table ? (
            <div className="kator-cue kator-cue--header" aria-hidden="true">
              <span className="kator-cue__number">#</span>
              <span className="kator-cue__time--start">{t('captions.header.start')}</span>
              <span className="kator-cue__time--end">{t('captions.header.end')}</span>
              <span className="kator-cue__speaker">{t('captions.header.speaker')}</span>
              <span className="kator-cue__text">{t('captions.header.text')}</span>
              <span className="kator-cue__speed">{t('captions.header.speed')}</span>
            </div>
          ) : null}
          <datalist id={speakersId}>
            {[...colors.keys()].map((speaker) => (
              <option key={speaker} value={speaker} />
            ))}
          </datalist>
          {shown.length === 0 ? (
            <Notice tone="warning">{t('captions.noSearchMatches')}</Notice>
          ) : null}
          <ol className="kator-captions__list" aria-label={t('captions.listAria')}>
            {Array.from({ length: Math.ceil(shown.length / CUE_CHUNK_SIZE) }, (_, chunkIndex) => {
              const chunk = shown.slice(
                chunkIndex * CUE_CHUNK_SIZE,
                (chunkIndex + 1) * CUE_CHUNK_SIZE,
              );
              return (
                <div key={chunkIndex} className="kator-captions__chunk" role="presentation">
                  {chunk.map(({ cue, index }) => {
                    const rowLocked = !track?.locked && lockedCueIds.has(cue.clipId);
                    return (
                      <CueRow
                        key={cue.clipId}
                        cue={cue}
                        index={index}
                        current={cue.startMs <= playheadMs && playheadMs < cue.endMs}
                        selected={selectedClipIds.includes(cue.clipId)}
                        overlaps={
                          (cues[index + 1]?.startMs ?? Number.POSITIVE_INFINITY) < cue.endMs
                        }
                        playing={playingClipId === cue.clipId}
                        disabled={locked || lockedCueIds.has(cue.clipId)}
                        rowLocked={rowLocked}
                        color={cue.speaker ? colors.get(cue.speaker) : undefined}
                        speakersId={speakersId}
                        draftStore={rowDraftsRef}
                        onDraftConflictChange={bumpDraftVersion}
                        onSelect={handlers.select}
                        onPlay={handlers.play}
                        onChange={handlers.change}
                        onRemove={handlers.remove}
                      />
                    );
                  })}
                </div>
              );
            })}
          </ol>
        </>
      ) : null}
    </div>
  );
}
