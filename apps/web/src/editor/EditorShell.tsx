import type { AgentRenderedClip } from '@kator/contracts';
import { useTranslationModel } from './use-translation-model.js';
import {
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import {
  DEFAULT_OCR_REGION,
  PHASE_0_PROJECT_SCHEMA_VERSION,
  type OcrRegion,
  type RationalTime,
  type TranslationProviderKind,
  type CaptionPreset,
  type MusicTrackId,
  type SoundEffectId,
} from '@kator/contracts';
import {
  compareRationalTime,
  createRationalTime,
  rationalTimeToSeconds,
  secondsToRationalTime,
  type DrawnShapeKind,
  type TitleTemplateId,
} from '@kator/core';
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  CheckIcon,
  DownloadIcon,
  FilmIcon,
  FolderOpenIcon,
  GearIcon,
  HistoryIcon,
  KatorMark,
  PanelLeftIcon,
  PanelRightIcon,
  RedoIcon,
  TerminalIcon,
  TranslateIcon,
  UndoIcon,
  UserSoundIcon,
} from '../ui/icons.js';
import { useI18n } from '../i18n/index.js';
import { useThemePreference, type ResolvedTheme } from '../ui/theme.js';
import {
  Button,
  ContextMenuGroup,
  ContextMenuTrigger,
  IconButton,
  Modal,
  Popover,
  ResizableDivider,
  createResizableController,
  ResizableGroup,
  ResizablePane,
  Segmented,
  Select,
  StatusBadge,
  Tabs,
  ToggleButton,
  type ContextMenuEntry,
  SearchField,
} from '../ui/primitives.js';
import {
  createKatorUiBridge,
  type KatorUiBridge,
  type KatorUiBridgeRegistry,
  type KatorUiToolHandlers,
} from '../ui/agent-bridge.js';
import { AudioLevelMeter, resumeSharedAudioContext } from './AudioLevelMeter.js';
import { DesktopWindowControls } from './DesktopWindowControls.js';
import { isDesktopShell, onNativeDrop } from '../desktop-native.js';
import { getDesktopBridge } from '../desktop-native.js';
import { useDesktopUpdate, type DesktopUpdate, type UpdateStatus } from '../desktop-update.js';
import type { SubmitEditOptions } from './optimistic-edit.js';
import type { PreviewStorageApi } from './PreviewStorageSettings.js';
import { ModelDownloadButton } from './ModelDownloadButton.js';
import { isWelcomeCompleted, WelcomeScreen } from './WelcomeScreen.js';
import { UpdateButton } from './UpdateButton.js';
import type { LibraryResponse, MediaImportProgress } from '../agent-client.js';
import { CaptionsPanel, type NewLineDraft, type TranslateCaptionsFn } from './CaptionsPanel.js';
import type { AudioTrackApi } from './AudioTrackSection.js';
import { DubbingClient } from './dubbing-client.js';
import {
  ENGLISH_SAMPLE_TEXT,
  ENGLISH_VOICE_MISSING,
  englishVoiceInstalled,
  isEnglishVoiceId,
  VOICE_ENGINE_MISSING,
} from './voice-catalog.js';
import { DubbingWorkspace } from './DubbingWorkspace.js';
import { TranscriptPanel, type TranscriptApi } from './TranscriptPanel.js';
import { VoicePanel } from './VoicePanel.js';
import type { CaptionImageLoader } from './caption-overlay.js';
import type { ShapeTextLoader } from './ShapeMasks.js';
import { applyDraft, type WorkspaceDraft } from './clip-draft.js';
import { ExportDialog, type ExportOptions, type ExportState } from './ExportDialog.js';
import type { ListFolder } from './FileBrowser.js';
import { ImportDialog, type ImportDialogProps, type ImportOutcome } from './ImportDialog.js';
import type { InitialMedia } from './media-files.js';
import { LocalTasksIndicator, type LocalTasksApi } from './LocalTasksIndicator.js';
import { useMediaQuery } from './local-ai/responsive.js';
import { MediaPanel } from './MediaPanel.js';
import { useMediaTimelineDrag } from './media-timeline-drag.js';
import type { ClipEditHandlers } from './PreviewTransform.js';
import { ProjectStart, type ProjectStartProps } from './ProjectStart.js';
import { useKeepPanelWidths } from './panel-widths.js';
import { ProjectsSidebar } from './ProjectsSidebar.js';
import { PreviewMonitor, type AgentScenePreview } from './PreviewMonitor.js';
import { SourceMonitor, type SourceControls } from './SourceMonitor.js';
import type { KeyframeTools } from './KeyframeControls.js';
import { keyframedPlan, planShape, projectAtTime } from './keyframe-view.js';
import { LivePlayhead, PlaybackClock, usePlaybackTicks } from './playback-clock.js';
import type { ProxyPreparationApi } from './proxy-preparation.js';
import type { TemplateImageLoader } from './template-overlay.js';
import type { SeekIntent } from './preview-seek-scheduler.js';
import { AgentPanel } from './AgentPanel.js';
import { RightPanel } from './RightPanel.js';
import {
  SettingsDialog,
  type AgentSettingsConfig,
  type DiagnosticsApi,
  type HardwareApi,
  type LocalAiApi,
  type UploadsApi,
  type PreviewProxyMode,
  type SettingsSectionId,
} from './SettingsDialog.js';
import type { OutsideAgentsState } from './OutsideAgents.js';
import { TimelinePanel, type TimelineProposalPreview } from './TimelinePanel.js';
import { PanelButtons, toolPanelButtonId, type ToolPanelId } from './PanelButtons.js';
import {
  isPlayPauseKey,
  resolveClipboardShortcut,
  resolveGroupShortcut,
  type ShuttleKey,
  nextShuttleRate,
  resolveEditPointShortcut,
  resolveShuttleShortcut,
  resolveSourceShortcut,
  shouldSuppressShortcut,
  isTextEntryTarget,
  resolveEditShortcut,
  resolveEditorShortcut,
  resolveLogicalKey,
  type ClipboardIntent,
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
    isComposing: event.isComposing,
    target: event.target,
  };
}
import {
  fromFrames,
  planApplyTemplate,
  planEditIntent,
  planFraming,
  planMasks,
  planPlaceMedia,
  describeEditError,
  toFrames,
  type EditPlan,
  type PlannedEdit,
  linkedPartners,
  type MediaParts,
  type SourceRange,
} from './edit-planning.js';
import { defaultTitleInput, planCaptionPresetApply } from './asset-browser.js';
import type { SoundLibraryApi } from './SoundLibrary.js';
import type { MusicLibraryApi } from './MusicLibrary.js';
import { planAddShape } from './drawn-shape-planning.js';
import type { TemplateComposerProps } from './TemplateComposer.js';
import {
  planPreparedMotionEdit,
  type MotionSequenceRequest,
  type PreparedMotionSequence,
} from './motion-sequence-planning.js';
import { BeatMarkersDialog } from './BeatMarkersDialog.js';
import { markerAt, nextMarkerFrame, planAddMarker } from './marker-planning.js';
import { chooseFreezeFrame } from './ripple-planning.js';
import { nextEditPoint, planPasteSettings } from './look-planning.js';
import { copyClips, planPaste, type ClipClipboard } from './clipboard-planning.js';
import { inOpenGroup, losesSettings, planMakeGroup, planUngroup } from './group-planning.js';
import { allClips, flatProject, groupHolding, openGroup } from './group-view.js';
import { isSheet } from './picture-layout.js';
import {
  createInitialWorkspaceState,
  formatTimecode,
  getProjectDuration,
  LAYOUT_LIMITS,
  parseLayoutPrefs,
  reconcileSelection,
  serializeLayoutPrefs,
  workspaceReducer,
  type PreviewZoomMode,
  type RightPanelTab,
  type FreezeFrameRequest,
  type TimelineClipView,
  type WorkspaceProjectView,
  type MediaItemView,
  clipCoversTime,
} from './workspace-store.js';
import { playheadContext, selectionReference } from './selection-reference.js';
import type { LocalTaskStatus } from '@kator/contracts';

export interface EditorShellProps {
  readonly initialProject?: WorkspaceProjectView | null | undefined;
  readonly clientId?: string | undefined;
  readonly agentSlot?: ReactNode | undefined;
  /** A turn is running; shown on the Agent button, as the panel may be closed. */
  readonly agentBusy?: boolean | undefined;
  readonly agentScene?: AgentScenePreview | undefined;
  readonly agentRenderedClips?: readonly AgentRenderedClip[] | undefined;
  readonly resolveAgentRenderedClip?:
    ((mediaId: string, signal: AbortSignal) => Promise<string>) | undefined;
  /** Adds a take the person asked for; false when it has to be reviewed instead. */
  readonly onAddSpeech?: (proposalId: string) => Promise<boolean>;
  readonly onAudioStaged?: (id: string) => void;
  readonly reviewSlot?: ReactNode | undefined;
  readonly serverStatusLabel?: string | undefined;
  /** Whether the local server is reachable; shown beside the project title. */
  readonly connected?: boolean | undefined;
  /** Edits shown on screen that the server has not confirmed yet. */
  readonly pendingEdits?: number | undefined;
  /** Actions shown in the agent panel's own header. */
  readonly conversationTitle?: string | undefined;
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
  /** Sends a manual edit through the server's command path; waits for commit only when requested. */
  readonly onSubmitEdit?:
    ((plan: PlannedEdit, options?: SubmitEditOptions) => Promise<unknown>) | undefined;
  /** Bakes and registers a manual motion sequence before its edit is queued. */
  readonly onPrepareMotionSequence?:
    ((request: MotionSequenceRequest) => Promise<PreparedMotionSequence>) | undefined;
  /** Makes a picture of a video frame and holds it on the timeline. Rejects with the reason. */
  readonly onFreezeFrame?: ((request: FreezeFrameRequest) => Promise<void>) | undefined;
  readonly soundLibrary?: SoundLibraryApi | undefined;
  readonly musicLibrary?: MusicLibraryApi | undefined;
  /** True while edits cannot be sent (no connection, an edit pending, recovery needed). */
  readonly editingDisabled?: boolean | undefined;
  /** The server's answer to the last refused edit, shown on the timeline. */
  readonly editError?: string | null | undefined;
  readonly exportState?: ExportState | undefined;
  readonly defaultExportDirectory?: string | undefined;
  readonly onExport?: ((options: ExportOptions) => void) | undefined;
  readonly onCancelExport?: (() => void) | undefined;
  /** Non-destructive override project shown in PreviewMonitor (e.g. proposal "After" preview). */
  readonly previewProject?: WorkspaceProjectView | null | undefined;
  /** Direct Before/After toggle shown on the timeline whenever a staged proposal can be previewed. */
  readonly proposalPreview?: TimelineProposalPreview | undefined;
  /** Clip IDs removed by the open proposal, highlighted when viewing Before. */
  readonly proposalRemovedClipIds?: ReadonlySet<string> | undefined;
  /** Explicit navigation target from Review rows or the timeline change stepper. */
  readonly requestedFocus?:
    | {
        readonly seq: number;
        readonly time?: RationalTime | undefined;
        readonly clipId?: string | undefined;
      }
    | undefined;
  /** Synchronous getter for playhead context at prompt send time (no playback re-renders). */
  readonly playheadContextRef?: { current: (() => string | null) | null } | undefined;
  /** Shares the header's polled local task list with AgentChatPanel's LiveWork. */
  readonly onLocalTasksChange?: ((tasks: readonly LocalTaskStatus[]) => void) | undefined;
  /** Current chat turn identity, used to guard one-time proposal auto-seek against user interaction. */
  readonly activeTurnKey?: string | undefined;
  /** One-time playhead target for the first previewable proposal of a turn. */
  readonly proposalAutoSeek?:
    { readonly turnKey: string; readonly time: RationalTime } | null | undefined;
  readonly onRightTabChange?: ((tab: RightPanelTab) => void) | undefined;
  readonly requestedRightTab?: { readonly tab: RightPanelTab; readonly seq: number } | undefined;
  /** Fetches a template clip's PNG for the preview. */
  readonly loadTemplateImage?: TemplateImageLoader | undefined;
  /** `label` is shown in the chat composer; `reference` is sent to the agent with a message. */
  readonly onSelectionSummaryChange?:
    ((label: string | null, reference: string | null) => void) | undefined;
  readonly hasReviewableProposal?: boolean | undefined;
  /** Draws one subtitle for the preview with the export's renderer. */
  readonly loadCaptionImage?: CaptionImageLoader | undefined;
  /** Draws the letters a clip is seen through. */
  readonly loadShapeText?: ShapeTextLoader | undefined;
  readonly translateCaptions?:
    | ((
        input: Parameters<TranslateCaptionsFn>[0] & {
          readonly provider?: TranslationProviderKind | undefined;
          readonly model?: string | undefined;
          readonly reasoningEffort?: string | undefined;
        },
        signal?: AbortSignal,
      ) => ReturnType<TranslateCaptionsFn>)
    | undefined;
  /** Creating and opening projects; absent without a server. */
  readonly projects?:
    | {
        readonly library: LibraryResponse | null;
        readonly listFolder: ListFolder;
        readonly loadCover?: ProjectStartProps['loadCover'];
        readonly loadThumb?: ProjectStartProps['loadThumb'];
        readonly onCreate: ProjectStartProps['onCreate'];
        /** Creates a project and sends the prompt in its chat, after the media if it has any. */
        readonly onStartPrompt?: (
          input: Parameters<ProjectStartProps['onCreate']>[0],
          prompt: string,
          hasMedia: boolean,
        ) => Promise<void>;
        /** How the import of a prompt's media ended; null when it failed. */
        readonly onStartMedia?: (outcome: ImportOutcome | null) => void;
        readonly onOpen: ProjectStartProps['onOpen'];
        readonly onRename?: ProjectStartProps['onRename'];
        readonly onDuplicate?: ProjectStartProps['onDuplicate'];
        readonly onRemove?: ProjectStartProps['onRemove'];
        readonly onDelete?: ProjectStartProps['onDelete'];
        /** Called when the project list is about to be shown again. */
        readonly onRefresh: () => void;
        readonly onGoHome?: (() => void) | undefined;
      }
    | undefined;
  readonly importing?:
    | {
        readonly progress: MediaImportProgress | null;
        readonly onImport: ImportDialogProps['onImport'];
        readonly uploadProgress?: ImportDialogProps['uploadProgress'];
        readonly onUpload?: ImportDialogProps['onUpload'];
        readonly onCancelUpload?: ImportDialogProps['onCancelUpload'];
      }
    | undefined;
  /** Reading, reviewing and adding subtitles from a transcript; the tab is hidden without it. */
  readonly transcripts?: TranscriptApi | undefined;
  /** Authenticated dubbing client connected to the local Kator server. */
  readonly translationCatalog?:
    readonly import('@kator/contracts').ProviderCatalogEntry[] | undefined;
  readonly dubbingClient?: DubbingClient | undefined;
  /** Settings → Local AI model management; the section is hidden without it. */
  readonly localAiApi?: LocalAiApi | undefined;
  readonly uploadsApi?: UploadsApi | undefined;
  readonly hardwareApi?: HardwareApi | undefined;
  readonly previewStorageApi?: PreviewStorageApi | undefined;
  readonly diagnosticsApi?: DiagnosticsApi | undefined;
  /** Lists and chooses a video's audio track (Matroska files). */
  readonly audioTracks?: AudioTrackApi | undefined;
  /** Builds and reports preview proxies for the monitor. */
  readonly proxyPreparation?: ProxyPreparationApi | undefined;
  /** Shared header background task status/cancel feed; hidden without it. */
  readonly localTasksApi?: LocalTasksApi | undefined;
  /** Incremented after local model install/verify/remove so OCR availability refreshes. */
  readonly localModelRevision?: number | undefined;
  readonly agentSettings?: AgentSettingsConfig | undefined;
  readonly outsideAgents?: OutsideAgentsState | undefined;
  readonly requestedSettings?:
    { readonly section: SettingsSectionId; readonly seq: number } | undefined;
}

