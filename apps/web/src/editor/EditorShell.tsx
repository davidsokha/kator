import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { PHASE_0_PROJECT_SCHEMA_VERSION, type RationalTime } from '@kator/contracts';
import {
  compareRationalTime,
  createRationalTime,
  rationalTimeToSeconds,
  secondsToRationalTime,
} from '@kator/core';
import { KatorMark, PanelLeftIcon, PanelRightIcon, RedoIcon, UndoIcon } from '../ui/icons.js';
import {
  Button,
  ResizableDivider,
  ResizableGroup,
  ResizablePane,
  StatusBadge,
  ToggleButton,
} from '../ui/primitives.js';
import {
  createKatorUiBridge,
  type KatorUiBridge,
  type KatorUiBridgeRegistry,
  type KatorUiToolHandlers,
} from '../ui/agent-bridge.js';
import { AudioLevelMeter, resumeSharedAudioContext } from './AudioLevelMeter.js';
import { MediaPanel } from './MediaPanel.js';
import { PreviewMonitor } from './PreviewMonitor.js';
import type { TemplateImageLoader } from './template-overlay.js';
import type { SeekIntent } from './preview-seek-scheduler.js';
import { RightPanel } from './RightPanel.js';
import { TimelinePanel } from './TimelinePanel.js';
import {
  isPlayPauseKey,
  resolveEditShortcut,
  resolveEditorShortcut,
  type EditIntent,
} from './shortcuts.js';

function pickKeyFields(event: globalThis.KeyboardEvent) {
  return {
    key: event.key,
    code: event.code,
    altKey: event.altKey,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    shiftKey: event.shiftKey,
    target: event.target,
  };
}
import { planInsertMedia, toFrames, planEditIntent, type PlannedEdit } from './edit-planning.js';
import {
  createInitialWorkspaceState,
  formatTimecode,
  getProjectDuration,
  LAYOUT_LIMITS,
  reconcileSelection,
  workspaceReducer,
  type WorkspaceProjectView,
  clipCoversTime,
} from './workspace-store.js';

export interface EditorShellProps {
  readonly initialProject?: WorkspaceProjectView | null | undefined;
  readonly clientId?: string | undefined;
  readonly agentSlot?: ReactNode | undefined;
  readonly reviewSlot?: ReactNode | undefined;
  readonly serverStatusLabel?: string | undefined;
  /** Whether the local server is reachable; shown beside the project title. */
  readonly connected?: boolean | undefined;
  /** Edits shown on screen that the server has not confirmed yet. */
  readonly pendingEdits?: number | undefined;
  /** Actions shown beside the right panel's tabs while the Agent tab is open. */
  readonly agentActions?: ReactNode | undefined;
  readonly uiBridgeRegistry?: KatorUiBridgeRegistry | undefined;
  /**
   * This window's identity for agent UI commands; random per page load. Kept apart from
   * `clientId`, which also names the saved panel layout and must stay stable.
   */
  readonly uiClientId?: string | undefined;
  readonly canUndo?: boolean | undefined;
  readonly canRedo?: boolean | undefined;
  readonly onUndo?: (() => void) | undefined;
  readonly onRedo?: (() => void) | undefined;
  /** Sends a manual edit through the server's command path; resolves after the refresh. */
  readonly onSubmitEdit?: ((plan: PlannedEdit) => Promise<unknown>) | undefined;
  /** True while edits cannot be sent (no connection, an edit pending, recovery needed). */
  readonly editingDisabled?: boolean | undefined;
  /** The server's answer to the last refused edit, shown on the timeline. */
  readonly editError?: string | null | undefined;
  readonly exportState?:
    | {
        readonly status: 'idle' | 'running' | 'completed' | 'cancelled' | 'failed';
        readonly progress: number;
        readonly outputPath?: string | undefined;
        readonly error?: string | undefined;
      }
    | undefined;
  readonly onExport?: (() => void) | undefined;
  readonly onCancelExport?: (() => void) | undefined;
  /** Non-destructive override project shown in PreviewMonitor (e.g. proposal "After" preview). */
  readonly previewProject?: WorkspaceProjectView | null | undefined;
  readonly onRightTabChange?: ((tab: 'inspector' | 'agent' | 'review') => void) | undefined;
  readonly requestedRightTab?:
    { readonly tab: 'inspector' | 'agent' | 'review'; readonly seq: number } | undefined;
  /** Fetches a template clip's PNG for the preview. */
  readonly loadTemplateImage?: TemplateImageLoader | undefined;
}