function hasPlayableVideoAtPlayhead(
  film: WorkspaceProjectView | null,
  playhead: RationalTime,
): boolean {
  if (!film) return false;
  const project = flatProject(film);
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
        !isSheet(entry.clip) &&
        // Drawn into its group's picture, never as the main one.
        !entry.clip.piece?.boxed &&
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

const SAVE_STATE_KEYS: Record<
  SaveState,
  'header.save.offline' | 'header.save.saving' | 'header.save.saved'
> = {
  offline: 'header.save.offline',
  saving: 'header.save.saving',
  saved: 'header.save.saved',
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
  onSwitchProject,
}: {
  readonly onSwitchProject?: (() => void) | undefined;
  readonly project: WorkspaceProjectView | null;
  readonly connected: boolean;
  readonly pendingEdits: number;
  readonly serverStatusLabel: string;
}) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const state = saveStateOf(connected, pendingEdits);

  if (!project) {
    return <span className="kator-project-status__empty">{t('header.home')}</span>;
  }
  const fps = project.fpsNumerator / project.fpsDenominator;
  const fpsText = Number.isInteger(fps) ? String(fps) : fps.toFixed(3);

  return (
    <div className="kator-project-status">
      <Popover
        id="kator-project-status-details"
        open={open}
        onOpenChange={setOpen}
        side="bottom"
        align="center"
        ariaLabel={t('header.projectDetails')}
        triggerVariant="ghost"
        triggerSize="sm"
        triggerClassName="kator-project-status__button"
        triggerTitle={t('header.projectDetails')}
        triggerLabel={
          <>
            <span className="kator-project-status__name">{project.projectName}</span>
            <span className="kator-num kator-project-status__rev">{project.revision}</span>
          </>
        }
      >
        <div className="kator-project-status__details">
          <dl className="kator-kv-list">
            <dt>{t('header.connection')}</dt>
            <dd>{serverStatusLabel.replace(/^Server:\s*/, '')}</dd>
            <dt>{t('header.revision')}</dt>
            <dd className="kator-num">{project.revision}</dd>
            <dt>{t('header.format')}</dt>
            <dd className="kator-num">
              {t('header.formatValue', { version: PHASE_0_PROJECT_SCHEMA_VERSION })}
            </dd>
            <dt>{t('header.frameRate')}</dt>
            <dd className="kator-num">{t('header.fpsValue', { fps: fpsText })}</dd>
            <dt>{t('header.contents')}</dt>
            <dd>
              {t('header.contentsSummary', {
                mediaCount: project.media.length,
                clipCount: project.clips.length,
                trackCount: project.tracks.length,
              })}
            </dd>
          </dl>
          {onSwitchProject ? (
            <Button
              size="sm"
              variant="secondary"
              disabled={pendingEdits > 0}
              onClick={() => {
                setOpen(false);
                onSwitchProject();
              }}
            >
              {t('header.newOrOpenProject')}
            </Button>
          ) : null}
        </div>
      </Popover>
      <span
        className={`kator-project-status__state kator-project-status__state--${state}`}
        role="status"
      >
        <span
          key={state === 'saved' ? `saved-${project.revision}` : state}
          className="kator-project-status__icon"
          aria-hidden="true"
        >
          {state === 'saving' ? (
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
              <circle
                cx="8"
                cy="8"
                r="5.5"
                stroke="currentColor"
                strokeOpacity="0.25"
                strokeWidth="1.75"
              />
              <path
                d="M13.5 8a5.5 5.5 0 0 0-5.5-5.5"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
              />
            </svg>
          ) : state === 'offline' ? (
            <AlertTriangleIcon size={16} />
          ) : (
            <CheckIcon size={16} />
          )}
        </span>
        {t(SAVE_STATE_KEYS[state])}
      </span>
    </div>
  );
}

type EditorDialog = 'beats' | 'export' | 'import' | 'settings';

interface EditorHeaderProps extends Pick<
  EditorShellProps,
  | 'projects'
  | 'connected'
  | 'pendingEdits'
  | 'serverStatusLabel'
  | 'canUndo'
  | 'canRedo'
  | 'onUndo'
  | 'onRedo'
  | 'agentBusy'
  | 'localTasksApi'
  | 'onLocalTasksChange'
  | 'exportState'
  | 'onExport'
  | 'onCancelExport'
> {
  readonly project: WorkspaceProjectView | null;
  readonly resolvedTheme: ResolvedTheme;
  readonly sidebarId: string;
  readonly sidebarOpen: boolean;
  readonly inspectorOpen: boolean;
  readonly onOpenDubTask?: (() => void) | undefined;
  readonly canImport: boolean;
  readonly onOpenImport: () => void;
  readonly onToggleSidebar: () => void;
  readonly onToggleInspector: () => void;
  readonly projectsSidebarOpen?: boolean | undefined;
  readonly onToggleProjectsSidebar?: (() => void) | undefined;
  readonly showHome?: boolean | undefined;
  readonly showWelcome?: boolean | undefined;
  readonly homeSearch: string;
  readonly onHomeSearchChange: (value: string) => void;
  readonly onToggleHome?: (() => void) | undefined;
  readonly onOpenDialog: (dialog: EditorDialog) => void;
  /** Absent outside the desktop app. */
  readonly updateStatus?: UpdateStatus | undefined;
  readonly onDownloadUpdate?: DesktopUpdate['download'] | undefined;
  readonly onInstallUpdate?: DesktopUpdate['install'] | undefined;
  readonly onOpenUpdate: () => void;
  readonly localAiApi?: LocalAiApi | undefined;
  readonly onOpenLocalAi: () => void;
  readonly reviewOpen: boolean;
  /** A proposal is waiting for the user's decision. */
  readonly reviewPending: boolean;
  readonly onToggleReview: () => void;
}

/** Closing the panel from inside it returns focus here. */
const HISTORY_BUTTON_ID = 'kator-history-button';

/** Memoized, with the tabs below: the shell redraws on every playback step. */
const EditorHeader = memo(function EditorHeader({
  project,
  resolvedTheme,
  projects,
  connected = false,
  pendingEdits = 0,
  serverStatusLabel = '',
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  sidebarId,
  sidebarOpen,
  agentBusy,
  localTasksApi,
  onLocalTasksChange,
  onOpenDubTask,
  inspectorOpen,
  exportState,
  onExport,
  onCancelExport,
  canImport,
  onOpenImport,
  onToggleSidebar,
  onToggleInspector,
  projectsSidebarOpen,
  onToggleProjectsSidebar,
  showHome,
  showWelcome,
  homeSearch,
  onHomeSearchChange,
  onToggleHome,
  onOpenDialog,
  updateStatus,
  onDownloadUpdate,
  onInstallUpdate,
  onOpenUpdate,
  localAiApi,
  onOpenLocalAi,
  reviewOpen,
  reviewPending,
  onToggleReview,
}: EditorHeaderProps) {
  const { t, locale } = useI18n();
  const desktopShell = isDesktopShell();
  /** The home screen fills the window under this bar, which then shares its surface. */
  const home = Boolean(projects) && (!project || Boolean(showHome));
  return (
    <ContextMenuGroup<'header'>
      items={(payload) => {
        if (!payload) return [];
        const entries: ContextMenuEntry[] = [
          {
            id: 'undo',
            label: t('header.undo'),
            shortcut: 'Ctrl+Z',
            disabled: !canUndo,
            onSelect: () => onUndo?.(),
          },
          {
            id: 'redo',
            label: t('header.redo'),
            shortcut: 'Ctrl+Shift+Z',
            disabled: !canRedo,
            onSelect: () => onRedo?.(),
          },
          { type: 'separator', id: 'sep-header-1' },
        ];
        if (onToggleHome && !home) {
          entries.push({
            id: 'projects',
            label: t('header.projectsTitle'),
            onSelect: onToggleHome,
          });
        }
        if (canImport) {
          entries.push({
            id: 'import',
            label: t('header.importMedia'),
            onSelect: onOpenImport,
          });
        }
        if (project) {
          entries.push({
            id: 'export',
            label: t('header.exportEllipsis'),
            disabled: !onExport && !onCancelExport && exportState?.status !== 'completed',
            onSelect: () => onOpenDialog('export'),
          });
        }
        entries.push(
          { type: 'separator', id: 'sep-header-2' },
          {
            id: 'settings',
            label: t('header.settingsEllipsis'),
            shortcut: 'Ctrl+,',
            onSelect: () => {
              onOpenDialog('settings');
            },
          },
        );
        return entries;
      }}
    >
      <ContextMenuTrigger payload="header">
        <header
          className={`kator-editor-header${desktopShell ? ' kator-editor-header--desktop' : ''}${home ? ' kator-editor-header--home' : ''}${projects && projectsSidebarOpen ? ' kator-editor-header--projects-sidebar' : ''}`}
          {...(desktopShell ? { 'data-tauri-drag-region': 'deep' } : {})}
        >
          <div className="kator-editor-header__left">
            {showWelcome ? null : (
              <>
                {projects && onToggleProjectsSidebar ? (
                  <ToggleButton
                    variant="ghost"
                    size="sm"
                    pressed={Boolean(projectsSidebarOpen)}
                    onPressedChange={onToggleProjectsSidebar}
                    className="kator-btn--icon"
                    aria-label={t('header.projectsTitle')}
                    title={t('header.projectsTitle')}
                  >
                    <PanelLeftIcon size={16} />
                  </ToggleButton>
                ) : null}
                {project && onToggleHome && !showHome ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="kator-header-brand"
                    aria-label={t('header.home')}
                    title={t('header.home')}
                    onClick={onToggleHome}
                  >
                    <KatorMark size={20} />
                    <span className="kator-editor-header__title">Kator</span>
                  </Button>
                ) : (
                  <div className="kator-header-brand">
                    <KatorMark size={20} />
                    <span className="kator-editor-header__title">Kator</span>
                  </div>
                )}
                {project && onToggleHome && showHome ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="kator-home-back"
                    aria-label={t('header.backToProject', { name: project.projectName })}
                    title={t('header.backToProject', { name: project.projectName })}
                    onClick={onToggleHome}
                  >
                    <ArrowLeftIcon size={16} />
                    <span>{project.projectName}</span>
                  </Button>
                ) : null}
              </>
            )}
          </div>

          <div className="kator-editor-header__center">
            {home ? null : (
              <>
                {!showHome && (project || !projects) ? (
                  <>
                    <IconButton
                      id={`${sidebarId}-trigger`}
                      variant="ghost"
                      size="sm"
                      className="kator-sidebar-trigger"
                      aria-label={t('header.toggleSidebar')}
                      aria-expanded={sidebarOpen}
                      aria-controls={sidebarOpen ? sidebarId : undefined}
                      aria-description={agentBusy ? t('header.agentWorking') : undefined}
                      title={sidebarOpen ? t('header.hideSidebar') : t('header.showSidebar')}
                      onClick={() => onToggleSidebar()}
                    >
                      <PanelLeftIcon size={16} />
                      {agentBusy ? (
                        <span className="kator-sidebar-trigger__busy" aria-hidden="true" />
                      ) : null}
                    </IconButton>
                    <IconButton
                      variant="ghost"
                      size="sm"
                      disabled={!canUndo}
                      aria-label={t('header.undo')}
                      title={t('header.undoTitle')}
                      data-agent-confirm="Reverses the last edit and creates a new project revision"
                      onClick={onUndo}
                    >
                      <UndoIcon size={16} />
                    </IconButton>
                    <IconButton
                      variant="ghost"
                      size="sm"
                      disabled={!canRedo}
                      aria-label={t('header.redo')}
                      title={t('header.redoTitle')}
                      data-agent-confirm="Re-applies a reversed edit and creates a new project revision"
                      onClick={onRedo}
                    >
                      <RedoIcon size={16} />
                    </IconButton>
                  </>
                ) : null}
                <ProjectStatus
                  project={project}
                  connected={connected}
                  pendingEdits={pendingEdits}
                  serverStatusLabel={serverStatusLabel}
                  onSwitchProject={onToggleHome}
                />
              </>
            )}
          </div>

          <div className="kator-editor-header__right">
            <LocalTasksIndicator
              api={localTasksApi}
              onOpenDub={onOpenDubTask}
              onTasksChange={onLocalTasksChange}
            />
            {localAiApi ? <ModelDownloadButton api={localAiApi} onOpen={onOpenLocalAi} /> : null}
            {updateStatus && onDownloadUpdate && onInstallUpdate ? (
              <UpdateButton
                status={updateStatus}
                onDownload={onDownloadUpdate}
                onInstall={onInstallUpdate}
                onOpenDetails={onOpenUpdate}
              />
            ) : null}
            {!showHome && project ? (
              <ToggleButton
                id={HISTORY_BUTTON_ID}
                variant="ghost"
                pressed={reviewOpen}
                onPressedChange={onToggleReview}
                className="kator-btn--icon kator-history-trigger"
                aria-label={t('header.history')}
                aria-description={reviewPending ? t('common.pendingReview') : undefined}
                title={reviewPending ? t('header.historyPending') : t('header.history')}
              >
                <HistoryIcon size={16} />
                {reviewPending ? (
                  <span className="kator-history-trigger__dot" aria-hidden="true" />
                ) : null}
              </ToggleButton>
            ) : null}
            {showWelcome ? null : (
              <IconButton
                variant="ghost"
                size="sm"
                aria-label={t('header.settings')}
                title={t('header.settingsTitle')}
                aria-haspopup="dialog"
                onClick={() => {
                  onOpenDialog('settings');
                }}
              >
                <GearIcon size={16} />
              </IconButton>
            )}
            {!showHome && (project || !projects) ? (
              <>
                {exportState?.status === 'failed' ? (
                  <span title={exportState.error}>
                    <StatusBadge tone="danger" label={t('header.exportFailedBadge')} />
                  </span>
                ) : null}
                <Button
                  variant="export"
                  size="sm"
                  disabled={
                    !project ||
                    (!onExport &&
                      !onCancelExport &&
                      exportState?.status !== 'completed' &&
                      pendingEdits === 0)
                  }
                  aria-haspopup="dialog"
                  onClick={() => onOpenDialog('export')}
                  title={
                    !project
                      ? t('header.openProjectFirst')
                      : exportState?.status === 'completed' && exportState.outputPath
                        ? t('header.exportSavedTo', { path: exportState.outputPath })
                        : t('header.exportFromOriginalsTitle')
                  }
                >
                  <DownloadIcon size={16} />
                  {exportState?.status === 'running'
                    ? t('header.exportingPercent', {
                        pct: Math.round(exportState.progress * 100),
                      })
                    : t('header.export')}
                </Button>
              </>
            ) : null}
            {desktopShell ? <DesktopWindowControls theme={resolvedTheme} /> : null}
          </div>
        </header>
      </ContextMenuTrigger>
    </ContextMenuGroup>
  );
});

const SidebarTabs = memo(function SidebarTabs({
  sidebarId,
  view,
  agentBusy,
  onSelect,
}: {
  readonly sidebarId: string;
  readonly view: 'media' | 'agent';
  readonly agentBusy: boolean | undefined;
  readonly onSelect: (view: 'media' | 'agent') => void;
}) {
  const { t, locale } = useI18n();
  return (
    <Tabs
      ariaLabel={t('shell.sidebarTabsAria')}
      activeId={view}
      onSelect={onSelect}
      items={[
        {
          id: 'media',
          label: t('shell.tab.media'),
          panelId: `${sidebarId}-media`,
          icon: <FilmIcon size={16} />,
        },
        {
          id: 'agent',
          label: t('shell.tab.agent'),
          panelId: `${sidebarId}-agent`,
          icon: <TerminalIcon size={16} />,
          dot: agentBusy,
          dotLabel: t('header.agentWorking'),
        },
      ]}
    />
  );
});

/** Persistent viewport-bounded Phase 0 editor shell (docs/09-ux-ui-guidelines.md). */
const LAYOUT_STORAGE_KEY = 'kator.workspace.layout.v1';

/** The separated sound of a video on the timeline, which is offered as that one video. */
function isSoundOfPicture(project: WorkspaceProjectView, clip: TimelineClipView): boolean {
  const kinds = new Map(project.tracks.map((track) => [track.id, track.kind]));
  return (
    kinds.get(clip.trackId) === 'audio' &&
    linkedPartners(project, clip).some(
      (other) => other.mediaId === clip.mediaId && kinds.get(other.trackId) !== 'audio',
    )
  );
}

/** Wide enough for Projects beside the panels at their default widths and a usable preview. */
const PROJECTS_BESIDE_EDITOR = '(min-width: 1536px)';
const EDITOR_PROJECTS_KEY = 'kator.projects.sidebar.open.v1';

/** The person's own choice, or null before they made one. */
function readEditorProjectsOpen(): boolean | null {
  try {
    const saved = window.localStorage.getItem(EDITOR_PROJECTS_KEY);
    return saved === null ? null : saved === 'true';
  } catch {
    return null;
  }
}

export function EditorShell({
  initialProject = null,
  clientId = 'client-local-1',
  agentSlot,
  agentBusy,
  agentScene,
  agentRenderedClips,
  resolveAgentRenderedClip,
  onAddSpeech,
  onAudioStaged,
  reviewSlot,
  serverStatusLabel = 'Server: disconnected',
  connected = false,
  pendingEdits = 0,
  conversationTitle,
  agentActions,
  uiBridgeRegistry,
  uiClientId,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
  onSubmitEdit,
  onPrepareMotionSequence,
  onFreezeFrame,
  soundLibrary,
  musicLibrary,
  editingDisabled = false,
  editError = null,
  exportState,
  defaultExportDirectory,
  onExport,
  onCancelExport,
  previewProject,
  proposalPreview,
  proposalRemovedClipIds,
  requestedFocus,
  playheadContextRef,
  onLocalTasksChange,
  activeTurnKey,
  proposalAutoSeek,
  onRightTabChange,
  requestedRightTab,
  loadTemplateImage,
  onSelectionSummaryChange,
  hasReviewableProposal,
  loadCaptionImage,
  loadShapeText,
  translateCaptions,
  projects,
  importing,
  transcripts,
  translationCatalog,
  dubbingClient,
  localAiApi,
  uploadsApi,
  hardwareApi,
  previewStorageApi,
  diagnosticsApi,
  audioTracks,
  proxyPreparation,
  localTasksApi,
  localModelRevision = 0,
  agentSettings,
  outsideAgents,
  requestedSettings,
}: EditorShellProps) {
  const film = initialProject;
  // While a group is open, the timeline and the Inspector have only its pieces. The preview, the
  // subtitles and everything about the whole project keep the film.
  const [openGroupId, setOpenGroupId] = useState<string | null>(null);
  const project = useMemo(() => openGroup(film, openGroupId) ?? film, [film, openGroupId]);
  const shownFilm = previewProject ?? film;
  const activePreviewProject = useMemo(
    () => openGroup(shownFilm, openGroupId) ?? shownFilm,
    [shownFilm, openGroupId],
  );
  const [rawState, dispatch] = useReducer(workspaceReducer, clientId, (id) => {
    let saved: string | null = null;
    try {
      saved =
        window.localStorage.getItem(LAYOUT_STORAGE_KEY) ??
        window.localStorage.getItem(`kator.workspace.layout.${id}`);
    } catch {
      saved = null;
    }
    return createInitialWorkspaceState(id, parseLayoutPrefs(saved));
  });
  useEffect(() => {
    try {
      window.localStorage.setItem(LAYOUT_STORAGE_KEY, serializeLayoutPrefs(rawState));
    } catch {
      // Storage can be unavailable (private window); preferences still apply for this session.
    }
  }, [
    rawState.mediaWidth,
    rawState.inspectorWidth,
    rawState.timelineHeight,
    rawState.mediaCollapsed,
    rawState.agentCollapsed,
    rawState.inspectorCollapsed,
    rawState.activeRightTab,
    rawState.timelineZoom,
  ]);
  const state = reconcileSelection(rawState, activePreviewProject);
  const sidebarId = useId();
  const sidebarOpen = !state.mediaCollapsed || !state.agentCollapsed;

  const [seekVersion, setSeekVersion] = useState(0);
  const [seekIntent, setSeekIntent] = useState<SeekIntent>('commit');
  const [previewVideoEl, setPreviewVideoEl] = useState<HTMLVideoElement | null>(null);
  const [previewAudioEl, setPreviewAudioEl] = useState<HTMLAudioElement | null>(null);
  const [previewMuted, setPreviewMuted] = useState(false);
  const [ocrRegion, setOcrRegion] = useState<OcrRegion>(DEFAULT_OCR_REGION);
  const [ocrBoundaryActive, setOcrBoundaryActive] = useState(false);

  const fpsNumerator = activePreviewProject?.fpsNumerator ?? 30000;
  const fpsDenominator = activePreviewProject?.fpsDenominator ?? 1001;
  const projectDuration = useMemo(() => getProjectDuration(project), [project]);
  const activePreviewDuration = useMemo(
    () => (previewProject ? getProjectDuration(previewProject) : projectDuration),
    [previewProject, projectDuration],
  );
  const statePreviewPlayhead = useMemo(() => {
    if (!previewProject) return state.playhead;
    return compareRationalTime(state.playhead, activePreviewDuration) > 0
      ? activePreviewDuration
      : state.playhead;
  }, [previewProject, state.playhead, activePreviewDuration]);
  const durationSeconds = Math.max(0, rationalTimeToSeconds(activePreviewDuration));
  // While playing, the playhead lives in this clock instead of editor state, so a playback frame
  // renders only the preview, the timeline's playhead marker and the captions list.
  const [playbackClock] = useState(() => new PlaybackClock(statePreviewPlayhead));
  const [isScrubbing, setIsScrubbing] = useState(false);
  const isScrubbingRef = useRef(false);
  isScrubbingRef.current = isScrubbing;
  const committedPlayheadRef = useRef(statePreviewPlayhead);
  const clockIsLiveRef = useRef(state.isPlaying || isScrubbing);
  clockIsLiveRef.current = state.isPlaying || isScrubbing;
  const wasPlayingRef = useRef(state.isPlaying);
  const lastCommittedRef = useRef(statePreviewPlayhead);
  const committedMovedRef = useRef(false);
  if (lastCommittedRef.current !== statePreviewPlayhead) {
    // A seek, a step or a stop at the end: the editor state leads, and the preview and timeline
    // rendered below must already see it.
    lastCommittedRef.current = statePreviewPlayhead;
    committedMovedRef.current = true;
    playbackClock.prime(statePreviewPlayhead);
  }
  // When playback stops, the clock already holds the frame reached while state.playhead still
  // holds the old committed value. Render from the clock now and let the layout effect commit it,
  // so pausing never shows a stale frame before correcting.
  const stoppingWithStalePlayhead =
    wasPlayingRef.current && !state.isPlaying && !isScrubbing && !committedMovedRef.current;
  const previewPlayhead = stoppingWithStalePlayhead ? playbackClock.get() : statePreviewPlayhead;
  committedPlayheadRef.current = previewPlayhead;
  const playheadSeconds = Math.max(0, rationalTimeToSeconds(previewPlayhead));
  // The live playhead: the clock while playing or scrubbing, the editor state otherwise.
  const playheadRef = useMemo(
    () => ({
      get current(): RationalTime {
        return clockIsLiveRef.current ? playbackClock.get() : committedPlayheadRef.current;
      },
    }),
    [playbackClock],
  );
  useLayoutEffect(() => {
    const moved = committedMovedRef.current;
    committedMovedRef.current = false;
    const stopped = wasPlayingRef.current && !state.isPlaying;
    wasPlayingRef.current = state.isPlaying;
    if (moved) {
      playbackClock.notify();
    } else if (stopped && !isScrubbing) {
      // Playback stopped: the editor state takes the position the clock reached.
      const live = playbackClock.get();
      if (live.ticks !== statePreviewPlayhead.ticks) dispatch({ type: 'set_playhead', time: live });
    }
  }, [statePreviewPlayhead, state.isPlaying, isScrubbing, playbackClock]);
  const subscribeClock = playbackClock.subscribe;
  const readOnPlayableVideo = () => hasPlayableVideoAtPlayhead(shownFilm, playheadRef.current);
  const isOnPlayableVideo = useSyncExternalStore(
    subscribeClock,
    readOnPlayableVideo,
    readOnPlayableVideo,
  );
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

  // Switching between the accepted project and a proposal's After preview replaces the whole
  // clip map. Stop playback and seek once cleanly instead of letting an old playing element jump.
  const previewViewKey = previewProject?.revision ?? null;
  const lastPreviewViewKeyRef = useRef(previewViewKey);
  useEffect(() => {
    if (lastPreviewViewKeyRef.current === previewViewKey) return;
    lastPreviewViewKeyRef.current = previewViewKey;
    dispatch({ type: 'toggle_playing', playing: false });
    if (compareRationalTime(playheadRef.current, activePreviewDuration) > 0) {
      dispatch({ type: 'set_playhead', time: activePreviewDuration });
    }
    setSeekIntent('commit');
    setSeekVersion((prev) => prev + 1);
  }, [previewViewKey, activePreviewDuration]);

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
  const clipsRef = useRef(project?.clips);
  clipsRef.current = project?.clips;
  // Once opened, the transcript tab stays mounted so switching tabs keeps what was loaded.
  const [transcriptOpened, setTranscriptOpened] = useState(false);
  useEffect(() => {
    if (state.activeRightTab === 'transcript') setTranscriptOpened(true);
  }, [state.activeRightTab]);
  const rightTabRef = useRef(state.activeRightTab);
  rightTabRef.current = state.activeRightTab;
  const scriptTableRef = useRef(state.scriptTable);
  scriptTableRef.current = state.scriptTable;
  // The media item open in the preview panel. Playing, seeking or selecting on the timeline shows
  // the timeline again.
  const [sourceMediaId, setSourceMediaId] = useState<string | null>(null);
  const renderedClip = agentRenderedClips?.find(
    ({ mediaId }) => `rendered:${mediaId}` === sourceMediaId,
  );
  const renderedMediaId = renderedClip?.mediaId;
  const [renderPreviewAttempt, retryRenderedPreview] = useState(0);
  const [renderedFile, setRenderedFile] = useState<{ mediaId: string; url: string | null } | null>(
    null,
  );
  useEffect(() => {
    if (!renderedMediaId || !resolveAgentRenderedClip) return;
    const controller = new AbortController();
    void resolveAgentRenderedClip(renderedMediaId, controller.signal).then(
      (url) => {
        if (!controller.signal.aborted) setRenderedFile({ mediaId: renderedMediaId, url });
      },
      () => {
        if (!controller.signal.aborted) setRenderedFile({ mediaId: renderedMediaId, url: null });
      },
    );
    return () => {
      controller.abort();
      setRenderedFile(null);
    };
  }, [renderedMediaId, resolveAgentRenderedClip, renderPreviewAttempt]);
  useEffect(() => {
    if (sourceMediaId?.startsWith('rendered:') && !renderedMediaId) setSourceMediaId(null);
  }, [renderedMediaId, sourceMediaId]);
  const renderedFileUrl =
    renderedFile && renderedFile.mediaId === renderedMediaId ? renderedFile.url : undefined;
  const sourceMedia: MediaItemView | null =
    renderedClip && project && sourceMediaId
      ? {
          id: sourceMediaId,
          name: renderedClip.name,
          kind: 'video',
          durationSeconds: renderedClip.seconds,
          timebaseNumerator: project.fpsNumerator,
          timebaseDenominator: project.fpsDenominator,
          status: 'ready',
          hasAudio: false,
          previewUrl: renderedFileUrl ?? undefined,
        }
      : (!previewProject && project?.media.find((item) => item.id === sourceMediaId)) || null;
  const sourceControlsRef = useRef<SourceControls | null>(null);
  const sourceOpenRef = useRef(false);
  sourceOpenRef.current = sourceMedia !== null;
  const handlePreviewMedia = useCallback((mediaId: string) => {
    dispatch({ type: 'toggle_playing', playing: false });
    setSourceMediaId(mediaId);
  }, []);
  const handlePlayRenderedClip = resolveAgentRenderedClip
    ? (mediaId: string) => {
        const id = `rendered:${mediaId}`;
        if (id === sourceMediaId) {
          if (renderedFileUrl === null) {
            retryRenderedPreview((attempt) => attempt + 1);
            return;
          }
          sourceControlsRef.current?.seek('start');
          sourceControlsRef.current?.play(true);
          return;
        }
        handlePreviewMedia(id);
      }
    : undefined;
  const handleCloseSource = useCallback(() => setSourceMediaId(null), []);
  // Marked parts of sources, for this session and project. Never saved with the project.
  const [sourceRanges, setSourceRanges] = useState<Readonly<Record<string, SourceRange | null>>>(
    {},
  );
  const [clipboard, setClipboard] = useState<ClipClipboard | null>(null);
  useEffect(() => {
    if (state.isPlaying) setSourceMediaId(null);
  }, [state.isPlaying]);
  const handleSelectTimelineClip = useCallback(
    (
      id: string | undefined,
      mode: 'replace' | 'toggle' | 'range' | 'clear',
      orderedIds: readonly string[],
    ) => {
      if (activeTurnKeyRef.current) userInteractedTurnRef.current = activeTurnKeyRef.current;
      if (id) setSourceMediaId(null);
      dispatch({ type: 'select_timeline', id, mode, orderedIds });
      if (!id || mode !== 'replace') return;
      // Show the tab that edits what was picked, unless version history is open.
      const isCaption = Boolean(clipsRef.current?.find((clip) => clip.id === id)?.caption);
      const wanted = isCaption ? 'captions' : 'inspector';
      const other = isCaption ? 'inspector' : 'captions';
      // The script table stays open while footage is picked under it.
      if (rightTabRef.current === 'captions' && scriptTableRef.current) return;
      if (rightTabRef.current === other) dispatch({ type: 'set_right_tab', tab: wanted });
    },
    [],
  );
  const handleScriptTable = useCallback((open: boolean) => {
    dispatch({ type: 'set_script_table', open });
  }, []);
  // Panels opened from the title bar and the timeline toolbar take the Inspector's place. Closing
  // version history shows the panel that was open before it; closing any other shows the Inspector.
  // A side that was collapsed collapses again.
  const openPanel = state.inspectorCollapsed ? null : state.activeRightTab;
  const beforeReviewRef = useRef<RightPanelTab>('inspector');
  const wasCollapsedRef = useRef(false);
  useEffect(() => {
    if (state.activeRightTab !== 'review') beforeReviewRef.current = state.activeRightTab;
    if (openPanel === 'inspector') wasCollapsedRef.current = false;
  }, [state.activeRightTab, openPanel]);
  const handleTogglePanel = useCallback(
    (panel: RightPanelTab) => {
      if (openPanel !== panel) {
        if (openPanel === null) wasCollapsedRef.current = true;
        dispatch({ type: 'set_right_tab', tab: panel });
        return;
      }
      const collapse = wasCollapsedRef.current;
      dispatch({
        type: 'set_right_tab',
        tab: panel === 'review' ? beforeReviewRef.current : 'inspector',
      });
      if (collapse) dispatch({ type: 'toggle_inspector_collapsed', collapsed: true });
    },
    [openPanel],
  );
  const handleToggleReview = useCallback(() => handleTogglePanel('review'), [handleTogglePanel]);
  const handleClosePanel = useCallback(() => {
    if (openPanel === null || openPanel === 'inspector') return;
    handleTogglePanel(openPanel);
    document
      .getElementById(openPanel === 'review' ? HISTORY_BUTTON_ID : toolPanelButtonId(openPanel))
      ?.focus();
  }, [handleTogglePanel, openPanel]);

  useEffect(() => {
    onRightTabChange?.(state.activeRightTab);
  }, [state.activeRightTab, onRightTabChange]);

  useEffect(() => {
    if (!requestedRightTab) return;
    dispatch({ type: 'toggle_inspector_collapsed', collapsed: false });
    dispatch({ type: 'set_right_tab', tab: requestedRightTab.tab });
  }, [requestedRightTab]);

  const isPlayingRef = useRef(state.isPlaying);
  isPlayingRef.current = state.isPlaying;
  const wasPlayingBeforeScrubRef = useRef(false);

  const activeTurnKeyRef = useRef(activeTurnKey);
  activeTurnKeyRef.current = activeTurnKey;
  const userInteractedTurnRef = useRef<string | null>(null);
  const autoSoughtTurnRef = useRef<string | null>(null);

  useEffect(() => {
    if (!proposalAutoSeek || !previewProject) return;
    const { turnKey, time } = proposalAutoSeek;
    if (autoSoughtTurnRef.current === turnKey) return;
    if (userInteractedTurnRef.current === turnKey) return;
    if (isPlayingRef.current || isScrubbingRef.current) return;
    autoSoughtTurnRef.current = turnKey;
    dispatch({ type: 'set_playhead', time });
    playbackClock.set(time);
    setSeekIntent('commit');
    setSeekVersion((prev) => prev + 1);
  }, [proposalAutoSeek, previewProject, playbackClock]);

  const lastAppliedFocusSeqRef = useRef(0);
  useEffect(() => {
    if (!requestedFocus || requestedFocus.seq === lastAppliedFocusSeqRef.current) return;
    lastAppliedFocusSeqRef.current = requestedFocus.seq;
    const targetProject = activePreviewProject;
    const directClip = requestedFocus.clipId
      ? targetProject?.clips.find((c) => c.id === requestedFocus.clipId)
      : undefined;
    const parentGroup =
      !directClip && requestedFocus.clipId
        ? targetProject?.groups?.find((g) => g.clips.some((c) => c.id === requestedFocus.clipId))
        : undefined;
    const clip =
      directClip ??
      (parentGroup ? targetProject?.clips.find((c) => c.id === parentGroup.id) : undefined);
    const selectId = clip?.id;
    const targetTime = requestedFocus.time ?? clip?.startTime;
    if (targetTime) {
      dispatch({ type: 'set_playhead', time: targetTime });
      playbackClock.set(targetTime);
      setSeekIntent('commit');
      setSeekVersion((prev) => prev + 1);
    }
    if (selectId) {
      dispatch({
        type: 'select_timeline',
        id: selectId,
        mode: 'replace',
        orderedIds: [selectId],
      });
    }
  }, [requestedFocus, activePreviewProject, playbackClock]);

  if (playheadContextRef) {
    playheadContextRef.current = () =>
      playheadContext(activePreviewProject, playheadRef.current, Boolean(previewProject));
  }

  const handleUserSeek = useCallback(
    (time: RationalTime, intent: SeekIntent = 'commit') => {
      if (activeTurnKeyRef.current) userInteractedTurnRef.current = activeTurnKeyRef.current;
      if (intent === 'scrub') {
        if (isPlayingRef.current && !wasPlayingBeforeScrubRef.current) {
          wasPlayingBeforeScrubRef.current = true;
          dispatch({ type: 'toggle_playing', playing: false });
        }
        // Drive continuous scrubbing through PlaybackClock so EditorShell, TimelinePanel,
        // MediaPanel, and RightPanel do not re-render on every drag frame.
        playbackClock.set(time);
        if (!isScrubbingRef.current) {
          setSourceMediaId(null);
          isScrubbingRef.current = true;
          setIsScrubbing(true);
          setSeekIntent('scrub');
        }
        return;
      }
      setSourceMediaId(null);
      if (isScrubbingRef.current) {
        isScrubbingRef.current = false;
        setIsScrubbing(false);
      }
      if (wasPlayingBeforeScrubRef.current) {
        wasPlayingBeforeScrubRef.current = false;
        dispatch({ type: 'toggle_playing', playing: true });
      }
      dispatch({ type: 'set_playhead', time });
      setSeekIntent(intent);
      setSeekVersion((prev) => prev + 1);
    },
    [playbackClock],
  );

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
      if (clipId === null) {
        dispatch({ type: 'select_timeline', id: undefined, mode: 'clear', orderedIds: [] });
        return { ok: true, state: { selectedClipId: null } };
      }
      const inside = film ? groupHolding(film, clipId) : null;
      const orderedIds = (openGroup(film, inside) ?? film)?.clips.map((c) => c.id) ?? [];
      if (!orderedIds.includes(clipId)) {
        return { ok: false, error: { code: 'NOT_FOUND', message: `Clip "${clipId}" not found.` } };
      }
      setSourceMediaId(null);
      setOpenGroupId(inside);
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
      if (tab === 'agent') dispatch({ type: 'toggle_agent_collapsed', collapsed: false });
      else dispatch({ type: 'set_right_tab', tab });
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
      allow: () => false,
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
    if (state.isPlaying) dispatch({ type: 'set_playhead', time: playheadRef.current });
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

  // J, K and L. Playing forwards faster speeds up the media; backwards has no media support, so the
  // playhead is moved back in steps, without sound.
  const [forwardRate, setForwardRate] = useState(1);
  const [reverseRate, setReverseRate] = useState(0);
  const forwardRateRef = useRef(forwardRate);
  forwardRateRef.current = forwardRate;
  useEffect(() => {
    if (!state.isPlaying) setForwardRate(1);
    else setReverseRate(0);
  }, [state.isPlaying]);
  useEffect(() => setReverseRate(0), [previewViewKey, sourceMediaId]);

  function handleShuttle(key: ShuttleKey) {
    if (!project || durationSeconds <= 0) return;
    const rate = nextShuttleRate(reverseRate || (state.isPlaying ? forwardRate : 0), key);
    wasPlayingBeforeScrubRef.current = false;
    if (rate > 0) {
      setReverseRate(0);
      if (!state.isPlaying) startOrStopPlayback();
      setForwardRate(rate);
      return;
    }
    if (state.isPlaying) dispatch({ type: 'toggle_playing', playing: false });
    setReverseRate(rate);
  }

  useEffect(() => {
    if (reverseRate === 0 || state.isPlaying) return undefined;
    let shown = playheadRef.current;
    const start = Math.max(0, rationalTimeToSeconds(shown));
    let seeks = seekVersionRef.current;
    let startedAt: number | null = null;
    let rafId = window.requestAnimationFrame(function tick(now) {
      // More seeks than this loop made: the person moved the playhead, and it stays there.
      if (seekVersionRef.current > seeks) {
        setReverseRate(0);
        return;
      }
      startedAt ??= now;
      const seconds = Math.max(0, start + ((now - startedAt) / 1000) * reverseRate);
      const next = secondsToRationalTime(seconds, fpsNumerator, fpsDenominator, 'round');
      if (compareRationalTime(next, shown) !== 0) {
        shown = next;
        seeks += 1;
        dispatch({ type: 'set_playhead', time: next });
        setSeekIntent('scrub');
        setSeekVersion((prev) => prev + 1);
      }
      if (seconds <= 0) {
        setReverseRate(0);
        return;
      }
      rafId = window.requestAnimationFrame(tick);
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [reverseRate, state.isPlaying, fpsNumerator, fpsDenominator]);
  const reversing = reverseRate !== 0;
  useEffect(() => {
    if (!reversing) return undefined;
    return () => {
      // Shows the exact frame it stopped on.
      setSeekIntent('commit');
      setSeekVersion((prev) => prev + 1);
    };
  }, [reversing]);

  function handleTogglePlay() {
    wasPlayingBeforeScrubRef.current = false;
    if (reverseRate !== 0) setReverseRate(0);
    else startOrStopPlayback();
  }

  function startOrStopPlayback() {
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

      currentSec += deltaSec * forwardRateRef.current;

      if (currentSec >= durationSeconds) {
        dispatch({ type: 'set_playhead', time: activePreviewDuration });
        dispatch({ type: 'toggle_playing', playing: false });
        return;
      }

      playbackClock.set(
        secondsToRationalTime(currentSec, fpsNumerator, fpsDenominator, 'round'),
        currentSec,
      );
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
      wasPlayingBeforeScrubRef.current = false;
      dispatch({ type: 'toggle_playing', playing: false });
    }
  }, [project, rawState.isPlaying]);

  // Sync document title cleanly without mutating project state.
  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.title = project ? `${project.projectName} — Kator` : 'Kator';
    }
  }, [project]);

  const proposalDiff = useMemo(() => {
    if (!project) return null;
    if (!previewProject) {
      if (!proposalRemovedClipIds || proposalRemovedClipIds.size === 0) return null;
      return {
        addedIds: new Set<string>(),
        modifiedIds: new Set<string>(),
        removedIds: proposalRemovedClipIds,
      };
    }
    const baseById = new Map(allClips(project).map((c) => [c.id, c]));
    const addedIds = new Set<string>();
    const modifiedIds = new Set<string>();
    for (const clip of allClips(previewProject)) {
      const prev = baseById.get(clip.id);
      if (!prev) {
        addedIds.add(clip.id);
        continue;
      }
      const moved =
        prev.trackId !== clip.trackId || compareRationalTime(prev.startTime, clip.startTime) !== 0;
      const resized = compareRationalTime(prev.durationTime, clip.durationTime) !== 0;
      const trimmed =
        (prev.sourceIn &&
          clip.sourceIn &&
          compareRationalTime(prev.sourceIn, clip.sourceIn) !== 0) ||
        (prev.sourceOut &&
          clip.sourceOut &&
          compareRationalTime(prev.sourceOut, clip.sourceOut) !== 0);
      const settings = (c: typeof clip) =>
        JSON.stringify([
          c.framing,
          c.masks,
          c.shape,
          c.volume,
          c.duckOthers,
          c.caption,
          c.speed,
          c.look,
          c.blend,
          c.fades,
          c.keyframes,
          c.group,
        ]);
      if (moved || resized || trimmed || settings(prev) !== settings(clip)) {
        modifiedIds.add(clip.id);
      }
    }
    // A change inside a group shows on the group's own clip too.
    for (const { id, clips } of previewProject.groups ?? []) {
      const before = (project.inside?.film ?? project).groups?.find((group) => group.id === id);
      const same =
        before?.clips.length === clips.length &&
        clips.every((clip) => !addedIds.has(clip.id) && !modifiedIds.has(clip.id));
      if (before && !same) modifiedIds.add(id);
    }
    return { addedIds, modifiedIds };
  }, [project, previewProject, proposalRemovedClipIds]);

  const { t, locale } = useI18n();
  useEffect(() => {
    if (!onSelectionSummaryChange) return;
    if (!activePreviewProject) {
      onSelectionSummaryChange(null, null);
      return;
    }
    const reference = selectionReference(
      project,
      state.activeSelectionContext,
      state.timelineSelection,
      state.mediaSelection,
    );
    if (state.activeSelectionContext === 'timeline' && state.timelineSelection.length > 0) {
      if (state.timelineSelection.length > 1) {
        onSelectionSummaryChange(
          t('shell.selection.clips', { count: state.timelineSelection.length }),
          reference,
        );
        return;
      }
      const clip = activePreviewProject.clips.find((c) => c.id === state.timelineSelection[0]);
      onSelectionSummaryChange(
        clip
          ? t('shell.selection.clip', { label: clip.label, time: formatTimecode(clip.startTime) })
          : null,
        reference,
      );
      return;
    }
    if (state.activeSelectionContext === 'media' && state.mediaSelection.length > 0) {
      if (state.mediaSelection.length > 1) {
        onSelectionSummaryChange(
          t('shell.selection.mediaItems', { count: state.mediaSelection.length }),
          reference,
        );
        return;
      }
      const media = activePreviewProject.media.find((m) => m.id === state.mediaSelection[0]);
      onSelectionSummaryChange(
        media ? t('shell.selection.mediaItem', { name: media.name }) : null,
        reference,
      );
      return;
    }
    onSelectionSummaryChange(null, null);
  }, [
    t,
    onSelectionSummaryChange,
    activePreviewProject,
    project,
    state.activeSelectionContext,
    state.timelineSelection,
    state.mediaSelection,
  ]);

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

  // Why the last keyboard or toolbar edit could not be planned. Cleared by the next edit,
  // auto-dismissed after 8s, or dismissed manually from the timeline notice.
  const [editNotice, setEditNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!editNotice) return;
    const id = window.setTimeout(() => setEditNotice(null), 8000);
    return () => window.clearTimeout(id);
  }, [editNotice]);
  const [openDialog, setOpenDialog] = useState<EditorDialog | null>(null);
  const [beatClipId, setBeatClipId] = useState<string | null>(null);
  const handleFindBeats = useCallback((clipId: string) => {
    setBeatClipId(clipId);
    setOpenDialog('beats');
  }, []);
  const [showHome, setShowHome] = useState(false);
  const [welcomeDismissed, setWelcomeDismissed] = useState(
    () => import.meta.env.MODE === 'test' || isWelcomeCompleted(),
  );
  const [welcomeForced, setWelcomeForced] = useState(false);
  const [homeSearch, setHomeSearch] = useState('');
  const onHome = !project || showHome;
  const showWelcome =
    Boolean(projects) &&
    (welcomeForced ||
      (!project && !welcomeDismissed && (projects?.library?.projects.length ?? 0) === 0));
  const [homeProjectsOpen, setHomeProjectsOpen] = useState(true);
  const [savedEditorProjectsOpen, setEditorProjectsOpen] = useState(readEditorProjectsOpen);
  const projectsFit = useMediaQuery(PROJECTS_BESIDE_EDITOR);
  const editorProjectsOpen = savedEditorProjectsOpen ?? projectsFit;
  const projectsSidebarOpen = showWelcome ? false : onHome ? homeProjectsOpen : editorProjectsOpen;
  const handleToggleProjectsSidebar = useCallback(() => {
    if (onHome) {
      setHomeProjectsOpen((prev) => !prev);
      return;
    }
    const next = !editorProjectsOpen;
    setEditorProjectsOpen(next);
    try {
      window.localStorage.setItem(EDITOR_PROJECTS_KEY, String(next));
    } catch {
      // Storage unavailable: kept until the page closes.
    }
  }, [onHome, editorProjectsOpen]);
  const [columnsController] = useState(createResizableController);
  const [topController] = useState(createResizableController);
  useKeepPanelWidths(Boolean(projects) && projectsSidebarOpen, columnsController, topController);
  const [doneProjectPaths, setDoneProjectPaths] = useState<ReadonlySet<string>>(() => new Set());
  const openProjectPath = projects?.library?.projectPath ?? null;
  const backgroundAgents = projects?.library?.backgroundAgents;
  const activeAgents = useMemo(() => {
    const map: Record<string, 'working' | 'waiting'> = {};
    for (const agent of backgroundAgents ?? []) map[agent.path] = agent.state;
    if (agentBusy && openProjectPath) map[openProjectPath] = 'working';
    return map;
  }, [agentBusy, openProjectPath, backgroundAgents]);
  /** Done is news only until the person looks at the project. */
  const seenPath = onHome ? null : openProjectPath;
  const previousAgents = useRef({ active: activeAgents, openPath: openProjectPath });
  useEffect(() => {
    const previous = previousAgents.current;
    previousAgents.current = { active: activeAgents, openPath: openProjectPath };
    // A project just opened again shows its agent as soon as the chat has its session.
    const ended = Object.keys(previous.active).filter(
      (path) =>
        !activeAgents[path] && !(path === openProjectPath && previous.openPath !== openProjectPath),
    );
    setDoneProjectPaths((current) => {
      const next = new Set(
        [...current, ...ended].filter((path) => !activeAgents[path] && path !== seenPath),
      );
      return next.size === current.size && [...next].every((path) => current.has(path))
        ? current
        : next;
    });
  }, [activeAgents, openProjectPath, seenPath]);

  const agentStatusByPath = useMemo(() => {
    const map: Record<string, 'working' | 'waiting' | 'done'> = {};
    for (const path of doneProjectPaths) map[path] = 'done';
    return { ...map, ...activeAgents };
  }, [activeAgents, doneProjectPaths]);
  const [projectsSidebarWidth, setProjectsSidebarWidth] = useState(() => {
    try {
      const saved = Number(window.localStorage.getItem('kator.projects.sidebar.width.v1'));
      if (Number.isFinite(saved) && saved >= 200 && saved <= 420) return saved;
    } catch {
      // Storage unavailable
    }
    return 264;
  });
  const [timelineCollapsed, setTimelineCollapsed] = useState(false);
  // Media chosen before the import dialog opened: a drop on the editor, or the start screen.
  const [importInitial, setImportInitial] = useState<InitialMedia>();
  const [pendingStartMedia, setPendingStartMedia] = useState<InitialMedia>();
  const [dropActive, setDropActive] = useState(false);
  const translationPicker = useTranslationModel(translationCatalog);
  const translationModelName =
    translationPicker?.modelOptions.find((m) => m.id === translationPicker.model)?.label ??
    (translationPicker?.model || undefined);
  // An OpenCode model name alone does not say where the text goes.
  const translationModelLabel =
    translationModelName && translationPicker?.provider === 'opencode'
      ? `${translationModelName} (${translationPicker.destination})`
      : translationModelName;
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId>('general');
  const [previewProxyMode, setPreviewProxyModeState] = useState<PreviewProxyMode>(() => {
    try {
      return window.localStorage.getItem('kator.previewProxyMode') === 'original'
        ? 'original'
        : 'proxy';
    } catch {
      return 'proxy';
    }
  });
  const handlePreviewProxyModeChange = useCallback((mode: PreviewProxyMode) => {
    setPreviewProxyModeState(mode);
    try {
      window.localStorage.setItem('kator.previewProxyMode', mode);
    } catch {
      // Ignore storage errors in restricted environments
    }
  }, []);
  const handleOpenDialog = useCallback((dialog: EditorDialog) => {
    if (dialog === 'settings') setSettingsSection('general');
    setOpenDialog(dialog);
  }, []);
  const openGeneralSettings = useCallback(() => handleOpenDialog('settings'), [handleOpenDialog]);
  const handleToggleSidebar = useCallback(() => dispatch({ type: 'toggle_sidebar' }), []);
  // Stable, so the memoized header is not rendered again on every playback frame.
  const handleToggleHome = useMemo(
    () =>
      projects
        ? () => {
            setShowHome((prev) => {
              const next = !prev;
              if (next) {
                projects.onRefresh();
                setHomeSearch('');
              }
              return next;
            });
          }
        : undefined,
    [projects],
  );
  const handleToggleInspector = useCallback(
    () => dispatch({ type: 'toggle_inspector_collapsed' }),
    [],
  );
  const handleSelectPreviewClip = useCallback(
    (clipId: string) => handleSelectTimelineClip(clipId, 'replace', [clipId]),
    [handleSelectTimelineClip],
  );
  const handleClearSelection = useCallback(() => {
    dispatch({ type: 'select_timeline', id: undefined, mode: 'clear', orderedIds: [] });
    dispatch({ type: 'select_media', id: undefined, mode: 'clear', orderedIds: [] });
  }, []);
  const handleSidebarView = useCallback(
    (view: 'media' | 'agent') =>
      dispatch({
        type: view === 'media' ? 'toggle_media_collapsed' : 'toggle_agent_collapsed',
        collapsed: false,
      }),
    [],
  );
  const speech = transcripts?.tts;
  const englishSamplesRef = useRef(new Map<string, Blob>());
  const handleLoadVoice = useCallback(
    async (voiceId: string, signal: AbortSignal): Promise<Blob> => {
      if (!isEnglishVoiceId(voiceId)) {
        if (!dubbingClient) throw new Error('DUBBING_AUDIO_NOT_FOUND');
        return dubbingClient.loadVoiceAudio(voiceId, signal);
      }
      const known = englishSamplesRef.current.get(voiceId);
      if (known) return known;
      // These voices have no recording, so each says a short line on this computer, once.
      const ready = await speech?.readiness();
      if (!speech || !ready || !englishVoiceInstalled(ready, voiceId))
        throw new Error(ENGLISH_VOICE_MISSING);
      if (!ready.englishWorkerAvailable) throw new Error(VOICE_ENGINE_MISSING);
      const { generation } = await speech.generate(
        { text: ENGLISH_SAMPLE_TEXT, voicePresetId: voiceId },
        { signal, onProgress: () => {} },
      );
      const sample = await speech.fetchOutput(generation.generationId);
      englishSamplesRef.current.set(voiceId, sample);
      return sample;
    },
    [dubbingClient, speech],
  );
  const [requestedCategory, setRequestedCategory] = useState<'voices'>();
  const handleRequestedCategoryTaken = useCallback(() => setRequestedCategory(undefined), []);
  const handleManageVoices = useCallback(() => {
    setRequestedCategory('voices');
    handleSidebarView('media');
  }, [handleSidebarView]);
  const desktopUpdate = useDesktopUpdate();
  const openUpdate = useCallback(() => {
    setSettingsSection('about');
    setOpenDialog('settings');
  }, []);
  const openLocalAi = useCallback(() => {
    setSettingsSection('local-ai');
    setOpenDialog('settings');
  }, []);
  const openDialogRef = useRef(openDialog);
  openDialogRef.current = openDialog;
  const lastRequestedSettingsSeqRef = useRef(0);
  useEffect(() => {
    if (!requestedSettings || requestedSettings.seq === lastRequestedSettingsSeqRef.current) return;
    lastRequestedSettingsSeqRef.current = requestedSettings.seq;
    setSettingsSection(requestedSettings.section);
    setOpenDialog('settings');
  }, [requestedSettings]);
  const {
    preference: themePreference,
    resolvedTheme,
    setPreference: setThemePreference,
  } = useThemePreference();
  const [draft, setDraft] = useState<WorkspaceDraft | null>(null);
  // Another project starts at its beginning with nothing selected.
  const shownProjectId = project?.projectId;
  const lastProjectIdRef = useRef(shownProjectId);
  useEffect(() => {
    const changed = lastProjectIdRef.current !== undefined && shownProjectId !== undefined;
    if (changed && lastProjectIdRef.current !== shownProjectId) {
      dispatch({ type: 'select_timeline', id: undefined, mode: 'clear', orderedIds: [] });
      dispatch({ type: 'select_media', id: undefined, mode: 'clear', orderedIds: [] });
      dispatch({ type: 'set_playhead', time: secondsToRationalTime(0, 30, 1, 'round') });
      // Another project can use the same media IDs for other files.
      setSourceMediaId(null);
      setSourceRanges({});
      setClipboard(null);
      setOpenGroupId(null);
      setSeekIntent('commit');
      setSeekVersion((prev) => prev + 1);
    }
    if (shownProjectId !== undefined) lastProjectIdRef.current = shownProjectId;
  }, [shownProjectId]);
  // Another project, clip or preview replaces whatever was being dragged. A new revision does not:
  // that is often an earlier edit being confirmed, and the control would jump back while in use.
  useEffect(
    () => setDraft(null),
    [project?.projectId, previewProject?.revision, state.timelineSelection],
  );

  const canSubmitEdits = Boolean(project && onSubmitEdit) && !editingDisabled && !previewProject;
  /** Sends an edit planned on the whole film, also while a group is open. */
  const submitFilmEdit = useCallback(
    (plan: PlannedEdit, options?: SubmitEditOptions) => {
      setEditNotice(null);
      if (onSubmitEdit) return onSubmitEdit(plan, options);
      return options?.waitForCommit
        ? Promise.reject(new Error('No project is open to save this edit.'))
        : Promise.resolve();
    },
    [onSubmitEdit],
  );
  const submitEdit = useCallback(
    (plan: PlannedEdit, options?: SubmitEditOptions) => {
      const aimed = project ? inOpenGroup(project, plan) : plan;
      if (aimed.ok) return submitFilmEdit(aimed, options);
      setEditNotice(aimed.reason);
      return options?.waitForCommit ? Promise.reject(new Error(aimed.reason)) : Promise.resolve();
    },
    [project, submitFilmEdit],
  );
  const openGroupIdRef = useRef(openGroupId);
  openGroupIdRef.current = openGroupId;
  const handleOpenGroup = useCallback(
    (groupId: string) => {
      const clip = film?.clips.find((item) => item.id === groupId && item.group);
      if (!clip) return;
      dispatch({ type: 'select_timeline', id: undefined, mode: 'clear', orderedIds: [] });
      setOpenGroupId(groupId);
      // So that its pieces are on screen, in the preview and on the timeline.
      if (!clipCoversTime(clip, playheadRef.current)) handleUserSeek(clip.startTime);
    },
    [film, playheadRef, handleUserSeek],
  );
  const handleCloseGroup = useCallback(() => {
    const groupId = openGroupIdRef.current;
    if (!groupId) return;
    setOpenGroupId(null);
    dispatch({ type: 'select_timeline', id: groupId, mode: 'replace', orderedIds: [groupId] });
  }, []);
  // Taken apart, removed or undone while it was open.
  const openGroupGone = openGroupId !== null && !project?.inside && !activePreviewProject?.inside;
  useEffect(() => {
    if (openGroupGone) setOpenGroupId(null);
  }, [openGroupGone]);
  // Imported media goes on the film's own timeline.
  useEffect(() => {
    if (openDialog === 'import') setOpenGroupId(null);
  }, [openDialog]);
  const mediaTimelineDrag = useMediaTimelineDrag({
    project,
    zoomPxPerSecond: state.timelineZoom,
    enabled: canSubmitEdits,
    onSubmitEdit: canSubmitEdits ? submitEdit : undefined,
    onNotice: setEditNotice,
  });
  const handleAddSound = useCallback(
    async (soundId: SoundEffectId) => {
      if (!project || !soundLibrary) return;
      setEditNotice(null);
      try {
        await soundLibrary.add(soundId, toFrames(playheadRef.current, project), {
          groupId: openGroupIdRef.current,
        });
      } catch (error) {
        setEditNotice(describeEditError(error instanceof Error ? error.message : String(error)));
      }
    },
    [project, soundLibrary],
  );
  const handleAddMusic = useCallback(
    async (trackId: MusicTrackId) => {
      if (!project || !musicLibrary) return;
      setEditNotice(null);
      try {
        await musicLibrary.add(trackId, toFrames(playheadRef.current, project), {
          groupId: openGroupIdRef.current,
        });
      } catch (error) {
        setEditNotice(describeEditError(error instanceof Error ? error.message : String(error)));
      }
    },
    [project, musicLibrary],
  );
  // What to select, or where to put the playhead, once an edit shows in the project.
  const afterEditRef = useRef<{
    readonly arrived: (project: WorkspaceProjectView) => boolean;
    readonly select?: readonly string[];
    readonly playheadFrame?: number;
  } | null>(null);
  const handleAddShape = useCallback(
    (kind: DrawnShapeKind) => {
      if (!project) return;
      const plan = planAddShape(project, kind, toFrames(playheadRef.current, project));
      if (!plan.ok) {
        setEditNotice(plan.reason);
        return;
      }
      const { clipId } = plan;
      // Its settings open beside the preview.
      afterEditRef.current = {
        arrived: (next) => next.clips.some((clip) => clip.id === clipId),
        select: clipId ? [clipId] : [],
      };
      void submitEdit(plan);
    },
    [project, submitEdit],
  );
  const handleAddTitle = useCallback(
    (templateId: TitleTemplateId) => {
      if (!project) return;
      const defaults = defaultTitleInput(templateId, locale);
      const plan = planApplyTemplate(project, {
        templateId,
        frame: toFrames(playheadRef.current, project),
        ...defaults,
      });
      if (!plan.ok) {
        setEditNotice(plan.reason);
        return;
      }
      const clipId = plan.commands.find((cmd) => cmd.kind === 'applyTemplate')?.clipId;
      afterEditRef.current = clipId
        ? {
            arrived: (next) => next.clips.some((clip) => clip.id === clipId),
            select: [clipId],
          }
        : null;
      void submitEdit(plan);
    },
    [project, locale, submitEdit],
  );
  const handleApplyCaptionPreset = useCallback(
    async (preset: CaptionPreset) => {
      if (!film) return;
      const plan = planCaptionPresetApply(film, preset);
      if (!plan.ok) {
        setEditNotice(plan.reason);
        return;
      }
      setEditNotice(null);
      await submitEdit(plan);
    },
    [film, submitEdit],
  );
  const [requestedVoice, setRequestedVoice] = useState<string>();
  const handleRequestedVoiceTaken = useCallback(() => setRequestedVoice(undefined), []);
  const handleOpenVoiceFromAssets = useCallback((voiceId: string) => {
    setRequestedVoice(voiceId);
    setVoiceToolMode('tts');
    dispatch({ type: 'set_right_tab', tab: 'voice' });
  }, []);
  const handleOpenSubtitlesFromAssets = useCallback(() => {
    dispatch({ type: 'set_right_tab', tab: 'captions' });
  }, []);
  const handleTitleWithWhoosh = useCallback<
    NonNullable<TemplateComposerProps['onSubmitWithWhoosh']>
  >(
    async (alongside, frame) => {
      setEditNotice(null);
      // At half volume, so that it stays under speech.
      await soundLibrary?.add('whoosh-low', frame, {
        volume: 50,
        alongside,
        groupId: openGroupIdRef.current,
        waitForCommit: true,
      });
    },
    [soundLibrary],
  );
  const handleMotionSequence = useCallback(
    async (request: MotionSequenceRequest) => {
      if (!onPrepareMotionSequence) {
        throw new Error('Motion sequences are unavailable in this editor.');
      }
      if (!project) throw new Error('Open a project first.');
      setEditNotice(null);
      const prepared = await onPrepareMotionSequence(request);
      const plan = planPreparedMotionEdit(prepared, request, project);
      const pictureId = prepared.clipIds.picture;
      afterEditRef.current = {
        arrived: (next) => next.clips.some((clip) => clip.id === pictureId),
        select: [pictureId],
      };
      try {
        await submitFilmEdit(plan, { waitForCommit: true });
      } catch (error) {
        if (afterEditRef.current?.select?.[0] === pictureId) afterEditRef.current = null;
        throw error;
      }
      return prepared;
    },
    [onPrepareMotionSequence, project, submitFilmEdit],
  );
  const handleInsertMediaById = useCallback(
    (mediaId: string, parts: MediaParts = 'both', range?: SourceRange) => {
      if (!project || !canSubmitEdits) {
        if (previewProject) setEditNotice(t('timeline.previewReadOnlyNotice'));
        return;
      }
      const media = project.media.find((item) => item.id === mediaId);
      if (!media) return;
      const plan = planPlaceMedia(
        project,
        media.id,
        toFrames(playheadRef.current, project),
        parts,
        range,
      );
      if (!plan.ok) {
        setEditNotice(plan.reason === 'No change.' ? null : plan.reason);
        return;
      }
      void submitEdit(plan);
    },
    // Reads the playhead from a ref: depending on it redrew the media panel on every playback
    // frame, which cost enough time to pull the layers out of sync.
    [project, canSubmitEdits, submitEdit],
  );

  const handlePreviewZoom = useCallback(
    (zoom: PreviewZoomMode) => dispatch({ type: 'set_preview_zoom', zoom }),
    [],
  );
  const handleOcrRegionChange = useCallback((region: OcrRegion) => setOcrRegion(region), []);

  const beatClip = project?.clips.find((clip) => clip.id === beatClipId);
  const beatClipGone = openDialog === 'beats' && !beatClip;
  useEffect(() => {
    // Otherwise a dialog nobody can see would keep the shortcuts off.
    if (beatClipGone) setOpenDialog(null);
  }, [beatClipGone]);
  const submitPlan = (plan: EditPlan) => {
    if (plan.ok) void submitEdit(plan);
    else if (plan.reason !== 'No change.') setEditNotice(plan.reason);
    setDraft(null);
  };
  const submitPlanRef = useRef(submitPlan);
  submitPlanRef.current = submitPlan;
  /** Changes to a setting that has keyframes go into the one at the playhead. */
  const atPlayhead = (plan: PlannedEdit) =>
    keyframedPlan(project, plan, committedPlayheadRef.current, playheadRef.current);
  const atPlayheadRef = useRef(atPlayhead);
  atPlayheadRef.current = atPlayhead;
  const submitInspectorEdit = useCallback(
    (plan: PlannedEdit, options?: SubmitEditOptions) =>
      submitEdit(atPlayheadRef.current(plan), options),
    [submitEdit],
  );
  const [clipEditing] = useState<ClipEditHandlers>(() => ({
    onDraftFraming: (clipId, framing) => setDraft({ kind: 'clip', clipId, framing }),
    onCommitFraming: (clipId, framing) => {
      const plan = planFraming([clipId], framing);
      submitPlanRef.current(plan.ok ? atPlayheadRef.current(plan) : plan);
    },
    onDraftMasks: (clipId, masks) => setDraft({ kind: 'clip', clipId, masks }),
    onCommitMasks: (clipId, masks) => submitPlanRef.current(planMasks([clipId], masks)),
    onDraftShape: (clipId, shape) => setDraft({ kind: 'clip', clipId, shape }),
    onCommitShape: (clipId, shape) =>
      submitPlanRef.current(atPlayheadRef.current(planShape({ id: clipId }, shape))),
    onCancel: () => setDraft(null),
  }));
  const [chosenVoiceTool, setVoiceToolMode] = useState<'dub' | 'tts'>('tts');
  const voiceToolMode = transcripts?.tts ? chosenVoiceTool : 'dub';
  const draftedFilm = useMemo(() => applyDraft(film, draft), [film, draft]);
  const drafted = useMemo(
    () => openGroup(draftedFilm, openGroupId) ?? draftedFilm,
    [draftedFilm, openGroupId],
  );
  // The same object while no selected clip has keyframes, so a moving playhead redraws nothing.
  const inspected = useMemo(
    () => projectAtTime(drafted, state.timelineSelection, previewPlayhead),
    [drafted, state.timelineSelection, previewPlayhead],
  );
  const inspectorPlayhead = inspected === drafted ? null : previewPlayhead;
  const keyframeTools = useMemo<KeyframeTools>(
    () => ({
      saved: project,
      playhead: inspectorPlayhead,
      readPlayhead: () => playheadRef.current,
      onSeek: handleUserSeek,
      isPlaying: state.isPlaying,
    }),
    [project, inspectorPlayhead, playheadRef, handleUserSeek, state.isPlaying],
  );
  const dubClips = useMemo(
    () =>
      film?.clips.filter(
        (c) =>
          !c.caption &&
          !isSheet(c) &&
          // A dub follows its source second by second, so a clip at another speed cannot take one.
          !c.speed &&
          !isSoundOfPicture(film, c) &&
          film.media.some((m) => m.id === c.mediaId && m.kind !== 'image'),
      ) ?? [],
    [film],
  );
  const activeIds =
    state.activeSelectionContext === 'timeline'
      ? state.timelineSelection
      : state.activeSelectionContext === 'media'
        ? state.mediaSelection
        : [];
  const dubContext = JSON.stringify([
    project?.projectId,
    project?.revision,
    state.activeSelectionContext,
    activeIds,
  ]);

  const selectedDubClips = activeIds.length
    ? dubClips.filter((c) =>
        state.activeSelectionContext === 'timeline'
          ? activeIds.includes(c.id) ||
            (film && linkedPartners(film, c).some((other) => activeIds.includes(other.id)))
          : activeIds.includes(c.mediaId),
      )
    : dubClips;
  const [dubRunning, setDubRunning] = useState(false);
  const [pinnedDub, setPinnedDub] = useState<{
    projectId: string | undefined;
    context: string;
    id: string;
    source: string;
  }>();
  const manual =
    pinnedDub &&
    (pinnedDub.context === dubContext || (dubRunning && pinnedDub.projectId === project?.projectId))
      ? pinnedDub
      : undefined;
  const underPlayhead = selectedDubClips.filter(
    (c) =>
      playheadSeconds >= rationalTimeToSeconds(c.startTime) &&
      playheadSeconds < rationalTimeToSeconds(c.startTime) + rationalTimeToSeconds(c.durationTime),
  );
  const dubClip = manual
    ? dubClips.find((c) => c.id === manual.id)
    : selectedDubClips.length === 1
      ? selectedDubClips[0]
      : !activeIds.length && underPlayhead.length === 1
        ? underPlayhead[0]
        : undefined;
  const voiceAvailable = Boolean(transcripts?.tts || (dubbingClient && drafted));
  const dubVisible = state.activeRightTab === 'voice' && voiceToolMode === 'dub';
  const chosenId = dubClip?.id;
  useEffect(() => {
    if (!dubVisible || !chosenId || dubRunning) return;
    setPinnedDub((prev) =>
      prev?.context === dubContext
        ? prev
        : { projectId: project?.projectId, context: dubContext, id: chosenId, source: 'auto' },
    );
  }, [dubVisible, chosenId, dubContext, dubRunning, project?.projectId]);
  const dubTarget =
    project && dubClip
      ? { clipId: dubClip.id, revision: project.revision, source: manual?.source ?? 'auto' }
      : undefined;
  // Memoized so the inspector panel is not rendered again on every playback frame.
  const transcriptSlot = useMemo(
    () =>
      draftedFilm && transcripts && transcriptOpened ? (
        <TranscriptPanel
          key={draftedFilm.projectId}
          project={draftedFilm}
          api={transcripts}
          preferredAssetId={dubClip?.mediaId}
          onOpenModels={() => {
            setSettingsSection('local-ai');
            setOpenDialog('settings');
          }}
          onOpenUpdates={desktopUpdate?.status.supported ? openUpdate : undefined}
          onRepairWhisper={
            desktopUpdate?.status.supported
              ? async () => {
                  const bridge = getDesktopBridge();
                  if (!bridge) throw new Error('Desktop unavailable');
                  await bridge.invoke('repair_whisper_engine');
                }
              : undefined
          }
          onDubTranscript={
            dubbingClient && !dubRunning
              ? (id, transcriptId) => {
                  setPinnedDub({
                    projectId: project?.projectId,
                    context: dubContext,
                    id,
                    source: 'transcript-' + transcriptId,
                  });
                  setVoiceToolMode('dub');
                  dispatch({ type: 'set_right_tab', tab: 'voice' });
                }
              : undefined
          }
          modelRevision={localModelRevision}
          ocrRegion={ocrRegion}
          onOcrRegionChange={handleOcrRegionChange}
          ocrBoundaryActive={ocrBoundaryActive}
          onOcrBoundaryActiveChange={setOcrBoundaryActive}
          previewSeconds={playheadSeconds}
          disabled={!canSubmitEdits}
          onSubmitEdit={submitFilmEdit}
          onOpenSubtitles={() => dispatch({ type: 'set_right_tab', tab: 'captions' })}
          onUndo={onUndo}
        />
      ) : draftedFilm && transcripts ? (
        <></>
      ) : undefined,
    [
      draftedFilm,
      transcripts,
      transcriptOpened,
      desktopUpdate?.status.supported,
      openUpdate,
      project?.projectId,
      dubContext,
      dubClip?.mediaId,
      dubbingClient,
      dubRunning,
      canSubmitEdits,
      submitFilmEdit,
      localModelRevision,
      ocrRegion,
      handleOcrRegionChange,
      ocrBoundaryActive,
      playheadSeconds,
      onUndo,
    ],
  );
  const transcriptAvailable = Boolean(transcriptSlot);
  const toolPanels = useMemo<readonly ToolPanelId[]>(
    () => [
      'captions',
      ...(transcriptAvailable ? (['transcript'] as const) : []),
      ...(voiceAvailable ? (['voice'] as const) : []),
    ],
    [transcriptAvailable, voiceAvailable],
  );
  // Shown in whichever preview is visible: the timeline's, or a source opened in its place.
  const panelButtons = (
    <PanelButtons
      panels={toolPanels}
      openPanel={openPanel === 'inspector' || openPanel === 'review' ? null : openPanel}
      onToggle={handleTogglePanel}
    />
  );
  const draftedPreview = useMemo(
    () => (previewProject ? applyDraft(previewProject, draft) : draftedFilm),
    [previewProject, draftedFilm, draft],
  );
  const mediaEndSeconds = useMemo(
    () =>
      (film?.clips ?? [])
        .filter((clip) => !clip.caption && !clip.template)
        .reduce(
          (end, clip) =>
            Math.max(
              end,
              rationalTimeToSeconds(clip.startTime) + rationalTimeToSeconds(clip.durationTime),
            ),
          0,
        ),
    [film],
  );
  const selectCaption = (clipId: string) => {
    if (!film) return;
    setOpenGroupId(null);
    dispatch({
      type: 'select_timeline',
      id: clipId,
      mode: 'replace',
      orderedIds: film.clips.map((clip) => clip.id),
    });
  };
  // Playing one subtitle: from its start to its end, then back to its start to hear it again.
  const [linePlay, setLinePlay] = useState<{
    readonly clipId: string;
    readonly start: number;
    readonly end: number;
    readonly ended?: boolean;
  } | null>(null);
  const playLine = (cue: {
    readonly clipId: string;
    readonly startMs: number;
    readonly endMs: number;
  }) => {
    if (linePlay?.clipId === cue.clipId && state.isPlaying) {
      dispatch({ type: 'toggle_playing', playing: false });
      return;
    }
    resumeSharedAudioContext();
    handleSeekSeconds(cue.startMs / 1000);
    setLinePlay({ clipId: cue.clipId, start: cue.startMs / 1000, end: cue.endMs / 1000 });
    dispatch({ type: 'toggle_playing', playing: true });
  };
  useEffect(() => {
    if (!linePlay || state.isPlaying) return;
    setLinePlay(null);
    // Only once playback has stopped, or its last tick would move the playhead again.
    if (linePlay.ended) handleSeekSeconds(linePlay.start);
  }, [linePlay, state.isPlaying, handleSeekSeconds]);
  usePlaybackTicks(
    playbackClock,
    Boolean(linePlay && !linePlay.ended && state.isPlaying),
    (time) => {
      if (!linePlay || linePlay.ended) return;
      const seconds = rationalTimeToSeconds(time);
      if (seconds >= linePlay.end) {
        setLinePlay({ ...linePlay, ended: true });
        dispatch({ type: 'toggle_playing', playing: false });
      } else if (seconds < linePlay.start - 0.1) {
        // Moved elsewhere while playing: carry on as ordinary playback.
        setLinePlay(null);
      }
    },
  );
  const scriptTable = state.scriptTable && state.activeRightTab === 'captions';
  const newLineRef = useRef<NewLineDraft | null>(null);
  const smallWindow = useMediaQuery('(max-width: 1024px)');
  const sidebarLimits = smallWindow ? LAYOUT_LIMITS.smallWindowPanel : LAYOUT_LIMITS.mediaWidth;
  const panelLimits = scriptTable
    ? LAYOUT_LIMITS.scriptWidth
    : smallWindow
      ? LAYOUT_LIMITS.smallWindowPanel
      : LAYOUT_LIMITS.inspectorWidth;
  const openImport = importing && projects ? () => setOpenDialog('import') : undefined;
  const openImportRef = useRef(openImport);
  openImportRef.current = openImport;
  const canImport = Boolean(openImport);
  const handleOpenImport = useCallback(() => openImportRef.current?.(), []);
  // Browser uploads only: the desktop app receives dropped files as paths from the OS instead.
  const desktopShell = isDesktopShell();
  const uploadAvailable = Boolean(importing?.onUpload) && !desktopShell;
  const canDropUpload = uploadAvailable && canImport && canSubmitEdits && !showHome;

  // A project created from the start screen with media imports that media once it is open.
  useEffect(() => {
    if (!pendingStartMedia || !project || !importing || showHome) return;
    if (pendingStartMedia.kind === 'files' && !importing.onUpload) return;
    setImportInitial(pendingStartMedia);
    setPendingStartMedia(undefined);
    setOpenDialog('import');
  }, [pendingStartMedia, project, importing, showHome]);

  // A file dropped anywhere outside a drop target must never replace the editor page.
  useEffect(() => {
    if (desktopShell) return undefined;
    const block = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
    };
    window.addEventListener('dragover', block);
    window.addEventListener('drop', block);
    return () => {
      window.removeEventListener('dragover', block);
      window.removeEventListener('drop', block);
    };
  }, [desktopShell]);

  const createWithMedia: ProjectStartProps['onCreateWithMedia'] = async (input, media) => {
    if (!projects) return;
    await projects.onCreate(input);
    setShowHome(false);
    setPendingStartMedia({ ...media, matchShape: true });
  };

  const createFromPrompt: ProjectStartProps['onCreateFromPrompt'] = async (
    input,
    prompt,
    media,
  ) => {
    if (!projects?.onStartPrompt) return;
    await projects.onStartPrompt(input, prompt, media !== undefined);
    setShowHome(false);
    handleSidebarView('agent');
    // The agent places the media, so it stays off the timeline and leaves the chosen shape alone.
    if (media) {
      setPendingStartMedia({ ...media, place: false, matchShape: false, forPrompt: true });
    }
  };

  /** Tells a waiting prompt how the import of its media ended. */
  async function reportStartMedia(imported: Promise<ImportOutcome>): Promise<ImportOutcome> {
    if (!importInitial?.forPrompt) return imported;
    try {
      const outcome = await imported;
      projects?.onStartMedia?.(outcome);
      return outcome;
    } catch (err) {
      projects?.onStartMedia?.(null);
      throw err;
    }
  }

  // While the start screen shows, it takes the drop itself and creates a project from it.
  const handleNativeDrop = useEffectEvent((paths: readonly string[]) => {
    if (!project || showHome || openDialog === 'import') return;
    if (!canImport) {
      setEditNotice(t('shell.dropUnavailable'));
      return;
    }
    setImportInitial({ kind: 'paths', paths, place: false });
    setOpenDialog('import');
  });
  const handleDropRefused = useEffectEvent(() => {
    if (project && !showHome) setEditNotice(t('shell.dropFailed'));
  });
  useEffect(
    () =>
      onNativeDrop(
        (paths) => handleNativeDrop(paths),
        () => handleDropRefused(),
      ),
    [],
  );

  useEffect(() => {
    const after = afterEditRef.current;
    if (!project || !after?.arrived(project)) return;
    afterEditRef.current = null;
    const { select, playheadFrame } = after;
    if (select?.length) {
      dispatch({ type: 'select_timeline', id: select[0], mode: 'replace', orderedIds: select });
      if (select.length > 1) {
        dispatch({ type: 'select_timeline', id: select.at(-1), mode: 'range', orderedIds: select });
      }
    }
    if (playheadFrame !== undefined) {
      dispatch({ type: 'set_playhead', time: fromFrames(playheadFrame, project) });
      setSeekIntent('commit');
      setSeekVersion((prev) => prev + 1);
    }
  }, [project]);

  /** Whether a clipboard key has something to work on. If not, the browser keeps it. */
  const canRunClipboard = (kind: ClipboardIntent['kind']) => {
    if (!project || previewProject) return false;
    if (kind === 'paste') return canSubmitEdits && clipboard !== null;
    if (kind === 'paste_settings' && !clipboard) return false;
    return (
      state.activeSelectionContext === 'timeline' &&
      state.timelineSelection.length > 0 &&
      (kind === 'copy' || canSubmitEdits)
    );
  };
  const canRunClipboardRef = useRef(canRunClipboard);
  canRunClipboardRef.current = canRunClipboard;
  const runClipboard = (kind: ClipboardIntent['kind']) => {
    if (!project) return;
    if (previewProject && kind !== 'copy') {
      setEditNotice(t('timeline.previewReadOnlyNotice'));
      return;
    }
    if (!canRunClipboard(kind)) return;
    if (kind === 'paste_settings') {
      const plan = planPasteSettings(project, clipboard!, state.timelineSelection);
      if (plan.ok) void submitEdit(plan);
      else setEditNotice(plan.reason);
      return;
    }
    const copied = kind === 'paste' ? clipboard : copyClips(project, state.timelineSelection);
    if (!copied) return;
    if (kind === 'copy') {
      setClipboard(copied);
      setEditNotice(null);
      return;
    }
    if (kind === 'cut') {
      const plan = planEditIntent(
        project,
        { kind: 'remove' },
        playheadRef.current,
        state.timelineSelection,
      );
      if (!plan.ok) {
        setEditNotice(plan.reason);
        return;
      }
      setClipboard(copied);
      void submitEdit(plan);
      return;
    }
    const at = kind === 'paste' ? toFrames(playheadRef.current, project) : copied.end;
    const plan = planPaste(project, copied, at);
    if (!plan.ok) {
      setEditNotice(plan.reason);
      return;
    }
    const ids = plan.pastedClipIds;
    afterEditRef.current = {
      arrived: (next) => ids.every((id) => next.clips.some((clip) => clip.id === id)),
      select: ids,
      // After the pasted clips, so pasting again continues from there.
      ...(kind === 'paste' ? { playheadFrame: at + plan.preview.length } : {}),
    };
    void submitEdit(plan);
  };

  /** Whether Ctrl+G or Ctrl+Shift+G has something to work on. If not, the browser keeps it. */
  const canRunGroupRef = useRef(false);
  canRunGroupRef.current =
    canSubmitEdits &&
    state.activeSelectionContext === 'timeline' &&
    state.timelineSelection.length > 0;
  /** Groups to take apart, once the person agrees to lose the settings of the groups themselves. */
  const [ungrouping, setUngrouping] = useState<readonly string[] | null>(null);
  const ungroup = (clipIds: readonly string[]) => {
    if (!project) return;
    const plan = planUngroup(project, clipIds);
    if (plan.ok) {
      const { pieceIds } = plan;
      afterEditRef.current = {
        arrived: (next) => pieceIds.every((id) => next.clips.some((clip) => clip.id === id)),
        select: pieceIds,
      };
    }
    submitPlan(plan);
  };
  const runGroupIntent = (kind: 'group' | 'ungroup' | 'open_group') => {
    if (!project) return;
    if (previewProject && kind !== 'open_group') {
      setEditNotice(t('timeline.previewReadOnlyNotice'));
      return;
    }
    if (!canRunGroupRef.current) return;
    const chosen = project.clips.filter((clip) => state.timelineSelection.includes(clip.id));
    if (kind === 'open_group') {
      if (chosen.length === 1 && chosen[0]!.group) handleOpenGroup(chosen[0]!.id);
      return;
    }
    if (kind === 'ungroup') {
      if (chosen.some(losesSettings)) setUngrouping(chosen.map((clip) => clip.id));
      else ungroup(chosen.map((clip) => clip.id));
      return;
    }
    const names = new Set(project.clips.map((clip) => clip.label));
    let n = 1;
    while (names.has(t('group.defaultName', { n }))) n += 1;
    const plan = planMakeGroup(project, state.timelineSelection, t('group.defaultName', { n }));
    if (plan.ok) {
      const { groupId } = plan;
      afterEditRef.current = {
        arrived: (next) => next.clips.some((clip) => clip.id === groupId),
        select: [groupId],
      };
    }
    submitPlan(plan);
  };

  const [openMarkerId, setOpenMarkerId] = useState<string | null>(null);
  const [freezing, setFreezing] = useState(false);
  const freezingOpRef = useRef<object | null>(null);
  useEffect(() => {
    freezingOpRef.current = null;
    setFreezing(false);
    afterEditRef.current = null;
  }, [project?.projectId]);
  const runEditIntent = (intent: EditIntent) => {
    afterEditRef.current = null;
    if (
      intent.kind === 'copy' ||
      intent.kind === 'cut' ||
      intent.kind === 'paste' ||
      intent.kind === 'duplicate' ||
      intent.kind === 'paste_settings'
    ) {
      runClipboard(intent.kind);
      return;
    }
    if (intent.kind === 'group' || intent.kind === 'ungroup' || intent.kind === 'open_group') {
      runGroupIntent(intent.kind);
      return;
    }
    if (!project || !canSubmitEdits) {
      if (previewProject) setEditNotice(t('timeline.previewReadOnlyNotice'));
      return;
    }
    if (intent.kind === 'add_marker') {
      // While a source is open, the timeline and its playhead are out of sight.
      if (sourceMedia) return;
      const frame = toFrames(playheadRef.current, project);
      const existing = markerAt(project, frame);
      if (existing) setOpenMarkerId(existing.markerId);
      else submitPlan(planAddMarker(project, frame));
      return;
    }
    if (intent.kind === 'freeze_frame') {
      if (!onFreezeFrame || freezing) return;
      const frame = toFrames(playheadRef.current, project);
      const chosen = chooseFreezeFrame(project, frame, state.timelineSelection);
      if (!chosen.ok) {
        setEditNotice(chosen.reason);
        return;
      }
      const { newClipId } = chosen.request;
      const op = {};
      freezingOpRef.current = op;
      setEditNotice(null);
      setFreezing(true);
      afterEditRef.current = {
        arrived: (next) => next.clips.some((clip) => clip.id === newClipId),
        select: [newClipId],
      };
      void onFreezeFrame(chosen.request)
        .catch((error: unknown) => {
          if (freezingOpRef.current !== op) return;
          afterEditRef.current = null;
          setEditNotice(describeEditError(error instanceof Error ? error.message : String(error)));
        })
        .finally(() => {
          if (freezingOpRef.current === op) {
            freezingOpRef.current = null;
            setFreezing(false);
          }
        });
      return;
    }
    if (
      (intent.kind === 'remove' ||
        intent.kind === 'ripple_remove' ||
        intent.kind === 'toggle_link') &&
      state.activeSelectionContext !== 'timeline'
    )
      return;
    const media =
      intent.kind === 'insert_media' &&
      state.activeSelectionContext === 'media' &&
      state.mediaSelection.length === 1
        ? project.media.find((item) => item.id === state.mediaSelection[0])
        : undefined;
    const plan =
      intent.kind === 'insert_media'
        ? media
          ? planPlaceMedia(project, media.id, toFrames(playheadRef.current, project))
          : { ok: false as const, reason: t('shell.selectMediaToInsert') }
        : planEditIntent(project, intent, playheadRef.current, state.timelineSelection);
    if (!plan.ok) {
      setEditNotice(plan.reason === 'No change.' ? null : plan.reason);
      return;
    }
    if (intent.kind === 'trim_to_playhead' && intent.ripple && intent.edge === 'start') {
      // The frame under the playhead moves to where the clip starts; follow it there.
      const { start, length } = plan.preview;
      const trimmed = plan.commands.flatMap((command) =>
        command.kind === 'trim' ? [command.clipId] : [],
      );
      afterEditRef.current = {
        arrived: (next) =>
          next.clips.some(
            (clip) => trimmed.includes(clip.id) && toFrames(clip.durationTime, next) === length,
          ),
        playheadFrame: start,
      };
    }
    void submitEdit(plan);
  };
  const runEditIntentRef = useRef(runEditIntent);
  runEditIntentRef.current = runEditIntent;
  const handleEditIntent = useCallback(
    (intent: EditIntent) => runEditIntentRef.current(intent),
    [],
  );

  const closeGroupRef = useRef(handleCloseGroup);
  closeGroupRef.current = handleCloseGroup;
  const reversingRef = useRef(reversing);
  reversingRef.current = reversing;
  const shuttleRef = useRef(handleShuttle);
  shuttleRef.current = sourceMedia
    ? (key) => {
        // A source plays forwards at its own speed; J goes back a second.
        const controls = sourceControlsRef.current;
        if (key === 'reverse') controls?.step(-Math.round(fpsNumerator / fpsDenominator));
        else controls?.play(key === 'forward');
      }
    : handleShuttle;

  const seekEditPointRef = useRef<(to: 'cut' | 'marker', direction: -1 | 1) => void>(
    () => undefined,
  );
  seekEditPointRef.current = (to, direction) => {
    const shown = activePreviewProject;
    if (!shown) return;
    const find = to === 'marker' ? nextMarkerFrame : nextEditPoint;
    const frame = find(shown, toFrames(playheadRef.current, shown), direction);
    if (frame !== null) handleUserSeek(fromFrames(frame, shown));
  };

  const togglePlayRef = useRef(handleTogglePlay);
  togglePlayRef.current = sourceMedia
    ? () => sourceControlsRef.current?.toggle()
    : handleTogglePlay;

  // Handle playback before focused controls receive Space, except where it operates a sidebar
  // control, menu, modal, or text field.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    function isPlainSpace(event: globalThis.KeyboardEvent) {
      if (event.key !== ' ' && event.code !== 'Space') return false;
      return isPlayPauseKey({ ...pickKeyFields(event), repeat: false });
    }
    function handleSpaceCapture(event: globalThis.KeyboardEvent) {
      if (openDialogRef.current !== null) return;
      const target = event.target as HTMLElement | null;
      if (
        target?.closest?.(
          '[role="menu"], [role="dialog"], [role="listbox"], .kator-sidebar-trigger, .kator-sidebar-tabs, .kator-timeline-rendered__play',
        )
      )
        return;
      if (!isPlainSpace(event)) return;
      // Stop the focused control's own handling, including the click a button fires on keyup.
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      togglePlayRef.current();
    }
    function handleSpaceKeyUp(event: globalThis.KeyboardEvent) {
      if (openDialogRef.current !== null) return;
      const target = event.target as HTMLElement | null;
      if (
        target?.closest?.(
          '[role="menu"], [role="dialog"], [role="listbox"], .kator-sidebar-trigger, .kator-sidebar-tabs, .kator-timeline-rendered__play',
        )
      )
        return;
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
        if (!isTextEntryTarget(target)) {
          const logicalKey = resolveLogicalKey(event);
          if (logicalKey === ',' && !event.shiftKey && openDialogRef.current === null) {
            event.preventDefault();
            setSettingsSection('general');
            setOpenDialog('settings');
            return;
          }
          if (openDialogRef.current === null && !target?.closest?.('[aria-modal="true"]')) {
            const key = logicalKey.toLowerCase();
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
      }

      if (openDialogRef.current !== null) return;
      if (
        typeof document !== 'undefined' &&
        document.querySelector('[role="menu"], .kator-select-menu[data-open], .kator-popover')
      )
        return;
      const target = event.target as HTMLElement | null;
      if (
        target?.closest?.('.kator-sidebar-tabs') &&
        ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)
      )
        return;

      if (event.key === '?' && !event.repeat && !shouldSuppressShortcut(event.target, event.key)) {
        event.preventDefault();
        setSettingsSection('shortcuts');
        setOpenDialog('settings');
        return;
      }

      const clipboardIntent = resolveClipboardShortcut(event);
      if (
        clipboardIntent &&
        canRunClipboardRef.current(clipboardIntent.kind) &&
        // Text selected on the page is what the person means to copy.
        !(clipboardIntent.kind === 'copy' && window.getSelection()?.toString())
      ) {
        event.preventDefault();
        runEditIntentRef.current(clipboardIntent);
        return;
      }
      const groupIntent = resolveGroupShortcut(event);
      if (groupIntent && canRunGroupRef.current) {
        event.preventDefault();
        runEditIntentRef.current(groupIntent);
        return;
      }
      if (sourceOpenRef.current) {
        const action = resolveSourceShortcut(event);
        if (action) {
          event.preventDefault();
          if (action === 'insert') sourceControlsRef.current?.insert();
          else sourceControlsRef.current?.mark(action === 'mark_in' ? 'start' : 'end');
          return;
        }
      }

      const shuttle = resolveShuttleShortcut(event);
      if (shuttle) {
        event.preventDefault();
        shuttleRef.current(shuttle);
        return;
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

      if (sourceOpenRef.current && event.key === 'Escape' && !isTextEntryTarget(target)) {
        event.preventDefault();
        setSourceMediaId(null);
        return;
      }
      const editPoint = sourceOpenRef.current ? null : resolveEditPointShortcut(event);
      if (editPoint) {
        event.preventDefault();
        seekEditPointRef.current(editPoint.to, editPoint.direction);
        return;
      }
      if (event.key === 'Escape' && reversingRef.current && !isTextEntryTarget(target)) {
        event.preventDefault();
        setReverseRate(0);
        return;
      }
      const action = resolveEditorShortcut(event, shortcutContextRef.current);
      if (
        !action &&
        event.key === 'Escape' &&
        openGroupIdRef.current &&
        !shouldSuppressShortcut(event.target, event.key)
      ) {
        event.preventDefault();
        closeGroupRef.current();
        return;
      }
      if (!action) return;
      event.preventDefault();
      // While a source is open, the playback keys move through it and leave the timeline alone.
      if (sourceOpenRef.current) {
        if (action.type === 'step_playhead_frames') {
          sourceControlsRef.current?.step(action.frames);
          return;
        }
        if (action.type === 'set_playhead') {
          sourceControlsRef.current?.seek(event.key === 'Home' ? 'start' : 'end');
          return;
        }
      }
      if (
        (action.type === 'toggle_media_collapsed' || action.type === 'toggle_agent_collapsed') &&
        document.getElementById(sidebarId)?.contains(document.activeElement)
      ) {
        document.getElementById(`${sidebarId}-trigger`)?.focus();
      }
      if (action.type === 'step_playhead_frames' && isPlayingRef.current) {
        // Steps from where playback is, not from the position committed when it started.
        dispatch({ type: 'set_playhead', time: playheadRef.current });
      }
      dispatch(action);
      if (action.type === 'set_playhead' || action.type === 'step_playhead_frames') {
        setSeekIntent('commit');
        setSeekVersion((prev) => prev + 1);
      }
    }
    window.addEventListener('keydown', handleWindowKeyDown);
    return () => window.removeEventListener('keydown', handleWindowKeyDown);
  }, [sidebarId]);

  return (
    <div
      className={['kator-editor-shell', dropActive ? 'kator-editor-shell--drop' : '']
        .filter(Boolean)
        .join(' ')}
      onDragEnter={(event) => {
        if (!canDropUpload || !event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        setDropActive(true);
      }}
      onDragOver={(event) => {
        if (!canDropUpload || !event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        setDropActive(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropActive(false);
      }}
      onDrop={(event) => {
        setDropActive(false);
        if (!canDropUpload) return;
        const files = [...event.dataTransfer.files];
        if (files.length === 0) return;
        event.preventDefault();
        if (openDialog === 'import') return;
        setImportInitial({ kind: 'files', files, place: false });
        setOpenDialog('import');
      }}
      style={
        {
          '--kator-projects-sidebar-width': `${String(projectsSidebarWidth)}px`,
        } as Record<string, string>
      }
    >
      {dropActive ? (
        <div className="kator-editor-shell__drop" aria-hidden="true">
          <span>{t('import.dropToUpload')}</span>
        </div>
      ) : null}
      <EditorHeader
        updateStatus={desktopUpdate?.status}
        onDownloadUpdate={desktopUpdate?.download}
        onInstallUpdate={desktopUpdate?.install}
        onOpenUpdate={openUpdate}
        localAiApi={localAiApi}
        onOpenLocalAi={openLocalAi}
        project={film}
        resolvedTheme={resolvedTheme}
        projects={projects}
        connected={connected}
        pendingEdits={pendingEdits}
        serverStatusLabel={serverStatusLabel}
        canUndo={effectiveCanUndo}
        canRedo={effectiveCanRedo}
        onUndo={onUndo}
        onRedo={onRedo}
        sidebarId={sidebarId}
        sidebarOpen={sidebarOpen}
        agentBusy={agentBusy}
        onOpenDubTask={
          dubRunning
            ? () => {
                setVoiceToolMode('dub');
                dispatch({ type: 'toggle_inspector_collapsed', collapsed: false });
                dispatch({ type: 'set_right_tab', tab: 'voice' });
              }
            : undefined
        }
        localTasksApi={localTasksApi}
        onLocalTasksChange={onLocalTasksChange}
        inspectorOpen={!state.inspectorCollapsed}
        reviewOpen={openPanel === 'review'}
        reviewPending={Boolean(hasReviewableProposal)}
        onToggleReview={handleToggleReview}
        exportState={exportState}
        onExport={onExport}
        onCancelExport={onCancelExport}
        canImport={canImport && canSubmitEdits}
        onOpenImport={handleOpenImport}
        onToggleSidebar={handleToggleSidebar}
        onToggleInspector={handleToggleInspector}
        projectsSidebarOpen={projectsSidebarOpen}
        onToggleProjectsSidebar={handleToggleProjectsSidebar}
        showHome={showHome}
        showWelcome={showWelcome}
        homeSearch={homeSearch}
        onHomeSearchChange={setHomeSearch}
        onToggleHome={handleToggleHome}
        onOpenDialog={handleOpenDialog}
      />

      <div className="kator-editor-body">
        {projects && projectsSidebarOpen ? (
          <>
            <ProjectsSidebar
              library={projects.library}
              search={homeSearch}
              onSearchChange={setHomeSearch}
              listFolder={projects.listFolder}
              loadCover={projects.loadCover}
              onRename={projects.onRename}
              onDuplicate={projects.onDuplicate}
              onRemove={projects.onRemove}
              onDelete={projects.onDelete}
              agentStatusByPath={agentStatusByPath}
              activePanel={project && !showHome && sidebarOpen ? state.sidebarView : undefined}
              onSelectPanel={
                project && !showHome
                  ? (panel) => {
                      if (!sidebarOpen) handleToggleSidebar();
                      handleSidebarView(panel);
                    }
                  : undefined
              }
              onOpen={async (path) => {
                if (!project || path !== projects.library?.projectPath) await projects.onOpen(path);
                setShowHome(false);
              }}
            />
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label={t('header.projectsTitle')}
              tabIndex={0}
              className="kator-projects-resize-handle"
              onKeyDown={(event) => {
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                event.preventDefault();
                const delta = event.key === 'ArrowRight' ? 16 : -16;
                setProjectsSidebarWidth((prev) => {
                  const next = Math.max(200, Math.min(420, prev + delta));
                  try {
                    window.localStorage.setItem('kator.projects.sidebar.width.v1', String(next));
                  } catch {}
                  return next;
                });
              }}
              onPointerDown={(event) => {
                event.preventDefault();
                const startX = event.clientX;
                const startWidth = projectsSidebarWidth;
                const target = event.currentTarget;
                const shell = target.closest<HTMLElement>('.kator-editor-shell');
                target.setPointerCapture(event.pointerId);
                let latest = startWidth;
                const onMove = (moveEvent: PointerEvent) => {
                  latest = Math.max(
                    200,
                    Math.min(420, Math.round(startWidth + (moveEvent.clientX - startX))),
                  );
                  shell?.style.setProperty('--kator-projects-sidebar-width', `${String(latest)}px`);
                };
                const onUp = () => {
                  target.removeEventListener('pointermove', onMove);
                  target.removeEventListener('pointerup', onUp);
                  target.removeEventListener('pointercancel', onUp);
                  setProjectsSidebarWidth(latest);
                  try {
                    window.localStorage.setItem('kator.projects.sidebar.width.v1', String(latest));
                  } catch {}
                };
                target.addEventListener('pointermove', onMove);
                target.addEventListener('pointerup', onUp);
                target.addEventListener('pointercancel', onUp);
              }}
            />
          </>
        ) : null}
        {(!project || showHome) && projects ? (
          <main className="kator-start-page" aria-label={t('shell.chooseProjectAria')}>
            {showWelcome ? (
              <WelcomeScreen
                providerAccountsApi={agentSettings?.accountsApi}
                localAiApi={localAiApi}
                diagnosticsApi={diagnosticsApi}
                onOpenProviders={() => {
                  setSettingsSection('agents');
                  setOpenDialog('settings');
                }}
                onOpenLocalAi={() => {
                  setSettingsSection('local-ai');
                  setOpenDialog('settings');
                }}
                onComplete={() => {
                  setWelcomeDismissed(true);
                  setWelcomeForced(false);
                }}
              />
            ) : (
              <ProjectStart
                hideSidebar
                library={projects.library}
                search={homeSearch}
                onSearchChange={setHomeSearch}
                agent={agentSettings}
                onOpenAgentSettings={() => {
                  setSettingsSection('agents');
                  setOpenDialog('settings');
                }}
                listFolder={projects.listFolder}
                loadCover={projects.loadCover}
                loadThumb={projects.loadThumb}
                onCreate={async (input) => {
                  await projects.onCreate(input);
                  setShowHome(false);
                }}
                onCreateWithMedia={createWithMedia}
                onCreateFromPrompt={projects.onStartPrompt ? createFromPrompt : undefined}
                onRename={projects.onRename}
                onDuplicate={projects.onDuplicate}
                onRemove={projects.onRemove}
                onDelete={projects.onDelete}
                onOpen={async (path) => {
                  // The open project is still behind this page.
                  if (!project || path !== projects.library?.projectPath)
                    await projects.onOpen(path);
                  setShowHome(false);
                }}
              />
            )}
          </main>
        ) : (
          <ResizableGroup
            orientation="horizontal"
            ariaLabel={t('shell.sidebarLayoutAria')}
            autoSaveId="kator-layout-columns"
            controller={columnsController}
            className="kator-editor-columns"
          >
            <ResizablePane
              id="kator-left"
              defaultSize={`${sidebarLimits.default}px`}
              minSize={`${sidebarLimits.min}px`}
              maxSize={`${sidebarLimits.max}px`}
              className={`kator-resizable-pane kator-sidebar-pane${sidebarOpen ? '' : ' kator-sidebar-pane--closed'}`}
            >
              <div
                id={sidebarId}
                className="kator-workspace-sidebar"
                inert={!sidebarOpen}
                aria-hidden={!sidebarOpen}
              >
                {!(projects && projectsSidebarOpen) ? (
                  <div className="kator-sidebar-tabs">
                    <SidebarTabs
                      sidebarId={sidebarId}
                      view={state.sidebarView}
                      agentBusy={agentBusy}
                      onSelect={handleSidebarView}
                    />
                  </div>
                ) : null}
                <div
                  id={`${sidebarId}-agent`}
                  role="tabpanel"
                  aria-labelledby="tab-agent"
                  className="kator-sidebar-content"
                  hidden={state.sidebarView !== 'agent'}
                >
                  <AgentPanel title={conversationTitle} actions={agentActions}>
                    {agentSlot}
                  </AgentPanel>
                </div>
                <div
                  id={`${sidebarId}-media`}
                  role="tabpanel"
                  aria-labelledby="tab-media"
                  className="kator-sidebar-content"
                  hidden={state.sidebarView !== 'media'}
                >
                  {state.sidebarView === 'media' ? (
                    <MediaPanel
                      project={project}
                      searchQuery={state.mediaSearch}
                      viewMode={state.mediaViewMode}
                      selectedIds={state.mediaSelection}
                      onSearchChange={handleMediaSearchChange}
                      onViewModeChange={handleMediaViewModeChange}
                      onSelectMedia={handleSelectMedia}
                      onClearSelection={handleClearSelection}
                      onInsertMedia={canSubmitEdits ? handleInsertMediaById : undefined}
                      soundLibrary={soundLibrary}
                      onAddSound={canSubmitEdits && soundLibrary ? handleAddSound : undefined}
                      musicLibrary={musicLibrary}
                      onAddMusic={canSubmitEdits && musicLibrary ? handleAddMusic : undefined}
                      onAddShape={canSubmitEdits ? handleAddShape : undefined}
                      onAddTitle={canSubmitEdits ? handleAddTitle : undefined}
                      onApplyCaptionPreset={canSubmitEdits ? handleApplyCaptionPreset : undefined}
                      dubbingClient={dubbingClient}
                      localAiApi={localAiApi}
                      onOpenModels={openLocalAi}
                      onOpenUpdates={openUpdate}
                      onLoadVoice={dubbingClient ? handleLoadVoice : undefined}
                      requestedCategory={requestedCategory}
                      onRequestedCategoryTaken={handleRequestedCategoryTaken}
                      onOpenVoice={transcripts?.tts ? handleOpenVoiceFromAssets : undefined}
                      onOpenSubtitles={handleOpenSubtitlesFromAssets}
                      timelineSelection={state.timelineSelection}
                      onSubmitEdit={canSubmitEdits ? submitEdit : undefined}
                      onPreviewMedia={previewProject ? undefined : handlePreviewMedia}
                      onMediaPointerDown={
                        canSubmitEdits ? mediaTimelineDrag.onMediaPointerDown : undefined
                      }
                      onImport={canImport && canSubmitEdits ? handleOpenImport : undefined}
                    />
                  ) : null}
                </div>
              </div>
            </ResizablePane>
            {sidebarOpen ? (
              <ResizableDivider
                orientation="vertical"
                label={t('shell.resizeSidebar')}
                className="kator-sidebar-divider"
              />
            ) : null}
            <ResizablePane id="kator-workspace" minSize="260px" className="kator-resizable-pane">
              <ResizableGroup
                orientation="vertical"
                ariaLabel={t('shell.verticalLayoutAria')}
                autoSaveId="kator-layout-vertical"
                className="kator-editor-workspace"
              >
                <ResizablePane id="kator-top" minSize="30%" className="kator-resizable-pane">
                  <ResizableGroup
                    orientation="horizontal"
                    ariaLabel={t('shell.panelsLayoutAria')}
                    autoSaveId="kator-layout-top"
                    controller={topController}
                    className="kator-editor-top-row"
                  >
                    <ResizablePane
                      id="kator-preview"
                      minSize="30%"
                      className="kator-resizable-pane"
                    >
                      <main
                        className="kator-center-column"
                        aria-label={t('shell.editorWorkspaceAria')}
                      >
                        {sourceMedia && project ? (
                          <SourceMonitor
                            key={
                              renderedClip
                                ? `${sourceMedia.id}:${renderPreviewAttempt}`
                                : sourceMedia.id
                            }
                            media={sourceMedia}
                            fpsNumerator={project.fpsNumerator}
                            fpsDenominator={project.fpsDenominator}
                            lowSpecProfile={!renderedClip && previewProxyMode === 'proxy'}
                            proxyPreparation={renderedClip ? undefined : proxyPreparation}
                            autoPlay={Boolean(renderedClip)}
                            loading={Boolean(renderedClip && renderedFileUrl === undefined)}
                            readOnly={Boolean(renderedClip)}
                            onPlaybackError={
                              renderedMediaId
                                ? () => {
                                    setRenderedFile((file) =>
                                      file?.mediaId === renderedMediaId
                                        ? { ...file, url: null }
                                        : file,
                                    );
                                  }
                                : undefined
                            }
                            sceneProgress={renderedClip ? agentScene?.progress : undefined}
                            controlsRef={sourceControlsRef}
                            panelButtons={panelButtons}
                            onClose={handleCloseSource}
                            range={sourceRanges[sourceMedia.id] ?? null}
                            onRangeChange={(range) =>
                              setSourceRanges((prev) => ({ ...prev, [sourceMedia.id]: range }))
                            }
                            onInsert={
                              canSubmitEdits && !renderedClip ? handleInsertMediaById : undefined
                            }
                          />
                        ) : null}
                        <div className="kator-timeline-monitor" hidden={sourceMedia !== null}>
                          <PreviewMonitor
                            proxyPreparation={proxyPreparation}
                            onOpenPreviewStorage={
                              previewStorageApi ? openGeneralSettings : undefined
                            }
                            agentBusy={agentBusy}
                            agentScene={agentScene}
                            lowSpecProfile={previewProxyMode === 'proxy'}
                            project={draftedPreview}
                            panelButtons={sourceMedia ? undefined : panelButtons}
                            inspectorOpen={!state.inspectorCollapsed}
                            onToggleInspector={handleToggleInspector}
                            timelineOpen={!timelineCollapsed}
                            onToggleTimeline={() => setTimelineCollapsed((prev) => !prev)}
                            isDraftingCaptionStyle={draft?.kind === 'captionStyle'}
                            playhead={previewPlayhead}
                            projectDuration={activePreviewDuration}
                            isPlaying={state.isPlaying}
                            isScrubbing={isScrubbing}
                            playbackRate={reverseRate || forwardRate}
                            zoom={state.previewZoom}
                            onClearSelection={handleClearSelection}
                            onSelectClip={handleSelectPreviewClip}
                            openGroupId={openGroupId}
                            onOpenGroup={handleOpenGroup}
                            seekVersion={seekVersion}
                            seekIntent={seekIntent}
                            onTogglePlay={handleTogglePlay}
                            onStepFrames={handleStepFrames}
                            onSeekTime={handleUserSeek}
                            onJumpStart={() =>
                              handleUserSeek(createRationalTime('0', fpsNumerator, fpsDenominator))
                            }
                            onJumpEnd={() => handleUserSeek(activePreviewDuration)}
                            onZoomChange={handlePreviewZoom}
                            playbackClock={playbackClock}
                            onPlaybackTick={(time, seconds) => playbackClock.set(time, seconds)}
                            onPlaybackStop={() =>
                              dispatch({ type: 'toggle_playing', playing: false })
                            }
                            onVideoElementChange={setPreviewVideoEl}
                            onAudioElementChange={setPreviewAudioEl}
                            onMutedChange={setPreviewMuted}
                            loadTemplateImage={loadTemplateImage}
                            loadCaptionImage={loadCaptionImage}
                            loadShapeText={loadShapeText}
                            selectedClipId={
                              state.timelineSelection.length === 1
                                ? state.timelineSelection[0]
                                : undefined
                            }
                            clipEditing={canSubmitEdits ? clipEditing : undefined}
                            emptyAction={
                              canImport && canSubmitEdits ? (
                                <Button variant="primary" onClick={handleOpenImport}>
                                  <FolderOpenIcon size={16} />
                                  {t('import.title')}
                                </Button>
                              ) : undefined
                            }
                            ocrRegion={ocrRegion}
                            ocrRegionActive={Boolean(
                              transcripts &&
                              ocrBoundaryActive &&
                              state.activeRightTab === 'transcript' &&
                              !state.inspectorCollapsed,
                            )}
                            onOcrRegionChange={handleOcrRegionChange}
                          />
                        </div>
                      </main>
                    </ResizablePane>

                    {!state.inspectorCollapsed ? (
                      <>
                        <ResizableDivider
                          orientation="vertical"
                          label={t('shell.resizeInspector')}
                        />
                        <ResizablePane
                          key={scriptTable ? 'script' : 'inspector'}
                          id={`kator-${scriptTable ? 'script' : 'inspector'}`}
                          defaultSize={`${panelLimits.default}px`}
                          minSize={`${panelLimits.min}px`}
                          maxSize={`${panelLimits.max}px`}
                          className="kator-resizable-pane"
                        >
                          <RightPanel
                            project={inspected}
                            keyframeTools={keyframeTools}
                            activeTab={state.activeRightTab}
                            activeSelectionContext={state.activeSelectionContext}
                            mediaSelection={state.mediaSelection}
                            timelineSelection={state.timelineSelection}
                            scriptTable={state.scriptTable}
                            onScriptTableChange={handleScriptTable}
                            reviewSlot={reviewSlot}
                            audioTracks={audioTracks}
                            transcriptSlot={transcriptSlot}
                            voiceSlot={
                              voiceAvailable ? (
                                <div className="kator-voice-tab">
                                  <Segmented
                                    ariaLabel="Voice workflow"
                                    size="md"
                                    value={voiceToolMode}
                                    options={[
                                      ...(transcripts?.tts
                                        ? [
                                            {
                                              value: 'tts' as const,
                                              label: 'Speak',
                                              icon: <UserSoundIcon size={16} />,
                                            },
                                          ]
                                        : []),
                                      ...(dubbingClient && drafted
                                        ? [
                                            {
                                              value: 'dub' as const,
                                              label: 'Dub',
                                              icon: <TranslateIcon size={16} />,
                                            },
                                          ]
                                        : []),
                                    ]}
                                    onChange={setVoiceToolMode}
                                  />
                                  {dubbingClient && drafted ? (
                                    <div hidden={voiceToolMode === 'tts'}>
                                      {voiceToolMode === 'dub' &&
                                        (dubClips.length ? (
                                          <div className="kator-dubbing-field">
                                            <span className="kator-dubbing-field-label">
                                              Timeline clip
                                            </span>
                                            <Select
                                              disabled={dubRunning}
                                              ariaLabel="Timeline clip for dubbing"
                                              size="sm"
                                              value={dubClip?.id ?? ''}
                                              options={[
                                                ...(!dubClip
                                                  ? [{ value: '', label: 'Choose a timeline clip' }]
                                                  : []),
                                                ...dubClips.map((c) => ({
                                                  value: c.id,
                                                  label:
                                                    c.label + ' · ' + formatTimecode(c.startTime),
                                                })),
                                              ]}
                                              onChange={(id) =>
                                                setPinnedDub({
                                                  projectId: project?.projectId,
                                                  context: dubContext,
                                                  id,
                                                  source: 'auto',
                                                })
                                              }
                                            />
                                          </div>
                                        ) : (
                                          <span className="kator-muted">
                                            Place a video or audio clip on the timeline to dub it.
                                          </span>
                                        ))}
                                      {dubClip && (dubVisible || dubRunning) && (
                                        <DubbingWorkspace
                                          key={JSON.stringify([
                                            drafted.projectId,
                                            dubTarget,
                                            localModelRevision,
                                          ])}
                                          onBusyChange={setDubRunning}
                                          projectId={drafted.projectId}
                                          onInstallModel={() => {
                                            setSettingsSection('local-ai');
                                            setOpenDialog('settings');
                                          }}
                                          translationPicker={translationPicker}
                                          client={dubbingClient}
                                          assetId={
                                            dubVisible || dubRunning ? (dubClip?.mediaId ?? '') : ''
                                          }
                                          target={dubTarget}
                                          onSourceChange={(source) =>
                                            dubClip &&
                                            setPinnedDub({
                                              projectId: project?.projectId,
                                              context: dubContext,
                                              id: dubClip.id,
                                              source,
                                            })
                                          }
                                          onOpenVoices={handleManageVoices}
                                          onSeekOriginal={(seconds) => {
                                            uiToolHandlersRef.current?.seek(seconds);
                                            dispatch({ type: 'toggle_playing', playing: true });
                                          }}
                                          onPauseOriginal={() => {
                                            dispatch({ type: 'toggle_playing', playing: false });
                                          }}
                                          isPreviewPlaying={state.isPlaying}
                                          onStaged={(id) => {
                                            onAudioStaged?.(id);
                                            dispatch({ type: 'set_right_tab', tab: 'review' });
                                          }}
                                        />
                                      )}
                                    </div>
                                  ) : null}
                                  {transcripts?.tts ? (
                                    <div hidden={voiceToolMode !== 'tts'}>
                                      <VoicePanel
                                        projectId={project?.projectId}
                                        api={transcripts.tts}
                                        onOpenModels={() => {
                                          setSettingsSection('local-ai');
                                          setOpenDialog('settings');
                                        }}
                                        onOpenUpdates={openUpdate}
                                        onRepairEngine={
                                          desktopUpdate?.status.supported
                                            ? async () => {
                                                const bridge = getDesktopBridge();
                                                if (!bridge) throw new Error('Desktop unavailable');
                                                await bridge.invoke('repair_voice_engine');
                                              }
                                            : undefined
                                        }
                                        dubbingClient={dubbingClient}
                                        requestedVoice={requestedVoice}
                                        onRequestedVoiceTaken={handleRequestedVoiceTaken}
                                        onOpenVoices={
                                          dubbingClient && drafted ? handleManageVoices : undefined
                                        }
                                        disabled={editingDisabled}
                                        onStageSpeech={
                                          dubbingClient && project
                                            ? async (generationId, spokenText) => {
                                                const { proposalId } =
                                                  await dubbingClient.stageSpeech(
                                                    project.projectId,
                                                    project.revision,
                                                    generationId,
                                                    playheadSeconds,
                                                    spokenText,
                                                  );
                                                if (await onAddSpeech?.(proposalId)) return;
                                                // Something needs a look first: show it for review.
                                                onAudioStaged?.(proposalId);
                                                dispatch({ type: 'set_right_tab', tab: 'review' });
                                              }
                                            : undefined
                                        }
                                        localAiApi={localAiApi}
                                        modelRevision={localModelRevision}
                                      />
                                    </div>
                                  ) : null}
                                </div>
                              ) : undefined
                            }
                            captionsSlot={
                              draftedFilm ? (
                                <LivePlayhead
                                  clock={playbackClock}
                                  live={state.isPlaying && state.activeRightTab === 'captions'}
                                  fallback={previewPlayhead}
                                >
                                  {(time) => (
                                    <CaptionsPanel
                                      key={draftedFilm.projectId}
                                      project={draftedFilm}
                                      playheadSeconds={Math.max(0, rationalTimeToSeconds(time))}
                                      mediaEndSeconds={mediaEndSeconds}
                                      selectedClipIds={state.timelineSelection}
                                      disabled={!canSubmitEdits}
                                      onSeekSeconds={handleSeekSeconds}
                                      onSelectClip={selectCaption}
                                      onPlayLine={playLine}
                                      playingClipId={state.isPlaying ? linePlay?.clipId : undefined}
                                      table={state.scriptTable}
                                      newLineRef={newLineRef}
                                      onDraft={setDraft}
                                      onSubmitEdit={submitFilmEdit}
                                      onTranslate={
                                        translateCaptions && translationPicker
                                          ? (input, signal) =>
                                              translateCaptions(
                                                {
                                                  ...input,
                                                  provider: translationPicker.provider,
                                                  model: translationPicker.model || undefined,
                                                  reasoningEffort:
                                                    translationPicker.reasoningEffort,
                                                },
                                                signal,
                                              )
                                          : undefined
                                      }
                                      translationModelLabel={translationModelLabel}
                                    />
                                  )}
                                </LivePlayhead>
                              ) : undefined
                            }
                            onDraft={setDraft}
                            onSubmitEdit={onSubmitEdit ? submitInspectorEdit : undefined}
                            onSubmitMotionSequence={
                              onPrepareMotionSequence ? handleMotionSequence : undefined
                            }
                            onEditIntent={handleEditIntent}
                            onOpenGroup={handleOpenGroup}
                            editingDisabled={!canSubmitEdits}
                            onClosePanel={handleClosePanel}
                          />
                        </ResizablePane>
                      </>
                    ) : null}
                  </ResizableGroup>
                </ResizablePane>

                {!timelineCollapsed ? (
                  <>
                    <ResizableDivider orientation="horizontal" label={t('shell.resizeTimeline')} />

                    <ResizablePane
                      id="kator-timeline"
                      defaultSize={`${LAYOUT_LIMITS.timelineHeight.default}px`}
                      minSize={`${LAYOUT_LIMITS.timelineHeight.min}px`}
                      maxSize={`${LAYOUT_LIMITS.timelineHeight.max}px`}
                      className="kator-resizable-pane"
                    >
                      <div className="kator-timeline-row">
                        <TimelinePanel
                          project={activePreviewProject}
                          agentRenderedClips={agentRenderedClips}
                          playingRenderedClipId={renderedMediaId}
                          onPlayRenderedClip={handlePlayRenderedClip}
                          zoomPxPerSecond={state.timelineZoom}
                          playhead={previewPlayhead}
                          playbackClock={playbackClock}
                          isPlaying={state.isPlaying}
                          selectedClipIds={state.timelineSelection}
                          proposalDiff={proposalDiff}
                          proposalPreview={proposalPreview}
                          onZoomStep={handleTimelineZoomStep}
                          onZoomChange={handleTimelineZoomChange}
                          onZoomReset={handleTimelineZoomReset}
                          onSeekTime={handleUserSeek}
                          onSelectClip={handleSelectTimelineClip}
                          onClearSelection={handleClearSelection}
                          onSubmitEdit={onSubmitEdit ? submitEdit : undefined}
                          onSubmitTitleWithWhoosh={soundLibrary ? handleTitleWithWhoosh : undefined}
                          onSubmitMotionSequence={
                            onPrepareMotionSequence ? handleMotionSequence : undefined
                          }
                          editingDisabled={!canSubmitEdits}
                          onEditIntent={handleEditIntent}
                          onOpenGroup={handleOpenGroup}
                          onCloseGroup={handleCloseGroup}
                          onFindBeats={handleFindBeats}
                          openMarkerId={openMarkerId}
                          onOpenMarkerChange={setOpenMarkerId}
                          canPaste={canSubmitEdits && clipboard !== null}
                          mediaDropTrackId={mediaTimelineDrag.dropTrackId}
                          notice={editNotice ?? editError}
                          onDismissNotice={editNotice ? () => setEditNotice(null) : undefined}
                        />
                        <AudioLevelMeter
                          videoElement={previewVideoEl}
                          audioElement={previewAudioEl}
                          isPlaying={state.isPlaying}
                          muted={previewMuted}
                        />
                      </div>
                    </ResizablePane>
                  </>
                ) : null}
              </ResizableGroup>
            </ResizablePane>
          </ResizableGroup>
        )}
      </div>

      {project && beatClip && openDialog === 'beats' ? (
        <BeatMarkersDialog
          project={project}
          clip={beatClip}
          disabled={!canSubmitEdits}
          onSubmit={submitPlan}
          onClose={() => setOpenDialog(null)}
        />
      ) : null}
      {project && openDialog === 'export' ? (
        <ExportDialog
          open
          onClose={() => setOpenDialog(null)}
          project={film ?? project}
          durationSeconds={Math.max(0, rationalTimeToSeconds(projectDuration))}
          playheadSeconds={Math.max(0, rationalTimeToSeconds(playheadRef.current))}
          exportState={exportState}
          defaultExportDirectory={defaultExportDirectory}
          onExport={onExport}
          onCancelExport={onCancelExport}
        />
      ) : null}
      {project && projects && importing ? (
        openDialog === 'import' ? (
          <ImportDialog
            open
            onClose={() => {
              setOpenDialog(null);
              setImportInitial(undefined);
            }}
            listFolder={projects.listFolder}
            timelineEmpty={film?.clips.length === 0}
            progress={importing.progress}
            onImport={(...args) => reportStartMedia(importing.onImport(...args))}
            onUpload={
              uploadAvailable && importing.onUpload
                ? (...args) => reportStartMedia(importing.onUpload!(...args))
                : undefined
            }
            uploadProgress={importing.uploadProgress}
            onCancelUpload={importing.onCancelUpload}
            initialMedia={importInitial}
            onImported={() => {
              const target = importInitial?.targetPanel;
              if (!target) return;
              if (target === 'transcript' && transcripts) {
                dispatch({ type: 'set_right_tab', tab: 'transcript' });
              } else if (target === 'voice' && voiceAvailable) {
                setVoiceToolMode('tts');
                dispatch({ type: 'set_right_tab', tab: 'voice' });
              }
            }}
          />
        ) : null
      ) : null}
      {project && ungrouping ? (
        <Modal
          open
          size="sm"
          title={t('group.ungroupTitle')}
          description={project.clips
            .filter((clip) => ungrouping.includes(clip.id) && losesSettings(clip))
            .map((clip) => clip.label)
            .join(', ')}
          onClose={() => setUngrouping(null)}
          footer={
            <>
              <Button onClick={() => setUngrouping(null)}>{t('common.cancel')}</Button>
              <Button
                variant="primary"
                data-agent-confirm="Takes a group apart and drops the group's own settings"
                onClick={() => {
                  ungroup(ungrouping);
                  setUngrouping(null);
                }}
              >
                {t('group.ungroup')}
              </Button>
            </>
          }
        >
          <p>{t('group.ungroupHint')}</p>
        </Modal>
      ) : null}
      {openDialog === 'settings' ? (
        <SettingsDialog
          open
          initialSection={settingsSection}
          onClose={() => setOpenDialog(null)}
          themePreference={themePreference}
          resolvedTheme={resolvedTheme}
          onThemePreferenceChange={setThemePreference}
          previewProxyMode={previewProxyMode}
          onPreviewProxyModeChange={handlePreviewProxyModeChange}
          translationPicker={translationPicker}
          agentSettings={agentSettings}
          outsideAgents={outsideAgents}
          localAiApi={localAiApi}
          uploadsApi={uploadsApi}
          hardwareApi={hardwareApi}
          previewStorageApi={previewStorageApi}
          diagnosticsApi={diagnosticsApi}
          desktopUpdate={desktopUpdate}
          onOpenWelcome={
            projects
              ? () => {
                  setOpenDialog(null);
                  setShowHome(true);
                  setWelcomeForced(true);
                }
              : undefined
          }
        />
      ) : null}
      <div
        ref={mediaTimelineDrag.previewRef}
        className="kator-media-drop-preview"
        data-active="false"
        aria-hidden="true"
      />
      <div
        ref={mediaTimelineDrag.ghostRef}
        className="kator-media-drag-ghost"
        data-active={mediaTimelineDrag.draggingMedia ? 'true' : 'false'}
        aria-hidden="true"
      >
        {mediaTimelineDrag.draggingMedia?.name ?? ''}
      </div>
    </div>
  );
}