function hasPlayableVideoAtPlayhead(
  project: WorkspaceProjectView | null,
  playhead: RationalTime,
): boolean {
  if (!project) return false;
  const mediaById = new Map(project.media.map((item) => [item.id, item]));
  const trackOrder = new Map<string, number>();
  project.tracks.forEach((track, index) => {
    if (track.kind === 'video') trackOrder.set(track.id, index);
  });
  const ordered = project.clips
    .map((clip, clipIndex) => ({ clip, clipIndex, trackIdx: trackOrder.get(clip.trackId) }))
    .filter(
      (
        entry,
      ): entry is { clip: (typeof project.clips)[number]; clipIndex: number; trackIdx: number } =>
        entry.trackIdx !== undefined &&
        !entry.clip.template &&
        clipCoversTime(entry.clip, playhead),
    )
    .sort((a, b) => a.trackIdx - b.trackIdx || a.clipIndex - b.clipIndex);
  const primary = ordered[0]?.clip;
  if (!primary || primary.missing) return false;
  const media = mediaById.get(primary.mediaId);
  return Boolean(media && media.kind === 'video' && media.previewUrl);
}

type SaveState = 'offline' | 'saving' | 'saved';

function saveStateOf(connected: boolean, pendingEdits: number): SaveState {
  if (!connected) return 'offline';
  return pendingEdits > 0 ? 'saving' : 'saved';
}

const SAVE_STATE_TEXT: Record<SaveState, string> = {
  offline: 'Not connected',
  saving: 'Saving…',
  saved: 'Saved',
};

/**
 * The project title with its save and connection state always visible, opening a small popover
 * with the technical details (revision, schema, frame rate) that used to fill the status bar.
 */
function ProjectStatus({
  project,
  connected,
  pendingEdits,
  serverStatusLabel,
}: {
  readonly project: WorkspaceProjectView | null;
  readonly connected: boolean;
  readonly pendingEdits: number;
  readonly serverStatusLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const state = saveStateOf(connected, pendingEdits);

  useEffect(() => {
    if (!open) return undefined;
    function onPointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setOpen(false);
        buttonRef.current?.focus();
      }
    }
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (!project) {
    return <span className="kator-project-status__empty">No project open</span>;
  }
  const fps = project.fpsNumerator / project.fpsDenominator;
  const fpsText = Number.isInteger(fps) ? String(fps) : fps.toFixed(3);

  return (
    <div className="kator-project-status" ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        className="kator-project-status__button"
        aria-expanded={open}
        aria-controls={open ? 'kator-project-status-details' : undefined}
        title="Project details"
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="kator-project-status__name">{project.projectName}</span>
        <span className="kator-mono kator-project-status__rev">{project.revision}</span>
      </button>
      <span
        className={`kator-project-status__state kator-project-status__state--${state}`}
        role="status"
      >
        <span className="kator-project-status__dot" aria-hidden="true" />
        {SAVE_STATE_TEXT[state]}
      </span>
      {open ? (
        <div
          id="kator-project-status-details"
          className="kator-project-status__popover"
          role="dialog"
          aria-label="Project details"
        >
          <dl className="kator-kv-list">
            <dt>Connection</dt>
            <dd>{serverStatusLabel.replace(/^Server:\s*/, '')}</dd>
            <dt>Revision</dt>
            <dd className="kator-mono">{project.revision}</dd>
            <dt>Format</dt>
            <dd className="kator-mono">film.html · Schema v{PHASE_0_PROJECT_SCHEMA_VERSION}</dd>
            <dt>Frame rate</dt>
            <dd className="kator-mono">{fpsText} fps</dd>
            <dt>Contents</dt>
            <dd>
              {project.media.length} media · {project.clips.length} clips · {project.tracks.length}{' '}
              tracks
            </dd>
          </dl>
        </div>
      ) : null}
    </div>
  );
}

/** Persistent viewport-bounded Phase 0 editor shell (docs/09-ux-ui-guidelines.md). */
export function EditorShell({
  initialProject = null,
  clientId = 'client-local-1',
  agentSlot,
  reviewSlot,
  serverStatusLabel = 'Server: disconnected',
  connected = false,
  pendingEdits = 0,
  agentActions,
  uiBridgeRegistry,
  uiClientId,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
  onSubmitEdit,
  editingDisabled = false,
  editError = null,
  exportState,
  onExport,
  onCancelExport,
  previewProject,
  onRightTabChange,
  requestedRightTab,
  loadTemplateImage,
}: EditorShellProps) {
  const project = initialProject;
  const activePreviewProject = previewProject ?? project;
  const [rawState, dispatch] = useReducer(workspaceReducer, clientId, (id) =>
    createInitialWorkspaceState(id),
  );
  const state = reconcileSelection(rawState, activePreviewProject);

  const [seekVersion, setSeekVersion] = useState(0);
  const [seekIntent, setSeekIntent] = useState<SeekIntent>('commit');
  const [previewVideoEl, setPreviewVideoEl] = useState<HTMLVideoElement | null>(null);
  const [previewAudioEl, setPreviewAudioEl] = useState<HTMLAudioElement | null>(null);
  const [previewMuted, setPreviewMuted] = useState(false);

  const fpsNumerator = activePreviewProject?.fpsNumerator ?? 30000;
  const fpsDenominator = activePreviewProject?.fpsDenominator ?? 1001;
  const projectDuration = useMemo(() => getProjectDuration(project), [project]);
  const activePreviewDuration = useMemo(
    () => (previewProject ? getProjectDuration(previewProject) : projectDuration),
    [previewProject, projectDuration],
  );
  const previewPlayhead = useMemo(() => {
    if (!previewProject) return state.playhead;
    return compareRationalTime(state.playhead, activePreviewDuration) > 0
      ? activePreviewDuration
      : state.playhead;
  }, [previewProject, state.playhead, activePreviewDuration]);
  const durationSeconds = Math.max(0, rationalTimeToSeconds(activePreviewDuration));
  const playheadSeconds = Math.max(0, rationalTimeToSeconds(previewPlayhead));
  const isOnPlayableVideo = hasPlayableVideoAtPlayhead(activePreviewProject, previewPlayhead);
  const playheadRef = useRef(previewPlayhead);
  playheadRef.current = previewPlayhead;
  const shortcutContextRef = useRef({
    state,
    fpsNumerator,
    fpsDenominator,
    projectDuration: activePreviewDuration,
  });
  shortcutContextRef.current = {
    state,
    fpsNumerator,
    fpsDenominator,
    projectDuration: activePreviewDuration,
  };

  const handleMediaSearchChange = useCallback(
    (query: string) => dispatch({ type: 'set_media_search', query }),
    [],
  );
  const handleMediaViewModeChange = useCallback(
    (mode: 'grid' | 'list') => dispatch({ type: 'set_media_view_mode', mode }),
    [],
  );
  const handleSelectMedia = useCallback(
    (
      id: string | undefined,
      mode: 'replace' | 'toggle' | 'range' | 'clear',
      orderedIds: readonly string[],
    ) => dispatch({ type: 'select_media', id, mode, orderedIds }),
    [],
  );
  const handleTimelineZoomStep = useCallback(
    (delta: number) => dispatch({ type: 'step_timeline_zoom', delta }),
    [],
  );
  const handleTimelineZoomChange = useCallback(
    (pxPerSecond: number) => dispatch({ type: 'set_timeline_zoom', pxPerSecond }),
    [],
  );
  const handleTimelineZoomReset = useCallback(
    () => dispatch({ type: 'set_timeline_zoom', pxPerSecond: LAYOUT_LIMITS.timelineZoom.default }),
    [],
  );
  const handleSelectTimelineClip = useCallback(
    (
      id: string | undefined,
      mode: 'replace' | 'toggle' | 'range' | 'clear',
      orderedIds: readonly string[],
    ) => dispatch({ type: 'select_timeline', id, mode, orderedIds }),
    [],
  );
  const handleRightTabChange = useCallback((tab: 'inspector' | 'agent' | 'review') => {
    dispatch({ type: 'set_right_tab', tab });
  }, []);

  useEffect(() => {
    onRightTabChange?.(state.activeRightTab);
  }, [state.activeRightTab, onRightTabChange]);

  useEffect(() => {
    if (!requestedRightTab) return;
    dispatch({ type: 'toggle_inspector_collapsed', collapsed: false });
    dispatch({ type: 'set_right_tab', tab: requestedRightTab.tab });
  }, [requestedRightTab]);

  const handleUserSeek = useCallback((time: RationalTime, intent: SeekIntent = 'commit') => {
    dispatch({ type: 'set_playhead', time });
    setSeekIntent(intent);
    setSeekVersion((prev) => prev + 1);
  }, []);

  const handleSeekSeconds = useCallback(
    (seconds: number) => {
      const clamped =
        durationSeconds > 0
          ? Math.min(durationSeconds, Math.max(0, seconds))
          : Math.max(0, seconds);
      handleUserSeek(secondsToRationalTime(clamped, fpsNumerator, fpsDenominator, 'round'));
    },
    [durationSeconds, fpsNumerator, fpsDenominator, handleUserSeek],
  );

  const bridgeClientId = uiClientId ?? clientId;
  const uiBridgeRef = useRef<KatorUiBridge | null>(null);
  const uiToolHandlersRef = useRef<KatorUiToolHandlers | null>(null);
  uiToolHandlersRef.current = {
    seek(seconds) {
      if (!project) {
        return { ok: false, error: { code: 'UNAVAILABLE', message: 'No project active.' } };
      }
      const clamped =
        durationSeconds > 0
          ? Math.min(durationSeconds, Math.max(0, seconds))
          : Math.max(0, seconds);
      handleUserSeek(secondsToRationalTime(clamped, fpsNumerator, fpsDenominator, 'round'));
      return { ok: true, state: { seconds: clamped } };
    },
    select_clip(clipId) {
      if (!project) {
        return { ok: false, error: { code: 'UNAVAILABLE', message: 'No project active.' } };
      }
      const orderedIds = project.clips.map((c) => c.id);
      if (clipId === null) {
        dispatch({ type: 'select_timeline', id: undefined, mode: 'clear', orderedIds });
        return { ok: true, state: { selectedClipId: null } };
      }
      if (!orderedIds.includes(clipId)) {
        return { ok: false, error: { code: 'NOT_FOUND', message: `Clip "${clipId}" not found.` } };
      }
      dispatch({ type: 'select_timeline', id: clipId, mode: 'replace', orderedIds });
      return { ok: true, state: { selectedClipId: clipId } };
    },
    select_media(mediaId) {
      if (!project) {
        return { ok: false, error: { code: 'UNAVAILABLE', message: 'No project active.' } };
      }
      const orderedIds = project.media.map((m) => m.id);
      if (mediaId === null) {
        dispatch({ type: 'select_media', id: undefined, mode: 'clear', orderedIds });
        return { ok: true, state: { selectedMediaId: null } };
      }
      if (!orderedIds.includes(mediaId)) {
        return {
          ok: false,
          error: { code: 'NOT_FOUND', message: `Media "${mediaId}" not found.` },
        };
      }
      dispatch({ type: 'select_media', id: mediaId, mode: 'replace', orderedIds });
      return { ok: true, state: { selectedMediaId: mediaId } };
    },
    open_tab(tab) {
      dispatch({ type: 'toggle_inspector_collapsed', collapsed: false });
      dispatch({ type: 'set_right_tab', tab });
      return { ok: true, state: { activeTab: tab } };
    },
  };

  useEffect(() => {
    if (!uiBridgeRegistry) {
      uiBridgeRef.current = null;
      return undefined;
    }
    const bridge = createKatorUiBridge({
      clientId: bridgeClientId,
      projectId: project?.projectId ?? null,
      connected: true,
      tools: {
        seek: (seconds) => uiToolHandlersRef.current!.seek(seconds),
        select_clip: (clipId) => uiToolHandlersRef.current!.select_clip(clipId),
        select_media: (mediaId) => uiToolHandlersRef.current!.select_media(mediaId),
        open_tab: (tab) => uiToolHandlersRef.current!.open_tab(tab),
      },
    });
    uiBridgeRef.current = bridge;
    const unregister = uiBridgeRegistry.register(bridge);
    return () => {
      bridge.setContext({ connected: false });
      unregister();
      if (uiBridgeRef.current === bridge) {
        uiBridgeRef.current = null;
      }
    };
  }, [uiBridgeRegistry, bridgeClientId]);

  useEffect(() => {
    uiBridgeRef.current?.setContext({ projectId: project?.projectId ?? null });
  }, [project?.projectId]);

  function handleStepFrames(frames: number) {
    dispatch({
      type: 'step_playhead_frames',
      frames,
      fpsNumerator,
      fpsDenominator,
      maxTime: activePreviewDuration,
    });
    setSeekIntent('commit');
    setSeekVersion((prev) => prev + 1);
  }

  function handleTogglePlay() {
    if (!state.isPlaying) {
      resumeSharedAudioContext();
      if (durationSeconds > 0 && playheadSeconds >= durationSeconds - 0.001) {
        dispatch({
          type: 'set_playhead',
          time: createRationalTime('0', fpsNumerator, fpsDenominator),
        });
        setSeekVersion((prev) => prev + 1);
      }
    }
    dispatch({ type: 'toggle_playing' });
  }

  const seekVersionRef = useRef(seekVersion);
  seekVersionRef.current = seekVersion;

  // Advance playhead via wall clock only when NOT over a playable <video> clip
  // (during video playback, PreviewMonitor drives playhead from video.currentTime).
  useEffect(() => {
    if (!state.isPlaying || !project || durationSeconds <= 0 || isOnPlayableVideo) {
      return undefined;
    }
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      return undefined;
    }

    let currentSec = Math.max(0, rationalTimeToSeconds(playheadRef.current));
    let lastHandledSeekVersion = seekVersionRef.current;
    if (currentSec >= durationSeconds - 0.001) {
      currentSec = 0;
      dispatch({
        type: 'set_playhead',
        time: createRationalTime('0', fpsNumerator, fpsDenominator),
      });
    }

    let lastFrameTime = performance.now();
    let rafId = 0;

    function tick(now: number) {
      const deltaSec = Math.min(0.1, Math.max(0, (now - lastFrameTime) / 1000));
      lastFrameTime = now;

      const latestSec = Math.max(0, rationalTimeToSeconds(playheadRef.current));
      if (
        seekVersionRef.current !== lastHandledSeekVersion ||
        Math.abs(latestSec - currentSec) > 0.15
      ) {
        lastHandledSeekVersion = seekVersionRef.current;
        currentSec = latestSec;
      }

      currentSec += deltaSec;

      if (currentSec >= durationSeconds) {
        dispatch({ type: 'set_playhead', time: activePreviewDuration });
        dispatch({ type: 'toggle_playing', playing: false });
        return;
      }

      const nextTime = secondsToRationalTime(currentSec, fpsNumerator, fpsDenominator, 'round');
      if (nextTime.ticks !== playheadRef.current.ticks) {
        dispatch({ type: 'set_playhead', time: nextTime });
      }
      rafId = window.requestAnimationFrame(tick);
    }

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [
    state.isPlaying,
    isOnPlayableVideo,
    project,
    fpsNumerator,
    fpsDenominator,
    activePreviewDuration,
    durationSeconds,
  ]);

  // Reset raw playback flag when no project is active so a newly opened project never auto-plays.
  useEffect(() => {
    if (!project && rawState.isPlaying) {
      dispatch({ type: 'toggle_playing', playing: false });
    }
  }, [project, rawState.isPlaying]);

  // Sync document title cleanly without mutating project state.
  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.title = project ? `${project.projectName} — Kator` : 'Kator — Phase 0 Workspace';
    }
  }, [project]);

  const effectiveCanUndo = canUndo && !previewProject;
  const effectiveCanRedo = canRedo && !previewProject;
  const historyRef = useRef({
    canUndo: effectiveCanUndo,
    canRedo: effectiveCanRedo,
    onUndo,
    onRedo,
  });
  historyRef.current = {
    canUndo: effectiveCanUndo,
    canRedo: effectiveCanRedo,
    onUndo,
    onRedo,
  };

  // Why the last keyboard or toolbar edit could not be planned. Cleared by the next edit.
  const [editNotice, setEditNotice] = useState<string | null>(null);
  const canSubmitEdits = Boolean(project && onSubmitEdit) && !editingDisabled && !previewProject;
  const submitEdit = useCallback(
    (plan: PlannedEdit) => {
      setEditNotice(null);
      return onSubmitEdit ? onSubmitEdit(plan) : Promise.resolve();
    },
    [onSubmitEdit],
  );
  const runEditIntent = (intent: EditIntent) => {
    if (!project || !canSubmitEdits) return;
    if (intent.kind === 'remove' && state.activeSelectionContext !== 'timeline') return;
    const media =
      intent.kind === 'insert_media' &&
      state.activeSelectionContext === 'media' &&
      state.mediaSelection.length === 1
        ? project.media.find((item) => item.id === state.mediaSelection[0])
        : undefined;
    const track = media
      ? project.tracks.find(
          (item) => !item.locked && item.kind === (media.kind === 'audio' ? 'audio' : 'video'),
        )
      : undefined;
    const plan =
      intent.kind === 'insert_media'
        ? media && track
          ? planInsertMedia(project, media.id, track.id, toFrames(state.playhead, project))
          : {
              ok: false as const,
              reason: 'Select one media item and an unlocked compatible track must exist.',
            }
        : planEditIntent(project, intent, state.playhead, state.timelineSelection);
    if (!plan.ok) {
      setEditNotice(plan.reason === 'No change.' ? null : plan.reason);
      return;
    }
    void submitEdit(plan);
  };
  const runEditIntentRef = useRef(runEditIntent);
  runEditIntentRef.current = runEditIntent;
  const handleEditIntent = useCallback(
    (intent: EditIntent) => runEditIntentRef.current(intent),
    [],
  );

  const togglePlayRef = useRef(handleTogglePlay);
  togglePlayRef.current = handleTogglePlay;

  // Space is caught before any focused control sees it, so a focused button, tab or slider
  // neither swallows it nor activates as well. Text fields keep their spaces.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    function isPlainSpace(event: globalThis.KeyboardEvent) {
      if (event.key !== ' ' && event.code !== 'Space') return false;
      return isPlayPauseKey({ ...pickKeyFields(event), repeat: false });
    }
    function handleSpaceCapture(event: globalThis.KeyboardEvent) {
      if (!isPlainSpace(event)) return;
      // Stop the focused control's own handling, including the click a button fires on keyup.
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      togglePlayRef.current();
    }
    function handleSpaceKeyUp(event: globalThis.KeyboardEvent) {
      if (!isPlainSpace(event)) return;
      event.preventDefault();
      event.stopPropagation();
    }
    window.addEventListener('keydown', handleSpaceCapture, true);
    window.addEventListener('keyup', handleSpaceKeyUp, true);
    return () => {
      window.removeEventListener('keydown', handleSpaceCapture, true);
      window.removeEventListener('keyup', handleSpaceKeyUp, true);
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    function handleWindowKeyDown(event: globalThis.KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && !event.altKey) {
        const target = event.target as HTMLElement | null;
        const tag = target?.tagName?.toUpperCase();
        const isEditable =
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          Boolean(target?.isContentEditable);
        if (!isEditable) {
          const key = event.key.toLowerCase();
          if (key === 'z' && !event.shiftKey && historyRef.current.canUndo) {
            event.preventDefault();
            historyRef.current.onUndo?.();
            return;
          }
          if (
            ((key === 'z' && event.shiftKey) || (key === 'y' && !event.shiftKey)) &&
            historyRef.current.canRedo
          ) {
            event.preventDefault();
            historyRef.current.onRedo?.();
            return;
          }
        }
      }

      const intent = resolveEditShortcut(
        event,
        shortcutContextRef.current.fpsNumerator,
        shortcutContextRef.current.fpsDenominator,
      );
      if (intent) {
        event.preventDefault();
        runEditIntentRef.current(intent);
        return;
      }

      const action = resolveEditorShortcut(event, shortcutContextRef.current);
      if (!action) return;
      event.preventDefault();
      dispatch(action);
      if (action.type === 'set_playhead' || action.type === 'step_playhead_frames') {
        setSeekIntent('commit');
        setSeekVersion((prev) => prev + 1);
      }
    }
    window.addEventListener('keydown', handleWindowKeyDown);
    return () => window.removeEventListener('keydown', handleWindowKeyDown);
  }, []);

  return (
    <div className="kator-editor-shell">
      <header className="kator-editor-header">
        <div className="kator-editor-header__left">
          <div className="kator-header-brand">
            <KatorMark size={18} />
            <span className="kator-editor-header__title">Kator</span>
          </div>
          <span className="kator-header-divider" aria-hidden="true" />
          <nav className="kator-header-nav" aria-label="Workspace modes">
            <button
              type="button"
              className="kator-header-nav__item"
              title="Open media bin ([)"
              onClick={() => dispatch({ type: 'toggle_media_collapsed', collapsed: false })}
            >
              Import
            </button>
            <button
              type="button"
              className="kator-header-nav__item kator-header-nav__item--active"
              aria-current="page"
            >
              Edit
            </button>
          </nav>
        </div>

        <div className="kator-editor-header__center">
          <ProjectStatus
            project={project}
            connected={connected}
            pendingEdits={pendingEdits}
            serverStatusLabel={serverStatusLabel}
          />
        </div>

        <div className="kator-editor-header__right">
          <Button
            variant="ghost"
            size="sm"
            className="kator-header-icon-toggle"
            disabled={!effectiveCanUndo}
            aria-label="Undo"
            title="Undo (Ctrl+Z)"
            onClick={onUndo}
          >
            <UndoIcon size={16} />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="kator-header-icon-toggle"
            disabled={!effectiveCanRedo}
            aria-label="Redo"
            title="Redo (Ctrl+Shift+Z)"
            onClick={onRedo}
          >
            <RedoIcon size={16} />
          </Button>
          <span className="kator-header-divider" aria-hidden="true" />
          <ToggleButton
            variant="ghost"
            className="kator-header-icon-toggle"
            pressed={!state.mediaCollapsed}
            aria-label="Toggle media panel"
            title="Toggle media panel ([)"
            onClick={() => dispatch({ type: 'toggle_media_collapsed' })}
          >
            <PanelLeftIcon size={16} />
          </ToggleButton>
          <ToggleButton
            variant="ghost"
            className="kator-header-icon-toggle"
            pressed={!state.inspectorCollapsed}
            aria-label="Toggle inspector and agent panel"
            title="Toggle right panel (])"
            onClick={() => dispatch({ type: 'toggle_inspector_collapsed' })}
          >
            <PanelRightIcon size={16} />
          </ToggleButton>
          <span className="kator-header-divider" aria-hidden="true" />
          <Button
            variant="secondary"
            size="sm"
            className="kator-header-export-btn"
            disabled={!project || (!onExport && !onCancelExport)}
            onClick={() => {
              if (exportState?.status === 'running') {
                onCancelExport?.();
              } else {
                onExport?.();
              }
            }}
            title={
              !project
                ? 'Open a project before exporting'
                : exportState?.status === 'running'
                  ? 'Cancel active MP4 export'
                  : exportState?.status === 'completed' && exportState.outputPath
                    ? `Last export: ${exportState.outputPath}`
                    : exportState?.status === 'failed' && exportState.error
                      ? `Export failed: ${exportState.error}`
                      : 'Export authoritative MP4 from original media'
            }
          >
            {exportState?.status === 'running'
              ? `Cancel (${String(Math.round(exportState.progress * 100))}%)`
              : 'Export'}
          </Button>
        </div>
      </header>

      <ResizableGroup
        orientation="vertical"
        ariaLabel="Workspace vertical layout"
        autoSaveId={`kator-${clientId}-vertical`}
        className="kator-editor-workspace"
      >
        <ResizablePane id={`${clientId}-top`} minSize="30%" className="kator-resizable-pane">
          <ResizableGroup
            orientation="horizontal"
            ariaLabel="Workspace panels layout"
            autoSaveId={`kator-${clientId}-top`}
            className="kator-editor-top-row"
          >
            {!state.mediaCollapsed ? (
              <>
                <ResizablePane
                  id={`${clientId}-media`}
                  defaultSize={`${LAYOUT_LIMITS.mediaWidth.default}px`}
                  minSize={`${LAYOUT_LIMITS.mediaWidth.min}px`}
                  maxSize={`${LAYOUT_LIMITS.mediaWidth.max}px`}
                  className="kator-resizable-pane"
                >
                  <MediaPanel
                    project={project}
                    searchQuery={state.mediaSearch}
                    viewMode={state.mediaViewMode}
                    selectedIds={state.mediaSelection}
                    onSearchChange={handleMediaSearchChange}
                    onViewModeChange={handleMediaViewModeChange}
                    onSelectMedia={handleSelectMedia}
                  />
                </ResizablePane>
                <ResizableDivider orientation="vertical" label="Resize media panel" />
              </>
            ) : null}

            <ResizablePane
              id={`${clientId}-preview`}
              minSize="30%"
              className="kator-resizable-pane"
            >
              <main className="kator-center-column" aria-label="Editor workspace">
                <PreviewMonitor
                  project={activePreviewProject}
                  playhead={previewPlayhead}
                  projectDuration={activePreviewDuration}
                  isPlaying={state.isPlaying}
                  zoom={state.previewZoom}
                  seekVersion={seekVersion}
                  seekIntent={seekIntent}
                  onTogglePlay={handleTogglePlay}
                  onStepFrames={handleStepFrames}
                  onSeekTime={handleUserSeek}
                  onJumpStart={() =>
                    handleUserSeek(createRationalTime('0', fpsNumerator, fpsDenominator))
                  }
                  onJumpEnd={() => handleUserSeek(activePreviewDuration)}
                  onZoomChange={(zoom) => dispatch({ type: 'set_preview_zoom', zoom })}
                  onPlaybackTick={(time) => {
                    if (time.ticks !== playheadRef.current.ticks) {
                      dispatch({ type: 'set_playhead', time });
                    }
                  }}
                  onPlaybackStop={() => dispatch({ type: 'toggle_playing', playing: false })}
                  onVideoElementChange={setPreviewVideoEl}
                  onAudioElementChange={setPreviewAudioEl}
                  onMutedChange={setPreviewMuted}
                  loadTemplateImage={loadTemplateImage}
                />
              </main>
            </ResizablePane>

            {!state.inspectorCollapsed ? (
              <>
                <ResizableDivider orientation="vertical" label="Resize inspector and agent panel" />
                <ResizablePane
                  id={`${clientId}-inspector`}
                  defaultSize={`${LAYOUT_LIMITS.inspectorWidth.default}px`}
                  minSize={`${LAYOUT_LIMITS.inspectorWidth.min}px`}
                  maxSize={`${LAYOUT_LIMITS.inspectorWidth.max}px`}
                  className="kator-resizable-pane"
                >
                  <RightPanel
                    project={project}
                    activeTab={state.activeRightTab}
                    activeSelectionContext={state.activeSelectionContext}
                    mediaSelection={state.mediaSelection}
                    timelineSelection={state.timelineSelection}
                    playhead={previewPlayhead}
                    durationSeconds={durationSeconds}
                    onSeekSeconds={handleSeekSeconds}
                    onTabChange={handleRightTabChange}
                    tabActions={agentActions ? { agent: agentActions } : undefined}
                    agentSlot={agentSlot}
                    reviewSlot={reviewSlot}
                    onSubmitEdit={onSubmitEdit ? submitEdit : undefined}
                    editingDisabled={!canSubmitEdits}
                  />
                </ResizablePane>
              </>
            ) : null}
          </ResizableGroup>
        </ResizablePane>

        <ResizableDivider orientation="horizontal" label="Resize timeline height" />

        <ResizablePane
          id={`${clientId}-timeline`}
          defaultSize={`${LAYOUT_LIMITS.timelineHeight.default}px`}
          minSize={`${LAYOUT_LIMITS.timelineHeight.min}px`}
          maxSize={`${LAYOUT_LIMITS.timelineHeight.max}px`}
          className="kator-resizable-pane"
        >
          <div className="kator-timeline-row">
            <TimelinePanel
              project={activePreviewProject}
              zoomPxPerSecond={state.timelineZoom}
              playhead={previewPlayhead}
              selectedClipIds={state.timelineSelection}
              onZoomStep={handleTimelineZoomStep}
              onZoomChange={handleTimelineZoomChange}
              onZoomReset={handleTimelineZoomReset}
              onSeekTime={handleUserSeek}
              onSelectClip={handleSelectTimelineClip}
              onSubmitEdit={onSubmitEdit ? submitEdit : undefined}
              editingDisabled={!canSubmitEdits}
              onEditIntent={handleEditIntent}
              notice={editNotice ?? editError}
            />
            <AudioLevelMeter
              videoElement={previewVideoEl}
              audioElement={previewAudioEl}
              isPlaying={state.isPlaying}
              muted={previewMuted}
            />
          </div>
        </ResizablePane>
      </ResizableGroup>
    </div>
  );
}
